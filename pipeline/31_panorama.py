"""Street View Static tiles -> one north-aligned equirectangular panorama.

  python 31_panorama.py <city> [--zone ID] [--force] [--width 2048]

WHY STITCH AT ALL. Google has no endpoint that returns a sphere. The Static API
returns flat perspective (gnomonic) images only, and the tile servers that do
serve spheres are off-limits under the Maps Platform terms. So a panorama here
is several Static API frames reprojected onto one equirectangular canvas.

WHY THE RESULT IS EXACT, NOT FITTED. `heading` on the Static API is TRUE COMPASS
degrees. Verified empirically against a street whose bearing was measured at
73.0 deg from consecutive pano positions: frames at heading 0/180 show building
facades and frames at 90/270 show the road receding, with the vanishing point
17 deg left of centre in both -- exactly what compass heading predicts and the
opposite of what a camera-relative heading would give. So x = azimuth is a
formula, not a registration, and a star's alt/az lands on a known pixel.

WHAT COMES OUT
  zones/<id>/pano.jpg   equirectangular, x = 0 is due NORTH, x grows eastward
  zones/<id>/pano.json  the geometry + provenance the web side needs to place
                        stars, and the attribution Google requires on display

Attribution is not optional: Street View imagery must be displayed with its
copyright line, so it is captured here and travels with the image.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

from common import DATA_DIR, PIPELINE_DIR

try:
    from dotenv import load_dotenv
except ImportError:  # keep the failure legible rather than a stack trace
    def load_dotenv(path):  # type: ignore[misc]
        if os.path.exists(path):
            for line in open(path, encoding="utf-8"):
                if "=" in line and not line.strip().startswith("#"):
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.split("#")[0].strip())

META_URL = "https://maps.googleapis.com/maps/api/streetview/metadata"
IMAGE_URL = "https://maps.googleapis.com/maps/api/streetview"

# 640x640 is the ceiling on the standard plan. Square frames mean the vertical
# field of view equals the horizontal one, which keeps the geometry simple.
TILE_PX = 640
TILE_FOV = 90.0

# RESOLUTION COMES FROM NARROWER TILES, NOT BIGGER ONES. 640x640 is the Static
# API's hard ceiling on every plan, so the only way to get more detail is to
# cover less angle per frame:
#
#   fov 90 -> 640/90  =  7.1 px/degree -> a 2560 px panorama
#   fov 45 -> 640/45  = 14.2 px/degree -> a 5120 px panorama
#
# The viewer magnifies whatever it gets (a 75 deg field on a 1900 px screen
# wants ~25 px/degree), so this is the single biggest lever on how the result
# actually looks. The cost is linear in tile count: fov 45 is about 25 frames,
# roughly $0.18 a panorama.
DEFAULT_TILE_FOV = 90.0

# Fraction of a tile that must overlap its neighbour. Enough for the feathered
# blend to have something to work with, and enough that a geometry error shows
# up as a visible seam instead of hiding inside a butt joint.
OVERLAP = 0.3

# Only the upper hemisphere is captured -- that is where the sky is, and every
# extra frame is another API call.
BOTTOM_ALT = -20.0

# Feather width at the tile edge, as a fraction of the half-field. Blending
# across a band rather than switching at a hard boundary is what stops the
# exposure difference between neighbouring frames reading as a vertical stripe.
FEATHER = 0.25


def capture_plan(tile_fov: float = DEFAULT_TILE_FOV) -> list[dict]:
    """Rows of overlapping frames covering BOTTOM_ALT..zenith.

    Rows step by less than a full tile so neighbours overlap vertically as well
    as horizontally; the zenith is closed with one wide frame, because a narrow
    one there would need many headings to cover a cone that a single fov-90
    frame covers outright.
    """
    step = tile_fov * (1.0 - OVERLAP)
    plan: list[dict] = []

    pitch = BOTTOM_ALT + tile_fov / 2          # lowest row, bottom edge at BOTTOM_ALT
    while pitch - tile_fov / 2 < 70.0:
        per_row = max(4, math.ceil(360.0 / step))
        for i in range(per_row):
            plan.append({"heading": round(i * 360.0 / per_row, 2),
                         "pitch": round(pitch, 2), "fov": tile_fov})
        pitch += step

    plan.append({"heading": 0.0, "pitch": 90.0, "fov": 90.0})   # zenith cap
    return plan


def fetch(url: str, params: dict) -> bytes:
    with urllib.request.urlopen(url + "?" + urllib.parse.urlencode(params), timeout=60) as r:
        return r.read()


def direction_grid(width: int, height: int, center_alt: float, vfov: float):
    """Unit vectors (East, North, Up) for every pixel of the equirect canvas.

    Equirectangular means both axes are linear in angle, which is exactly why
    it is the right canvas: a star's azimuth and altitude map straight to x and
    y with no projection to undo at draw time.
    """
    top = center_alt + vfov / 2
    az = (np.arange(width) + 0.5) / width * 360.0          # x = 0 is due north
    alt = top - (np.arange(height) + 0.5) / height * vfov
    az_r = np.radians(az)[None, :]
    alt_r = np.radians(alt)[:, None]
    ca = np.cos(alt_r)
    return np.stack([ca * np.sin(az_r) * np.ones_like(az_r),
                     ca * np.cos(az_r) * np.ones_like(az_r),
                     np.sin(alt_r) * np.ones_like(az_r)], axis=-1)


def camera_basis(heading: float, pitch: float):
    """Forward/right/up for a Street View frame, in (East, North, Up).

    Right is horizontal by construction, which matches how the Static API
    frames are oriented: pitch tilts the camera but does not roll it.
    """
    h, p = math.radians(heading), math.radians(pitch)
    forward = np.array([math.sin(h) * math.cos(p), math.cos(h) * math.cos(p), math.sin(p)])
    right = np.array([math.cos(h), -math.sin(h), 0.0])
    up = np.cross(right, forward)
    return forward, right, up / np.linalg.norm(up)


def sample_tile(dirs: np.ndarray, tile: np.ndarray, heading: float, pitch: float, fov: float):
    """Project every canvas direction into one perspective frame.

    Returns the sampled colour and a blend weight; weight 0 means this frame
    does not see that direction at all.
    """
    ht, wd = tile.shape[:2]
    forward, right, up = camera_basis(heading, pitch)
    z = dirs @ forward
    with np.errstate(divide="ignore", invalid="ignore"):
        u = (dirs @ right) / z
        v = (dirs @ up) / z
    focal = (wd / 2) / math.tan(math.radians(fov) / 2)
    px = wd / 2 + u * focal
    py = ht / 2 - v * focal

    # z <= 0 is behind the camera, where the gnomonic projection folds the sky
    # back on itself and would paint the scene twice, mirrored.
    inside = (z > 1e-6) & (px >= 0) & (px <= wd - 1) & (py >= 0) & (py <= ht - 1)

    xi = np.clip(px, 0, wd - 1)
    yi = np.clip(py, 0, ht - 1)
    x0 = np.floor(xi).astype(np.int32); x1 = np.minimum(x0 + 1, wd - 1)
    y0 = np.floor(yi).astype(np.int32); y1 = np.minimum(y0 + 1, ht - 1)
    fx = (xi - x0)[..., None]; fy = (yi - y0)[..., None]
    top = tile[y0, x0] * (1 - fx) + tile[y0, x1] * fx
    bot = tile[y1, x0] * (1 - fx) + tile[y1, x1] * fx
    colour = top * (1 - fy) + bot * fy

    # Feather toward the frame edge so overlapping frames cross-fade.
    nx = np.abs(px / (wd - 1) * 2 - 1)
    ny = np.abs(py / (ht - 1) * 2 - 1)
    edge = np.maximum(nx, ny)
    weight = np.clip((1.0 - edge) / FEATHER, 0.0, 1.0)
    weight = np.where(inside, weight, 0.0)
    return colour, weight


def native_width(tile_fov: float) -> int:
    """Panorama width at which no source detail is thrown away or invented."""
    return int(round(360.0 * TILE_PX / tile_fov))


def build(lat: float, lng: float, key: str, width: int | None = None,
          radius: int = 60, tile_fov: float = DEFAULT_TILE_FOV):
    meta = json.loads(fetch(META_URL, {"location": f"{lat},{lng}", "radius": radius,
                                       "source": "outdoor", "key": key}))
    if meta.get("status") != "OK":
        return None, meta.get("status", "UNKNOWN")

    pano_id = meta["pano_id"]
    plan = capture_plan(tile_fov)
    if width is None:
        width = native_width(tile_fov)
    tiles = []
    for shot in plan:
        raw = fetch(IMAGE_URL, {"pano": pano_id, "size": f"{TILE_PX}x{TILE_PX}",
                                "fov": shot["fov"], "heading": shot["heading"],
                                "pitch": shot["pitch"], "key": key})
        tiles.append(np.asarray(Image.open(io.BytesIO(raw)).convert("RGB"), dtype=np.float32))

    # Vertical extent the plan actually covers, so the canvas claims no more sky
    # than was photographed. Google's `fov` is the HORIZONTAL field of view, so
    # the vertical extent follows from the aspect ratio (equal here, since the
    # frames are square).
    lowest = min(s["pitch"] for s in plan)
    half_v = math.degrees(math.atan(math.tan(math.radians(tile_fov / 2)) * 1.0))
    bottom = lowest - half_v
    center_alt = (90.0 + bottom) / 2
    vfov = 90.0 - bottom

    height = max(1, int(round(width * vfov / 360.0)))
    dirs = direction_grid(width, height, center_alt, vfov)

    acc = np.zeros((height, width, 3), np.float32)
    wsum = np.zeros((height, width, 1), np.float32)

    # The overlap check below compares every pair of frames, but keeping each
    # frame's full-canvas arrays to do it is ruinous: at 5120x1564 that is
    # 96 MB of colour plus 32 MB of weight per frame, and 37 frames retains
    # 4.7 GB. It survives a workstation and is killed instantly on a 512 MB
    # instance -- which surfaces as a 502 with no CORS header, i.e. as a
    # "CORS error" in the browser, nowhere near the real cause.
    #
    # A decimated sample answers the same question. The statistic is an
    # agreement average over the overlap band; tens of thousands of points
    # measure that as well as millions do, at ~1/140th the memory.
    stride = max(1, int(round(math.sqrt(width * height / 60_000))))
    per_tile = []
    for tile, shot in zip(tiles, plan):
        colour, weight = sample_tile(dirs, tile, shot["heading"], shot["pitch"], shot["fov"])
        w = weight[..., None]
        acc += colour * w
        wsum += w
        per_tile.append((colour[::stride, ::stride].copy(),
                         weight[::stride, ::stride].copy()))
        del colour, weight, w

    covered = wsum[..., 0] > 1e-6
    out = np.zeros_like(acc)
    np.divide(acc, np.maximum(wsum, 1e-6), out=out)

    # Do the frames agree where they overlap? This is the honest check on the
    # projection: if the geometry were wrong, neighbouring frames would disagree
    # in the overlap band and the number below would be large.
    overlap_err = []
    for i in range(len(per_tile)):
        for j in range(i + 1, len(per_tile)):
            both = (per_tile[i][1] > 0.05) & (per_tile[j][1] > 0.05)
            if both.sum() < 40:
                continue
            d = np.abs(per_tile[i][0][both] - per_tile[j][0][both]).mean()
            overlap_err.append((d, int(both.sum()), i, j))

    stats = {
        "coverage_pct": round(float(covered.mean()) * 100, 2),
        "overlap_pairs": len(overlap_err),
        "overlap_sample_stride": stride,
        "overlap_mean_abs_diff": round(float(np.mean([e[0] for e in overlap_err])), 2)
        if overlap_err else None,
        "overlap_worst": round(float(max(e[0] for e in overlap_err)), 2) if overlap_err else None,
    }
    manifest = {
        "width": width, "height": height,
        "leftAzimuthDeg": 0.0,            # x = 0 is due north; x grows eastward
        "centerAltDeg": round(center_alt, 4),
        "vFovDeg": round(vfov, 4),
        "location": {"lat": meta["location"]["lat"], "lng": meta["location"]["lng"]},
        "requested": {"lat": lat, "lng": lng},
        "pano_id": pano_id,
        "date": meta.get("date"),
        "attribution": meta.get("copyright", "© Google"),
        "source": "Google Street View Static API",
        "tiles": plan,
        "tile_px": TILE_PX,
        "stats": stats,
        "note": ("Stitched from perspective frames; heading is true compass "
                 "degrees, so x maps to azimuth exactly."),
    }
    return (Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)), manifest), None


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("city")
    ap.add_argument("--zone", help="only this zone id")
    ap.add_argument("--tile-fov", type=float, default=DEFAULT_TILE_FOV,
                    help="degrees per frame; smaller = sharper and more frames "
                         "(90 -> 2560 px / 7 frames, 45 -> 5120 px / ~25 frames)")
    ap.add_argument("--width", type=int, default=None,
                    help="panorama width (default: the plan's native resolution)")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key:
        sys.exit("GOOGLE_MAPS_API_KEY missing from pipeline/.env")

    top_path = DATA_DIR / args.city / "top.json"
    if not top_path.exists():
        sys.exit(f"{top_path} missing - run the grid steps first")
    zones = json.loads(top_path.read_text(encoding="utf-8"))
    if args.zone:
        zones = [z for z in zones if z["id"] == args.zone] or sys.exit(f"no zone {args.zone}")

    built = skipped = failed = 0
    for zone in zones:
        zdir = DATA_DIR / args.city / "zones" / zone["id"]
        zdir.mkdir(parents=True, exist_ok=True)
        img_path, man_path = zdir / "pano.jpg", zdir / "pano.json"
        if img_path.exists() and not args.force:
            skipped += 1
            continue
        lng, lat = zone["center"]
        result, err = build(lat, lng, key, args.width, tile_fov=args.tile_fov)
        if result is None:
            print(f"  {zone['id']}: no imagery ({err})")
            failed += 1
            continue
        img, manifest = result
        img.save(img_path, quality=90)
        with open(man_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
        s = manifest["stats"]
        print(f"  {zone['id']}: {manifest['width']}x{manifest['height']} "
              f"alt {manifest['centerAltDeg'] - manifest['vFovDeg'] / 2:.0f}..+90 "
              f"| coverage {s['coverage_pct']}% "
              f"| overlap agree {s['overlap_mean_abs_diff']} (worst {s['overlap_worst']}) "
              f"| {manifest['date']}")
        built += 1
    print(f"done: {built} built, {skipped} cached, {failed} without imagery")


if __name__ == "__main__":
    main()
