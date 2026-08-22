"""Fine-tune MobileNetV3-Large on model/data/<class>/ (SPEC section 11).

  python train.py [--epochs-head 6] [--epochs-full 4]

Two stages: train a fresh 3-class head on frozen features, then unfreeze the
last feature block at a lower LR. Writes:
  shield_classifier.pt   TorchScript (CPU inference)
  labels.json            class index -> name
  metrics.json           honest held-out metrics (20% split, seeded)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, Subset
from torchvision import datasets, models, transforms

MODEL_DIR = Path(__file__).resolve().parent
DATA_DIR = MODEL_DIR / "data"
SEED = 20260821
IMG_SIZE = 224
BATCH = 32
VAL_FRACTION = 0.2

TRAIN_TFM = transforms.Compose([
    transforms.RandomResizedCrop(IMG_SIZE, scale=(0.6, 1.0)),
    transforms.RandomHorizontalFlip(),
    transforms.ColorJitter(brightness=0.3, contrast=0.3, saturation=0.2),
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])
VAL_TFM = transforms.Compose([
    transforms.Resize(256),
    transforms.CenterCrop(IMG_SIZE),
    transforms.ToTensor(),
    transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
])


def run_epoch(model, loader, device, optimizer=None) -> tuple[float, np.ndarray, np.ndarray]:
    training = optimizer is not None
    model.train(training)
    loss_fn = nn.CrossEntropyLoss()
    losses, preds, labels = [], [], []
    with torch.set_grad_enabled(training):
        for x, y in loader:
            x, y = x.to(device), y.to(device)
            out = model(x)
            loss = loss_fn(out, y)
            if training:
                optimizer.zero_grad()
                loss.backward()
                optimizer.step()
            losses.append(loss.item())
            preds.extend(out.argmax(1).cpu().tolist())
            labels.extend(y.cpu().tolist())
    return float(np.mean(losses)), np.array(preds), np.array(labels)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--epochs-head", type=int, default=6)
    parser.add_argument("--epochs-full", type=int, default=4)
    args = parser.parse_args()

    torch.manual_seed(SEED)
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")

    full_train = datasets.ImageFolder(DATA_DIR, TRAIN_TFM)
    full_val = datasets.ImageFolder(DATA_DIR, VAL_TFM)
    classes = full_train.classes
    n = len(full_train)
    rng = np.random.default_rng(SEED)
    order = rng.permutation(n)
    n_val = int(n * VAL_FRACTION)
    val_idx, train_idx = order[:n_val].tolist(), order[n_val:].tolist()
    train_loader = DataLoader(Subset(full_train, train_idx), BATCH, shuffle=True)
    val_loader = DataLoader(Subset(full_val, val_idx), BATCH)
    print(f"{n} images, {len(train_idx)} train / {n_val} val, classes {classes}, device {device}")

    model = models.mobilenet_v3_large(weights=models.MobileNet_V3_Large_Weights.IMAGENET1K_V2)
    model.classifier[3] = nn.Linear(model.classifier[3].in_features, len(classes))
    model.to(device)

    for p in model.features.parameters():
        p.requires_grad = False
    opt = torch.optim.AdamW(model.classifier.parameters(), lr=1e-3)
    for epoch in range(args.epochs_head):
        loss, _, _ = run_epoch(model, train_loader, device, opt)
        _, vp, vl = run_epoch(model, val_loader, device)
        print(f"head {epoch + 1}/{args.epochs_head}: loss {loss:.3f} val_acc {(vp == vl).mean():.3f}")

    for p in model.features[-4:].parameters():
        p.requires_grad = True
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=1e-4)
    for epoch in range(args.epochs_full):
        loss, _, _ = run_epoch(model, train_loader, device, opt)
        _, vp, vl = run_epoch(model, val_loader, device)
        print(f"full {epoch + 1}/{args.epochs_full}: loss {loss:.3f} val_acc {(vp == vl).mean():.3f}")

    _, vp, vl = run_epoch(model, val_loader, device)
    acc = float((vp == vl).mean())
    confusion = [[int(((vl == t) & (vp == p)).sum()) for p in range(len(classes))]
                 for t in range(len(classes))]
    recall = {classes[t]: round(float((vp[vl == t] == t).mean()), 4) if (vl == t).any() else None
              for t in range(len(classes))}

    model.to("cpu").eval()
    scripted = torch.jit.trace(model, torch.zeros(1, 3, IMG_SIZE, IMG_SIZE))
    scripted.save(MODEL_DIR / "shield_classifier.pt")
    (MODEL_DIR / "labels.json").write_text(json.dumps(classes) + "\n")
    (MODEL_DIR / "metrics.json").write_text(json.dumps({
        "architecture": "MobileNetV3-Large, ImageNet pretrained, fine-tuned",
        "n_images": n, "n_train": len(train_idx), "n_val": n_val,
        "val_accuracy": round(acc, 4), "per_class_recall": recall,
        "confusion_matrix_rows_true": confusion, "classes": classes,
        "label_source": "weakly labeled by Wikimedia Commons search phrase (see fetch_dataset.py)",
    }, indent=2) + "\n")
    print(f"val_accuracy {acc:.3f}, per-class recall {recall}")
    print("wrote shield_classifier.pt, labels.json, metrics.json")


if __name__ == "__main__":
    main()
