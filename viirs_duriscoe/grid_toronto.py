"""Recolor Toronto cells with NASA VNP46A2 and clip to the municipal outline.

Loads the existing ~250 m ``web/public/data/toronto/cells.geojson`` (keeps
cell ids / zone folders), drops centers outside the City of Toronto municipal
boundary, samples VIIRS radiance at each center, and rewrites cells + top.json
in the web schema.

  python -m viirs_duriscoe.grid_toronto
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .nasa_black_marble import (
    PIXEL_DEG,
    NasaLaadsError,
    ViirsRadianceGrid,
    bbox_from_radius,
    get_viirs_radiance,
    mosaic_tiles,
)
from .duriscoe import (
    crumey_nelm,
    luminance_to_mu,
    table3_class,
)
from .sites import PLACES

# Radius around downtown so VNP46A2 mosaic covers the city.
FETCH_RADIUS_KM = 80.0
# Map-color Duriscoe radius. Larger radii (8–50 km) average the whole city
# glow so High Park scores *worse* than downtown (lake cuts downtown's sum).
# ~2 km keeps Duriscoe Eq. 9 but resolves parks / ravines / industrial yards.
DURISCOE_RADIUS_KM = 2.0
N_TIERS = 5
TOP_N = 10

# Map Duriscoe ALR → integer Bortle (bins for ~2 km city ALRs).
def bortle_from_alr(alr: float) -> int:
    if alr <= 0.33:
        return 2
    if alr <= 1.0:
        return 4
    if alr <= 2.0:
        return 5
    if alr <= 3.5:
        return 6
    if alr <= 5.0:
        return 7
    if alr <= 7.0:
        return 8
    return 9


def stars_from_nelm(nelm: float) -> int:
    """Rough naked-eye star count from Crumey NELM (not a catalog count)."""
    # Mag ≤ nelm visible; crude exponential fit to Bortle star tables.
    return int(max(0, round(35 * (10 ** (0.4 * (nelm - 4.0))))))

# From pipeline/constants.yaml neighbourhoods.toronto (nearest unused → top names).
NEIGHBOURHOODS: list[tuple[str, float, float]] = [
    ("Entertainment District", -79.3892, 43.6465),
    ("Financial District", -79.3799, 43.6484),
    ("Bay Street Corridor", -79.3853, 43.6570),
    ("Yonge–Dundas", -79.3804, 43.6561),
    ("Church–Wellesley", -79.3800, 43.6650),
    ("Kensington–Chinatown", -79.3988, 43.6532),
    ("Fashion District", -79.3946, 43.6449),
    ("St. Lawrence", -79.3716, 43.6490),
    ("Harbourfront", -79.3800, 43.6390),
    ("Distillery District", -79.3597, 43.6503),
    ("Liberty Village", -79.4198, 43.6376),
    ("Parkdale", -79.4360, 43.6400),
    ("The Annex", -79.4040, 43.6700),
    ("Yorkville", -79.3900, 43.6710),
    ("Leslieville", -79.3390, 43.6626),
    ("High Park", -79.4650, 43.6465),
    ("Yonge–Eglinton", -79.3985, 43.7076),
    ("North York Centre", -79.4141, 43.7679),
    ("Scarborough Centre", -79.2577, 43.7764),
    ("Islington–Etobicoke Centre", -79.5350, 43.6450),
    ("Downsview", -79.4900, 43.7370),
    ("Weston", -79.5180, 43.7000),
]


def _repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _boundary_path() -> Path:
    return Path(__file__).resolve().parent / "data" / "toronto_boundary.geojson"


def _pixel_ring(lat: float, lon: float, half: float) -> list[list[float]]:
    """GeoJSON polygon ring (lon, lat), pixel as a geographic square."""
    return [
        [lon - half, lat + half],
        [lon + half, lat + half],
        [lon + half, lat - half],
        [lon - half, lat - half],
        [lon - half, lat + half],
    ]


def load_boundary_ring(path: Path | None = None) -> list[tuple[float, float]]:
    """Exterior ring of the municipal outline as (lon, lat) pairs."""
    src = path or _boundary_path()
    data = json.loads(src.read_text(encoding="utf-8"))
    geom = data["features"][0]["geometry"]
    if geom["type"] == "Polygon":
        ring = geom["coordinates"][0]
    elif geom["type"] == "MultiPolygon":
        ring = max(geom["coordinates"], key=lambda polys: len(polys[0]))[0]
    else:
        raise ValueError(f"unsupported boundary geometry: {geom['type']}")
    return [(float(lon), float(lat)) for lon, lat in ring]


def boundary_bbox(ring: list[tuple[float, float]]) -> list[float]:
    """[west, south, east, north] envelope of the ring."""
    lons = [p[0] for p in ring]
    lats = [p[1] for p in ring]
    return [min(lons), min(lats), max(lons), max(lats)]


def point_in_ring(lon: float, lat: float, ring: list[tuple[float, float]]) -> bool:
    """Ray-casting point-in-polygon (lon/lat). Boundary counts as inside."""
    inside = False
    n = len(ring)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if ((yi > lat) != (yj > lat)) and (
            lon < (xj - xi) * (lat - yi) / (yj - yi + 0.0) + xi
        ):
            inside = not inside
        j = i
    return inside


def bortle_from_radiance(nw: float) -> int:
    """Legacy pixel-grid helper (unit tests). Prefer bortle_from_alr for map paint."""
    if nw <= 10.0:
        return 5
    if nw <= 25.0:
        return 6
    if nw <= 45.0:
        return 7
    if nw <= 70.0:
        return 8
    return 9


STARS_VISIBLE = {
    1: 5000,
    2: 3500,
    3: 2400,
    4: 1500,
    5: 1200,
    6: 500,
    7: 200,
    8: 80,
    9: 35,
}


def tier_for(values: np.ndarray) -> np.ndarray:
    """Quantile tiers: worst 20% → 1 … least → 5."""
    qs = np.quantile(values, [0.8, 0.6, 0.4, 0.2])
    return np.select(
        [values >= qs[0], values >= qs[1], values >= qs[2], values >= qs[3]],
        [1, 2, 3, 4],
        default=5,
    )


def sample_radiance(
    lat: float,
    lon: float,
    radiance: np.ndarray,
    grid_lat: np.ndarray,
    grid_lon: np.ndarray,
) -> float | None:
    """Nearest finite VIIRS pixel to (lat, lon)."""
    # Grids are regular; use argmin on flattened haversine-ish euclidean in deg.
    d2 = (grid_lat - lat) ** 2 + (grid_lon - lon) ** 2
    flat = np.argmin(d2)
    r, c = np.unravel_index(int(flat), d2.shape)
    val = float(radiance[r, c])
    if not np.isfinite(val) or val < 0:
        # Search a small neighborhood for a finite fill.
        h, w = radiance.shape
        best = None
        best_d = math.inf
        for dr in range(-2, 3):
            for dc in range(-2, 3):
                rr, cc = int(r) + dr, int(c) + dc
                if 0 <= rr < h and 0 <= cc < w:
                    v = float(radiance[rr, cc])
                    if np.isfinite(v) and v >= 0:
                        dist = dr * dr + dc * dc
                        if dist < best_d:
                            best_d = dist
                            best = v
        return best
    return val


def zone_names(centers: list[tuple[float, float]]) -> list[str]:
    """Nearest unused neighbourhood name; coordinate label as fallback."""
    gazetteer = list(NEIGHBOURHOODS)
    names: list[str] = []
    for i, (lng, lat) in enumerate(centers):
        if gazetteer:
            d2 = [(g[1] - lng) ** 2 + (g[2] - lat) ** 2 for g in gazetteer]
            idx = int(np.argmin(d2))
            names.append(gazetteer.pop(idx)[0])
        else:
            names.append(
                f"Zone {i + 1} · {abs(lat):.2f}°{'N' if lat >= 0 else 'S'} "
                f"{abs(lng):.2f}°{'E' if lng >= 0 else 'W'}"
            )
    return names


def cells_from_viirs(
    radiance: np.ndarray,
    grid_lat: np.ndarray,
    grid_lon: np.ndarray,
    *,
    south: float,
    north: float,
    west: float,
    east: float,
    nasa_date: str,
) -> tuple[list[dict], list[dict]]:
    """Legacy pixel-grid builder (kept for unit tests)."""
    inside = (
        (grid_lat >= south)
        & (grid_lat <= north)
        & (grid_lon >= west)
        & (grid_lon <= east)
        & np.isfinite(radiance)
        & (radiance >= 0)
    )
    rows, cols = np.where(inside)
    if rows.size == 0:
        raise RuntimeError("No finite VIIRS pixels inside the Toronto bbox.")

    values = radiance[rows, cols]
    tiers = tier_for(values)
    order = np.argsort(-values)
    rank_of = np.empty(values.size, dtype=int)
    rank_of[order] = np.arange(1, values.size + 1)

    half = PIXEL_DEG / 2.0
    features: list[dict] = []
    for i in range(values.size):
        r, c = int(rows[i]), int(cols[i])
        lat = float(grid_lat[r, c])
        lon = float(grid_lon[r, c])
        cell_id = f"tor_{r}_{c}"
        sev = float(values[i])
        b = bortle_from_radiance(sev)
        features.append(
            {
                "type": "Feature",
                "id": cell_id,
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [_pixel_ring(lat, lon, half)],
                },
                "properties": {
                    "id": cell_id,
                    "severity": round(sev, 3),
                    "tier": int(tiers[i]),
                    "rank": int(rank_of[i]),
                    "bortle": b,
                    "stars_visible": int(STARS_VISIBLE[b]),
                    "center": [round(lon, 6), round(lat, 6)],
                    "nasa_date": nasa_date,
                    "units": "nW cm^-2 sr^-1",
                    "source": "VNP46A2",
                },
            }
        )

    top: list[dict] = []
    for k in order[:TOP_N]:
        i = int(k)
        props = features[i]["properties"]
        top.append(
            {
                "id": props["id"],
                "rank": props["rank"],
                "severity": props["severity"],
                "tier": props["tier"],
                "center": props["center"],
            }
        )
    return features, top


def recolor_existing_cells(
    cells: dict,
    *,
    grid: ViirsRadianceGrid,
    ring: list[tuple[float, float]],
    nasa_date: str,
    radius_km: float = DURISCOE_RADIUS_KM,
) -> tuple[dict, list[dict]]:
    """Clip to municipal outline; color each cell by Duriscoe ALR at its center."""
    from .duriscoe import (
        ALR_CALIBRATION_C,
        NATURAL_ASL_UCD_M2,
        cell_area_weight,
        crumey_nelm,
        distance_weight,
        haversine_km,
        luminance_to_mu,
        prepare_radiance,
        table3_class,
    )

    kept: list[dict] = []
    centers: list[tuple[float, float]] = []
    for feat in cells.get("features", []):
        props = feat.get("properties") or {}
        center = props.get("center")
        if not center or len(center) != 2:
            continue
        lon, lat = float(center[0]), float(center[1])
        if not point_in_ring(lon, lat, ring):
            continue
        kept.append(feat)
        centers.append((lat, lon))

    if not kept:
        raise RuntimeError("No cells remain after municipal clip.")

    # Prepare the VIIRS mosaic once; then Duriscoe Eq. 9 at every cell center.
    prepared = prepare_radiance(grid.radiance, quality=grid.quality)
    area = cell_area_weight(grid.grid_lat)
    alr_values = np.empty(len(kept), dtype=float)
    nelm_values = np.empty(len(kept), dtype=float)
    mu_values = np.empty(len(kept), dtype=float)
    classes: list[str] = []
    print(f"Duriscoe ALR for {len(kept)} cells (radius_km={radius_km})…")
    for i, (lat, lon) in enumerate(centers):
        dist = haversine_km(lat, lon, grid.grid_lat, grid.grid_lon)
        in_radius = np.isfinite(prepared) & (dist <= radius_km)
        weights = distance_weight(dist)
        weighted_sum = float(np.sum(np.where(in_radius, prepared * weights * area, 0.0)))
        alr = weighted_sum / ALR_CALIBRATION_C
        asl_total = alr * NATURAL_ASL_UCD_M2 + NATURAL_ASL_UCD_M2
        mu = luminance_to_mu(asl_total)
        nelm = crumey_nelm(mu)
        klass, _, _ = table3_class(alr)
        alr_values[i] = alr
        nelm_values[i] = nelm
        mu_values[i] = mu
        classes.append(klass)
        if (i + 1) % 1000 == 0 or i + 1 == len(kept):
            print(f"  {i + 1}/{len(kept)}")

    values = alr_values
    tiers = tier_for(values)
    order = np.argsort(-values)
    ranks = np.empty(len(kept), dtype=int)
    ranks[order] = np.arange(1, len(kept) + 1)

    for i, feat in enumerate(kept):
        props = dict(feat.get("properties") or {})
        alr = float(values[i])
        b = bortle_from_alr(alr)
        props["severity"] = round(alr, 3)
        props["alr"] = round(alr, 3)
        props["nelm_crumey"] = round(float(nelm_values[i]), 2)
        props["mu_allsky"] = round(float(mu_values[i]), 2)
        props["table3_class"] = classes[i]
        props["tier"] = int(tiers[i])
        props["rank"] = int(ranks[i])
        props["bortle"] = b
        props["stars_visible"] = int(STARS_VISIBLE[b])
        props["nasa_date"] = nasa_date
        props["units"] = "ALR (Duriscoe 2018)"
        props["source"] = "VNP46A2→Duriscoe"
        props["duriscoe_radius_km"] = radius_km
        if "years" in props and isinstance(props["years"], dict):
            props["years"] = {
                k: v
                for k, v in props["years"].items()
                if k.isdigit() and 2012 <= int(k) <= 2024
            }
        if "proj" in props and isinstance(props["proj"], dict):
            props["proj"] = {
                k: v
                for k, v in props["proj"].items()
                if k.isdigit() and 2025 <= int(k) <= 2030
            }
        feat["properties"] = props

    collection = {"type": "FeatureCollection", "features": kept}

    top: list[dict] = []
    top_centers: list[tuple[float, float]] = []
    for k in order[:TOP_N]:
        props = kept[int(k)]["properties"]
        lng, lat = props["center"]
        top_centers.append((float(lng), float(lat)))
    names = zone_names(top_centers)
    for name, k in zip(names, order[:TOP_N]):
        props = kept[int(k)]["properties"]
        entry = {
            "id": props["id"],
            "name": name,
            "rank": props["rank"],
            "tier": props["tier"],
            "severity": props["severity"],
            "bortle": props["bortle"],
            "stars_visible": props["stars_visible"],
            "center": props["center"],
        }
        if "growth_pct_yr" in props:
            entry["growth_pct_yr"] = props["growth_pct_yr"]
        top.append(entry)

    return collection, top


def _cache_dirs() -> list[Path]:
    """Local package cache, then sibling starry-night cache if present."""
    here = Path(__file__).resolve().parent / ".cache"
    sibling = (
        Path(__file__).resolve().parent.parent.parent
        / "starry-night"
        / "viirs_duriscoe"
        / ".cache"
    )
    dirs = [here]
    if sibling.is_dir() and sibling not in dirs:
        dirs.append(sibling)
    return dirs


def _doy_to_date(year: int, doy: int) -> str:
    import datetime as dt

    return (dt.date(year, 1, 1) + dt.timedelta(days=doy - 1)).isoformat()


def load_viirs_from_cache(
    *,
    lat: float,
    lon: float,
    date: str | None = None,
    radius_km: float = FETCH_RADIUS_KM,
) -> ViirsRadianceGrid:
    """Mosaic Toronto tiles from on-disk VNP46A2 granules (no NASA token)."""
    import re

    pattern = re.compile(
        r"^VNP46A2\.A(\d{4})(\d{3})\.h(09|10)v04\.002\..+\.h5$", re.IGNORECASE
    )
    by_day: dict[tuple[int, int], dict[str, Path]] = {}
    for cache in _cache_dirs():
        if not cache.is_dir():
            continue
        for path in cache.glob("VNP46A2.*.h5"):
            m = pattern.match(path.name)
            if not m:
                continue
            year, doy, h = int(m.group(1)), int(m.group(2)), m.group(3)
            key = (year, doy)
            by_day.setdefault(key, {})
            # Prefer first-seen (local cache before sibling).
            by_day[key].setdefault(h, path)

    if date:
        import datetime as dt

        day = dt.date.fromisoformat(date)
        year_doy = (day.year, day.timetuple().tm_yday)
        candidates = [year_doy] if year_doy in by_day else []
    else:
        candidates = sorted(by_day.keys(), reverse=True)

    chosen = None
    paths: list[Path] = []
    for key in candidates:
        tiles = by_day[key]
        if "09" in tiles and "10" in tiles:
            chosen = key
            paths = [tiles["09"], tiles["10"]]
            break
        if "09" in tiles:
            chosen = key
            paths = [tiles["09"]]
            break
    if chosen is None or not paths:
        raise FileNotFoundError(
            "No cached VNP46A2 h09v04/h10v04 granules found under "
            + ", ".join(str(p) for p in _cache_dirs())
        )

    nasa_date = _doy_to_date(chosen[0], chosen[1])
    south, north, west, east = bbox_from_radius(lat, lon, radius_km)
    grid = mosaic_tiles(
        paths, south=south, north=north, west=west, east=east, use_gap_fill=True
    )
    import datetime as dt

    grid.observer_lat = lat
    grid.observer_lon = lon
    grid.date = dt.date.fromisoformat(nasa_date)
    grid.tiles = tuple(sorted({p.name.split(".")[2] for p in paths}))
    grid.files = tuple(p.name for p in paths)
    grid.notes = ("loaded from local VIIRS cache (no LAADS fetch)",)
    return grid


def fetch_viirs_grid(*, date: str | None = None) -> ViirsRadianceGrid:
    """Prefer live LAADS fetch; fall back to on-disk cache if no token."""
    lat, lon = PLACES["toronto"]
    try:
        return get_viirs_radiance(
            lat,
            lon,
            date,
            radius_km=FETCH_RADIUS_KM,
            use_gap_fill=True,
        )
    except NasaLaadsError as exc:
        print(f"LAADS unavailable ({exc}); using local VIIRS cache")
        return load_viirs_from_cache(lat=lat, lon=lon, date=date)


def build_toronto_grid(*, date: str | None = None) -> dict:
    cells_path = _repo_root() / "web" / "public" / "data" / "toronto" / "cells.geojson"
    if not cells_path.is_file():
        raise FileNotFoundError(
            f"missing {cells_path}; commit pipeline cells before recoloring"
        )
    cells = json.loads(cells_path.read_text(encoding="utf-8"))
    ring = load_boundary_ring()

    grid = fetch_viirs_grid(date=date)
    nasa_date = grid.date.isoformat() if grid.date else "unknown"
    collection, top = recolor_existing_cells(
        cells,
        grid=grid,
        ring=ring,
        nasa_date=nasa_date,
        radius_km=DURISCOE_RADIUS_KM,
    )
    return {
        "cells": collection,
        "top": top,
        "nasa_date": nasa_date,
        "tiles": list(grid.tiles),
        "bbox": boundary_bbox(ring),
        "n_cells": len(collection["features"]),
    }


def update_cities_bbox(bbox: list[float]) -> None:
    """Set Toronto city bbox to the municipal polygon envelope."""
    cities_path = _repo_root() / "web" / "public" / "data" / "cities.json"
    cities = json.loads(cities_path.read_text(encoding="utf-8"))
    for city in cities:
        if city.get("id") == "toronto":
            city["bbox"] = [round(v, 5) for v in bbox]
            break
    cities_path.write_text(json.dumps(cities, indent=2) + "\n", encoding="utf-8")


def write_toronto_grid(out_dir: Path | None = None, *, date: str | None = None) -> Path:
    payload = build_toronto_grid(date=date)
    dest = out_dir or (_repo_root() / "web" / "public" / "data" / "toronto")
    dest.mkdir(parents=True, exist_ok=True)
    cells_path = dest / "cells.geojson"
    top_path = dest / "top.json"
    cells_path.write_text(
        json.dumps(payload["cells"], separators=(",", ":")), encoding="utf-8"
    )
    top_path.write_text(json.dumps(payload["top"], indent=2) + "\n", encoding="utf-8")
    update_cities_bbox(payload["bbox"])
    print(
        f"nasa_date={payload['nasa_date']}  n_cells={payload['n_cells']}  "
        f"tiles={','.join(payload['tiles'])}"
    )
    return dest


def main() -> int:
    dest = write_toronto_grid()
    print(f"wrote {dest / 'cells.geojson'}")
    print(f"wrote {dest / 'top.json'}")
    print(f"updated cities.json toronto bbox")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
