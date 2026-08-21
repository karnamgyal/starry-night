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
"""
from __future__ import annotations

import argparse
import gzip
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
EOG_TOKEN_URL = "https://eogdata.mines.edu/oauth/token"
EOG_CLIENT_ID = "eogdata_oauth"
EOG_CLIENT_SECRET = "2677ad81-521b-4869-8480-6d05b9e57d48"  # public, from EOG's own docs
EOG_ANNUAL_URL = "https://eogdata.mines.edu/nighttime_light/annual/v22/{year}/"


def fetch(url: str, dest: Path, headers: dict | None = None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with requests.get(url, headers=headers, stream=True, timeout=120) as r:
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


def eog_token() -> str | None:
    user, pw = os.environ.get("EOG_USERNAME"), os.environ.get("EOG_PASSWORD")
    if not user or not pw:
        print("""viirs: EOG_USERNAME / EOG_PASSWORD missing from pipeline/.env
  1. create a free account at https://eogdata.mines.edu/products/register/
  2. put the credentials in pipeline/.env (see .env.example)
  3. rerun: python 00_download.py""")
        return None
    resp = requests.post(EOG_TOKEN_URL, data={
        "client_id": EOG_CLIENT_ID, "client_secret": EOG_CLIENT_SECRET,
        "username": user, "password": pw, "grant_type": "password",
    }, timeout=60)
    if resp.status_code != 200:
        print(f"viirs: EOG login failed ({resp.status_code}) — check the credentials in "
              "pipeline/.env; the account must be activated via the confirmation email.")
        return None
    return resp.json()["access_token"]


def viirs(years: list[int]) -> None:
    missing = [y for y in years if not (RAW / "viirs" / f"VNL_{y}.tif").exists()]
    if not missing:
        return print("viirs: all requested years already present")
    token = eog_token()
    if token is None:
        return
    headers = {"Authorization": f"Bearer {token}"}
    print(f"viirs: {len(missing)} year(s) to fetch — global composites are 1-2 GB each; "
          "10_grid/20_trend read only the city window, so disk is the only cost.")
    for year in missing:
        listing_url = EOG_ANNUAL_URL.format(year=year)
        try:
            listing = requests.get(listing_url, headers=headers, timeout=60)
            listing.raise_for_status()
            names = re.findall(r'href="([^"]+average_masked[^"]*\.tif\.gz)"', listing.text)
            if not names:
                raise RuntimeError("no *average_masked*.tif.gz link in listing")
            gz = RAW / "viirs" / f"VNL_{year}.tif.gz"
            print(f"  {year}: {names[0]}")
            fetch(listing_url + names[0], gz, headers)
            with gzip.open(gz, "rb") as src, open(gz.with_suffix(""), "wb") as dst:
                shutil.copyfileobj(src, dst, length=1 << 20)
            gz.unlink()
            print(f"  {year}: ready at raw/viirs/VNL_{year}.tif")
        except Exception as err:  # keep going; report at the end
            print(f"  {year}: FAILED ({err}) — browse {listing_url} manually, download the "
                  f"*.average_masked.dat.tif.gz file, gunzip, save as raw/viirs/VNL_{year}.tif")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--years", nargs="*", type=int, default=list(range(2012, 2025)))
    args = parser.parse_args()
    load_dotenv(PIPELINE_DIR / ".env")
    texture()
    atlas()
    viirs(args.years)
    print("\ndone — rerun 10_grid.py/20_trend.py with --force once real rasters are in place.")


if __name__ == "__main__":
    main()
