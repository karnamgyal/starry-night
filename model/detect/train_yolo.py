"""Fine-tune YOLO11n on the auto-labeled shielding dataset (Stage 2).

  python train_yolo.py [--device 0|cpu|mps] [--epochs 40]

Trains on model/data/yolo (built by build_dataset.py), evaluates on the
held-out val split overall AND on the Edmonton inventory-labeled subset alone
(the only subset whose labels come from a ground-truth inventory rather than
a weak source), and scores Stage 1 (zero-shot boxes + MobileNetV3 classifier)
on the same held-out boxes for an apples-to-apples comparison. Writes
model/detect/metrics.json.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

DETECT_DIR = Path(__file__).resolve().parent
DATA_DIR = DETECT_DIR.parent / "data"
YOLO_DIR = DATA_DIR / "yolo"
METRICS = DETECT_DIR / "metrics.json"

MODEL = "yolo11n.pt"
IMGSZ = 640
EPOCHS = 40
CLASS_NAMES = {0: "shielded", 1: "unshielded"}


def val_subset_yaml(prefix: str) -> Path | None:
    """data.yaml whose val split is only images from one source prefix."""
    subset = DATA_DIR / f"yolo_val_{prefix}"
    img_dir, lbl_dir = subset / "images" / "val", subset / "labels" / "val"
    if subset.exists():
        shutil.rmtree(subset)
    img_dir.mkdir(parents=True)
    lbl_dir.mkdir(parents=True)
    n = 0
    for img in (YOLO_DIR / "images" / "val").glob(f"{prefix}_*.jpg"):
        shutil.copyfile(img, img_dir / img.name)
        shutil.copyfile(YOLO_DIR / "labels" / "val" / f"{img.stem}.txt",
                        lbl_dir / f"{img.stem}.txt")
        n += 1
    if n == 0:
        return None
    yaml_path = subset / "data.yaml"
    yaml_path.write_text(
        f"path: {subset}\ntrain: images/val\nval: images/val\n"
        f"names:\n  0: shielded\n  1: unshielded\n")
    return yaml_path


def metrics_dict(res) -> dict:
    per_class = {}
    for i, name in CLASS_NAMES.items():
        if i in res.box.ap_class_index:
            j = list(res.box.ap_class_index).index(i)
            per_class[name] = {"precision": round(float(res.box.p[j]), 4),
                               "recall": round(float(res.box.r[j]), 4)}
    return {"mAP50": round(float(res.box.map50), 4),
            "mAP50_95": round(float(res.box.map), 4),
            "per_class": per_class}


def stage1_accuracy_on_val() -> dict:
    """Stage 1 (classifier on GT box crops) vs the val labels."""
    sys.path.insert(0, str(DETECT_DIR))
    from classify_crops import classify_boxes
    from PIL import Image

    total = correct = 0
    for lbl in (YOLO_DIR / "labels" / "val").glob("*.txt"):
        img_path = YOLO_DIR / "images" / "val" / f"{lbl.stem}.jpg"
        with Image.open(img_path) as im:
            w, h = im.size
        for line in lbl.read_text().splitlines():
            cls_id, cx, cy, bw, bh = (float(v) for v in line.split())
            xyxy = [(cx - bw / 2) * w, (cy - bh / 2) * h,
                    (cx + bw / 2) * w, (cy + bh / 2) * h]
            pred = classify_boxes(img_path, [{"xyxy": xyxy, "confidence": 1.0}])[0]
            total += 1
            correct += pred["label"] == CLASS_NAMES[int(cls_id)]
    return {"n_boxes": total,
            "accuracy": round(correct / total, 4) if total else None}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", default="0")
    parser.add_argument("--epochs", type=int, default=EPOCHS)
    args = parser.parse_args()

    from ultralytics import YOLO

    model = YOLO(MODEL)
    model.train(data=str(YOLO_DIR / "data.yaml"), imgsz=IMGSZ,
                epochs=args.epochs, device=args.device,
                project=str(DATA_DIR / "runs"), name="shield_yolo11n", exist_ok=True)

    overall = model.val(data=str(YOLO_DIR / "data.yaml"), device=args.device)
    out = {"model": "yolo11n fine-tuned", "imgsz": IMGSZ, "epochs": args.epochs,
           "held_out": metrics_dict(overall)}

    edmonton_yaml = val_subset_yaml("edmonton")
    if edmonton_yaml:
        out["edmonton_subset"] = metrics_dict(
            model.val(data=str(edmonton_yaml), device=args.device))

    out["stage1_on_same_boxes"] = stage1_accuracy_on_val()
    out["best_weights"] = str(DATA_DIR / "runs" / "shield_yolo11n" / "weights" / "best.pt")
    METRICS.write_text(json.dumps(out, indent=1))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
