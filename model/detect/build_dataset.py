"""Assemble the YOLO fine-tune dataset (Stage 2) from three labeled sources
plus an unlabeled Toronto evaluation set.

  python build_dataset.py [--source websearch team16 edmonton toronto-eval] [--force]

Classes: 0 shielded, 1 unshielded. Every label traces to a folder name, an
inventory field, or a detector output — recorded per image in provenance.csv
(committed at model/detect/provenance.csv). No label is ever invented.

Sources:
  websearch    model/data/<class>/ web-search images; box from YOLO-World
               (cached zeroshot_boxes.json), class from the folder name with
               partial -> unshielded. Images with 0 or >3 boxes are dropped.
  team16       github.com/Team16Project/Street-Light-Dataset "Raw Dataset"
               Working + Not Working: photos of functioning cobra-head/LED
               fixtures -> label shielded. Downscaled to 1024 px, EXIF
               rotation applied, box from YOLO-World, cap 300.
  edmonton     data.edmonton.ca rxke-mcvd "LED Streetlight Conversion":
               250 LED + 250 non-LED poles (deterministic every-k-th by id),
               one pole-aimed Street View image each (cached), keep images
               with 1-2 boxes. LED -> shielded, HPS/MH/INC/MV -> unshielded
               (user-confirmed mapping). Aborts if projected Street View cost
               exceeds the cap.
  toronto-eval 300 census poles inside the top Toronto zones, pole-aimed
               images + detector boxes, NO labels: used only for Stage 1 vs
               Stage 2 agreement and a 40-image hand-check page.

Output: model/data/yolo/{images,labels}/{train,val} + data.yaml, split 85/15
stratified by source (deterministic coordinate/name hash, no RNG).
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import shutil
import sys
from pathlib import Path

import requests
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from aim import fetch_aimed  # noqa: E402
from zeroshot import detect  # noqa: E402

DETECT_DIR = Path(__file__).resolve().parent
MODEL_DIR = DETECT_DIR.parent
DATA_DIR = MODEL_DIR / "data"
YOLO_DIR = DATA_DIR / "yolo"
PROVENANCE = DETECT_DIR / "provenance.csv"

CLASS_IDS = {"shielded": 0, "unshielded": 1}
VAL_FRACTION = 0.15
MAX_BOXES_WEBSEARCH = 3
TEAM16_CAP = 300
TEAM16_LONG_SIDE = 1024
EDMONTON_PER_CLASS = 250
EDMONTON_DATASET = "https://data.edmonton.ca/resource/rxke-mcvd.json"
SV_COST_PER_IMAGE = 7.0 / 1000  # Google Street View Static pricing
EDMONTON_COST_CAP = 5.0
TORONTO_EVAL_N = 300
HANDCHECK_N = 40


def hash01(a: float, b: float) -> float:
    h = math.sin(a * 12.9898 + b * 78.233) * 43758.5453
    return h - math.floor(h)


def name_hash(name: str) -> float:
    return hash01(sum(ord(c) for c in name) % 10_000, len(name))


def to_yolo_line(cls_id: int, xyxy: list[float], w: int, h: int) -> str:
    x1, y1, x2, y2 = xyxy
    cx, cy = (x1 + x2) / 2 / w, (y1 + y2) / 2 / h
    bw, bh = (x2 - x1) / w, (y2 - y1) / h
    return f"{cls_id} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}"


def add_item(rows: list[dict], source: str, img_path: Path, label: str,
             boxes: list[dict], derivation: str) -> None:
    with Image.open(img_path) as im:
        w, h = im.size
    rows.append({
        "file": str(img_path), "source": source, "label": label,
        "derivation": derivation, "w": w, "h": h,
        "lines": [to_yolo_line(CLASS_IDS[label], b["xyxy"], w, h) for b in boxes],
    })


# ── sources ──────────────────────────────────────────────────────────────────

def build_websearch(rows: list[dict]) -> None:
    cached = DATA_DIR / "zeroshot_boxes.json"
    if not cached.exists():
        sys.exit("model/data/zeroshot_boxes.json missing — precompute with zeroshot.py")
    boxes_by_class = json.loads(cached.read_text())
    kept = dropped = 0
    for cls, per_file in boxes_by_class.items():
        label = "unshielded" if cls == "partial" else cls
        for name, boxes in per_file.items():
            if not boxes or len(boxes) > MAX_BOXES_WEBSEARCH:
                dropped += 1
                continue
            add_item(rows, "websearch", DATA_DIR / cls / name, label, boxes,
                     f"folder name '{cls}' (Commons search phrase); box from YOLO-World")
            kept += 1
    print(f"websearch: {kept} kept, {dropped} dropped (0 or >{MAX_BOXES_WEBSEARCH} boxes)")


def build_team16(rows: list[dict]) -> None:
    src = DATA_DIR / "team16" / "Raw Dataset"
    if not src.exists():
        sys.exit(f"{src} missing — clone Street-Light-Dataset first")
    resized = DATA_DIR / "team16_resized"
    resized.mkdir(exist_ok=True)
    candidates = []
    for sub in ("Working", "Not Working"):
        folder = src / sub
        if folder.exists():
            candidates += sorted(p for p in folder.rglob("*")
                                 if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    candidates.sort(key=lambda p: name_hash(p.name))  # deterministic spread
    kept = 0
    for p in candidates:
        if kept >= TEAM16_CAP:
            break
        out = resized / f"{p.parent.name.replace(' ', '')}_{p.name}"
        if not out.exists():
            with Image.open(p) as im:
                im = ImageOps.exif_transpose(im.convert("RGB"))
                im.thumbnail((TEAM16_LONG_SIDE, TEAM16_LONG_SIDE))
                im.save(out, quality=90)
        boxes = detect([out])[out.name]
        if not boxes or len(boxes) > MAX_BOXES_WEBSEARCH:
            continue
        add_item(rows, "team16", out, "shielded", boxes,
                 "Team16 Street-Light-Dataset (working/not-working cobra fixtures) -> shielded; box from YOLO-World")
        kept += 1
    print(f"team16: {kept} kept of {len(candidates)} candidates (cap {TEAM16_CAP})")


def _edmonton_sample(led: bool) -> list[tuple[float, float, str]]:
    where = "type='LED'" if led else "type!='LED'"
    resp = requests.get(EDMONTON_DATASET, params={
        "$select": "id,type,latitude,longitude", "$where": where,
        "$order": "id", "$limit": 60000,
    }, timeout=120)
    resp.raise_for_status()
    poles = [r for r in resp.json() if r.get("latitude") and r.get("longitude")]
    step = max(1, len(poles) // EDMONTON_PER_CLASS)
    return [(float(r["latitude"]), float(r["longitude"]), r["type"])
            for r in poles[::step][:EDMONTON_PER_CLASS]]


def build_edmonton(rows: list[dict]) -> None:
    sample = _edmonton_sample(True) + _edmonton_sample(False)
    projected = len(sample) * SV_COST_PER_IMAGE
    if projected > EDMONTON_COST_CAP:
        sys.exit(f"projected Street View cost ${projected:.2f} exceeds "
                 f"${EDMONTON_COST_CAP} cap — reduce EDMONTON_PER_CLASS")
    print(f"edmonton: {len(sample)} poles, projected SV cost ${projected:.2f}")
    img_dir = DATA_DIR / "edmonton"
    kept = {"shielded": 0, "unshielded": 0}
    no_imagery = bad_boxes = 0
    for i, (lat, lng, typ) in enumerate(sample):
        label = "shielded" if typ == "LED" else "unshielded"
        dest = img_dir / f"edm_{i:04d}_{typ.lower()}.jpg"
        if not dest.exists():
            if fetch_aimed(lat, lng, dest) is None:
                no_imagery += 1
                continue
        boxes = detect([dest])[dest.name]
        if not 1 <= len(boxes) <= 2:
            bad_boxes += 1
            continue
        add_item(rows, "edmonton", dest, label, boxes,
                 f"Edmonton rxke-mcvd inventory type={typ} -> {label}; box from YOLO-World")
        kept[label] += 1
    print(f"edmonton: kept {kept}, {no_imagery} without imagery, {bad_boxes} with 0 or >2 boxes")


def build_toronto_eval() -> None:
    """Unlabeled eval set + hand-check page. Never enters the training split."""
    sys.path.insert(0, str(MODEL_DIR.parent / "pipeline"))
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "d45", MODEL_DIR.parent / "pipeline" / "45_detect.py")
    d45 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(d45)
    from common import DATA_DIR as WEB_DATA  # noqa: E402  (pipeline/common.py)

    zones = json.loads((WEB_DATA / "toronto" / "top.json").read_text())
    cells = {f["properties"]["id"]: f for f in json.loads(
        (WEB_DATA / "toronto" / "cells.geojson").read_text())["features"]}
    poles = d45._streetlights_mod().load_city_poles("toronto")

    out_dir = DATA_DIR / "toronto_eval"
    out_dir.mkdir(parents=True, exist_ok=True)
    per_zone = TORONTO_EVAL_N // len(zones)
    entries, fetched = [], 0
    for zone in zones:
        in_cell = d45.poles_in_cell(poles, cells[zone["id"]])
        in_cell.sort(key=lambda p: hash01(p[0], p[1]))  # deterministic
        got = 0
        for lng, lat in in_cell:
            if got >= per_zone:
                break
            dest = out_dir / f"{zone['id']}_{got:02d}.jpg"
            if not dest.exists():
                if fetch_aimed(lat, lng, dest) is None:
                    continue
                fetched += 1
            boxes = detect([dest])[dest.name]
            entries.append({"file": dest.name, "zone": zone["id"], "boxes": boxes})
            got += 1
        print(f"  {zone['id']}: {got} eval images")
    (out_dir / "boxes.json").write_text(json.dumps(entries, indent=1))
    print(f"toronto-eval: {len(entries)} images ({fetched} newly fetched)")
    write_handcheck(out_dir, entries)


def write_handcheck(out_dir: Path, entries: list[dict]) -> None:
    picks = sorted(entries, key=lambda e: name_hash(e["file"]))[:HANDCHECK_N]
    rows_html = []
    for e in picks:
        boxes_html = "".join(
            f'<div class="box" style="left:{b["xyxy"][0]/6.4:.1f}%;top:{b["xyxy"][1]/6.4:.1f}%;'
            f'width:{(b["xyxy"][2]-b["xyxy"][0])/6.4:.1f}%;height:{(b["xyxy"][3]-b["xyxy"][1])/6.4:.1f}%">'
            f'</div>' for b in e["boxes"])
        rows_html.append(
            f'<tr><td class="imgcell"><div class="wrap"><img src="{e["file"]}">{boxes_html}</div></td>'
            f'<td>{e["file"]}<br>{len(e["boxes"])} box(es)</td>'
            f'<td class="check">fill yes/no in handcheck.csv</td></tr>')
    (out_dir / "handcheck.html").write_text(f"""<!doctype html><meta charset=utf-8>
<title>Toronto detector hand-check</title>
<style>
body{{font-family:sans-serif;margin:20px}} table{{border-collapse:collapse}}
td{{border:1px solid #ccc;padding:8px;vertical-align:top}}
.wrap{{position:relative;width:320px}} .wrap img{{width:100%;display:block}}
.box{{position:absolute;border:2px solid #f43;box-sizing:border-box}}
</style>
<h1>Detector hand-check — {len(picks)} images</h1>
<p>For each image: is every red box actually a streetlight fixture, and is no
obvious fixture missed? Record yes/no per file in <code>handcheck.csv</code>.</p>
<table>{"".join(rows_html)}</table>""")
    with open(out_dir / "handcheck.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file", "boxes_correct_yes_no", "notes"])
        for e in picks:
            w.writerow([e["file"], "", ""])
    print(f"hand-check page: {out_dir / 'handcheck.html'} ({len(picks)} images)")


# ── assembly ─────────────────────────────────────────────────────────────────

def assemble(rows: list[dict], force: bool) -> None:
    if YOLO_DIR.exists() and force:
        shutil.rmtree(YOLO_DIR)
    for split in ("train", "val"):
        (YOLO_DIR / "images" / split).mkdir(parents=True, exist_ok=True)
        (YOLO_DIR / "labels" / split).mkdir(parents=True, exist_ok=True)

    counts = {"train": 0, "val": 0}
    with open(PROVENANCE, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file", "source", "label", "split", "label_derivation"])
        for row in rows:
            split = "val" if name_hash(Path(row["file"]).name) < VAL_FRACTION else "train"
            stem = f"{row['source']}_{Path(row['file']).stem}"
            shutil.copyfile(row["file"], YOLO_DIR / "images" / split / f"{stem}.jpg") \
                if row["file"].endswith((".jpg", ".jpeg")) else \
                Image.open(row["file"]).convert("RGB").save(
                    YOLO_DIR / "images" / split / f"{stem}.jpg", quality=92)
            (YOLO_DIR / "labels" / split / f"{stem}.txt").write_text(
                "\n".join(row["lines"]) + "\n")
            counts[split] += 1
            w.writerow([f"{stem}.jpg", row["source"], row["label"], split,
                        row["derivation"]])

    (YOLO_DIR / "data.yaml").write_text(
        f"path: {YOLO_DIR}\ntrain: images/train\nval: images/val\n"
        f"names:\n  0: shielded\n  1: unshielded\n")
    by_source: dict[str, int] = {}
    for row in rows:
        by_source[row["source"]] = by_source.get(row["source"], 0) + 1
    print(f"dataset: {counts} — by source {by_source}")
    print(f"provenance: {PROVENANCE}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", nargs="*", default=["websearch", "team16", "edmonton", "toronto-eval"])
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    rows: list[dict] = []
    if "websearch" in args.source:
        build_websearch(rows)
    if "team16" in args.source:
        build_team16(rows)
    if "edmonton" in args.source:
        build_edmonton(rows)
    if rows:
        assemble(rows, args.force)
    if "toronto-eval" in args.source:
        build_toronto_eval()


if __name__ == "__main__":
    main()
