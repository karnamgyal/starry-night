"""Top-10 zones -> 5 Street View Static images each (SPEC section 7).

  python 30_sample_streetview.py <city> [--force]

Sample points: cell center + 4 offsets of 150 m (N/E/S/W), radius=200,
source=outdoor. The free metadata endpoint is checked first so we never pay
for a point with no imagery. Images cache into
web/public/data/<city>/zones/<id>/sv_N.jpg; existing files are kept.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys

import requests
from dotenv import load_dotenv

from common import DATA_DIR, M_PER_DEG_LAT, PIPELINE_DIR

META_URL = "https://maps.googleapis.com/maps/api/streetview/metadata"
IMAGE_URL = "https://maps.googleapis.com/maps/api/streetview"
OFFSET_M = 150
RADIUS_M = 200
IMG_SIZE = "640x640"


def sample_points(center: tuple[float, float]) -> list[tuple[float, float]]:
    lng, lat = center
    d_lat = OFFSET_M / M_PER_DEG_LAT
    d_lng = OFFSET_M / (M_PER_DEG_LAT * math.cos(math.radians(lat)))
    return [(lng, lat), (lng, lat + d_lat), (lng + d_lng, lat),
            (lng, lat - d_lat), (lng - d_lng, lat)]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key:
        sys.exit("GOOGLE_MAPS_API_KEY missing from pipeline/.env — enable the "
                 "Street View Static API on a Google Cloud project and add the key.")

    top_path = DATA_DIR / args.city / "top.json"
    if not top_path.exists():
        sys.exit(f"{top_path} missing — run 10_grid.py {args.city} first")
    zones = json.loads(top_path.read_text())

    fetched = cached = missing = 0
    for zone in zones:
        zone_dir = DATA_DIR / args.city / "zones" / zone["id"]
        zone_dir.mkdir(parents=True, exist_ok=True)
        for i, (lng, lat) in enumerate(sample_points(tuple(zone["center"])), start=1):
            dest = zone_dir / f"sv_{i}.jpg"
            if dest.exists() and not args.force:
                cached += 1
                continue
            params = {"location": f"{lat},{lng}", "radius": RADIUS_M,
                      "source": "outdoor", "key": key}
            meta = requests.get(META_URL, params=params, timeout=30).json()
            if meta.get("status") != "OK":
                print(f"  {zone['id']} sv_{i}: no imagery ({meta.get('status')})")
                missing += 1
                continue
            resp = requests.get(IMAGE_URL, params={**params, "size": IMG_SIZE}, timeout=60)
            resp.raise_for_status()
            dest.write_bytes(resp.content)
            fetched += 1
        print(f"{zone['rank']:>2} {zone['name']}: "
              f"{len(list(zone_dir.glob('sv_*.jpg')))} images")
    print(f"done: {fetched} fetched, {cached} cached, {missing} points without imagery")


if __name__ == "__main__":
    main()
