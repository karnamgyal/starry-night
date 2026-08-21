"""Shared helpers for pipeline scripts: paths, constants, city lookup, and
raster-to-cell aggregation. No values are invented here — everything comes
from constants.yaml, cities.json, or a raster."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import rasterio
import yaml
from rasterio.windows import from_bounds

from schemas import City

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_DIR = PIPELINE_DIR.parent
DATA_DIR = REPO_DIR / "web" / "public" / "data"
CITIES_JSON = DATA_DIR / "cities.json"


def load_constants() -> dict:
    with open(PIPELINE_DIR / "constants.yaml") as f:
        return yaml.safe_load(f)


def load_city(city_id: str) -> City:
    with open(CITIES_JSON) as f:
        cities = [City(**c) for c in json.load(f)]
    for city in cities:
        if city.id == city_id:
            return city
    known = ", ".join(c.id for c in cities)
    sys.exit(f"unknown city {city_id!r} — cities.json has: {known}")


def pick_raster(constants: dict, kind: str, year: int | None = None) -> Path:
    """Real raster if present, else the synthetic one with a loud warning."""
    paths = constants["rasters"]
    real = PIPELINE_DIR / paths[f"{kind}_real"].format(year=year)
    if real.exists():
        return real
    synth = PIPELINE_DIR / paths[f"{kind}_synthetic"].format(year=year)
    if synth.exists():
        print(f"WARNING: {real.relative_to(PIPELINE_DIR)} not found — using "
              f"SYNTHETIC {synth.relative_to(PIPELINE_DIR)}. Output is fake.")
        return synth
    sys.exit(f"no raster for {kind} (year={year}): expected {real} or {synth} "
             f"(run make_synthetic_raster.py or 00_download.py)")


def read_bbox(raster_path: Path, bbox: tuple[float, float, float, float]):
    """Read the raster window covering bbox. Returns (masked array, window transform).
    Exits with a clear message if the raster does not cover the bbox."""
    west, south, east, north = bbox
    with rasterio.open(raster_path) as src:
        rb = src.bounds
        if east < rb.left or west > rb.right or north < rb.bottom or south > rb.top:
            sys.exit(f"{raster_path.name} does not cover bbox {bbox} "
                     f"(raster bounds: {tuple(rb)})")
        window = from_bounds(west, south, east, north, src.transform)
        arr = src.read(1, window=window, masked=True)
        return arr, src.window_transform(window)


def cell_means(
    arr: np.ma.MaskedArray, transform, bbox, d_lng: float, d_lat: float
) -> "np.ma.MaskedArray":
    """Aggregate raster pixels to a regular cell grid over bbox.
    Returns a masked (n_rows, n_cols) array of per-cell means; row 0 = south."""
    west, south, east, north = bbox
    n_cols = max(1, int(round((east - west) / d_lng)))
    n_rows = max(1, int(round((north - south) / d_lat)))
    h, w = arr.shape
    # Pixel-center coordinates from the affine transform.
    xs = transform.c + transform.a * (np.arange(w) + 0.5)
    ys = transform.f + transform.e * (np.arange(h) + 0.5)
    col_idx = np.clip(((xs - west) / (east - west) * n_cols).astype(int), 0, n_cols - 1)
    row_idx = np.clip(((ys - south) / (north - south) * n_rows).astype(int), 0, n_rows - 1)
    sums = np.zeros((n_rows, n_cols))
    counts = np.zeros((n_rows, n_cols))
    valid = ~np.ma.getmaskarray(arr)
    data = np.ma.filled(arr, 0.0)
    rr = np.repeat(row_idx, w).reshape(h, w)
    cc = np.tile(col_idx, (h, 1))
    np.add.at(sums, (rr[valid], cc[valid]), data[valid])
    np.add.at(counts, (rr[valid], cc[valid]), 1)
    with np.errstate(invalid="ignore"):
        means = sums / counts
    return np.ma.masked_invalid(means)


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {path.relative_to(REPO_DIR)}")
