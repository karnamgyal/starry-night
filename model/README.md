# model/

Fixture shielding classifier: MobileNetV3-Large fine-tuned on 620 web images,
3 classes (shielded / partial / unshielded). Val accuracy 75.8%, unshielded
recall 0.90. TorchScript, CPU inference ~30 ms. See SPEC §11.

Expected contents (owned by the model track — copy in from the training run):

```
train.py               # fine-tuning script
predict.py             # inference: image path(s) -> {label, confidence}
shield_classifier.pt   # TorchScript weights
labels.json            # class index -> name
metrics.json           # val accuracy, per-class recall (cite in Devpost)
```

`pipeline/40_classify.py` imports `predict.py` from here. If time allows: add
~50 Toronto Street View crops and retrain (10 min on GPU).
