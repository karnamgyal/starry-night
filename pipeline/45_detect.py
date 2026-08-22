"""Per-fixture detection for the top-10 zones (Stage 1: zero-shot + classifier).

  python 45_detect.py <city> [--apply] [--force] [--model WEIGHTS.pt]

For every top zone, aim the Street View camera at real poles from the city
census (up to POLES_PER_ZONE inside the cell) and detect individual fixtures
with YOLO-World, then classify each detected fixture's shielding with the
existing MobileNetV3. Falls back to the zone's existing sv_*.jpg when the city
has no pole census.

Two phases so nothing under web/public/data is overwritten sight-unseen:
  default   -> stage results under raw/detect_stage/<city>/ and print an
               old-vs-new diff of counts and pct_unshielded per zone
  --apply   -> copy staged aimed images + fixtures.json into zones/<id>/

Counts recompute from detected boxes when any exist (label3 keeps the 3-class
scheme; pct_unshielded uses the collapsed partial->unshielded label). Images
with no detection fall back to whole-image classification so per_image always
covers every thumbnail.

--model swaps Stage 1 (zero-shot boxes + crop classifier) for the fine-tuned
YOLO11n (model/detect/train_yolo.py), which detects and classifies in one
pass; its two classes have no "partial", so label3 == label.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import shutil
import sys

from common import DATA_DIR, M_PER_DEG_LAT, PIPELINE_DIR, REPO_DIR, load_constants, write_json
from schemas import Fixtures

sys.path.insert(0, str(REPO_DIR / "model"))
sys.path.insert(0, str(REPO_DIR / "model" / "detect"))
from predict import predict  # noqa: E402
from zeroshot import detect  # noqa: E402
from classify_crops import classify_boxes, collapse  # noqa: E402
from aim import fetch_aimed  # noqa: E402

POLES_PER_ZONE = 5
FINETUNED_CONF = 0.25  # same floor as the zero-shot stage
MIN_POLE_SEPARATION_M = 40  # spread picks along the block, not one intersection
STAGE_DIR = PIPELINE_DIR / "raw" / "detect_stage"


def _streetlights_mod():
    """Import 15_streetlights.py (module name starts with a digit)."""
    spec = importlib.util.spec_from_file_location(
        "streetlights15", PIPELINE_DIR / "15_streetlights.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def poles_in_cell(poles: list[tuple[float, float]], cell_feature: dict,
                  ) -> list[tuple[float, float]]:
    xs = [p[0] for ring in cell_feature["geometry"]["coordinates"] for p in ring]
    ys = [p[1] for ring in cell_feature["geometry"]["coordinates"] for p in ring]
    west, east, south, north = min(xs), max(xs), min(ys), max(ys)
    return [(lng, lat) for lng, lat in poles
            if west <= lng <= east and south <= lat <= north]


def pick_spread(poles: list[tuple[float, float]], center: tuple[float, float],
                n: int) -> list[tuple[float, float]]:
    """Deterministic: nearest-to-center first, greedy minimum separation."""
    lng0, lat0 = center
    m_per_deg_lng = M_PER_DEG_LAT * math.cos(math.radians(lat0))

    def dist_m(a: tuple[float, float], b: tuple[float, float]) -> float:
        return math.hypot((a[0] - b[0]) * m_per_deg_lng, (a[1] - b[1]) * M_PER_DEG_LAT)

    picked: list[tuple[float, float]] = []
    for pole in sorted(poles, key=lambda p: dist_m(p, (lng0, lat0))):
        if all(dist_m(pole, q) >= MIN_POLE_SEPARATION_M for q in picked):
            picked.append(pole)
        if len(picked) == n:
            break
    return picked


def detect_finetuned(images: list, model_path: str) -> dict[str, list[dict]]:
    """Stage 2: one-pass detection + classification with the fine-tuned YOLO."""
    from ultralytics import YOLO

    yolo = YOLO(model_path)
    out: dict[str, list[dict]] = {}
    for img in images:
        result = yolo.predict(source=str(img), conf=FINETUNED_CONF, verbose=False)[0]
        out[img.name] = [
            {"xyxy": [round(v, 1) for v in b.xyxy[0].tolist()],
             "label": result.names[int(b.cls[0])],
             "label3": result.names[int(b.cls[0])],
             "confidence": round(float(b.conf[0]), 4),
             "det_confidence": round(float(b.conf[0]), 4)}
            for b in result.boxes
        ]
    return out


def build_fixtures(images: list, threshold: float, model_path: str | None = None) -> Fixtures:
    """Detect + classify every image; recompute counts from boxes if any."""
    finetuned = detect_finetuned(images, model_path) if model_path else None
    detections = None if finetuned else detect(images)
    per_image, image_boxes, all_boxes = [], [], []
    for img in images:
        boxes = finetuned[img.name] if finetuned else \
            classify_boxes(img, detections[img.name])
        image_boxes.append({"file": img.name, "boxes": boxes})
        all_boxes.extend(boxes)
        if boxes:
            best = max(boxes, key=lambda b: b["det_confidence"])
            per_image.append({"file": img.name, "label": best["label3"],
                              "confidence": best["confidence"]})
        else:  # no detection: fall back to whole-image classification
            row = predict([img])[0]
            if row["confidence"] >= threshold:
                per_image.append(row)

    if all_boxes:
        counts = {label: sum(1 for b in all_boxes if b["label3"] == label)
                  for label in ("shielded", "partial", "unshielded")}
        pct = sum(1 for b in all_boxes if b["label"] == "unshielded") / len(all_boxes)
    else:
        counts = {label: sum(1 for r in per_image if r["label"] == label)
                  for label in ("shielded", "partial", "unshielded")}
        pct = counts["unshielded"] / len(per_image) if per_image else 0.0

    return Fixtures(
        n_images=len(per_image), counts=counts, pct_unshielded=round(pct, 4),
        per_image=per_image, boxes=image_boxes,
    )


def stage(city_id: str, force: bool, model_path: str | None = None) -> None:
    constants = load_constants()
    threshold = float(constants["classifier"]["confidence_threshold"])
    zones = json.loads((DATA_DIR / city_id / "top.json").read_text())
    cells = {f["properties"]["id"]: f for f in json.loads(
        (DATA_DIR / city_id / "cells.geojson").read_text())["features"]}

    mod = _streetlights_mod()
    poles = mod.load_city_poles(city_id)  # None when no census file
    if poles is None:
        print("no pole census — falling back to existing sv_*.jpg per zone")

    print(f"{'zone':<24}{'old counts':<22}{'new counts':<22}{'old%':>6}{'new%':>7}")
    for zone in zones:
        stage_zone = STAGE_DIR / city_id / zone["id"]
        out = stage_zone / "fixtures.json"
        if out.exists() and not force:
            print(f"{zone['name']:<24}staged (--force to redo)")
            continue
        zone_dir = DATA_DIR / city_id / "zones" / zone["id"]
        stage_zone.mkdir(parents=True, exist_ok=True)

        images = []
        if poles is not None and zone["id"] in cells:
            in_cell = poles_in_cell(poles, cells[zone["id"]])
            for i, (lng, lat) in enumerate(
                    pick_spread(in_cell, tuple(zone["center"]), POLES_PER_ZONE), 1):
                dest = fetch_aimed(lat, lng, stage_zone / f"sv_aim_{i}.jpg")
                if dest is not None:
                    images.append(dest)
        if not images:  # fallback: the zone's existing road-aimed samples
            images = sorted(zone_dir.glob("sv_*.jpg"))
        if not images:
            print(f"{zone['name']:<24}no imagery at all — skipped")
            continue

        fixtures = build_fixtures(images, threshold, model_path)
        write_json(out, fixtures.model_dump(mode="json", exclude_none=True))

        old = {}
        old_path = zone_dir / "fixtures.json"
        if old_path.exists():
            old = json.loads(old_path.read_text())
        oc, nc = old.get("counts", {}), fixtures.counts.model_dump()
        fmt = lambda c: f"s{c.get('shielded', '-')} p{c.get('partial', '-')} u{c.get('unshielded', '-')}"
        print(f"{zone['name']:<24}{fmt(oc):<22}{fmt(nc):<22}"
              f"{old.get('pct_unshielded', 0):>6.0%}{fixtures.pct_unshielded:>7.0%}")
    print(f"\nstaged under {STAGE_DIR.relative_to(PIPELINE_DIR)}/{city_id}/ — "
          "review, then rerun with --apply to write into web/public/data")


def apply(city_id: str) -> None:
    staged = sorted((STAGE_DIR / city_id).iterdir()) if (STAGE_DIR / city_id).exists() else []
    if not staged:
        sys.exit("nothing staged — run without --apply first")
    for stage_zone in staged:
        zone_dir = DATA_DIR / city_id / "zones" / stage_zone.name
        zone_dir.mkdir(parents=True, exist_ok=True)
        for f in sorted(stage_zone.iterdir()):
            shutil.copyfile(f, zone_dir / f.name)
        print(f"applied {stage_zone.name}: "
              f"{len(list(stage_zone.glob('sv_aim_*.jpg')))} aimed images + fixtures.json")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--model", default=None,
                        help="fine-tuned YOLO weights (Stage 2) instead of zero-shot + classifier")
    args = parser.parse_args()
    if args.apply:
        apply(args.city)
    else:
        stage(args.city, args.force, args.model)


if __name__ == "__main__":
    main()
