"""NASA Black Marble VNP46A2 Collection 2 client (LAADS API V2).

Retrieves ``DNB_BRDF-Corrected_NTL`` around an observer and returns the
surrounding nighttime-radiance grid used by the Duriscoe 2018 sky-glow model.

Product
-------
VNP46A2 Version 2 — VIIRS/NPP Gap-Filled Lunar BRDF-Adjusted Nighttime
Lights Daily L3 Global ~500 m (15 arc-second linear lat/lon grid).
Archive set 5200, collection ``002``. Units: nW cm^-2 sr^-1.

Duriscoe compatibility
----------------------
TODO(recalibrate-C): Duriscoe 2018 calibrated on NOAA EOG monthly
cloud-free DNB composites, not VNP46A2. Same units (nW cm^-2 sr^-1),
different quantity (daily BRDF/atmosphere-corrected surface NTL).
Search TODO(recalibrate-C) in duriscoe.py. Do not present ALR as
paper-calibrated until C is refit or the NOAA product is used.

Duriscoe et al. (2018) calibrated on NOAA EOG *monthly cloud-free DNB
composites* (stray-light corrected, new-moon, nW cm^-2 sr^-1), not on
NASA Black Marble. VNP46A2 reports the same physical units but is a
different geophysical quantity: daily surface-leaving NTL after lunar
BRDF, atmosphere, and stray-light correction (Román et al. 2018).
See module ``duriscoe`` for the conversion steps that make the two
usable together.
"""

from __future__ import annotations

import datetime as dt
import math
import os
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence
from urllib.parse import urlparse

import numpy as np
import requests

LAADS_API = "https://ladsweb.modaps.eosdis.nasa.gov/api/v2"
PRODUCT = "VNP46A2"
ARCHIVE_SET = 5200
COLLECTION = "002"

# 15 arc-second linear lat/lon grid; 10° × 10° land tiles, 2400 × 2400.
PIXEL_DEG = 15.0 / 3600.0  # 0.004166... °
TILE_DEG = 10.0
TILE_PIXELS = 2400
FILL_NTL = -999.9
QUALITY_FILL = 255

SDS_NTL = "DNB_BRDF-Corrected_NTL"
SDS_GAP = "Gap_Filled_DNB_BRDF-Corrected_NTL"
SDS_QA = "Mandatory_Quality_Flag"
SDS_CLOUD = "QF_Cloud_Mask"
SDS_SNOW = "Snow_Flag"

# Collection 2 Mandatory_Quality_Flag (Black Marble User Guide Table 9).
QA_HIGH = 0
QA_POOR_OUTLIER = 1
QA_POOR_SOLAR = 2
QA_POOR_ECLIPSE = 3
QA_POOR_AURORA = 4
QA_POOR_GLINT = 5

_FILE_TILE_RE = re.compile(
    r"^VNP46A2\.A(\d{7})\.h(\d{2})v(\d{2})\.(\d{3})\.(\d{13})\.h5$"
)


class NasaLaadsError(RuntimeError):
    """LAADS authentication, query, or download failure."""


@dataclass(frozen=True)
class Tile:
    h: int
    v: int

    @property
    def name(self) -> str:
        return f"h{self.h:02d}v{self.v:02d}"

    @property
    def west(self) -> float:
        return -180.0 + self.h * TILE_DEG

    @property
    def east(self) -> float:
        return self.west + TILE_DEG

    @property
    def north(self) -> float:
        return 90.0 - self.v * TILE_DEG

    @property
    def south(self) -> float:
        return self.north - TILE_DEG

    def laads_region(self) -> str:
        return f"[TILE]H{self.h:02d}V{self.v:02d}"


@dataclass
class ViirsRadianceGrid:
    """Subset of VNP46A2 around the observer.

    Unpacking yields ``(radiance, grid_lat, grid_lon)`` so this object
    satisfies the requested ``get_viirs_radiance`` interface.
    """

    radiance: np.ndarray  # nW cm^-2 sr^-1; NaN = no data
    grid_lat: np.ndarray  # pixel-center latitude, degrees
    grid_lon: np.ndarray  # pixel-center longitude, degrees
    quality: np.ndarray  # Mandatory_Quality_Flag; 255 = fill
    cloud_mask: np.ndarray | None = None
    snow_flag: np.ndarray | None = None
    used_gap_fill: np.ndarray | None = None
    observer_lat: float = 0.0
    observer_lon: float = 0.0
    date: dt.date | None = None
    tiles: tuple[str, ...] = ()
    files: tuple[str, ...] = ()
    product: str = PRODUCT
    units: str = "nW cm^-2 sr^-1"
    sds: str = SDS_NTL
    notes: tuple[str, ...] = ()
    # Multiply each pixel contribution after the noise floor (e.g. city-cell
    # area vs native 15″ DNB). Default 1.0 leaves VNP46A2 unchanged.
    contribution_scale: float = 1.0

    def __iter__(self):
        yield self.radiance
        yield self.grid_lat
        yield self.grid_lon


def tile_id(lat: float, lon: float) -> Tile:
    """VIIRS 10° geographic tile containing ``(lat, lon)``.

    ``h = floor((lon + 180) / 10)``, ``v = floor((90 - lat) / 10)``.
    Verified against Black Marble examples (France h18v04; Cabo Rojo, PR).
    """
    if not -90.0 <= lat <= 90.0:
        raise ValueError(f"latitude out of range: {lat}")
    lon = _wrap_lon(lon)
    h = int(math.floor((lon + 180.0) / TILE_DEG))
    v = int(math.floor((90.0 - lat) / TILE_DEG))
    h = min(max(h, 0), 35)
    v = min(max(v, 0), 17)
    return Tile(h, v)


def tiles_covering_bbox(south: float, north: float, west: float, east: float) -> list[Tile]:
    """All 10° tiles that intersect a geographic bounding box."""
    if south > north:
        raise ValueError("south must be <= north")
    west = _wrap_lon(west)
    east = _wrap_lon(east)
    lats = np.linspace(south, north, num=max(3, int((north - south) / 4) + 2))
    if west <= east:
        lons = np.linspace(west, east, num=max(3, int((east - west) / 4) + 2))
    else:
        # dateline wrap
        west_arm = np.linspace(west, 180.0, num=4)
        east_arm = np.linspace(-180.0, east, num=4)
        lons = np.concatenate([west_arm, east_arm])
    seen: dict[tuple[int, int], Tile] = {}
    for lat in lats:
        for lon in lons:
            t = tile_id(float(lat), float(lon))
            seen[(t.h, t.v)] = t
    # also the four corners exactly
    for lat in (south, north):
        for lon in (west, east):
            t = tile_id(lat, lon)
            seen[(t.h, t.v)] = t
    return sorted(seen.values(), key=lambda t: (t.v, t.h))


def bbox_from_radius(lat: float, lon: float, radius_km: float) -> tuple[float, float, float, float]:
    """(south, north, west, east) covering a geodesic radius around the observer."""
    if radius_km <= 0:
        raise ValueError("radius_km must be positive")
    dlat = radius_km / 111.32
    coslat = max(math.cos(math.radians(lat)), 0.05)
    dlon = radius_km / (111.32 * coslat)
    south = max(-90.0, lat - dlat)
    north = min(90.0, lat + dlat)
    west = _wrap_lon(lon - dlon)
    east = _wrap_lon(lon + dlon)
    return south, north, west, east


def get_viirs_radiance(
    lat: float,
    lon: float,
    date: str | dt.date | dt.datetime | None = None,
    radius_km: float = 50.0,
    *,
    token: str | None = None,
    cache_dir: str | os.PathLike[str] | None = None,
    use_gap_fill: bool = True,
    timeout_s: float = 60.0,
) -> ViirsRadianceGrid:
    """Download VNP46A2 and extract the radiance neighborhood.

    Parameters
    ----------
    lat, lon
        Observer geodetic coordinates, WGS84 degrees.
    date
        Observation date (``YYYY-MM-DD``). ``None`` or ``"latest"`` uses the
        newest VNP46A2 day LAADS lists (then walks back if a tile is missing).
    radius_km
        Half-width of the extracted window. Duriscoe 2018 uses 300 km as the
        radius of influence; 50 km is a practical default for a first fetch.
    token
        LAADS download token. Defaults to ``NASA_LAADS_TOKEN``.
    use_gap_fill
        Where ``DNB_BRDF-Corrected_NTL`` is fill, substitute
        ``Gap_Filled_DNB_BRDF-Corrected_NTL`` (historical high-quality
        retrieval). Recommended for sky-glow, which needs a complete source map.

    Returns
    -------
    ViirsRadianceGrid
        Unpacks as ``(radiance_grid, grid_lat, grid_lon)``. Radiance is in
        nW cm^-2 sr^-1. Fill / no-data pixels are NaN. No Duriscoe noise
        floor is applied here — that belongs to the sky-glow step.
    """
    lon = _wrap_lon(lon)
    token = token or os.environ.get("NASA_LAADS_TOKEN")
    if not token:
        raise NasaLaadsError(
            "NASA_LAADS_TOKEN is not set. Generate an Earthdata token at "
            "https://urs.earthdata.nasa.gov/users/tokens "
            "and export it as NASA_LAADS_TOKEN."
        )
    cache = Path(cache_dir) if cache_dir else _default_cache_dir()
    cache.mkdir(parents=True, exist_ok=True)

    south, north, west, east = bbox_from_radius(lat, lon, radius_km)
    tiles = tiles_covering_bbox(south, north, west, east)
    if not tiles:
        raise NasaLaadsError(f"no VNP46A2 tiles cover ({lat}, {lon})")

    using_latest = _is_latest_date(date)
    home = tile_id(lat, lon)
    if using_latest:
        day = latest_date_for_tile(home, token=token, timeout_s=timeout_s)
    else:
        day = _as_date(date)

    files: list[dict] = []
    local_paths: list[Path] = []
    skipped: list[str] = []
    for tile in tiles:
        try:
            meta = query_tile_file(tile, day, token=token, timeout_s=timeout_s)
        except NasaLaadsError:
            if tile.h == home.h and tile.v == home.v:
                raise
            skipped.append(tile.name)
            continue
        files.append(meta)
        local_paths.append(
            download_file(meta, cache / meta["name"], token=token, timeout_s=timeout_s)
        )
    if not local_paths:
        raise NasaLaadsError(
            f"No VNP46A2 files for ({lat}, {lon}) on {day.isoformat()}."
        )

    scene = mosaic_tiles(
        local_paths,
        south=south,
        north=north,
        west=west,
        east=east,
        use_gap_fill=use_gap_fill,
    )
    notes = [
        "VNP46A2 Collection 2 DNB_BRDF-Corrected_NTL, units nW cm^-2 sr^-1.",
        "Duriscoe 2018 calibrated on NOAA EOG monthly DNB composites, not Black Marble.",
        "Apply duriscoe.prepare_radiance() before summing sky-glow contributions.",
    ]
    if using_latest:
        notes.append(
            f"NASA date {day.isoformat()} is the latest VNP46A2 night with a file "
            f"for tile {home.name} (recent days are often still processing)."
        )
    if skipped:
        notes.append(f"Neighbor tiles missing on that night and skipped: {', '.join(skipped)}.")
    if use_gap_fill:
        notes.append(
            "Gap_Filled_DNB_BRDF-Corrected_NTL substituted where the daily retrieval is fill."
        )
    scene.observer_lat = lat
    scene.observer_lon = lon
    scene.date = day
    used = []
    for path in local_paths:
        match = _FILE_TILE_RE.match(path.name)
        if match:
            used.append(f"h{int(match.group(2)):02d}v{int(match.group(3)):02d}")
    scene.tiles = tuple(used)
    scene.files = tuple(p.name for p in local_paths)
    scene.notes = tuple(notes)
    return scene


def available_dates(*, token: str, timeout_s: float = 60.0) -> list[dt.date]:
    """VNP46A2 days LAADS currently lists for Collection 2 (newest last)."""
    url = f"{LAADS_API}/measurements/availability/{PRODUCT}"
    payload = _laads_get_json(url, params={"formats": "json"}, token=token, timeout_s=timeout_s)
    block = payload.get(PRODUCT) or payload
    rows = (block.get("availability") or {}).get(str(ARCHIVE_SET)) or []
    dates: list[dt.date] = []
    for row in rows:
        raw = row.get("DataDate")
        if not raw or int(row.get("NFilesProduced") or 0) <= 0:
            continue
        dates.append(dt.date.fromisoformat(str(raw)[:10]))
    dates.sort()
    return dates


def latest_date_for_tile(
    tile: Tile,
    *,
    token: str,
    timeout_s: float = 60.0,
    lookback_days: int = 120,
) -> dt.date:
    """Newest calendar night that actually has this tile (not the incomplete production list)."""
    today = dt.date.today()
    for i in range(1, lookback_days + 1):
        day = today - dt.timedelta(days=i)
        try:
            query_tile_file(tile, day, token=token, timeout_s=timeout_s)
            return day
        except NasaLaadsError:
            continue
    raise NasaLaadsError(
        f"No {PRODUCT} file for {tile.name} in the last {lookback_days} days. "
        "NASA may still be processing, or this tile is ocean/unused."
    )


def latest_available_date(*, token: str | None = None, timeout_s: float = 60.0) -> dt.date:
    """Latest night in LAADS's short production window — often incomplete. Prefer latest_date_for_tile."""
    token = token or os.environ.get("NASA_LAADS_TOKEN")
    if not token:
        raise NasaLaadsError("NASA_LAADS_TOKEN is not set.")
    days = available_dates(token=token, timeout_s=timeout_s)
    if not days:
        raise NasaLaadsError("LAADS listed no VNP46A2 dates.")
    return days[-1]


def _is_latest_date(value: str | dt.date | dt.datetime | None) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip().lower() in ("", "latest"):
        return True
    return False


def query_tile_file(
    tile: Tile,
    day: dt.date,
    *,
    token: str,
    timeout_s: float = 60.0,
) -> dict:
    """Find the Collection 2 VNP46A2 granule for one tile and date via API V2."""
    yoy = f"{day.year:04d}-{day.timetuple().tm_yday:03d}"
    params = {
        "products": PRODUCT,
        "archiveSets": str(ARCHIVE_SET),
        "temporalRanges": f"{yoy}..{yoy}",
        "regions": tile.laads_region(),
        "formats": "json",
    }
    url = f"{LAADS_API}/content/details"
    payload = _laads_get_json(url, params=params, token=token, timeout_s=timeout_s)
    content = payload.get("content") or []
    candidates = [
        item
        for item in content
        if item.get("resourceType") == "File"
        and str(item.get("name", "")).endswith(".h5")
        and f".{COLLECTION}." in str(item.get("name", ""))
        and f".{tile.name}." in str(item.get("name", ""))
    ]
    if not candidates:
        # Some queries return the file even without the collection token in-filter.
        candidates = [
            item
            for item in content
            if item.get("resourceType") == "File"
            and f".{tile.name}." in str(item.get("name", ""))
        ]
    if not candidates:
        raise NasaLaadsError(
            f"No {PRODUCT} {COLLECTION} file for {tile.name} on {day.isoformat()} "
            f"(LAADS returned {len(content)} item(s))."
        )
    candidates.sort(key=lambda item: item.get("mtime") or 0, reverse=True)
    return candidates[0]


_AUTH_HELP = """
Could not download the NASA file. The old LAADS "app key" page is gone.
Use a free Earthdata token instead (you may already have one):

  1. Log in at https://urs.earthdata.nasa.gov
  2. Click "Generate Token" at the top of the profile, or open:
     https://urs.earthdata.nasa.gov/users/tokens
     Show Token / Generate Token, copy it
  3. In the SAME browser, open https://ladsweb.modaps.eosdis.nasa.gov/
     and click Allow if NASA asks you to authorize LAADS
  4. PowerShell:
     $env:NASA_LAADS_TOKEN = "paste-the-earthdata-token"

Do not paste tokens into chat. Revoke leaked ones at
https://urs.earthdata.nasa.gov/users/tokens
""".strip()


def download_file(
    meta: dict,
    dest: Path,
    *,
    token: str,
    timeout_s: float = 60.0,
) -> Path:
    """Download a granule to ``dest``, skipping if a complete cached copy exists."""
    expected_size = int(meta.get("size") or 0)
    if dest.exists() and (expected_size == 0 or dest.stat().st_size == expected_size):
        return dest
    name = str(meta.get("name") or "")
    urls = _download_urls(meta)
    tmp = dest.with_suffix(dest.suffix + ".part")
    dest.parent.mkdir(parents=True, exist_ok=True)
    last_error: Exception | None = None
    for url in urls:
        try:
            _stream_download(url, tmp, token=token, timeout_s=timeout_s)
            break
        except (NasaLaadsError, requests.RequestException) as exc:
            last_error = exc
            continue
    else:
        raise NasaLaadsError(f"Download failed for {name}: {last_error}\n\n{_AUTH_HELP}")
    got_size = tmp.stat().st_size
    if expected_size and got_size != expected_size:
        tmp.unlink(missing_ok=True)
        raise NasaLaadsError(
            f"Download size mismatch for {name}: got {got_size}, expected {expected_size}"
        )
    tmp.replace(dest)
    return dest


def _download_urls(meta: dict) -> list[str]:
    name = str(meta["name"])
    urls: list[str] = []
    match = _FILE_TILE_RE.match(name)
    if match:
        yoy = match.group(1)  # YYYYDDD
        year, doy = yoy[:4], yoy[4:]
        urls.append(
            f"https://ladsweb.modaps.eosdis.nasa.gov/archive/allData/{ARCHIVE_SET}/"
            f"{PRODUCT}/{year}/{doy}/{name}"
        )
    urls.extend(
        [
            meta.get("downloadsLink") or "",
            f"{LAADS_API}/content/archives/{name}",
        ]
    )
    seen: list[str] = []
    for url in urls:
        if url and url not in seen:
            seen.append(url)
    return seen


class _EarthdataSession(requests.Session):
    """Keep the Bearer token when NASA redirects through urs.earthdata.nasa.gov.

    Plain ``requests.Session`` strips ``Authorization`` on any host change, so
    LAADS → Earthdata comes back as an HTML login page. This matches NASA's
    documented ``SessionWithHeaderRedirection`` pattern.
    """

    AUTH_HOST = "urs.earthdata.nasa.gov"

    def rebuild_auth(self, prepared_request, response):  # noqa: ANN001
        headers = prepared_request.headers
        if "Authorization" not in headers:
            return
        original = urlparse(response.request.url)
        redirect = urlparse(prepared_request.url)
        if (
            original.hostname != redirect.hostname
            and redirect.hostname != self.AUTH_HOST
            and original.hostname != self.AUTH_HOST
        ):
            del headers["Authorization"]


def _stream_download(url: str, dest: Path, *, token: str, timeout_s: float) -> None:
    session = _EarthdataSession()
    session.headers.update(_download_headers(token))
    with session.get(url, stream=True, timeout=timeout_s, allow_redirects=True) as response:
        content_type = (response.headers.get("Content-Type") or "").lower()
        final = response.url or url
        if response.status_code in (401, 403):
            raise NasaLaadsError(f"HTTP {response.status_code} from {final}\n\n{_AUTH_HELP}")
        if "text/html" in content_type or "oauth/authorize" in final:
            raise NasaLaadsError(
                f"Got a login page instead of a data file "
                f"(HTTP {response.status_code}, {final}).\n\n{_AUTH_HELP}"
            )
        response.raise_for_status()
        with open(dest, "wb") as handle:
            for chunk in response.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    handle.write(chunk)


def _download_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "*/*",
    }


def mosaic_tiles(
    paths: Sequence[Path],
    *,
    south: float,
    north: float,
    west: float,
    east: float,
    use_gap_fill: bool = True,
) -> ViirsRadianceGrid:
    """Read one or more HDF5 tiles and mosaic them onto the 15-arcsec grid."""
    # Snap the window onto the global 15-arcsec origin (90 N, 180 W).
    row0 = _lat_to_global_row(north)
    row1 = _lat_to_global_row(south)
    # row increases southward; ensure row1 > row0
    if row1 <= row0:
        row1 = row0 + 1
    if west > east:
        # Dateline wrap — split into two windows. Rare for ≤300 km.
        left = mosaic_tiles(
            paths, south=south, north=north, west=west, east=180.0, use_gap_fill=use_gap_fill
        )
        right = mosaic_tiles(
            paths, south=south, north=north, west=-180.0, east=east, use_gap_fill=use_gap_fill
        )
        return _concat_lon(left, right)

    col0 = _lon_to_global_col(west)
    col1 = _lon_to_global_col(east)
    if col1 <= col0:
        col1 = col0 + 1

    n_row = row1 - row0
    n_col = col1 - col0
    radiance = np.full((n_row, n_col), np.nan, dtype=np.float64)
    quality = np.full((n_row, n_col), QUALITY_FILL, dtype=np.uint16)
    cloud = np.full((n_row, n_col), np.uint16(65535), dtype=np.uint16)
    snow = np.full((n_row, n_col), QUALITY_FILL, dtype=np.uint16)
    used_gap = np.zeros((n_row, n_col), dtype=bool)
    have_cloud = False
    have_snow = False

    for path in paths:
        tile = _tile_from_filename(path.name)
        extracted = read_vnp46a2(path, use_gap_fill=use_gap_fill)
        tile_row0 = _lat_to_global_row(tile.north)
        tile_col0 = _lon_to_global_col(tile.west)

        src_r0 = max(0, row0 - tile_row0)
        src_c0 = max(0, col0 - tile_col0)
        src_r1 = min(TILE_PIXELS, row1 - tile_row0)
        src_c1 = min(TILE_PIXELS, col1 - tile_col0)
        if src_r0 >= src_r1 or src_c0 >= src_c1:
            continue
        dst_r0 = src_r0 + tile_row0 - row0
        dst_c0 = src_c0 + tile_col0 - col0
        dst_r1 = dst_r0 + (src_r1 - src_r0)
        dst_c1 = dst_c0 + (src_c1 - src_c0)

        radiance[dst_r0:dst_r1, dst_c0:dst_c1] = extracted["radiance"][src_r0:src_r1, src_c0:src_c1]
        quality[dst_r0:dst_r1, dst_c0:dst_c1] = extracted["quality"][src_r0:src_r1, src_c0:src_c1]
        if extracted["cloud"] is not None:
            have_cloud = True
            cloud[dst_r0:dst_r1, dst_c0:dst_c1] = extracted["cloud"][src_r0:src_r1, src_c0:src_c1]
        if extracted["snow"] is not None:
            have_snow = True
            snow[dst_r0:dst_r1, dst_c0:dst_c1] = extracted["snow"][src_r0:src_r1, src_c0:src_c1]
        used_gap[dst_r0:dst_r1, dst_c0:dst_c1] = extracted["used_gap"][src_r0:src_r1, src_c0:src_c1]

    rows = np.arange(row0, row1)
    cols = np.arange(col0, col1)
    grid_lat = 90.0 - (rows + 0.5) * PIXEL_DEG
    grid_lon = -180.0 + (cols + 0.5) * PIXEL_DEG
    lat2d, lon2d = np.meshgrid(grid_lat, grid_lon, indexing="ij")
    return ViirsRadianceGrid(
        radiance=radiance,
        grid_lat=lat2d,
        grid_lon=lon2d,
        quality=quality.astype(np.uint8, copy=False),
        cloud_mask=cloud if have_cloud else None,
        snow_flag=snow.astype(np.uint8, copy=False) if have_snow else None,
        used_gap_fill=used_gap,
    )


def read_vnp46a2(path: Path, *, use_gap_fill: bool = True) -> dict[str, np.ndarray | None]:
    """Open one VNP46A2 HDF5 file and return full-tile arrays."""
    import h5py

    with h5py.File(path, "r") as h5:
        ntl = _read_sds(h5, SDS_NTL)
        radiance = _decode_ntl(ntl)
        gap = None
        if use_gap_fill:
            try:
                gap = _decode_ntl(_read_sds(h5, SDS_GAP))
            except KeyError:
                gap = None
        try:
            quality = np.asarray(_read_sds(h5, SDS_QA), dtype=np.uint16)
        except KeyError:
            quality = np.full(radiance.shape, QA_HIGH, dtype=np.uint16)
        cloud = None
        snow = None
        try:
            cloud = np.asarray(_read_sds(h5, SDS_CLOUD), dtype=np.uint16)
        except KeyError:
            pass
        try:
            snow = np.asarray(_read_sds(h5, SDS_SNOW), dtype=np.uint16)
        except KeyError:
            pass

    used_gap = np.zeros(radiance.shape, dtype=bool)
    if gap is not None:
        missing = ~np.isfinite(radiance)
        fillable = missing & np.isfinite(gap)
        radiance = np.where(fillable, gap, radiance)
        used_gap = fillable
    return {
        "radiance": radiance,
        "quality": quality,
        "cloud": cloud,
        "snow": snow,
        "used_gap": used_gap,
    }


def _decode_ntl(dataset) -> np.ndarray:
    """Apply scale/offset and map fill to NaN. Collection 2 is float32, scale 1.0.

    Collection 1 stored uint16 with scale_factor 0.1 and fill 65535. Both are
    handled so a mixed cache does not silently mis-scale.
    """
    raw = np.array(dataset)
    fill = _attr(dataset, "_FillValue", FILL_NTL)
    scale = float(_attr(dataset, "scale_factor", 1.0))
    offset = float(_attr(dataset, "add_offset", 0.0))
    data = raw.astype(np.float64, copy=False)
    is_fill = ~np.isfinite(data)
    if fill is not None:
        is_fill |= np.isclose(data, float(np.array(fill).reshape(-1)[0]), equal_nan=False)
    # Collection 1 unsigned fill.
    if np.issubdtype(raw.dtype, np.integer):
        is_fill |= raw == 65535
    data = data * scale + offset
    data[is_fill] = np.nan
    data[data < 0] = np.nan
    return data


def _read_sds(h5, name: str):
    path = _find_dataset(h5, name)
    if path is None:
        raise KeyError(f"SDS {name!r} not found in {h5.filename}")
    return h5[path]


def _find_dataset(h5, name: str) -> str | None:
    matches: list[str] = []

    def visitor(path, obj):
        if path.rsplit("/", 1)[-1] == name and hasattr(obj, "shape"):
            matches.append(path)

    h5.visititems(visitor)
    if not matches:
        return None
    # Prefer the HDF-EOS grid path if several exist.
    matches.sort(key=lambda p: ("GRIDS" not in p, len(p)))
    return matches[0]


def _attr(dataset, key: str, default):
    if key in dataset.attrs:
        value = dataset.attrs[key]
        if isinstance(value, bytes):
            value = value.decode("ascii", errors="ignore")
        return value
    return default


def _laads_get_json(url: str, *, params: dict, token: str, timeout_s: float) -> dict:
    headers = _auth_headers(token)
    last_error: Exception | None = None
    for attempt in range(4):
        try:
            response = requests.get(url, params=params, headers=headers, timeout=timeout_s)
            if response.status_code in (401, 403):
                raise NasaLaadsError(
                    f"LAADS query unauthorized (HTTP {response.status_code}). "
                    "Check NASA_LAADS_TOKEN."
                )
            if response.status_code == 429 or 500 <= response.status_code < 600:
                time.sleep(1.5 * (attempt + 1))
                last_error = NasaLaadsError(f"LAADS HTTP {response.status_code}: {response.text[:200]}")
                continue
            response.raise_for_status()
            return response.json()
        except NasaLaadsError:
            raise
        except (requests.RequestException, ValueError) as exc:
            last_error = exc
            time.sleep(1.5 * (attempt + 1))
    raise NasaLaadsError(f"LAADS query failed: {last_error}")


def _auth_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "X-Requested-With": "XMLHttpRequest",
        "Accept": "application/json",
    }


def _as_date(value: str | dt.date | dt.datetime) -> dt.date:
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    text = str(value).strip()
    for fmt in ("%Y-%m-%d", "%Y%m%d", "%Y-%j"):
        try:
            return dt.datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"unrecognized date: {value!r} (use YYYY-MM-DD)")


def _wrap_lon(lon: float) -> float:
    return ((lon + 180.0) % 360.0) - 180.0


def _lat_to_global_row(lat: float) -> int:
    """Row index of the 15-arcsec cell whose *north* edge is nearest ``lat`` from above."""
    # row 0 north edge = 90°; row r covers (90 - (r+1)*res, 90 - r*res]
    lat = min(max(lat, -90.0), 90.0)
    return int(math.floor((90.0 - lat) / PIXEL_DEG + 1e-12))


def _lon_to_global_col(lon: float) -> int:
    lon = _wrap_lon(lon)
    return int(math.floor((lon + 180.0) / PIXEL_DEG + 1e-12))


def _tile_from_filename(name: str) -> Tile:
    match = _FILE_TILE_RE.match(name)
    if not match:
        raise NasaLaadsError(f"cannot parse VNP46A2 filename: {name}")
    return Tile(h=int(match.group(2)), v=int(match.group(3)))


def _concat_lon(left: ViirsRadianceGrid, right: ViirsRadianceGrid) -> ViirsRadianceGrid:
    radiance = np.concatenate([left.radiance, right.radiance], axis=1)
    grid_lat = np.concatenate([left.grid_lat, right.grid_lat], axis=1)
    grid_lon = np.concatenate([left.grid_lon, right.grid_lon], axis=1)
    quality = np.concatenate([left.quality, right.quality], axis=1)
    cloud = None
    if left.cloud_mask is not None and right.cloud_mask is not None:
        cloud = np.concatenate([left.cloud_mask, right.cloud_mask], axis=1)
    snow = None
    if left.snow_flag is not None and right.snow_flag is not None:
        snow = np.concatenate([left.snow_flag, right.snow_flag], axis=1)
    used = None
    if left.used_gap_fill is not None and right.used_gap_fill is not None:
        used = np.concatenate([left.used_gap_fill, right.used_gap_fill], axis=1)
    return ViirsRadianceGrid(
        radiance=radiance,
        grid_lat=grid_lat,
        grid_lon=grid_lon,
        quality=quality,
        cloud_mask=cloud,
        snow_flag=snow,
        used_gap_fill=used,
    )


def _default_cache_dir() -> Path:
    env = os.environ.get("VIIRS_CACHE_DIR")
    if env:
        return Path(env)
    return Path(__file__).resolve().parent / ".cache"


def main(argv: Iterable[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Fetch VNP46A2 radiance around a point")
    parser.add_argument("--lat", type=float, required=True)
    parser.add_argument("--lon", type=float, required=True)
    parser.add_argument("--date", required=True, help="YYYY-MM-DD")
    parser.add_argument("--radius-km", type=float, default=50.0)
    parser.add_argument("--no-gap-fill", action="store_true")
    args = parser.parse_args(list(argv) if argv is not None else None)

    grid = get_viirs_radiance(
        args.lat,
        args.lon,
        args.date,
        radius_km=args.radius_km,
        use_gap_fill=not args.no_gap_fill,
    )
    finite = np.isfinite(grid.radiance)
    print(f"tiles: {', '.join(grid.tiles) or '(none)'}")
    print(f"files: {', '.join(grid.files)}")
    print(f"shape: {grid.radiance.shape}")
    print(f"valid pixels: {int(finite.sum())} / {grid.radiance.size}")
    if finite.any():
        print(
            "radiance nW cm^-2 sr^-1: "
            f"min={grid.radiance[finite].min():.3f}  "
            f"median={np.median(grid.radiance[finite]):.3f}  "
            f"max={grid.radiance[finite].max():.3f}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
