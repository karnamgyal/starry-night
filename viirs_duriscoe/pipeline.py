"""End-to-end: observer GPS → EOG VNL (preferred) or VNP46A2 → Duriscoe ALR / NELM."""

from __future__ import annotations

import datetime as dt
import os
from dataclasses import replace

import requests

from .duriscoe import SkyGlowResult, skyglow_from_radiance_grid
from .eog_vnl import DEFAULT_RADIUS_KM, DEFAULT_YEAR, cached_eog_vnl_grid
from .nasa_black_marble import ViirsRadianceGrid, get_viirs_radiance
from .sites import PLACES


def skyglow_at(
    lat: float,
    lon: float,
    date: str | dt.date | dt.datetime | None = None,
    *,
    radius_km: float = DEFAULT_RADIUS_KM,
    token: str | None = None,
    cache_dir: str | os.PathLike[str] | None = None,
    use_gap_fill: bool = True,
    apply_area_weight: bool = True,
    require_high_quality: bool = False,
    source: str = "eog_vnl",
    eog_year: int = DEFAULT_YEAR,
    cells_path: str | None = None,
) -> tuple[SkyGlowResult, ViirsRadianceGrid]:
    """Fetch VIIRS radiance and run Duriscoe 2018 at one point.

    ``source`` defaults to ``eog_vnl`` (Toronto cells / annual Mines EOG VNL).
    Pass ``source="vnp46a2"`` for the old NASA daily Black Marble path.
    ``radius_km`` defaults to 3 km so local structure survives.
    """
    if source == "eog_vnl":
        grid = replace(
            cached_eog_vnl_grid(cells_path, year=eog_year),
            observer_lat=lat,
            observer_lon=lon,
        )
    else:
        try:
            grid = get_viirs_radiance(
                lat,
                lon,
                date,
                radius_km=radius_km,
                token=token,
                cache_dir=cache_dir,
                use_gap_fill=use_gap_fill,
            )
        except Exception as exc:
            from .nasa_black_marble import NasaLaadsError

            if not isinstance(exc, NasaLaadsError):
                raise
            from .grid_toronto import load_viirs_from_cache

            grid = load_viirs_from_cache(
                lat=lat, lon=lon, date=None if date is None else str(date), radius_km=radius_km
            )

    result = skyglow_from_radiance_grid(
        grid,
        lat,
        lon,
        radius_km=radius_km,
        apply_area_weight=apply_area_weight,
        require_high_quality=require_high_quality,
    )
    return result, grid


def skyglow_payload(
    result: SkyGlowResult,
    grid: ViirsRadianceGrid,
    *,
    lat: float,
    lon: float,
    place: str | None,
) -> dict:
    """JSON the Expo / Next app maps into SkyConditions."""
    lo, hi = result.table3_nelm_range
    return {
        "lat": lat,
        "lon": lon,
        "place": place,
        "nasa_date": grid.date.isoformat() if grid.date else None,
        "source": grid.product,
        "radius_km": result.radius_km,
        "alr": result.alr,
        "class": result.table3_class,
        "asl_artificial_ucd_m2": result.asl_artificial_ucd_m2,
        "mu_allsky": result.mu_allsky,
        "nelm_crumey": result.nelm_crumey,
        "table3_nelm_lo": None if lo == float("-inf") else lo,
        "table3_nelm_hi": None if hi == float("inf") else hi,
        "bortle_class": result.bortle_class,
        "tiles": list(grid.tiles),
    }


def nearest_named_location(lat: float, lon: float) -> str | None:
    """Nearest place name from OpenStreetMap Nominatim (no NASA key needed)."""
    try:
        response = requests.get(
            "https://nominatim.openstreetmap.org/reverse",
            params={
                "lat": lat,
                "lon": lon,
                "format": "jsonv2",
                "zoom": 12,
                "addressdetails": 1,
            },
            headers={"User-Agent": "starry-night-viirs-duriscoe/hackathon"},
            timeout=20,
        )
        response.raise_for_status()
        data = response.json()
    except (requests.RequestException, ValueError):
        return None
    named = data.get("name") or data.get("display_name")
    return str(named) if named else None


def main(argv=None) -> int:
    import argparse

    parser = argparse.ArgumentParser(
        description="EOG VNL (default) or NASA VNP46A2 → Duriscoe 2018 ALR"
    )
    parser.add_argument("--lat", type=float)
    parser.add_argument("--lon", type=float)
    parser.add_argument(
        "--place",
        choices=sorted(PLACES),
        help="named preset instead of --lat/--lon",
    )
    parser.add_argument(
        "--date",
        default="latest",
        help="YYYY-MM-DD for VNP46A2 only, or 'latest'",
    )
    parser.add_argument(
        "--radius-km",
        type=float,
        default=DEFAULT_RADIUS_KM,
        help=f"neighborhood radius in km (default {DEFAULT_RADIUS_KM})",
    )
    parser.add_argument(
        "--source",
        choices=("eog_vnl", "vnp46a2"),
        default="eog_vnl",
        help="radiance product for Duriscoe (default: eog_vnl)",
    )
    parser.add_argument("--eog-year", type=int, default=DEFAULT_YEAR)
    args = parser.parse_args(argv)

    if args.place:
        args.lat, args.lon = PLACES[args.place]
    if args.lat is None or args.lon is None:
        parser.error("provide --lat and --lon, or --place")

    result, grid = skyglow_at(
        args.lat,
        args.lon,
        args.date,
        radius_km=args.radius_km,
        source=args.source,
        eog_year=args.eog_year,
    )
    place = nearest_named_location(args.lat, args.lon)
    print(
        f"observer: {args.lat:.5f}, {args.lon:.5f}  "
        f"product={grid.product}  date={grid.date.isoformat() if grid.date else args.date}"
    )
    if place:
        print(f"nearest named location: {place}")
    print(f"tiles: {', '.join(grid.tiles)}")
    print(f"ALR: {result.alr:.3f}   class: {result.table3_class}")
    print(f"ASLa: {result.asl_artificial_ucd_m2:.1f} μcd m^-2")
    print(f"μ (all-sky): {result.mu_allsky:.2f} mag arcsec^-2")
    print(f"NELM (Crumey): {result.nelm_crumey:.2f}")
    print(
        "NELM (Duriscoe Table 3): "
        f"{result.table3_nelm_range[0]:.1f}–{result.table3_nelm_range[1]:.1f}"
    )
    print(f"Bortle (Table 3): {result.bortle_class}")
    print(f"pixels used: {result.n_pixels}  emitting: {result.n_emitting}")
    print(f"radius_km: {result.radius_km}")
    if result.truncated:
        print("WARNING: extracted window is smaller than the requested radius.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
