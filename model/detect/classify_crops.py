"""Classify detector boxes with the existing shielding classifier.

  from classify_crops import classify_boxes
  classify_boxes(image_path, boxes) -> boxes + {label3, label, confidence}

Each box is cropped with 15% padding and pushed through the TorchScript
MobileNetV3 from model/ (same transform as model/predict.py). `label3` is the
raw 3-class prediction; `label` collapses partial -> unshielded (a partially
shielded fixture still spills light up, so for counting waste it is
unshielded).
"""
from __future__ import annotations

import sys
from pathlib import Path

import torch
from PIL import Image

MODEL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(MODEL_DIR))
from predict import TFM, _load  # noqa: E402  (model/predict.py)

PAD_FRACTION = 0.15
# Tall detections are full poles ("lamp post" prompt); the luminaire — the
# only part the classifier was trained on — sits in the top of the box.
HEAD_ASPECT = 2.0     # box height/width above this → crop the head region
HEAD_FRACTION = 0.4   # top fraction of a tall box kept for classification
HEAD_PAD_FRACTION = 0.3  # wider padding so a cobra arm stays in frame


def collapse(label3: str) -> str:
    return "unshielded" if label3 == "partial" else label3


def crop_padded(img: Image.Image, xyxy: list[float]) -> Image.Image:
    x1, y1, x2, y2 = xyxy
    w, h = x2 - x1, y2 - y1
    pad = PAD_FRACTION
    if w > 0 and h / w > HEAD_ASPECT:
        y2 = y1 + h * HEAD_FRACTION
        pad = HEAD_PAD_FRACTION
    pad_x = (x2 - x1) * pad
    pad_y = (y2 - y1) * pad
    return img.crop((
        max(0, int(x1 - pad_x)), max(0, int(y1 - pad_y)),
        min(img.width, int(x2 + pad_x)), min(img.height, int(y2 + pad_y)),
    ))


def classify_boxes(image_path: str | Path, boxes: list[dict]) -> list[dict]:
    """Return the boxes with {label3, label, confidence} attached (detector
    confidence is preserved as `det_confidence`)."""
    if not boxes:
        return []
    model, labels = _load()
    img = Image.open(image_path).convert("RGB")
    out = []
    for box in boxes:
        crop = crop_padded(img, box["xyxy"])
        with torch.no_grad():
            probs = torch.softmax(model(TFM(crop).unsqueeze(0))[0], dim=0)
        conf, idx = probs.max(0)
        label3 = labels[int(idx)]
        out.append({
            **{k: v for k, v in box.items() if k != "confidence"},
            "det_confidence": box["confidence"],
            "label3": label3,
            "label": collapse(label3),
            "confidence": round(float(conf), 4),
        })
    return out
