"""VIIRS 2012-2024 stack -> per-cell trend (SPEC section 7).

  python 20_trend.py toronto        adds growth_pct_yr, years{2012..2024},
                                    proj{2025..2030} to cells.geojson
  python 20_trend.py --global       growth_pct_yr only (globe view stays light)
  ... --force                       recompute even if trend fields exist

Model: per-cell OLS slope on log radiance; growth_pct_yr = (e^slope - 1)*100;
projection continues the fitted line. Backtest fits 2012-2021, predicts 2024,
prints R^2 / MAE and writes them to trend_metrics.json for the README.
"""
from __future__ import annotations

import argparse
import json
import math

import numpy as np

from common import (
    DATA_DIR, M_PER_DEG_LAT, PIPELINE_DIR, cell_grid_shape, load_city,
    load_constants, pick_raster, raster_bounds, read_cell_grid, write_json,
)
from schemas import CellsGeoJSON, ZoneSummary

OBS_YEARS = np.arange(2012, 2025)
PROJ_YEARS = range(2025, 2031)
FIT_END_BACKTEST = 2021  # fit 2012..2021, predict 2024
EPS = 0.01  # log(radiance + EPS); real composites can contain ~0 values


def ols(log_v: np.ndarray, years: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Least-squares line per cell. log_v: (n_cells, n_years) -> (slope, intercept)."""
    x = years - years.mean()
    slope = (log_v - log_v.mean(axis=1, keepdims=True)) @ x / (x @ x)
    intercept = log_v.mean(axis=1) - slope * years.mean()
    return slope, intercept


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city", nargs="?", help="city id from cities.json")
    parser.add_argument("--global", dest="global_", action="store_true")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    if bool(args.city) == args.global_:
        parser.error("pass a city id or --global (not both)")

    constants = load_constants()
    grid = constants["grid"]
    if args.global_:
        target = "global"
        bbox = raster_bounds(pick_raster(constants, "atlas"))
        d_lat = d_lng = grid["global_cell_size_m"] / M_PER_DEG_LAT
    else:
        city = load_city(args.city)
        target = city.id
        bbox = city.bbox
        d_lat = grid["cell_size_m"] / M_PER_DEG_LAT
        d_lng = grid["cell_size_m"] / (M_PER_DEG_LAT * math.cos(math.radians(city.center[1])))

    cells_path = DATA_DIR / target / "cells.geojson"
    if not cells_path.exists():
        parser.error(f"{cells_path} missing — run 10_grid.py first")
    geojson = CellsGeoJSON(**json.loads(cells_path.read_text()))
    if geojson.features and geojson.features[0].properties.growth_pct_yr is not None and not args.force:
        print(f"skip {cells_path.name} (trend fields present; --force to recompute)")
        return

    # Rebuild the same deterministic grid as 10_grid; cell ids encode row*cols+col.
    n_rows, n_cols = cell_grid_shape(bbox, d_lng, d_lat)
    stack = np.ma.stack([
        read_cell_grid(
            pick_raster(constants, "viirs", year=y,
                        city_id=None if args.global_ else args.city),
            bbox, n_rows, n_cols)
        for y in OBS_YEARS
    ])  # (n_years, n_rows, n_cols)

    idx = np.array([int(f.properties.id.rsplit("-", 1)[1]) for f in geojson.features])
    values = stack.reshape(len(OBS_YEARS), -1)[:, idx].T  # (n_cells, n_years)
    covered = ~np.ma.getmaskarray(values).any(axis=1)
    if (~covered).sum():
        print(f"note: {(~covered).sum()} cells lack full VIIRS coverage — left without trend fields")
    v = np.clip(np.ma.filled(values, 0.0), 0.0, None)

    log_v = np.log(v + EPS)
    slope, intercept = ols(log_v, OBS_YEARS.astype(float))
    growth = (np.exp(slope) - 1.0) * 100.0

    # Backtest: fit 2012..2021, predict 2024 (linear space).
    fit_cols = OBS_YEARS <= FIT_END_BACKTEST
    bt_slope, bt_int = ols(log_v[:, fit_cols], OBS_YEARS[fit_cols].astype(float))
    pred = np.exp(bt_int + bt_slope * 2024.0) - EPS
    actual = v[:, -1]
    ss_res = float(((actual[covered] - pred[covered]) ** 2).sum())
    ss_tot = float(((actual[covered] - actual[covered].mean()) ** 2).sum())
    r2 = 1.0 - ss_res / ss_tot if ss_tot else float("nan")
    mae = float(np.abs(actual[covered] - pred[covered]).mean())
    print(f"backtest fit 2012-{FIT_END_BACKTEST} -> predict 2024: R2={r2:.3f} MAE={mae:.3f}")
    if not r2 > 0.5:
        print("WARNING: plain per-cell slope validates badly (R2 <= 0.5). Consider the "
              "optional GradientBoosting on (slope, mean, neighbor mean) per SPEC section 7.")

    metrics_path = PIPELINE_DIR / "trend_metrics.json"
    metrics = json.loads(metrics_path.read_text()) if metrics_path.exists() else {}
    metrics[target] = {
        "method": "per-cell OLS on log radiance",
        "fit_years": f"2012-{FIT_END_BACKTEST}", "target_year": 2024,
        "r2": round(r2, 4), "mae": round(mae, 4), "n_cells": int(covered.sum()),
    }
    metrics_path.write_text(json.dumps(metrics, indent=2) + "\n")
    print(f"wrote {metrics_path.relative_to(PIPELINE_DIR.parent)}")

    for i, feat in enumerate(geojson.features):
        if not covered[i]:
            continue
        p = feat.properties
        p.growth_pct_yr = round(float(growth[i]), 2)
        if not args.global_:
            p.years = {str(y): round(float(v[i, j]), 3) for j, y in enumerate(OBS_YEARS)}
            p.proj = {str(y): round(max(float(np.exp(intercept[i] + slope[i] * y) - EPS), 0.0), 3)
                      for y in PROJ_YEARS}
    write_json(cells_path, CellsGeoJSON.model_validate(geojson).model_dump(mode="json", exclude_none=True))

    top_path = DATA_DIR / target / "top.json"
    if not args.global_ and top_path.exists():
        by_id = {f.properties.id: f.properties.growth_pct_yr for f in geojson.features}
        top = [ZoneSummary(**z) for z in json.loads(top_path.read_text())]
        for z in top:
            z.growth_pct_yr = by_id.get(z.id)
        write_json(top_path, [z.model_dump(mode="json", exclude_none=True) for z in top])


if __name__ == "__main__":
    main()
