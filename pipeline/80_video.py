"""before.jpg + after.jpg -> timelapse.mp4 via Seedance 2.0 on fal.ai
(SPEC section 10.2, exact prompt). Demo zone only unless told otherwise.

  python 80_video.py <city> --zone <id> [--force]
"""
from __future__ import annotations

import argparse
import base64
import os
import sys
import time

import requests
from dotenv import load_dotenv

from common import DATA_DIR, PIPELINE_DIR

QUEUE_URL = "https://queue.fal.run/bytedance/seedance-2.0/image-to-video"
RESOLUTION = "720p"
DURATION_S = 8
POLL_S = 10
TIMEOUT_S = 900

# SPEC section 10.2 — verbatim.
PROMPT = ("Time-lapse of the same street at night. The unshielded streetlights are "
          "replaced one by one with shielded downward-facing fixtures; glare fades, "
          "the orange skyglow dims, and stars appear across the sky until the Milky "
          "Way is visible. Static camera, no new objects, realistic.")


def data_uri(path) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(path.read_bytes()).decode()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--zone", required=True)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("FAL_KEY")
    if not key:
        sys.exit("""FAL_KEY missing from pipeline/.env — to generate the time-lapse:
  1. create a key at https://fal.ai/dashboard/keys (a clip costs ~$2-2.50)
  2. add FAL_KEY=... to pipeline/.env and rerun this script
  Nothing depends on the clip: the panel hides it and the demo falls back to
  the before/after slider (SPEC section 14).""")

    zone_dir = DATA_DIR / args.city / "zones" / args.zone
    before, after = zone_dir / "before.jpg", zone_dir / "after.jpg"
    out = zone_dir / "timelapse.mp4"
    if not (before.exists() and after.exists()):
        sys.exit(f"{zone_dir} needs before.jpg + after.jpg — run 70_render.py first")
    if out.exists() and not args.force:
        sys.exit(f"{out} exists (--force to redo)")

    headers = {"Authorization": f"Key {key}"}
    submit = requests.post(QUEUE_URL, headers=headers, timeout=120, json={
        "image_url": data_uri(before), "end_image_url": data_uri(after),
        "prompt": PROMPT, "resolution": RESOLUTION, "duration": DURATION_S,
    })
    if submit.status_code in (401, 403):
        sys.exit("fal.ai rejected FAL_KEY — replace it with a valid key from "
                 "https://fal.ai/dashboard/keys and rerun (clip ~$2-2.50). The demo "
                 "falls back to the before/after slider until then (SPEC section 14).")
    submit.raise_for_status()
    status_url = submit.json()["status_url"]
    response_url = submit.json()["response_url"]
    print(f"queued ({DURATION_S}s @ {RESOLUTION}); polling…")

    deadline = time.time() + TIMEOUT_S
    while time.time() < deadline:
        status = requests.get(status_url, headers=headers, timeout=60).json()
        if status.get("status") == "COMPLETED":
            result = requests.get(response_url, headers=headers, timeout=60).json()
            video_url = result["video"]["url"]
            out.write_bytes(requests.get(video_url, timeout=300).content)
            print(f"wrote {out}")
            return
        if status.get("status") in ("FAILED", "ERROR"):
            sys.exit(f"fal.ai job failed: {status}")
        time.sleep(POLL_S)
    sys.exit("timed out waiting for fal.ai — check the queue in their dashboard")


if __name__ == "__main__":
    main()
