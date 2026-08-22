"""Best Street View photo per zone -> before.jpg / after.jpg night renders
via Gemini 2.5 Flash Image (SPEC section 10.1, exact prompts).

  python 70_render.py <city> [--zone <id>] [--force]

Iterate on one zone with --zone until the look is right, then batch.
"Best" photo = the highest-confidence unshielded prediction (shows the
problem); if none, the highest-confidence image overall.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys

import requests
from dotenv import load_dotenv

from common import DATA_DIR, PIPELINE_DIR

API_URL = ("https://generativelanguage.googleapis.com/v1beta/models/"
           "gemini-2.5-flash-image:generateContent")

# SPEC section 10.1 — verbatim.
SHARED = ("Realistic documentary photograph, same camera position and focal length. "
          "Do not add or remove any object, vehicle, person, sign, or building. "
          "Change only the lighting and the sky.")
PROMPT_BEFORE = ("Render this exact street at night as it is today: unshielded "
                 "streetlights and floodlights with visible glare, orange sodium "
                 "skyglow washing out the sky, no stars visible. " + SHARED)
PROMPT_AFTER = ("Render this exact street at night after every fixture has been "
                "replaced with a fully shielded, downward-facing warm LED: pools of "
                "light on the pavement, no glare, a dark sky with the Milky Way and "
                "thousands of stars visible. " + SHARED)


def ranked_images(zone_dir) -> list[str]:
    """Preference order: unshielded (shows the problem) by confidence, then
    the rest by confidence — used as a fallback chain when Gemini refuses a
    particular photo (e.g. people in frame)."""
    fixtures_path = zone_dir / "fixtures.json"
    if not fixtures_path.exists():
        return []
    rows = json.loads(fixtures_path.read_text())["per_image"]
    ordered = sorted(rows, key=lambda r: (r["label"] != "unshielded", -r["confidence"]))
    return [r["file"] for r in ordered]


def render(key: str, image_path, prompt: str) -> bytes:
    payload = {"contents": [{"parts": [
        {"text": prompt},
        {"inline_data": {"mime_type": "image/jpeg",
                         "data": base64.b64encode(image_path.read_bytes()).decode()}},
    ]}]}
    resp = requests.post(API_URL, params={"key": key}, json=payload, timeout=300)
    resp.raise_for_status()
    for part in resp.json()["candidates"][0]["content"]["parts"]:
        if "inlineData" in part:
            return base64.b64decode(part["inlineData"]["data"])
    raise RuntimeError("no image in Gemini response (safety block or text-only reply)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--zone", help="render just this zone id")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        sys.exit("GEMINI_API_KEY missing from pipeline/.env — create one at "
                 "https://aistudio.google.com/apikey")

    zones_dir = DATA_DIR / args.city / "zones"
    zone_dirs = ([zones_dir / args.zone] if args.zone
                 else sorted(d for d in zones_dir.iterdir() if d.is_dir()))
    jobs = (("before.jpg", PROMPT_BEFORE), ("after.jpg", PROMPT_AFTER))
    for zone_dir in zone_dirs:
        candidates = ranked_images(zone_dir)
        if not candidates:
            print(f"{zone_dir.name}: no classified images, skipping")
            continue
        # The slider compares the SAME photo twice, so both renders must share
        # a source: if Gemini refuses one, retry BOTH with the next photo.
        if all((zone_dir / n).exists() for n, _ in jobs) and not args.force:
            print(f"{zone_dir.name}: before/after exist (--force to redo)")
            continue
        last_err: Exception | None = None
        for source_name in candidates:
            try:
                rendered = [render(key, zone_dir / source_name, p) for _, p in jobs]
            except (requests.RequestException, RuntimeError) as err:
                last_err = err
                continue
            for (out_name, _), data in zip(jobs, rendered):
                (zone_dir / out_name).write_bytes(data)
            print(f"{zone_dir.name}: before/after rendered from {source_name}")
            break
        else:
            print(f"{zone_dir.name}: FAILED on all photos ({last_err}) — rerun later; "
                  "the panel hides missing media, nothing breaks")


if __name__ == "__main__":
    main()
