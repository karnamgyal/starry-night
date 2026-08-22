"""Any point on the map -> that street's real night sky, on demand.

  python starry_at.py --lat 43.6545 --lng -79.3832 [--out DIR] [--date ISO]

Same chain as the pre-baked zones, but for an arbitrary coordinate: stitch a
north-aligned panorama, relight it to night, verify the geometry survived, and
composite the real stars that stand over that spot. Nothing here is a separate
implementation -- the modules that build the zone dataset are imported and
called, so the live path and the baked path cannot drift apart.

The limiting magnitude is looked up from the containing grid cell, so the sky
you get is the one this project measured for that address, not a global default.

Prints a JSON summary on stdout, which is what the web route consumes.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
import sys
import time

import numpy as np
from PIL import Image

from common import DATA_DIR, M_PER_DEG_LAT, PIPELINE_DIR, load_city, load_constants


def _load(stem: str):
    """Import a pipeline step whose filename starts with a digit."""
    spec = importlib.util.spec_from_file_location(
        stem.replace(".py", ""), PIPELINE_DIR / stem)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


pano31 = _load("31_panorama.py")
night32 = _load("32_starry_pano.py")


def cell_at(city_id: str, lat: float, lng: float) -> dict | None:
    """The analysed grid cell containing this point, if any.

    Uses the same lattice arithmetic as 10_grid.py, so a point lands in the cell
    that was actually measured rather than a nearest-neighbour guess.
    """
    cells_path = DATA_DIR / city_id / "cells.geojson"
    if not cells_path.exists():
        return None
    city = load_city(city_id)
    constants = load_constants()
    cell_m = constants["grid"]["cell_size_m"]
    d_lat = cell_m / M_PER_DEG_LAT
    d_lng = cell_m / (M_PER_DEG_LAT * math.cos(math.radians(city.center[1])))
    west, _south, _east, north = tuple(city.bbox)
    want = (int((north - lat) // d_lat), int((lng - west) // d_lng))

    with open(cells_path, encoding="utf-8") as f:
        for feature in json.load(f)["features"]:
            clng, clat = feature["properties"]["center"]
            if (int((north - clat) // d_lat), int((clng - west) // d_lng)) == want:
                return feature["properties"]
    return None


def run(lat: float, lng: float, out_dir, date: str, restored_mag: float,
        width: int | None, attempts: int, city_id: str,
        tile_fov: float = pano31.DEFAULT_TILE_FOV) -> dict:
    key_sv = os.environ.get("GOOGLE_MAPS_API_KEY")
    key_gem = os.environ.get("GEMINI_API_KEY")
    if not key_sv or not key_gem:
        raise SystemExit("GOOGLE_MAPS_API_KEY and GEMINI_API_KEY must be in pipeline/.env")

    out_dir.mkdir(parents=True, exist_ok=True)
    started = time.time()

    # 1. panorama
    result, err = pano31.build(lat, lng, key_sv, width, tile_fov=tile_fov)
    if result is None:
        return {"ok": False, "error": f"no Street View imagery here ({err})"}
    pano_img, manifest = result
    pano_img.save(out_dir / "pano.jpg", quality=90)
    (out_dir / "pano.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    original = np.asarray(pano_img.convert("RGB"), np.float32)
    h, w = original.shape[:2]

    # 2. night, relit at a manageable size and retried until the geometry
    #    survives. Gemini's output resolution is the ceiling regardless of what
    #    it is fed, so it gets a downscaled copy and the original's detail is
    #    restored afterwards at full size.
    gw = min(w, night32.GEMINI_MAX_WIDTH)
    gh = max(1, round(h * gw / w))
    small = pano_img.resize((gw, gh), Image.LANCZOS) if gw != w else pano_img
    small_arr = np.asarray(small, np.float32)

    night_small = report = None
    for _ in range(attempts):
        cand = np.asarray(night32.gemini_night(small, key_gem)
                          .resize((gw, gh), Image.LANCZOS), np.float32)
        cand, rep = night32.align(small_arr, cand)
        if report is None or rep["worst_local_px"] < report["worst_local_px"]:
            night_small, report = cand, rep
        if not rep["warped"]:
            break
    if report["warped"]:
        return {"ok": False, "error": "the night render moved the geometry; "
                                      "stars would not match the photograph",
                "alignment": report}
    Image.fromarray(np.clip(night_small, 0, 255).astype(np.uint8)).save(
        out_dir / "night.jpg", quality=92)

    night = (np.asarray(Image.fromarray(np.clip(night_small, 0, 255).astype(np.uint8))
                        .resize((w, h), Image.LANCZOS), np.float32)
             if gw != w else night_small)

    # 3. this address's own sky
    props = cell_at(city_id, lat, lng) or {}
    constants = load_constants()
    table = {int(k): v for k, v in constants["bortle"]["stars_visible"].items()}
    bortle = props.get("bortle")
    target = table.get(int(bortle)) if bortle else None

    mask = night32.sky_mask(night)
    night = night32.restore_detail(original, night, mask)
    pano_path = out_dir / "pano.json"

    # Turn the published naked-eye count for this Bortle class back into a
    # magnitude, so the picture and the dashboard cannot contradict each other.
    reference = night32.emit_stars(pano_path, restored_mag, date)
    ordered = sorted(reference["stars"], key=lambda s: s["mag"])
    now_mag = (round(ordered[min(target, len(ordered)) - 1]["mag"], 2)
               if target and ordered else 3.0)

    skies = {}
    # Removing light pollution darkens the background as well as revealing
    # fainter stars, so the restored frame dims the sky; tonight's does not.
    for label, mag, sky in (("now", now_mag, 1.0), ("restored", restored_mag, 0.32)):
        data = night32.emit_stars(pano_path, mag, date)
        img, drawn, hidden = night32.composite(night, mask, data["stars"], sky_scale=sky)
        Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).save(
            out_dir / f"starry_{label}.jpg", quality=92)
        skies[label] = {"limiting_mag": mag, "visible": drawn, "occluded": hidden,
                        "image": f"starry_{label}.jpg"}

    return {
        "ok": True,
        "requested": {"lat": lat, "lng": lng},
        "pano": {"lat": manifest["location"]["lat"], "lng": manifest["location"]["lng"],
                 "pano_id": manifest["pano_id"], "date": manifest.get("date"),
                 "attribution": manifest.get("attribution")},
        "band": {"centerAltDeg": manifest["centerAltDeg"],
                 "vFovDeg": manifest["vFovDeg"],
                 "leftAzimuthDeg": manifest["leftAzimuthDeg"]},
        "cell": {"id": props.get("id"), "bortle": bortle,
                 "severity": props.get("severity"),
                 "nelm_crumey": props.get("nelm_crumey"),
                 "stars_visible_table": target},
        "date": date,
        "alignment": report,
        "skies": skies,
        "catalog": reference["catalog"],
        "seconds": round(time.time() - started, 1),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--lat", type=float, required=True)
    ap.add_argument("--lng", type=float, required=True)
    ap.add_argument("--city", default="toronto")
    ap.add_argument("--date", default=night32.DEFAULT_DATE)
    ap.add_argument("--restored-mag", type=float, default=7.0)
    ap.add_argument("--tile-fov", type=float, default=45.0,
                    help="degrees per Street View frame; matches the baked zones")
    ap.add_argument("--width", type=int, default=None,
                    help="panorama width (default: the plan's native resolution)")
    ap.add_argument("--attempts", type=int, default=3)
    ap.add_argument("--out", help="output directory (default: a cache keyed by location)")
    args = ap.parse_args()

    night32.load_dotenv(PIPELINE_DIR / ".env")

    if args.out:
        out_dir = PIPELINE_DIR / args.out if not os.path.isabs(args.out) else \
            __import__("pathlib").Path(args.out)
    else:
        # Round to ~11 m before hashing: clicking almost the same spot twice
        # should hit the cache rather than pay for another panorama.
        stamp = hashlib.sha1(
            f"{args.lat:.4f},{args.lng:.4f},{args.date},{args.restored_mag},"
            f"{args.tile_fov}"
            .encode()).hexdigest()[:12]
        out_dir = DATA_DIR / args.city / "live" / stamp

    summary_path = out_dir / "starfield.json"
    if summary_path.exists():
        cached = json.loads(summary_path.read_text(encoding="utf-8"))
        cached["cached"] = True
        # Backfill fields added after this entry was written, rather than
        # serving a summary the current client cannot use. The panorama itself
        # is unchanged, so re-deriving from its manifest is exact -- and far
        # better than silently failing or paying to regenerate the image.
        pano_manifest = out_dir / "pano.json"
        if "band" not in cached and pano_manifest.exists():
            m = json.loads(pano_manifest.read_text(encoding="utf-8"))
            cached["band"] = {"centerAltDeg": m["centerAltDeg"],
                              "vFovDeg": m["vFovDeg"],
                              "leftAzimuthDeg": m["leftAzimuthDeg"]}
            summary_path.write_text(json.dumps(cached, indent=2), encoding="utf-8")
        print(json.dumps(cached))
        return

    summary = run(args.lat, args.lng, out_dir, args.date, args.restored_mag,
                  args.width, args.attempts, args.city, tile_fov=args.tile_fov)
    summary["dir"] = str(out_dir.relative_to(DATA_DIR.parent)) \
        if str(out_dir).startswith(str(DATA_DIR.parent)) else str(out_dir)
    if summary.get("ok"):
        summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
