"""Inference for the fixture-shielding classifier (CPU, TorchScript).

  python predict.py img1.jpg img2.jpg      prints JSON lines
  from predict import predict              predict(paths) -> [{file, label, confidence}]
"""
from __future__ import annotations

import json
import sys
from functools import lru_cache
from pathlib import Path

import torch
from PIL import Image
from torchvision import transforms

MODEL_DIR = Path(__file__).resolve().parent
IMG_SIZE = 224

TFM = transforms.Compose([
    transforms.Resize(256),
    transforms.CenterCrop(IMG_SIZE),
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])


@lru_cache(maxsize=1)
def _load() -> tuple[torch.jit.ScriptModule, list[str]]:
    weights = MODEL_DIR / "shield_classifier.pt"
    if not weights.exists():
        sys.exit("model/shield_classifier.pt missing — run model/fetch_dataset.py "
                 "then model/train.py first")
    model = torch.jit.load(weights, map_location="cpu")
    model.eval()
    labels = json.loads((MODEL_DIR / "labels.json").read_text())
    return model, labels


def predict(paths: list[str | Path]) -> list[dict]:
    model, labels = _load()
    results = []
    for path in paths:
        img = Image.open(path).convert("RGB")
        with torch.no_grad():
            probs = torch.softmax(model(TFM(img).unsqueeze(0))[0], dim=0)
        conf, idx = probs.max(0)
        results.append({
            "file": Path(path).name,
            "label": labels[int(idx)],
            "confidence": round(float(conf), 4),
        })
    return results


if __name__ == "__main__":
    for row in predict(sys.argv[1:]):
        print(json.dumps(row))
