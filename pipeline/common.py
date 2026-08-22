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
from rasterio.enums import Resampling
from rasterio.windows import from_bounds

from schemas import City

PIPELINE_DIR = Path(__file__).resolve().parent
REPO_DIR = PIPELINE_DIR.parent
DATA_DIR = REPO_DIR / "web" / "public" / "data"
CITIES_JSON = DATA_DIR / "cities.json"

M_PER_DEG_LAT = 111_320.0  # metres per degree of latitude (spherical earth)


def load_constants() -> dict:
    # encoding is explicit on purpose: constants.yaml holds en-dashes in the
    # neighbourhood names, and Python's default encoding is cp1252 on Windows.
    # Reading it as cp1252 mangles them, and they were then written back out as
    # U+FFFD — "Carlton�Yonge" shipped in top.json.
    with open(PIPELINE_DIR / "constants.yaml", encoding="utf-8") as f:
        return yaml.safe_load(f)


def load_city(city_id: str) -> City:
    with open(CITIES_JSON, encoding="utf-8") as f:
        cities = [City(**c) for c in json.load(f)]
    for city in cities:
        if city.id == city_id:
            return city
    known = ", ".join(c.id for c in cities)
    sys.exit(f"unknown city {city_id!r} — cities.json has: {known}")


def pick_raster(
    constants: dict, kind: str, year: int | None = None, city_id: str | None = None
) -> Path:
    """Priority: real raster -> tile fallback (atlas, city runs only) ->
    synthetic with a loud warning."""
    paths = constants["rasters"]
    real = PIPELINE_DIR / paths[f"{kind}_real"].format(year=year, city=city_id or "global")
    if real.exists():
        return real
    if kind == "atlas" and city_id is not None:
        fallback = PIPELINE_DIR / paths["atlas_fallback"].format(city=city_id)
        if fallback.exists():
            print(f"note: using tile fallback {fallback.relative_to(PIPELINE_DIR)} "
                  "(real atlas values, color-quantized to the legend — SPEC section 6)")
            return fallback
    synth = PIPELINE_DIR / paths[f"{kind}_synthetic"].format(year=year)
    if synth.exists():
        print(f"WARNING: {real.relative_to(PIPELINE_DIR)} not found — using "
              f"SYNTHETIC {synth.relative_to(PIPELINE_DIR)}. Output is fake.")
        return synth
    sys.exit(f"no raster for {kind} (year={year}): expected {real} or {synth} "
             f"(run make_synthetic_raster.py or 00_download.py)")


def raster_bounds(raster_path: Path) -> tuple[float, float, float, float]:
    with rasterio.open(raster_path) as src:
        b = src.bounds
    return (b.left, b.bottom, b.right, b.top)


def read_cell_grid(
    raster_path: Path,
    bbox: tuple[float, float, float, float],
    n_rows: int,
    n_cols: int,
) -> np.ma.MaskedArray:
    """Block-average the raster window covering bbox onto an n_rows x n_cols
    cell grid (row 0 = north). Exits clearly if the raster misses the bbox.
    Note: with average resampling, nodata at native resolution is treated as
    masked only if the whole cell is nodata; ocean/no-coverage cells come back
    masked or ~0 and are filtered by callers."""
    west, south, east, north = bbox
    with rasterio.open(raster_path) as src:
        rb = src.bounds
        if east <= rb.left or west >= rb.right or north <= rb.bottom or south >= rb.top:
            sys.exit(f"{raster_path.name} does not cover bbox {bbox} "
                     f"(raster bounds: {tuple(rb)})")
        window = from_bounds(west, south, east, north, src.transform)
        return src.read(
            1, window=window, out_shape=(n_rows, n_cols),
            resampling=Resampling.average, masked=True, boundless=True,
        )


def cell_grid_shape(
    bbox: tuple[float, float, float, float], d_lng: float, d_lat: float
) -> tuple[int, int]:
    west, south, east, north = bbox
    n_cols = max(1, int(round((east - west) / d_lng)))
    n_rows = max(1, int(round((north - south) / d_lat)))
    return n_rows, n_cols


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Same reason as load_constants(): never rely on the platform default here.
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")
    print(f"wrote {path.relative_to(REPO_DIR)}")
