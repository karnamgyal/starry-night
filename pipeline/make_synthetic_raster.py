"""Generate FAKE test rasters for the Toronto bbox so 10_grid.py and
20_trend.py can be exercised before the real downloads land:

  raw/synthetic/atlas.tif           sky-brightness ratio (Falchi-style values)
  raw/synthetic/viirs_2012..2024.tif  radiance (VIIRS-style nW/cm^2/sr)

A bright downtown core that grows over time, plus two secondary centres.
This is the ONLY pipeline script allowed to invent values (np.random, seeded).
Everything it writes stays under gitignored raw/ and is clearly synthetic.
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import rasterio
from rasterio.transform import from_origin

from common import PIPELINE_DIR, load_constants

OUT_DIR = PIPELINE_DIR / "raw" / "synthetic"
PIXEL_DEG = 0.001  # ~100 m pixels, finer than the 500 m cell grid
YEARS = range(2012, 2025)
RNG = np.random.default_rng(20260821)

# (lng, lat, peak ratio, sigma_deg, growth per year) — downtown + two centres
CENTRES = [
    (-79.3832, 43.6532, 45.0, 0.045, 0.050),  # downtown core, fastest growth
    (-79.4141, 43.7679, 22.0, 0.030, 0.030),  # North York Centre
    (-79.2577, 43.7764, 18.0, 0.030, 0.025),  # Scarborough Centre
]
BASE_RATIO = 1.5  # suburban floor
NOISE = 0.05  # 5% multiplicative texture
VIIRS_PER_RATIO = 1.4  # fake radiance scale so downtown lands ~60 nW


def field(bbox, growth_years: float = 0.0) -> np.ndarray:
    west, south, east, north = bbox
    lngs = np.arange(west, east, PIXEL_DEG) + PIXEL_DEG / 2
    lats = np.arange(north, south, -PIXEL_DEG) - PIXEL_DEG / 2
    gx, gy = np.meshgrid(lngs, lats)
    total = np.full(gx.shape, BASE_RATIO)
    for lng, lat, peak, sigma, growth in CENTRES:
        grown_peak = peak * (1 + growth) ** growth_years
        grown_sigma = sigma * (1 + 0.2 * growth) ** growth_years  # sprawl
        d2 = ((gx - lng) * np.cos(np.radians(lat))) ** 2 + (gy - lat) ** 2
        total += grown_peak * np.exp(-d2 / (2 * grown_sigma**2))
    texture = 1 + NOISE * RNG.standard_normal(total.shape)
    return (total * np.clip(texture, 0.5, 1.5)).astype(np.float32)


def write_tif(path: Path, data: np.ndarray, bbox) -> None:
    west, _, _, north = bbox
    transform = from_origin(west, north, PIXEL_DEG, PIXEL_DEG)
    with rasterio.open(
        path, "w", driver="GTiff", height=data.shape[0], width=data.shape[1],
        count=1, dtype="float32", crs="EPSG:4326", transform=transform,
    ) as dst:
        dst.write(data, 1)
    print(f"wrote {path.relative_to(PIPELINE_DIR)}  {data.shape[1]}x{data.shape[0]}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="overwrite existing")
    args = parser.parse_args()

    bbox = tuple(load_constants()["city"]["toronto"]["bbox"])
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    atlas = OUT_DIR / "atlas.tif"
    if atlas.exists() and not args.force:
        print(f"skip {atlas.name} (exists; --force to overwrite)")
    else:
        # Atlas epoch ~2015: two years of growth before the 2012 base... the
        # atlas is a snapshot; use year-2015 intensity relative to 2024.
        write_tif(atlas, field(bbox, growth_years=2015 - 2024), bbox)

    for year in YEARS:
        out = OUT_DIR / f"viirs_{year}.tif"
        if out.exists() and not args.force:
            print(f"skip {out.name} (exists; --force to overwrite)")
            continue
        ratio = field(bbox, growth_years=year - 2024)
        write_tif(out, ratio * VIIRS_PER_RATIO, bbox)

    print("SYNTHETIC rasters ready — real downloads replace these under raw/.")


if __name__ == "__main__":
    main()
