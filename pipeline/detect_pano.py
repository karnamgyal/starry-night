"""Run the fine-tuned fixture detector over an equirect street panorama.

  from detect_pano import detect_equirect
  detect_equirect(pano_path) -> {"w", "h", "boxes": [{xyxy, label, label3,
                                 confidence}]}

The pano is much wider than it is tall, and YOLO letterboxes its input to
640 px — a whole 4096-wide pano squashed that far makes every luminaire a few
pixels. So the pano is sliced into square tiles of the image height with 50%
overlap (plus one wrap-around tile so a fixture on the 0°/360° seam is not
cut in half), each tile is detected at native scale, and the results are
merged with class-agnostic NMS in full-pano coordinates.

Results cache next to the pano as pano_boxes.json — detection is ~5-10 s on
CPU and the pano never changes once rendered.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

from common import REPO_DIR

WEIGHTS = REPO_DIR / "model" / "detect" / "shield_yolo11n.pt"
# Lower than 45_detect.py's 0.25: equirect warping and small fixture scale
# deflate confidence, and this drives a visual highlight (each box shows its
# own confidence) rather than the counted statistics.
CONF_MIN = 0.12
NMS_IOU = 0.5

# Inference size for each tile. This matters more than anything else here:
# ultralytics defaults to 640, and a tile is the panorama's full height, so at
# 5120x1564 every tile was being downscaled 2.4x before the model saw it. A
# luminaire ~30 px wide arrived as ~12 px and went undetected -- one box found
# across the whole of Yorkville. Running near the tile's native size keeps the
# fixtures at roughly the scale the model was fine-tuned on.
IMGSZ = 1536

# A street light is SMALL in the sky. On a 5120x1564 equirect the real ones
# measured 0.6-1.5 degrees wide and 2-12 degrees tall; the false positives were
# 4-17 degrees wide and 17-44 degrees tall -- window bays and whole facades that
# happen to be lit. Nothing 44 degrees across is a luminaire, so bounding the
# angular size discards them without touching a single genuine detection.
#
# Equirectangular panoramas from 31_panorama.py have square angular pixels
# (360/5120 == 110/1564 == 0.0703 deg), so one scale serves both axes.
MAX_BOX_WIDTH_DEG = 3.0
MAX_BOX_HEIGHT_DEG = 15.0
CACHE_NAME = "pano_boxes.json"


@lru_cache(maxsize=1)
def _model():
    from ultralytics import YOLO

    return YOLO(str(WEIGHTS))


def _iou(a: list[float], b: list[float]) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    if inter == 0:
        return 0.0
    return inter / ((a[2] - a[0]) * (a[3] - a[1])
                    + (b[2] - b[0]) * (b[3] - b[1]) - inter)


def _nms(boxes: list[dict]) -> list[dict]:
    kept: list[dict] = []
    for box in sorted(boxes, key=lambda b: -b["confidence"]):
        if all(_iou(box["xyxy"], k["xyxy"]) < NMS_IOU for k in kept):
            kept.append(box)
    return kept


def _tiles(w: int, h: int) -> list[int]:
    """Left x of each h-wide tile, 50% overlap, covering the full width."""
    xs = list(range(0, max(1, w - h), h // 2))
    if xs[-1] != w - h and w > h:
        xs.append(w - h)
    return xs


def detect_equirect(pano_path: Path, force: bool = False,
                    imgsz: int = IMGSZ) -> dict:
    cache = pano_path.parent / CACHE_NAME
    if cache.exists() and not force:
        return json.loads(cache.read_text())

    img = np.asarray(Image.open(pano_path).convert("RGB"))
    h, w = img.shape[:2]
    model = _model()

    boxes: list[dict] = []

    def run(tile: np.ndarray, x_offset: int) -> None:
        result = model.predict(source=Image.fromarray(tile), conf=CONF_MIN,
                               imgsz=imgsz, verbose=False)[0]
        for b in result.boxes:
            x1, y1, x2, y2 = b.xyxy[0].tolist()
            label = result.names[int(b.cls[0])]
            boxes.append({
                "xyxy": [round((x1 + x_offset) % w, 1), round(y1, 1),
                         round((x2 + x_offset) % w if x2 + x_offset > w
                               else x2 + x_offset, 1), round(y2, 1)],
                "label": label, "label3": label,
                "confidence": round(float(b.conf[0]), 4),
            })

    for x in _tiles(w, h):
        run(img[:, x:x + h], x)
    # Wrap-around tile across the 0°/360° seam.
    if w > h:
        run(np.concatenate([img[:, w - h // 2:], img[:, :h // 2]], axis=1),
            w - h // 2)

    # Boxes that wrapped past the seam have x2 < x1; split handling is not
    # worth it for a highlight overlay — clamp them to the seam edge.
    for b in boxes:
        if b["xyxy"][2] < b["xyxy"][0]:
            b["xyxy"][2] = w

    deg_per_px = 360.0 / w
    plausible = [
        box for box in _nms(boxes)
        if (box["xyxy"][2] - box["xyxy"][0]) * deg_per_px <= MAX_BOX_WIDTH_DEG
        and (box["xyxy"][3] - box["xyxy"][1]) * deg_per_px <= MAX_BOX_HEIGHT_DEG
    ]
    payload = {"w": w, "h": h, "boxes": plausible}
    cache.write_text(json.dumps(payload))
    return payload


if __name__ == "__main__":
    import sys

    print(json.dumps(detect_equirect(Path(sys.argv[1]), force="--force" in sys.argv)))
