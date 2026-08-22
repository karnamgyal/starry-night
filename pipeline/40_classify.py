"""Street View images -> fixtures.json per zone (SPEC section 7).

  python 40_classify.py <city> [--force]

Runs model/predict.py on each zone's sv_*.jpg, drops predictions below the
confidence threshold in constants.yaml, and writes counts + pct_unshielded.
"""
from __future__ import annotations

import argparse
import sys

from common import DATA_DIR, REPO_DIR, load_constants, write_json
from schemas import Fixtures

sys.path.insert(0, str(REPO_DIR / "model"))
from predict import predict  # noqa: E402  (model/predict.py)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    constants = load_constants()
    threshold = float(constants["classifier"]["confidence_threshold"])
    zones_dir = DATA_DIR / args.city / "zones"
    if not zones_dir.exists():
        sys.exit(f"{zones_dir} missing — run 30_sample_streetview.py {args.city} first")

    for zone_dir in sorted(zones_dir.iterdir()):
        images = sorted(zone_dir.glob("sv_*.jpg"))
        out = zone_dir / "fixtures.json"
        if not images:
            print(f"{zone_dir.name}: no images, skipping")
            continue
        if out.exists() and not args.force:
            print(f"{zone_dir.name}: fixtures.json exists (--force to redo)")
            continue
        rows = predict(images)
        kept = [r for r in rows if r["confidence"] >= threshold]
        dropped = len(rows) - len(kept)
        counts = {label: sum(1 for r in kept if r["label"] == label)
                  for label in ("shielded", "partial", "unshielded")}
        fixtures = Fixtures(
            n_images=len(kept),
            counts=counts,
            pct_unshielded=round(counts["unshielded"] / len(kept), 4) if kept else 0.0,
            per_image=kept,
        )
        write_json(out, fixtures.model_dump(mode="json"))
        note = f" ({dropped} below {threshold} dropped)" if dropped else ""
        print(f"  {counts} -> {fixtures.pct_unshielded:.0%} unshielded{note}")


if __name__ == "__main__":
    main()
