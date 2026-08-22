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


def best_image(zone_dir) -> str | None:
    fixtures_path = zone_dir / "fixtures.json"
    if not fixtures_path.exists():
        return None
    rows = json.loads(fixtures_path.read_text())["per_image"]
    if not rows:
        return None
    unshielded = [r for r in rows if r["label"] == "unshielded"]
    pick = max(unshielded or rows, key=lambda r: r["confidence"])
    return pick["file"]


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
    for zone_dir in zone_dirs:
        source_name = best_image(zone_dir)
        if source_name is None:
            print(f"{zone_dir.name}: no classified images, skipping")
            continue
        source = zone_dir / source_name
        for out_name, prompt in (("before.jpg", PROMPT_BEFORE), ("after.jpg", PROMPT_AFTER)):
            out = zone_dir / out_name
            if out.exists() and not args.force:
                print(f"{zone_dir.name}/{out_name}: exists (--force to redo)")
                continue
            try:
                out.write_bytes(render(key, source, prompt))
                print(f"{zone_dir.name}/{out_name}: rendered from {source_name}")
            except (requests.RequestException, RuntimeError) as err:
                print(f"{zone_dir.name}/{out_name}: FAILED ({err}) — rerun later; "
                      "the panel hides missing media, nothing breaks")


if __name__ == "__main__":
    main()
