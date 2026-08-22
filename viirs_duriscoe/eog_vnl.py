"""EOG annual VNL radiance for Duriscoe (same product family as the map).

Builds a ``ViirsRadianceGrid`` from Toronto ``cells.geojson`` ``years[YYYY]``
values produced by ``pipeline/00_download.py`` from
``https://eogdata.mines.edu/nighttime_light/annual/``.

Closer to the NOAA/EOG DNB composites Duriscoe calibrated on than NASA
daily VNP46A2, and keeps click metrics on the same radiance stack as the
static map.
"""

from __future__ import annotations

import datetime as dt
import json
from functools import lru_cache
from pathlib import Path

import numpy as np

from .nasa_black_marble import PIXEL_DEG, ViirsRadianceGrid

DEFAULT_YEAR = 2024
# Local neighborhood: large enough for Duriscoe distance weighting, small
# enough that parks / waterfront / industrial yards still separate.
DEFAULT_RADIUS_KM = 3.0


def _repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def default_cells_path(city: str = "toronto") -> Path:
    return _repo_root() / "web" / "public" / "data" / city / "cells.geojson"


def _cell_radiance(props: dict, year: str) -> float | None:
    """Observed ``years[y]``, else forecast ``proj[y]``, else map default."""
    years = props.get("years") or {}
    if year in years and years[year] is not None:
        return float(years[year])
    proj = props.get("proj") or {}
    if year in proj and proj[year] is not None:
        return float(proj[year])
    for key in ("radiance", "severity"):
        if props.get(key) is not None:
            return float(props[key])
    return None


def _median_cell_deg(features: list[dict]) -> tuple[float, float]:
    """Typical cell Δlon, Δlat from polygon rings (degrees)."""
    dlons: list[float] = []
    dlats: list[float] = []
    for feat in features[:500]:
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates")
        if not coords:
            continue
        ring = coords[0]
        lons = [p[0] for p in ring]
        lats = [p[1] for p in ring]
        dlons.append(max(lons) - min(lons))
        dlats.append(max(lats) - min(lats))
    if not dlons:
        return PIXEL_DEG, PIXEL_DEG
    return float(np.median(dlons)), float(np.median(dlats))


def load_eog_vnl_grid(
    cells_path: str | Path | None = None,
    *,
    year: int = DEFAULT_YEAR,
    city: str = "toronto",
) -> ViirsRadianceGrid:
    """Point cloud of EOG annual VNL at cell centers (nW cm^-2 sr^-1)."""
    path = Path(cells_path) if cells_path else default_cells_path(city)
    if not path.is_file():
        raise FileNotFoundError(f"EOG VNL cells not found: {path}")

    data = json.loads(path.read_text(encoding="utf-8"))
    features = data.get("features") or []
    year_key = str(year)
    lats: list[float] = []
    lons: list[float] = []
    rads: list[float] = []
    for feat in features:
        props = feat.get("properties") or {}
        center = props.get("center")
        if not center or len(center) != 2:
            continue
        val = _cell_radiance(props, year_key)
        if val is None or not np.isfinite(val):
            continue
        lon, lat = float(center[0]), float(center[1])
        lons.append(lon)
        lats.append(lat)
        rads.append(float(val))

    if not rads:
        raise RuntimeError(f"No EOG VNL {year} values in {path}")

    dlon, dlat = _median_cell_deg(features)
    area_scale = (dlon * dlat) / (PIXEL_DEG * PIXEL_DEG)
    radiance = np.asarray(rads, dtype=np.float64)
    grid_lat = np.asarray(lats, dtype=np.float64)
    grid_lon = np.asarray(lons, dtype=np.float64)
    quality = np.zeros(radiance.shape, dtype=np.uint16)

    year_key = str(year)
    props0 = (features[0].get("properties") or {}) if features else {}
    observed = year_key in (props0.get("years") or {})
    product = (
        f"EOG VNL annual {year}"
        if observed
        else f"EOG VNL forecast {year}"
    )
    sds = f"years.{year_key}" if observed else f"proj.{year_key}"

    return ViirsRadianceGrid(
        radiance=radiance,
        grid_lat=grid_lat,
        grid_lon=grid_lon,
        quality=quality,
        observer_lat=float(np.median(grid_lat)),
        observer_lon=float(np.median(grid_lon)),
        date=dt.date(min(max(year, 2013), 2030), 1, 1),
        tiles=(f"{city}-cells-vnl-{year}",),
        files=(str(path),),
        product=product,
        units="nW cm^-2 sr^-1",
        sds=sds,
        notes=(
            f"{product} from {path.name}.",
            "Same radiance stack as the year scrubber / map color.",
            f"contribution_scale={area_scale:.3f} for ≈{dlon:.5f}°×{dlat:.5f}° cells vs 15″ DNB.",
        ),
        contribution_scale=float(area_scale),
    )


@lru_cache(maxsize=24)
def cached_eog_vnl_grid(
    cells_path: str | None = None,
    year: int = DEFAULT_YEAR,
    city: str = "toronto",
) -> ViirsRadianceGrid:
    """Process-wide cache for the live /skyglow API (keyed by year)."""
    path = cells_path or str(default_cells_path(city))
    return load_eog_vnl_grid(path, year=year, city=city)
