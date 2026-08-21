"""SPEC section 6 fallback: build a city atlas GeoTIFF from the colored XYZ
tiles that lightpollutionmap.info serves for the Falchi 2015 World Atlas.

Tiles are fetched for the city bbox, mosaicked in Web Mercator, each pixel's
color is inverted to a brightness ratio via the legend anchors in
constants.yaml, and the result is reprojected to EPSG:4326 at
raw/atlas/fallback_<city>.tif. Coarser than the real GeoTIFF (colors quantize
to legend anchors) — 10_grid.py prefers the real file when it exists.
"""
from __future__ import annotations

import io
import math
from pathlib import Path

import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject

from common import PIPELINE_DIR

TILE_SIZE = 256
WEB_MERCATOR_MAX = 20037508.342789244  # metres, EPSG:3857 extent
# The tile server rejects python-requests' default UA.
HEADERS = {"User-Agent": "starry-night-hackathon/1.0 (atlas fallback, ~12 tiles/run)"}


def _tile_of(lng: float, lat: float, zoom: int) -> tuple[int, int]:
    n = 2**zoom
    x = int((lng + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    y = int((1.0 - math.log(math.tan(lat_r) + 1.0 / math.cos(lat_r)) / math.pi) / 2.0 * n)
    return min(x, n - 1), min(max(y, 0), n - 1)


def _fetch_mosaic(fallback_cfg: dict, bbox, zoom: int) -> tuple[np.ndarray, tuple]:
    """Download the tile block covering bbox; return (H, W, 3) RGB mosaic and
    its Web Mercator bounds."""
    west, south, east, north = bbox
    x0, y0 = _tile_of(west, north, zoom)   # y grows southward in XYZ
    x1, y1 = _tile_of(east, south, zoom)
    n = 2**zoom
    mosaic = np.zeros(((y1 - y0 + 1) * TILE_SIZE, (x1 - x0 + 1) * TILE_SIZE, 3), np.uint8)
    total = (x1 - x0 + 1) * (y1 - y0 + 1)
    print(f"fallback: fetching {total} tiles at z{zoom}…")
    for x in range(x0, x1 + 1):
        for y in range(y0, y1 + 1):
            tile_y = (n - 1 - y) if fallback_cfg["tile_scheme"] == "tms" else y
            url = fallback_cfg["tile_url"].format(z=zoom, x=x, y=tile_y)
            resp = requests.get(url, headers=HEADERS, timeout=60)
            resp.raise_for_status()
            img = Image.open(io.BytesIO(resp.content)).convert("RGB")
            mosaic[(y - y0) * TILE_SIZE:(y - y0 + 1) * TILE_SIZE,
                   (x - x0) * TILE_SIZE:(x - x0 + 1) * TILE_SIZE] = np.asarray(img)
    tile_m = 2 * WEB_MERCATOR_MAX / n
    merc_bounds = (-WEB_MERCATOR_MAX + x0 * tile_m,             # left
                   WEB_MERCATOR_MAX - (y1 + 1) * tile_m,        # bottom
                   -WEB_MERCATOR_MAX + (x1 + 1) * tile_m,       # right
                   WEB_MERCATOR_MAX - y0 * tile_m)              # top
    return mosaic, merc_bounds


def _colors_to_ratio(mosaic: np.ndarray, ramp: list[dict]) -> np.ndarray:
    """Invert the continuous legend gradient: project each pixel color onto the
    ramp polyline (segments between anchors) and log-interpolate the ratio, so
    severity stays continuous instead of snapping to legend bins."""
    anchors = np.array([a["rgb"] for a in ramp], dtype=np.float32)      # (K, 3)
    log_r = np.log(np.array([a["ratio"] for a in ramp], dtype=np.float32))
    flat = mosaic.reshape(-1, 3).astype(np.float32)                      # (N, 3)
    seg_a, seg_b = anchors[:-1], anchors[1:]                             # (K-1, 3)
    seg_v = seg_b - seg_a
    seg_len2 = np.maximum((seg_v**2).sum(axis=1), 1e-9)
    # t of the closest point on each segment, per pixel: (N, K-1)
    diff = flat[:, None, :] - seg_a[None, :, :]
    t = np.clip((diff * seg_v[None, :, :]).sum(axis=2) / seg_len2, 0.0, 1.0)
    closest = seg_a[None, :, :] + t[:, :, None] * seg_v[None, :, :]
    dist2 = ((flat[:, None, :] - closest) ** 2).sum(axis=2)
    best = dist2.argmin(axis=1)                                          # (N,)
    t_best = t[np.arange(len(flat)), best]
    values = np.exp(log_r[best] + t_best * (log_r[best + 1] - log_r[best]))
    return values.astype(np.float32).reshape(mosaic.shape[:2])


def build_fallback(constants: dict, city_id: str, bbox, force: bool = False) -> Path:
    out = PIPELINE_DIR / constants["rasters"]["atlas_fallback"].format(city=city_id)
    if out.exists() and not force:
        print(f"fallback: {out.name} already present")
        return out
    cfg = constants["fallback"]
    mosaic, merc_bounds = _fetch_mosaic(cfg, bbox, int(cfg["zoom"]))
    values = _colors_to_ratio(mosaic, cfg["color_ramp"])

    src_transform = from_bounds(*merc_bounds, values.shape[1], values.shape[0])
    dst = np.zeros_like(values)
    west, south, east, north = bbox
    dst_transform = from_bounds(west, south, east, north, values.shape[1], values.shape[0])
    reproject(values, dst, src_transform=src_transform, src_crs="EPSG:3857",
              dst_transform=dst_transform, dst_crs="EPSG:4326",
              resampling=Resampling.bilinear)

    out.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(out, "w", driver="GTiff", height=dst.shape[0], width=dst.shape[1],
                       count=1, dtype="float32", crs="EPSG:4326",
                       transform=dst_transform) as f:
        f.write(dst.astype(np.float32), 1)
    print(f"fallback: wrote {out.relative_to(PIPELINE_DIR)} "
          f"{dst.shape[1]}x{dst.shape[0]} (ratio {dst.min():.3f}..{dst.max():.1f})")
    return out
