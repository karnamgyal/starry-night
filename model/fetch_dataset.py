"""Build the fixture-shielding training set from Wikimedia Commons (no API
key). Images are weakly labeled by search phrase — e.g. globe/acorn lamps are
unshielded by construction, full-cutoff luminaires are shielded — so labels
carry some noise; metrics.json reports honest held-out accuracy on these
labels. Downloads land in model/data/<class>/ (gitignored).

  python fetch_dataset.py [--per-query 60]
"""
from __future__ import annotations

import argparse
import hashlib
import time
from pathlib import Path

import requests

MODEL_DIR = Path(__file__).resolve().parent
DATA_DIR = MODEL_DIR / "data"
API = "https://commons.wikimedia.org/w/api.php"
HEADERS = {"User-Agent":
           "StarryNightBot/1.1 (https://github.com/akashngb/starry-night; hackathon dataset builder)"}
THUMB_WIDTH = 640

# Weak labels: the phrase implies the shielding class.
QUERIES: dict[str, list[str]] = {
    "unshielded": [
        "globe street lamp", "acorn street lamp", "street lantern night",
        "NEMA head street light", "teardrop street light", "unshielded floodlight pole",
        "gas lamp street", "sphere luminaire street",
    ],
    "partial": [
        "cobra head street light", "drop lens street light", "semi-cutoff luminaire",
        "sodium vapor street light", "street light refractor", "suspended street lamp",
    ],
    "shielded": [
        "full cutoff street light", "flat lens LED street light", "LED cobra head luminaire",
        "full cutoff luminaire", "shoebox light fixture pole", "downward LED street lamp",
        "LED street light", "LED streetlight fixture", "LED roadway luminaire",
        "modern street lighting LED", "street light retrofit LED",
    ],
}


def get_with_backoff(url: str, params: dict | None = None) -> requests.Response:
    """Commons rate-limits bursts; retry 429s with exponential backoff."""
    for attempt in range(5):
        resp = requests.get(url, params=params, headers=HEADERS, timeout=60)
        if resp.status_code != 429:
            resp.raise_for_status()
            return resp
        wait = 15 * 2**attempt
        print(f"  rate limited, waiting {wait}s…")
        time.sleep(wait)
    resp.raise_for_status()
    return resp


def search_images(query: str, limit: int) -> list[dict]:
    params = {
        "action": "query", "format": "json", "generator": "search",
        "gsrsearch": query, "gsrnamespace": 6, "gsrlimit": limit,
        "prop": "imageinfo", "iiprop": "url|sha1|mime", "iiurlwidth": THUMB_WIDTH,
    }
    resp = get_with_backoff(API, params)
    pages = resp.json().get("query", {}).get("pages", {})
    return [p["imageinfo"][0] for p in pages.values() if "imageinfo" in p]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--per-query", type=int, default=60)
    args = parser.parse_args()

    seen: set[str] = set()
    for label, queries in QUERIES.items():
        out_dir = DATA_DIR / label
        out_dir.mkdir(parents=True, exist_ok=True)
        count = len(list(out_dir.glob("*.jpg")))
        for query in queries:
            try:
                infos = search_images(query, args.per_query)
            except requests.RequestException as err:
                print(f"  search failed for {query!r}: {err}")
                continue
            fresh, failed = 0, 0
            for info in infos:
                sha = info.get("sha1") or hashlib.sha1(info["url"].encode()).hexdigest()
                if sha in seen or info.get("mime") not in ("image/jpeg", "image/png"):
                    continue
                seen.add(sha)
                dest = out_dir / f"{sha}.jpg"
                if dest.exists():
                    continue
                try:
                    resp = get_with_backoff(info.get("thumburl") or info["url"])
                    dest.write_bytes(resp.content)
                    fresh += 1
                    time.sleep(0.5)
                except requests.RequestException:
                    failed += 1
            count += fresh
            print(f"{label}: +{fresh} from {query!r}" + (f" ({failed} failed)" if failed else ""))
            time.sleep(3)  # be polite to Commons
        print(f"{label}: {len(list(out_dir.glob('*.jpg')))} images total")


if __name__ == "__main__":
    main()
