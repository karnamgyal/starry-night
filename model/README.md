# model/

Two stages of fixture analysis. Stage 1 is a whole-image shielding classifier;
Stage 2 detects **individual fixtures** and classifies each one.

## Stage 1 — shielding classifier (`predict.py`, `shield_classifier.pt`)

MobileNetV3-Large (ImageNet pretrained) fine-tuned on ~550 Wikimedia Commons
images in 3 classes (shielded / partial / unshielded). Held-out numbers in
`metrics.json`: val accuracy ≈ 0.76, unshielded recall ≈ 0.83.

```
fetch_dataset.py       build model/data/<class>/ from Commons search (no key)
train.py               fine-tune + TorchScript export, writes metrics.json
predict.py             CPU inference: predict(paths) -> [{file, label, confidence}]
```

## Stage 2 — per-fixture detector (`detect/`)

```
zeroshot.py            YOLO-World (yolov8s-worldv2) prompted with streetlight
                       phrases; class-agnostic NMS. No training.
classify_crops.py      classify each detected box with Stage 1 (tall full-pole
                       boxes -> top head region); partial collapses to unshielded
aim.py                 pole-aimed Street View Static fetches (bearing from the
                       metadata panorama to the pole), cached by (lat,lng,heading)
build_dataset.py       assemble the YOLO fine-tune dataset + provenance.csv
train_yolo.py          fine-tune yolo11n (GPU), evaluate, write detect/metrics.json
shield_yolo11n.pt      fine-tuned weights (2 classes: shielded / unshielded)
provenance.csv         every training image: source, label, and how the label
                       was derived — no label is ever invented
```

### Label-derivation rules (auto-labeling, no hand labels)

| Source | Images kept | Label comes from |
|---|---|---|
| Commons web-search (`model/data/<class>/`) | 212 | Folder name = the Commons search phrase (partial → unshielded); box from YOLO-World; images with 0 or >3 boxes dropped |
| Team16 Street-Light-Dataset (GitHub) | 300 | Dataset of functioning cobra-head/LED fixtures → shielded; box from YOLO-World; cap 300, 1024 px, EXIF-rotated |
| Edmonton `rxke-mcvd` LED Streetlight Conversion inventory | 263 | Inventory `type` field: LED → shielded; HPS/MH/INC/MV → unshielded. One pole-aimed Street View image per sampled pole; kept when 1–2 boxes |

Split 85/15 by deterministic name hash (no RNG). Total 641 train / 134 val.

### Metrics (`detect/metrics.json`, RTX 4090, 40 epochs, imgsz 640)

| Eval | mAP50 | mAP50-95 | shielded P/R | unshielded P/R |
|---|---|---|---|---|
| Held-out val (all sources) | 0.642 | 0.486 | 0.77 / 0.65 | 0.61 / 0.54 |
| Edmonton subset (inventory-labeled only) | 0.607 | 0.502 | 0.92 / 0.51 | 0.37 / 0.50 |

Stage 1 on the same held-out ground-truth boxes: **0.42 accuracy** (169 boxes)
— the fine-tune wins decisively at the crop level, so `pipeline/45_detect.py
--model model/detect/shield_yolo11n.pt` is the production path.

### Toronto evaluation set (unlabeled)

289 pole-aimed images from the top zones (`model/data/toronto_eval/`,
gitignored) with detector boxes and **no labels** — used only for Stage 1 vs
Stage 2 agreement and a 40-image human hand-check
(`model/data/toronto_eval/handcheck.html` + `handcheck.csv`).
Hand-check result: _pending — fill handcheck.csv and it gets reported here._

## Honesty notes (for the README/video)

- Every label is **weak or inventory-derived**, never hand-drawn: Commons
  search phrases, a curated GitHub dataset, or Edmonton's official LED
  conversion inventory. `detect/provenance.csv` records the derivation of all
  775 training images.
- Metrics measure agreement with those weak labels on a held-out split — not
  with human ground truth. The Edmonton subset is closest to ground truth
  (fixture type from the city's own inventory).
- Domain gap: the pipeline runs on daytime Street View; shielding at night is
  what actually matters. Per-image thumbnails with boxes are shown in the UI
  so judges can eyeball every call.
