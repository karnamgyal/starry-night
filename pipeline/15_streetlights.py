"""Street lights -> per-lamp light sources joined to their cell, plus a real
per-cell fixture count written back into cells.geojson.

  python 15_streetlights.py toronto [--force]

TWO SOURCES, in priority order (same philosophy as common.pick_raster):

  1. CITY OPEN DATA — raw/city/<city>-streetlight-poles.geojson. Toronto's pole
     dataset is an authoritative census: 305,237 poles, of which ~220k are
     light-emitting (see LIGHT_SUBTYPES). This is what makes the savings maths
     real, because it gives a genuine per-cell fixture count.
  2. OPENSTREETMAP via Overpass — `highway=street_lamp`. Keyless and works for
     any city, but crowdsourced: Toronto has 18,281 mapped, about 8% of actual.
     Fine as a fallback, not fine as a census.

OUTPUTS
  web/public/data/<city>/streetlights.geojson  render set (decimated — see below)
  web/public/data/<city>/cells.geojson         gains `fixtures` per cell

WHY THE RENDER SET IS DECIMATED: 220k points as GeoJSON is ~23 MB, which is not
something to push at a browser mid-demo. Rendering only needs enough lamps to
read as a lit street grid, so the render set is thinned deterministically while
the FULL count lands in cells.geojson and drives 50_savings.py. Counts stay
exact; only the dots you can see are sampled.
"""
from __future__ import annotations

import argparse
import json
import math
import sys

import requests

from common import (
    DATA_DIR, M_PER_DEG_LAT, PIPELINE_DIR, load_city, load_constants, write_json,
)

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# Overpass answers 406 to the default python-requests agent. Identify the tool,
# which is also what their usage policy asks for.
USER_AGENT = "starry-night-pipeline/1.0 (Ignition Hacks 2026; OSM street_lamp fetch)"
OVERPASS_TIMEOUT_S = 180
OSM_TAG = "highway=street_lamp"

# Toronto pole SUBTYPE_CODEs that actually emit light. Miscellaneous poles
# (6003), traffic signal poles (6008) and hydro towers (6001) are excluded —
# counting them as fixtures would inflate every savings figure downstream.
LIGHT_SUBTYPES = {
    6006: "Street Light Pole",
    6005: "Street Light and Traffic Signal Pole",
    6004: "Pedestrian Light Pole",
}

# Cap on how many lamps ship to the browser. ~55k is roughly 3x the OSM set and
# dense enough at street zoom to read as continuous lighting.
RENDER_LAMP_CAP = 55_000

# Intensity spreads linearly across the severity band that lamp-bearing cells
# actually occupy, clipped at these percentiles so outliers cannot compress the
# rest. Scaling from zero does not work: Toronto's lit cells run 30-58 on the
# atlas ratio, so anchoring at zero maps every lamp into the top of the range
# and they all render identically. This is a RELATIVE scale within the city.
INTENSITY_LOW_PERCENTILE = 0.02
INTENSITY_HIGH_PERCENTILE = 0.98


def city_pole_path(city_id: str):
    return PIPELINE_DIR / "raw" / "city" / f"{city_id}-streetlight-poles.geojson"


def load_city_poles(city_id: str) -> list[tuple[float, float]] | None:
    """Authoritative pole census, if downloaded. Returns (lng, lat) pairs."""
    path = city_pole_path(city_id)
    if not path.exists():
        return None
    print(f"reading {path.relative_to(PIPELINE_DIR)} (city open data)...")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)

    points: list[tuple[float, float]] = []
    skipped: dict[str, int] = {}
    for feature in data.get("features", []):
        props = feature.get("properties") or {}
        code = props.get("SUBTYPE_CODE")
        if code not in LIGHT_SUBTYPES:
            desc = props.get("SUBTYPE_DESC") or str(code)
            skipped[desc] = skipped.get(desc, 0) + 1
            continue
        geom = feature.get("geometry") or {}
        coords = geom.get("coordinates") or []
        # The city ships MultiPoint even where there is a single pole.
        if geom.get("type") == "MultiPoint":
            points.extend((c[0], c[1]) for c in coords if len(c) >= 2)
        elif geom.get("type") == "Point" and len(coords) >= 2:
            points.append((coords[0], coords[1]))

    print(f"  {len(points):,} light-emitting poles kept")
    for desc, n in sorted(skipped.items(), key=lambda kv: -kv[1]):
        print(f"  skipped {n:,} x {desc} (not a light source)")
    return points


def fetch_osm_lamps(city_id: str, bbox, force: bool) -> list[tuple[float, float]]:
    """Overpass fallback. bbox is (w, s, e, n); cached on disk."""
    cache = PIPELINE_DIR / "raw" / f"{city_id}-street_lamps.json"
    if cache.exists() and not force:
        print(f"using cached {cache.relative_to(PIPELINE_DIR)}")
        elements = json.loads(cache.read_text())["elements"]
        return [(e["lon"], e["lat"]) for e in elements]

    west, south, east, north = bbox
    query = (f"[out:json][timeout:{OVERPASS_TIMEOUT_S}];"
             f'node["highway"="street_lamp"]'
             f"({south},{west},{north},{east});out skel qt;")
    print(f"querying Overpass for {OSM_TAG} in {city_id}...")
    try:
        res = requests.post(
            OVERPASS_URL, data={"data": query},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            timeout=OVERPASS_TIMEOUT_S + 30,
        )
    except requests.RequestException as err:
        sys.exit(f"Overpass request failed: {err}\n"
                 "It rate-limits aggressively; wait a minute and rerun, or try "
                 "https://overpass.kumi.systems/api/interpreter as a mirror.")
    if res.status_code == 429:
        sys.exit("Overpass returned 429 (rate limited) — wait a minute and rerun.")
    if res.status_code == 406:
        sys.exit("Overpass returned 406 — it rejected the User-Agent.")
    res.raise_for_status()

    payload = res.json()
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(payload))
    return [(e["lon"], e["lat"]) for e in payload["elements"]]


def percentile(values: list[float], q: float) -> float:
    if not values:
        return 1.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round(q * (len(ordered) - 1)))))
    return ordered[idx]


def keep_for_render(lng: float, lat: float, fraction: float) -> bool:
    """Deterministic spatial thinning.

    A hash of the coordinate rather than every-Nth or random sampling: every-Nth
    follows the source file's ordering (which is spatially clustered, so it thins
    unevenly), and random would reshuffle between runs and make screenshots
    non-reproducible.
    """
    if fraction >= 1.0:
        return True
    h = math.sin(lng * 12.9898 + lat * 78.233) * 43758.5453
    return (h - math.floor(h)) < fraction


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true",
                        help="refetch/rebuild and overwrite the outputs")
    args = parser.parse_args()

    city = load_city(args.city)
    constants = load_constants()
    out_path = DATA_DIR / args.city / "streetlights.geojson"
    cells_path = DATA_DIR / args.city / "cells.geojson"
    if out_path.exists() and not args.force:
        sys.exit(f"{out_path.name} exists (--force to redo)")
    if not cells_path.exists():
        sys.exit(f"{cells_path} missing — run 10_grid.py {args.city} first")

    with open(cells_path, encoding="utf-8") as f:
        cells_doc = json.load(f)
    cells = cells_doc["features"]

    # Identical to 10_grid.py so poles land in the cells that actually exist.
    cell_m = constants["grid"]["cell_size_m"]
    d_lat = cell_m / M_PER_DEG_LAT
    d_lng = cell_m / (M_PER_DEG_LAT * math.cos(math.radians(city.center[1])))
    west, south, east, north = tuple(city.bbox)

    index = {}
    for feature in cells:
        lng, lat = feature["properties"]["center"]
        key = (int((north - lat) // d_lat), int((lng - west) // d_lng))
        index[key] = feature

    poles = load_city_poles(args.city)
    source = "City of Toronto open data - street pole dataset"
    licence = "Open Government Licence - Toronto"
    if poles is None:
        print(f"note: {city_pole_path(args.city).name} not found - falling back to OSM")
        poles = fetch_osm_lamps(args.city, (west, south, east, north), args.force)
        source, licence = "OpenStreetMap", "ODbL 1.0"

    print(f"{len(poles):,} poles, {len(index):,} cells in the grid")

    # Full-precision per-cell counts. These drive 50_savings.py, so they are
    # never decimated - only the render set below is.
    counts: dict[tuple[int, int], int] = {}
    joined: list[tuple[float, float, dict]] = []
    for lng, lat in poles:
        key = (int((north - lat) // d_lat), int((lng - west) // d_lng))
        cell = index.get(key)
        if cell is None:
            continue  # outside the grid, or in a cell 10_grid.py dropped
        counts[key] = counts.get(key, 0) + 1
        joined.append((lng, lat, cell["properties"]))

    if not joined:
        sys.exit("no poles fell inside a grid cell - check the bbox and cell size")

    # Write the real fixture count back into every cell.
    for key, feature in index.items():
        feature["properties"]["fixtures"] = counts.get(key, 0)
    write_json(cells_path, cells_doc)

    severities = [props["severity"] for _, _, props in joined]
    low = percentile(severities, INTENSITY_LOW_PERCENTILE)
    high = percentile(severities, INTENSITY_HIGH_PERCENTILE)
    span = max(high - low, 1e-6)

    fraction = min(1.0, RENDER_LAMP_CAP / len(joined))
    features = []
    for lng, lat, props in joined:
        if not keep_for_render(lng, lat, fraction):
            continue
        intensity = min(1.0, max(0.0, (props["severity"] - low) / span))
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [round(lng, 5), round(lat, 5)]},
            "properties": {"t": int(props["tier"]), "i": round(intensity, 3)},
        })

    lit_cells = sum(1 for c in counts.values() if c > 0)
    payload = {
        "type": "FeatureCollection",
        "coverage": {
            "source": source,
            "license": licence,
            "note": ("Counts are a full census and drive the savings maths; the "
                     "points in this file are a deterministic spatial sample, "
                     "capped for browser payload. Do not count these features."),
            "n_total": len(joined),
            "n_rendered": len(features),
            "n_cells_with_fixtures": lit_cells,
            "intensity_scale": {
                "severity_at_0": round(low, 3),
                "severity_at_1": round(high, 3),
                "relative_to": "lamp-bearing cells in this city, not an absolute scale",
            },
        },
        "features": features,
    }
    write_json(out_path, payload)

    per_cell = sorted(counts.values())
    median = per_cell[len(per_cell) // 2] if per_cell else 0
    print(f"joined {len(joined):,} poles into {lit_cells:,} cells "
          f"(median {median} per lit cell, max {max(per_cell) if per_cell else 0})")
    print(f"render set: {len(features):,} of {len(joined):,} "
          f"({fraction * 100:.0f}% sampled, cap {RENDER_LAMP_CAP:,})")
    print(f"wrote `fixtures` into {cells_path.name} - 50_savings.py can now use a "
          "real per-cell count instead of a city-wide average")


if __name__ == "__main__":
    main()
