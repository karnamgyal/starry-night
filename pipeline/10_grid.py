"""Sky-brightness raster -> cell grid (SPEC section 7).

  python 10_grid.py toronto            ~500 m cells + top.json for one city
  python 10_grid.py --global           coarse ~5 km worldwide cells (globe view)
  ... --force                          overwrite existing outputs

Severity = mean Falchi-atlas value per cell (artificial/natural brightness
ratio). Tier 1-5 by quantile (1 = worst), rank by severity, Bortle class and
stars_visible from the cited tables in constants.yaml. Output is validated
through schemas.py before writing.
"""
from __future__ import annotations

import argparse
import math

import numpy as np

from common import (
    DATA_DIR, M_PER_DEG_LAT, cell_grid_shape, load_city, load_constants,
    pick_raster, raster_bounds, read_cell_grid, write_json,
)
from schemas import CellFeature, CellsGeoJSON, ZoneSummary


def bortle_for(ratio: float, bins: list[list]) -> int:
    for max_ratio, cls in bins:
        if ratio <= float(max_ratio):
            return int(cls)
    return int(bins[-1][1])


def tier_for(sev: np.ndarray) -> np.ndarray:
    """Quantile tiers over the cell population: worst 20% -> 1 ... least -> 5."""
    qs = np.quantile(sev, [0.8, 0.6, 0.4, 0.2])
    return np.select([sev >= qs[0], sev >= qs[1], sev >= qs[2], sev >= qs[3]],
                     [1, 2, 3, 4], default=5)


def zone_names(constants: dict, city_id: str, centers: list[tuple[float, float]]) -> list[str]:
    """Nearest unused neighbourhood name; coordinate label where no gazetteer."""
    gazetteer = list(constants.get("neighbourhoods", {}).get(city_id, []))
    names = []
    for i, (lng, lat) in enumerate(centers):
        if gazetteer:
            d2 = [(g["lng"] - lng) ** 2 + (g["lat"] - lat) ** 2 for g in gazetteer]
            names.append(gazetteer.pop(int(np.argmin(d2)))["name"])
        else:
            names.append(f"Zone {i + 1} · {abs(lat):.2f}°{'N' if lat >= 0 else 'S'} "
                         f"{abs(lng):.2f}°{'E' if lng >= 0 else 'W'}")
    return names


def build_features(constants, bbox, means, d_lng, d_lat, id_prefix, min_severity=None):
    west, south, east, north = bbox
    n_rows, n_cols = means.shape
    bins = constants["bortle"]["ratio_to_class"]
    stars = constants["bortle"]["stars_visible"]
    cells, dropped = [], 0
    for r in range(n_rows):  # row 0 = north (raster order)
        for c in range(n_cols):
            if means.mask is not np.ma.nomask and means.mask[r, c]:
                continue
            sev = float(means[r, c])
            if min_severity is not None and sev < min_severity:
                dropped += 1
                continue
            w, n = west + c * d_lng, north - r * d_lat
            e, s = min(w + d_lng, east), max(n - d_lat, south)
            b = bortle_for(sev, bins)
            cells.append({
                "id": f"{id_prefix}-{r * n_cols + c:04d}",
                "severity": round(sev, 3),
                "tier": 0, "rank": 0,  # filled below
                "bortle": b,
                "stars_visible": int(stars[b]),
                "center": (round((w + e) / 2, 5), round((n + s) / 2, 5)),
                "geometry": [[(round(w, 5), round(s, 5)), (round(e, 5), round(s, 5)),
                              (round(e, 5), round(n, 5)), (round(w, 5), round(n, 5)),
                              (round(w, 5), round(s, 5))]],
            })
    if dropped:
        print(f"note: dropped {dropped} cells below severity {min_severity} "
              f"(global size cap; see constants.yaml grid.global_min_severity)")
    sev = np.array([c["severity"] for c in cells])
    tiers = tier_for(sev)
    order = np.argsort(-sev, kind="stable")
    ranks = np.empty(len(cells), dtype=int)
    ranks[order] = np.arange(1, len(cells) + 1)
    for cell, tier, rank in zip(cells, tiers, ranks):
        cell["tier"], cell["rank"] = int(tier), int(rank)
    return cells


def to_geojson(cells: list[dict]) -> CellsGeoJSON:
    features = [CellFeature(
        type="Feature",
        geometry={"type": "Polygon", "coordinates": cell.pop("geometry")},
        properties=cell,
    ) for cell in cells]
    return CellsGeoJSON(type="FeatureCollection", features=features)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city", nargs="?", help="city id from cities.json")
    parser.add_argument("--global", dest="global_", action="store_true",
                        help="coarse worldwide grid instead of a city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    if bool(args.city) == args.global_:
        parser.error("pass a city id or --global (not both)")

    constants = load_constants()
    grid = constants["grid"]
    atlas = pick_raster(constants, "atlas", city_id=None if args.global_ else args.city)

    if args.global_:
        out_dir, id_prefix = DATA_DIR / "global", "global"
        bbox = raster_bounds(atlas)
        d_lat = grid["global_cell_size_m"] / M_PER_DEG_LAT
        d_lng = d_lat  # coarse grid: square in degrees is fine at ~5 km
        min_severity = float(grid["global_min_severity"])
    else:
        city = load_city(args.city)
        out_dir, id_prefix = DATA_DIR / city.id, city.id
        bbox = city.bbox
        d_lat = grid["cell_size_m"] / M_PER_DEG_LAT
        d_lng = grid["cell_size_m"] / (M_PER_DEG_LAT * math.cos(math.radians(city.center[1])))
        min_severity = None

    cells_path = out_dir / "cells.geojson"
    if cells_path.exists() and not args.force:
        print(f"skip {cells_path} (exists; --force to overwrite)")
        return

    n_rows, n_cols = cell_grid_shape(bbox, d_lng, d_lat)
    means = read_cell_grid(atlas, bbox, n_rows, n_cols)
    cells = build_features(constants, bbox, means, d_lng, d_lat, id_prefix, min_severity)
    print(f"{len(cells)} cells ({n_rows}x{n_cols} grid)")
    geojson = to_geojson(cells)
    write_json(cells_path, geojson.model_dump(mode="json", exclude_none=True))

    if not args.global_:
        top_n = sorted(cells, key=lambda c: c["rank"])[: grid["top_zone_count"]]
        names = zone_names(constants, city.id, [c["center"] for c in top_n])
        top = [ZoneSummary(
            id=c["id"], name=name, rank=c["rank"], tier=c["tier"],
            severity=c["severity"], bortle=c["bortle"],
            stars_visible=c["stars_visible"], center=c["center"],
        ) for c, name in zip(top_n, names)]
        write_json(out_dir / "top.json", [z.model_dump(mode="json", exclude_none=True) for z in top])


if __name__ == "__main__":
    main()
