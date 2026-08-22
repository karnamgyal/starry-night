"""Validate every file under web/public/data against schemas.py (pydantic).

  python validate.py            exit 0 if all files valid and in known places

Mirror of web/scripts/validate-data.ts (zod) so pipeline folks can check their
output without Node: both sides must accept the same files. Unknown file
locations are errors — misplaced pipeline output fails here, not in the demo.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from pydantic import TypeAdapter

import schemas
from common import DATA_DIR

# (path pattern relative to web/public/data, validator or None for media/docs)
RULES: list[tuple[str, TypeAdapter | None]] = [
    (r"^cities\.json$", TypeAdapter(list[schemas.City])),
    (r"^[^/]+/cells\.geojson$", TypeAdapter(schemas.CellsGeoJSON)),
    (r"^[^/]+/top\.json$", TypeAdapter(list[schemas.ZoneSummary])),
    (r"^[^/]+/streetlights\.geojson$", TypeAdapter(schemas.StreetlightsGeoJSON)),
    (r"^[^/]+/coverage\.geojson$", TypeAdapter(schemas.CoverageGeoJSON)),
    (r"^stars/catalog\.json$", None),  # HYG catalog, shipped as-built
    (r"^[^/]+/zones/[^/]+/fixtures\.json$", TypeAdapter(schemas.Fixtures)),
    (r"^[^/]+/zones/[^/]+/savings\.json$", TypeAdapter(schemas.Savings)),
    (r"^[^/]+/zones/[^/]+/diagnosis\.json$", TypeAdapter(schemas.Diagnosis)),
    (r"^[^/]+/zones/[^/]+/(sv_\d+|sv_aim_\d+|before|after)\.jpg$", None),
    (r"^[^/]+/zones/[^/]+/timelapse\.mp4$", None),
    # Street-sky renders: stitched panorama, its geometry manifest, the relit
    # night frame, and the two skies composited from it.
    (r"^[^/]+/zones/[^/]+/(pano|night|starry_now|starry_restored)\.jpg$", None),
    (r"^[^/]+/zones/[^/]+/(pano|starfield|narration|pano_boxes)\.json$", None),
    # Spoken tour: script from measured values, audio + character alignment.
    (r"^[^/]+/zones/[^/]+/narration\.mp3$", None),
    # Star lists per limiting magnitude: consumed by the compositor and again
    # by 33_narrate.py for the narrator's fact table.
    (r"^[^/]+/zones/[^/]+/stars_mag[\d.]+\.json$", None),
    # On-demand renders for arbitrary map points: a runtime CACHE, gitignored
    # and rebuilt on demand, so skipped rather than schema-checked.
    (r"^[^/]+/live/", None),
    (r"^(README|DATA)\.md$", None),
]


def main() -> None:
    ok, failures = 0, []
    for path in sorted(p for p in DATA_DIR.rglob("*") if p.is_file()):
        rel = path.relative_to(DATA_DIR).as_posix()
        rule = next((v for pattern, v in RULES if re.match(pattern, rel)), "unknown")
        if rule == "unknown":
            failures.append(f"{rel}: unexpected file — not a known data path (SPEC section 4)")
            continue
        if rule is None:  # media/docs: existing in the right place is enough
            ok += 1
            continue
        try:
            rule.validate_python(json.loads(path.read_text()))
            ok += 1
        except (json.JSONDecodeError, ValueError) as err:
            first_lines = "\n  ".join(str(err).splitlines()[:6])
            failures.append(f"{rel}: {first_lines}")

    print(f"{ok} file(s) valid, {len(failures)} problem(s)")
    for failure in failures:
        print(f"FAIL {failure}", file=sys.stderr)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
