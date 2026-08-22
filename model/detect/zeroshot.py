"""Zero-shot streetlight detection with YOLO-World (Stage 1).

  python zeroshot.py <image_or_folder> [...]     prints JSON lines per image
  from zeroshot import detect                    detect(paths) -> {file: [box]}

Open-vocabulary detector prompted with streetlight phrases; no training. Boxes
below CONF_MIN are dropped and overlapping detections from different prompt
classes are merged with class-agnostic NMS (the prompts all mean "a light
fixture", so cross-class duplicates are the common failure).
"""
from __future__ import annotations

import json
import sys
from functools import lru_cache
from pathlib import Path

PROMPT_CLASSES = ["street light", "streetlight", "lamp post", "floodlight"]
WEIGHTS = "yolov8s-worldv2.pt"  # auto-downloaded by ultralytics on first use
CONF_MIN = 0.25
NMS_IOU = 0.5


@lru_cache(maxsize=1)
def _load():
    from ultralytics import YOLOWorld

    model = YOLOWorld(WEIGHTS)
    model.set_classes(PROMPT_CLASSES)
    return model


def _iou(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter == 0:
        return 0.0
    area_a = (a[2] - a[0]) * (a[3] - a[1])
    area_b = (b[2] - b[0]) * (b[3] - b[1])
    return inter / (area_a + area_b - inter)


def _agnostic_nms(boxes: list[dict]) -> list[dict]:
    """Keep the highest-confidence box among cross-prompt duplicates."""
    kept: list[dict] = []
    for box in sorted(boxes, key=lambda b: -b["confidence"]):
        if all(_iou(box["xyxy"], k["xyxy"]) < NMS_IOU for k in kept):
            kept.append(box)
    return kept


def detect(paths: list[str | Path]) -> dict[str, list[dict]]:
    """Per image: [{xyxy: [x1,y1,x2,y2] px, confidence}] after NMS."""
    model = _load()
    out: dict[str, list[dict]] = {}
    for path in paths:
        result = model.predict(source=str(path), conf=CONF_MIN, verbose=False)[0]
        boxes = [
            {"xyxy": [round(v, 1) for v in b.xyxy[0].tolist()],
             "confidence": round(float(b.conf[0]), 4)}
            for b in result.boxes
        ]
        out[Path(path).name] = _agnostic_nms(boxes)
    return out


def _expand(args: list[str]) -> list[Path]:
    paths: list[Path] = []
    for arg in args:
        p = Path(arg)
        if p.is_dir():
            paths.extend(sorted(q for q in p.iterdir()
                                if q.suffix.lower() in (".jpg", ".jpeg", ".png")))
        else:
            paths.append(p)
    return paths


if __name__ == "__main__":
    for name, boxes in detect(_expand(sys.argv[1:])).items():
        print(json.dumps({"file": name, "boxes": boxes}))
