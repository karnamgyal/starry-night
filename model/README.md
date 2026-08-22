# model/

Fixture shielding classifier: MobileNetV3-Large (ImageNet pretrained)
fine-tuned on ~550 Wikimedia Commons images in 3 classes
(shielded / partial / unshielded). See `metrics.json` for the honest held-out
numbers (val accuracy ≈ 0.76, unshielded recall ≈ 0.83 at last training).

```
fetch_dataset.py       build model/data/<class>/ from Commons search (no key)
train.py               fine-tune + TorchScript export, writes metrics.json
predict.py             CPU inference: predict(paths) -> [{file, label, confidence}]
shield_classifier.pt   TorchScript weights (regenerate with train.py)
labels.json            class index -> name
metrics.json           held-out metrics, cite in Devpost
```

Honesty notes (for the README/video):
- Labels are **weak**: each image's class comes from its Commons search phrase
  (e.g. globe/acorn lamps are unshielded by construction). Metrics measure
  agreement with those labels on a held-out split.
- Domain gap: training images are mostly fixture close-ups; the pipeline runs
  on wide Street View scenes. Per-image thumbnails with labels are shown in
  the UI so judges can eyeball the calls.

`pipeline/40_classify.py` imports `predict.py`; predictions below the
confidence threshold in `pipeline/constants.yaml` are dropped.
