"""Fetch the real rasters (SPEC section 6). Idempotent; prints exact manual
steps whenever a source needs a login or click-through instead of failing
silently.

  python 00_download.py                  everything
  python 00_download.py --years 2020 2024   VIIRS subset only (plus the rest)

Sources:
  1. NASA Black Marble 2016 (public)      -> raw/texture/BlackMarble_2016.jpg
  2. Falchi atlas GeoTIFF (GFZ, click-through) -> raw/atlas/World_Atlas_2015.tif
  3. VIIRS annual composites (EOG login: EOG_USERNAME / EOG_PASSWORD in .env)
                                          -> raw/viirs/VNL_<year>.tif
  4. --toronto-poles: City of Toronto street pole census (CKAN, no key)
                                          -> raw/city/toronto-streetlight-poles.geojson
"""
from __future__ import annotations

import argparse
import gzip
import html
import json
import os
import re
import shutil
import sys
from pathlib import Path

import requests
from dotenv import load_dotenv

from common import PIPELINE_DIR

RAW = PIPELINE_DIR / "raw"
TEXTURE_URL = "https://eoimages.gsfc.nasa.gov/images/imagerecords/144000/144898/BlackMarble_2016_3km.jpg"
ATLAS_DOI_PAGE = "https://doi.org/10.5880/GFZ.1.4.2016.001"
# City of Toronto Open Data — Topographic Mapping: Poles (Open Government
# Licence – Toronto). 305k poles; 15_streetlights.py keeps the light-emitting
# subtypes. ~160 MB download.
TORONTO_POLES_URL = (
    "https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/"
    "cdf46145-7a91-4f1c-9dd1-91cd58338238/resource/"
    "f5128b72-d21a-4377-b37a-c6d0df724ffc/download/poles-4326.geojson"
)
# The CKAN mirror rejects the default python-requests agent.
TORONTO_POLES_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
    "Accept": "application/json",
}
# Newest processing version first; EOG keeps 2022+ in v22 and 2012-2021 in v21.
EOG_ANNUAL_URLS = [
    "https://eogdata.mines.edu/nighttime_light/annual/v22/{year}/",
    "https://eogdata.mines.edu/nighttime_light/annual/v21/{year}/",
]


def fetch(url: str, dest: Path, session: requests.Session | None = None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    client = session or requests
    with client.get(url, stream=True, timeout=120) as r:
        r.raise_for_status()
        tmp = dest.with_suffix(dest.suffix + ".part")
        with open(tmp, "wb") as f:
            shutil.copyfileobj(r.raw, f, length=1 << 20)
        tmp.rename(dest)
    print(f"  downloaded {dest.relative_to(PIPELINE_DIR)} ({dest.stat().st_size // 1_000_000} MB)")


def texture() -> None:
    dest = RAW / "texture" / "BlackMarble_2016.jpg"
    if dest.exists():
        return print(f"texture: {dest.name} already present")
    print("texture: fetching NASA Black Marble (public domain)…")
    fetch(TEXTURE_URL, dest)
    print("  note: web/public/textures/earth-night.jpg is already committed; replace it "
          "from this file only if you want the higher-res source (downscale to ~4k first).")


def atlas() -> None:
    dest = RAW / "atlas" / "World_Atlas_2015.tif"
    if dest.exists():
        return print(f"atlas: {dest.name} already present")
    print(f"""atlas: MANUAL step required (GFZ uses a click-through licence, CC BY-NC):
  1. open {ATLAS_DOI_PAGE}
  2. follow the download link for the World Atlas 2015 GeoTIFF (zip)
  3. unzip and place the GeoTIFF at pipeline/{dest.relative_to(PIPELINE_DIR)}
  Fallback if this stalls (SPEC section 6): lightpollutionmap.info exposes the
  same atlas as XYZ tiles — decide by hour 6.""")


def toronto_poles() -> None:
    """Authoritative pole census that 15_streetlights.py prefers over OSM."""
    dest = RAW / "city" / "toronto-streetlight-poles.geojson"
    if dest.exists():
        return print(f"poles: {dest.relative_to(PIPELINE_DIR)} already present")
    print("poles: fetching the Toronto pole census (~160 MB, Open Government Licence – Toronto)…")
    resp = requests.get(TORONTO_POLES_URL, headers=TORONTO_POLES_HEADERS, timeout=300)
    resp.raise_for_status()
    payload = resp.json()
    if payload.get("type") != "FeatureCollection":
        sys.exit("poles: downloaded file is not a GeoJSON FeatureCollection")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(payload, f)
    print(f"  saved {len(payload.get('features', [])):,} pole features "
          f"-> {dest.relative_to(PIPELINE_DIR)}")


def eog_session() -> requests.Session | None:
    """Log in to EOG by scripting the Keycloak form (the old public
    password-grant OAuth client no longer exists)."""
    user, pw = os.environ.get("EOG_USERNAME"), os.environ.get("EOG_PASSWORD")
    if not user or not pw:
        print("""viirs: EOG_USERNAME / EOG_PASSWORD missing from pipeline/.env
  1. create a free account at https://eogdata.mines.edu/products/register/
  2. put the credentials in pipeline/.env (see .env.example)
  3. rerun: python 00_download.py""")
        return None
    session = requests.Session()
    session.headers["User-Agent"] = "starry-night-hackathon/1.0"
    resp = session.get(EOG_ANNUAL_URLS[0].format(year=2024), timeout=60)
    form = re.search(r'<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"', resp.text)
    if form:
        resp = session.post(html.unescape(form.group(1)),
                            data={"username": user, "password": pw, "credentialId": ""},
                            timeout=60)
    if resp.status_code != 200 or "kc-form-login" in resp.text:
        print("viirs: EOG login failed — check credentials in pipeline/.env; the "
              "account must be activated via the confirmation email.")
        return None
    return session


def crop_cities(global_tif: Path, year: int) -> None:
    """Save a small per-city window of the global composite; the global file
    (~3 GB) is deleted by the caller."""
    import json as _json

    import rasterio
    from rasterio.windows import from_bounds

    from common import CITIES_JSON
    cities = _json.loads(CITIES_JSON.read_text())
    with rasterio.open(global_tif) as src:
        for city in cities:
            out = RAW / "viirs" / city["id"] / f"VNL_{year}.tif"
            if out.exists():
                continue
            west, south, east, north = city["bbox"]
            pad = 0.05  # margin so edge cells are fully covered
            window = from_bounds(west - pad, south - pad, east + pad, north + pad,
                                 src.transform)
            data = src.read(1, window=window)
            out.parent.mkdir(parents=True, exist_ok=True)
            with rasterio.open(out, "w", driver="GTiff", height=data.shape[0],
                               width=data.shape[1], count=1, dtype=data.dtype,
                               crs=src.crs,
                               transform=src.window_transform(window)) as dst:
                dst.write(data, 1)
            print(f"  {year}: cropped raw/viirs/{city['id']}/VNL_{year}.tif")


def viirs(years: list[int]) -> None:
    """Per year: download the global composite, crop every city bbox out of it,
    delete the global file. Peak disk ~5 GB regardless of year count."""
    import json as _json

    from common import CITIES_JSON
    city_ids = [c["id"] for c in _json.loads(CITIES_JSON.read_text())]
    missing = [y for y in years
               if not all((RAW / "viirs" / c / f"VNL_{y}.tif").exists() for c in city_ids)]
    if not missing:
        return print("viirs: all requested years already cropped for every city")
    session = eog_session()
    if session is None:
        return
    print(f"viirs: {len(missing)} year(s) to fetch (~1 GB down + ~3 GB temp each, "
          "cropped to city windows then deleted)")
    for year in missing:
        gz = RAW / "viirs" / f"VNL_{year}_global.tif.gz"
        global_tif = RAW / "viirs" / f"VNL_{year}_global.tif"
        listing_url = EOG_ANNUAL_URLS[-1].format(year=year)  # for the error message
        try:
            names: list[str] = []
            for base in EOG_ANNUAL_URLS:
                listing_url = base.format(year=year)
                listing = session.get(listing_url, timeout=60)
                if listing.status_code == 404:
                    continue
                listing.raise_for_status()
                names = re.findall(r'href="([^"]+average_masked[^"]*\.tif\.gz)"', listing.text)
                if names:
                    break
            if not names:
                raise RuntimeError("no *average_masked*.tif.gz link in any version listing")
            # Prefer the plain calendar-year composite over multi-year spans
            # (2012 only exists as 201204-201212, an Apr-Dec partial year).
            name = next((n for n in names if f"_{year}_" in n), names[0])
            print(f"  {year}: downloading {name}")
            fetch(listing_url + name, gz, session=session)
            with gzip.open(gz, "rb") as src, open(global_tif, "wb") as dst:
                shutil.copyfileobj(src, dst, length=1 << 20)
            crop_cities(global_tif, year)
        except Exception as err:  # keep going; report per year
            print(f"  {year}: FAILED ({err}) — browse {listing_url} manually, download "
                  "the *.average_masked.dat.tif.gz, gunzip, and run crop_cities() or "
                  f"place city crops at raw/viirs/<city>/VNL_{year}.tif")
        finally:
            gz.unlink(missing_ok=True)
            global_tif.unlink(missing_ok=True)


def fallback(city_ids: list[str], force: bool) -> None:
    """SPEC section 6 fallback: rebuild the atlas per city from the
    lightpollutionmap.info XYZ tiles (real values, color-quantized)."""
    from common import load_city, load_constants
    from fallback_tiles import build_fallback

    constants = load_constants()
    for city_id in city_ids:
        city = load_city(city_id)
        try:
            build_fallback(constants, city.id, city.bbox, force=force)
        except Exception as err:
            print(f"fallback: {city_id} FAILED ({err}) — the tile server may be "
                  "down; retry later or get the real GeoTIFF (see atlas step).")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--years", nargs="*", type=int, default=list(range(2012, 2025)))
    parser.add_argument("--fallback", nargs="*", metavar="CITY",
                        help="build the atlas from lightpollutionmap.info XYZ tiles "
                             "for these city ids (default: toronto) instead of "
                             "downloading sources")
    parser.add_argument("--toronto-poles", action="store_true",
                        help="fetch the City of Toronto street pole census into "
                             "raw/city/ (input for 15_streetlights.py and 45_detect.py)")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    load_dotenv(PIPELINE_DIR / ".env")
    if args.toronto_poles:
        toronto_poles()
        return
    if args.fallback is not None:
        fallback(args.fallback or ["toronto"], args.force)
        return
    texture()
    atlas()
    viirs(args.years)
    print("\ndone — rerun 10_grid.py/20_trend.py with --force once real rasters are in place.")


if __name__ == "__main__":
    main()
