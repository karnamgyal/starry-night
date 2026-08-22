"""Pre-build the street-sky view for the top zones, so a demo never waits.

  python prewarm_zones.py <city> [--force]

serve_starry.py caches by rounded location, and a cold click costs a panorama
stitch plus a Gemini generation -- around 40 seconds. That is fine to explore
with and far too long to do on stage. This walks the zones the demo actually
clicks and fills that cache ahead of time, using the EXACT coordinates the map
sends (the cell centre), because the cache key is the location.

Anything not pre-warmed still works; it just takes the cold-path 40 seconds.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time

from common import DATA_DIR, PIPELINE_DIR


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("city", nargs="?", default="toronto")
    ap.add_argument("--force", action="store_true",
                    help="rebuild even if the cache already has this location")
    ap.add_argument("--date", help="override the sky date/time (ISO, UTC)")
    args = ap.parse_args()

    top_path = DATA_DIR / args.city / "top.json"
    if not top_path.exists():
        sys.exit(f"{top_path} missing")
    zones = json.loads(top_path.read_text(encoding="utf-8"))

    print(f"pre-warming {len(zones)} zones for {args.city}\n")
    ok = failed = 0
    started = time.time()
    for zone in zones:
        lng, lat = zone["center"]
        name = zone.get("name", zone["id"])
        # Exactly what the browser sends, so the cache key matches on click.
        cmd = [sys.executable, "starry_at.py", "--lat", str(lat), "--lng", str(lng),
               "--city", args.city]
        if args.date:
            cmd += ["--date", args.date]
        proc = subprocess.run(cmd, cwd=PIPELINE_DIR, capture_output=True, text=True)
        if proc.returncode != 0:
            print(f"  {name:22s} FAILED\n    {proc.stderr.strip()[-300:]}")
            failed += 1
            continue
        try:
            result = json.loads(proc.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            print(f"  {name:22s} unreadable output")
            failed += 1
            continue
        if not result.get("ok"):
            print(f"  {name:22s} {result.get('error')}")
            failed += 1
            continue
        skies = result["skies"]
        how = "cached" if result.get("cached") else f"{result.get('seconds', 0)}s"
        print(f"  {name:22s} {skies['now']['visible']:4d} stars now"
              f" -> {skies['restored']['visible']:5d} restored   {how}")
        ok += 1

    print(f"\n{ok} ready, {failed} failed, {time.time() - started:.0f}s total")
    if ok:
        print("clicking these zones in the demo now returns instantly")


if __name__ == "__main__":
    main()
