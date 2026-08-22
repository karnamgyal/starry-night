"""A guided tour of the sky over one street corner, spoken aloud.

  python 33_narrate.py <city> [--zone ID] [--force] [--no-audio]

Claude writes the script; ElevenLabs speaks it; the viewer turns the camera to
whatever is being talked about and rings it as the name is said.

THE ONE RULE THAT MAKES THIS HONEST. Claude is given a table of MEASURED facts
and told it may state nothing else: star names and magnitudes from the HYG
catalogue, altitudes and azimuths from this panorama's own geometry, and the
two visibility counts this project computed for this cell. It is explicitly
forbidden to invent a number, a name, or a piece of folklore. A narrator that
embellishes would undo exactly what the rest of the pipeline is for -- the
whole claim is that these are the real stars over that real address.

HOW THE HIGHLIGHT STAYS IN SYNC. ElevenLabs' `with-timestamps` endpoint returns
character-level alignment for the audio it generated. Each segment records the
character span of its star's name, so the ring appears on the syllable the name
is spoken -- not on a guessed duration that drifts as the voice speeds up.

OUTPUT (next to pano.jpg)
  narration.mp3   the spoken tour
  narration.json  segments with start/end ms, text, and where to look
"""
from __future__ import annotations

import argparse
import base64
import glob
import json
import math
import os
import sys
from pathlib import Path

from pydantic import BaseModel, Field

from common import DATA_DIR, PIPELINE_DIR, load_constants

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv(path):  # type: ignore[misc]
        if os.path.exists(path):
            for line in open(path, encoding="utf-8"):
                if "=" in line and not line.strip().startswith("#"):
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.split("#")[0].strip())

ELEVEN_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}/with-timestamps"
# Pinned so re-runs do not silently change who is speaking.
DEFAULT_VOICE = "HKFOb9iktHA85uKXydRT"   # "Russ - Deep, Smooth and Articulate"
ELEVEN_MODEL = "eleven_multilingual_v2"

# How many stars the tour may point at. Long enough to teach something, short
# enough that nobody walks away mid-way.
MAX_STOPS = 7

# Field of view to settle on when the camera looks at a highlighted star.
# Narrower than the default 65 so the star is unmistakably the subject.
STOP_FOV = 42.0

# A wider field for the street lights: they sit near the horizon and reading
# them wants context — the road, the poles either side — not a tight crop.
LAMP_FOV = 62.0

# Nominal geometry for aiming the camera at a lamp. These position the CAMERA
# only; the narrator is never given them, because a nominal height stated aloud
# would sound like a measurement. Toronto's residential poles run about 7.5 m
# and its arterial poles 9-12 m.
POLE_HEIGHT_M = 9.0
EYE_HEIGHT_M = 1.6

# How far out to count as "around you". One short block.
LAMP_RADIUS_M = 120.0


class Segment(BaseModel):
    text: str = Field(description="One or two sentences, spoken aloud.")
    lamp: int | None = Field(
        default=None,
        description="0-based index into lamps.visible_sample when this segment "
                    "points at a street light, else null.",
    )
    star: str | None = Field(
        default=None,
        description="Exact `name` of the star this segment is about, copied "
                    "character-for-character from the supplied list, or null "
                    "for opening/closing lines that point at no single star.",
    )


class Script(BaseModel):
    segments: list[Segment]


def az_alt(star: dict, pano: dict) -> tuple[float, float]:
    """Where a star sits, in compass degrees and degrees above the horizon."""
    az = (pano["leftAzimuthDeg"] + star["x"] / pano["width"] * 360.0) % 360.0
    top = pano["centerAltDeg"] + pano["vFovDeg"] / 2
    alt = top - star["y"] / pano["height"] * pano["vFovDeg"]
    return az, alt


def bearing_to(origin: tuple[float, float], target: tuple[float, float]) -> float:
    """True bearing origin -> target, degrees clockwise from north."""
    la1, la2 = math.radians(origin[0]), math.radians(target[0])
    dlon = math.radians(target[1] - origin[1])
    y = math.sin(dlon) * math.cos(la2)
    x = math.cos(la1) * math.sin(la2) - math.sin(la1) * math.cos(la2) * math.cos(dlon)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def metres_between(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot((b[0] - a[0]) * 111320,
                      (b[1] - a[1]) * 111320 * math.cos(math.radians(a[0])))


def nearby_lamps(city_id: str, lat: float, lng: float) -> dict:
    """The street lights around this spot, from the city's own pole census.

    TWO DIFFERENT NUMBERS, and conflating them would be a lie:

    * The COUNT comes from the containing cell's `fixtures`, which
      15_streetlights.py writes from the full 220,714-pole census. It is exact.
    * The POSITIONS come from streetlights.geojson, which is deliberately
      DECIMATED for browser payload -- roughly a quarter of the real poles. Its
      coordinates are real, so it is safe to point a camera at them, but its
      features must never be counted.

    So the narrator is handed the census count and a few real bearings, and is
    told plainly which is which.
    """
    lights_path = DATA_DIR / city_id / "streetlights.geojson"
    if not lights_path.exists():
        return {}
    with open(lights_path, encoding="utf-8") as f:
        doc = json.load(f)

    here = (lat, lng)
    near = []
    for feature in doc.get("features", []):
        flng, flat = feature["geometry"]["coordinates"]
        d = metres_between(here, (flat, flng))
        if d <= LAMP_RADIUS_M:
            near.append((d, flat, flng))
    near.sort()

    rise = POLE_HEIGHT_M - EYE_HEIGHT_M
    lamps = []
    for d, flat, flng in near[:6]:
        if d < 4:
            continue                      # effectively underfoot; nothing to aim at
        lamps.append({
            "distance_m": round(d),
            "compass": compass(bearing_to(here, (flat, flng))),
            "azimuthDeg": round(bearing_to(here, (flat, flng)), 2),
            "altitudeDeg": round(math.degrees(math.atan2(rise, d)), 2),
        })
    return {"visible_sample": lamps}


def compass(az: float) -> str:
    points = ["north", "north-east", "east", "south-east",
              "south", "south-west", "west", "north-west"]
    return points[int((az + 22.5) % 360 // 45)]


def cell_facts(zdir: Path) -> dict:
    """This cell's measured light pollution, and its real fixture count."""
    city_id = zdir.parent.parent.name
    cells_path = DATA_DIR / city_id / "cells.geojson"
    zone_id = zdir.name
    if not cells_path.exists():
        return {}
    with open(cells_path, encoding="utf-8") as f:
        cells = json.load(f)["features"]
    match = next((c for c in cells if c["properties"].get("id") == zone_id), None)
    if match is None:
        return {}
    props = match["properties"]
    lng, lat = props["center"]
    return {
        "radiance_nw": props.get("radiance"),
        "severity": props.get("severity"),
        "growth_pct_per_year": props.get("growth_pct_yr"),
        "street_lights_in_this_cell": props.get("fixtures"),
        "cell_size_m": load_constants()["grid"]["cell_size_m"],
        "lamps": nearby_lamps(city_id, lat, lng),
    }


def visible_sky(zdir: Path, pano: dict):
    """The sky mask for this panorama, or None if the night frame is missing.

    The narrator must not point at a star a building is standing in front of.
    The compositor already refuses to draw those -- roughly half of them at
    street level, walled in by towers -- so a tour that names one sends the
    camera to a wall and the ring lands on brickwork. Same mask, same answer.
    """
    night_path = zdir / "night.jpg"
    if not night_path.exists():
        return None
    import importlib.util  # noqa: PLC0415 -- module name starts with a digit
    spec = importlib.util.spec_from_file_location("n32", PIPELINE_DIR / "32_starry_pano.py")
    n32 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(n32)

    import numpy as np  # noqa: PLC0415
    from PIL import Image  # noqa: PLC0415
    night = np.asarray(
        Image.open(night_path).convert("RGB")
        .resize((pano["width"], pano["height"]), Image.LANCZOS), np.float32)
    return n32.sky_mask(night)


def gather_facts(zdir: Path) -> dict | None:
    """Everything true about this corner's sky, and nothing else."""
    pano = json.loads((zdir / "pano.json").read_text(encoding="utf-8"))
    field = json.loads((zdir / "starfield.json").read_text(encoding="utf-8"))

    star_files = sorted(glob.glob(str(zdir / "stars_mag*.json")))
    if not star_files:
        return None
    # The deepest list contains every star either sky can show.
    deepest = max(star_files, key=lambda f: json.loads(
        Path(f).read_text(encoding="utf-8"))["limitingMag"])
    stars = json.loads(Path(deepest).read_text(encoding="utf-8"))["stars"]

    now_mag = field["skies"]["now"]["limiting_mag"]
    named = [s for s in stars if s.get("name")]
    named.sort(key=lambda s: s["mag"])

    mask = visible_sky(zdir, pano)
    catalogue = []
    occluded = 0
    for s in named[:120]:
        az, alt = az_alt(s, pano)
        if alt < 5:
            continue           # too low to point at honestly
        if mask is not None:
            x = int(round(s["x"])) % pano["width"]
            y = int(round(s["y"]))
            if not (0 <= y < mask.shape[0] and mask[y, x]):
                occluded += 1  # behind a building; the compositor drew nothing
                continue
        if len(catalogue) >= 40:
            break
        catalogue.append({
            "name": s["name"],
            "constellation": s.get("constellation"),
            "magnitude": round(s["mag"], 2),
            "altitude_deg": round(alt),
            "compass": compass(az),
            "visible_tonight": s["mag"] <= now_mag,
        })

    # Constellations with enough members up to actually trace.
    counts: dict[str, int] = {}
    for s in stars:
        c = s.get("constellation")
        if c:
            counts[c] = counts.get(c, 0) + 1

    cell = cell_facts(zdir)
    return {
        "place": field.get("name", zdir.name),
        "bortle_class": field.get("bortle"),
        **cell,
        "date_utc": field.get("date"),
        "stars_visible_tonight": field["skies"]["now"]["drawn"],
        "stars_visible_if_shielded": field["skies"]["restored"]["drawn"],
        "limiting_magnitude_tonight": now_mag,
        "limiting_magnitude_if_shielded": field["skies"]["restored"]["limiting_mag"],
        "catalogue_source": field.get("catalog"),
        "stars": catalogue,
        "named_stars_behind_buildings": occluded,
        "constellations_overhead": sorted(
            (c for c, n in counts.items() if n >= 4), key=lambda c: -counts[c])[:8],
        "pano": pano,
        "star_index": {s["name"]: s for s in named},
    }


SYSTEM = """You write short spoken tours of the night sky for people standing on \
a specific street corner, looking up at a 360-degree photograph of that exact spot.

You will be given a table of measured facts. You may state ONLY what is in that \
table. This is not a stylistic preference -- the project's entire claim is that \
these are the real stars over a real address, verified against an astronomical \
catalogue. Inventing a number, a name, a distance, a colour or a piece of \
mythology would break that, and it would break it invisibly, because an \
invented sky still sounds like a sky.

So:
- Never state a magnitude, altitude, direction, distance or count that is not \
in the table. Do not round a number into a different number.
- Never add mythology, history, or "ancient sailors used to..." material. You \
have not been given any and you must not supply it.
- If you want to say something you cannot source from the table, cut it.

Write for someone with no astronomy background. Be plain and warm, never \
grandiose. Short sentences -- this is heard, not read. No stage directions, no \
"welcome to", no sign-off.

The arc that works:
1. Open by naming where they are standing and how many stars are above them \
   tonight. One sentence.
2. Walk through a handful of the brightest stars. For each: its name, roughly \
   where to look, and one concrete fact drawn from the table.
3. Somewhere in the middle, point at a star that is in the table but NOT \
   visible tonight -- one where visible_tonight is false -- and say plainly \
   that the street lighting is what is hiding it.
4. Close on the two counts: how many are visible tonight versus how many would \
   be if the lighting were shielded. Let the numbers do the work.

Set `star` to the exact name from the table for any segment about one star, and \
null for the opening and closing lines. Spell the name in `text` exactly as it \
appears in the table, so it can be located in the audio."""


def write_script(facts: dict, model: str, max_stops: int) -> list[Segment]:
    import anthropic  # noqa: PLC0415 -- optional until narration is built

    payload = {k: v for k, v in facts.items() if k not in ("pano", "star_index")}
    client = anthropic.Anthropic()
    response = client.messages.parse(
        model=model,
        max_tokens=8000,
        system=SYSTEM,
        messages=[{
            "role": "user",
            "content": (
                f"Measured facts for this corner:\n\n```json\n"
                f"{json.dumps(payload, indent=1)}\n```\n\n"
                f"Write the tour as at most {max_stops + 2} segments, of which "
                f"at most {max_stops} name a star."
            ),
        }],
        output_format=Script,
    )
    return response.parsed_output.segments


def speak(text: str, voice: str, key: str) -> tuple[bytes, list[dict]]:
    """Audio plus character-level timing, so highlights land on the word."""
    import urllib.request  # noqa: PLC0415

    body = json.dumps({
        "text": text,
        "model_id": ELEVEN_MODEL,
        "voice_settings": {"stability": 0.4, "similarity_boost": 0.75},
    }).encode()
    req = urllib.request.Request(
        ELEVEN_URL.format(voice=voice), data=body,
        headers={"xi-api-key": key, "Content-Type": "application/json"})
    payload = json.loads(urllib.request.urlopen(req, timeout=300).read())

    audio = base64.b64decode(payload["audio_base64"])
    align = payload.get("normalized_alignment") or payload.get("alignment") or {}
    chars = align.get("characters", [])
    starts = align.get("character_start_times_seconds", [])
    ends = align.get("character_end_times_seconds", [])
    timing = [{"c": c, "s": s, "e": e} for c, s, e in zip(chars, starts, ends)]
    return audio, timing


def build(zdir: Path, args) -> dict | None:
    facts = gather_facts(zdir)
    if facts is None:
        print(f"  {zdir.name}: no star list — run 32_starry_pano.py first")
        return None

    segments = write_script(facts, args.model, args.max_stops)
    print(f"  {zdir.name}: {len(segments)} segments")

    # Stitch into one utterance so the voice keeps its rhythm across sentences,
    # and remember where each segment starts in the combined text.
    spans, joined = [], ""
    for seg in segments:
        start = len(joined)
        joined += seg.text.strip() + " "
        spans.append((start, len(joined.strip())))
    joined = joined.strip()

    timing: list[dict] = []
    if not args.no_audio:
        key = os.environ.get("ELEVENLABS_API_KEY")
        if not key:
            print("  ELEVENLABS_API_KEY missing — writing the script only "
                  "(re-run without --no-audio once the key is set)")
        else:
            audio, timing = speak(joined, args.voice, key)
            (zdir / "narration.mp3").write_bytes(audio)
            print(f"  wrote narration.mp3 ({len(audio) / 1024:.0f} KB, "
                  f"{len(timing)} timed characters)")

    # Without audio there is no alignment, so pace the captions from the text
    # itself. Rough, but it keeps the tour usable (and the camera moving)
    # before an ElevenLabs key exists -- and it is replaced by real timing the
    # moment one does.
    WORDS_PER_SECOND = 2.6
    estimated: list[float] = []
    if not timing:
        clock = 0.0
        for seg in segments:
            estimated.append(clock)
            clock += max(1.6, len(seg.text.split()) / WORDS_PER_SECOND) + 0.45
        estimated.append(clock)

    def at(index: int, which: str) -> float | None:
        if not timing:
            return None
        i = min(max(index, 0), len(timing) - 1)
        return timing[i][which]

    pano = facts["pano"]
    out_segments = []
    for i, (seg, (start, end)) in enumerate(zip(segments, spans)):
        begin = at(start, "s") if timing else estimated[i]
        finish = at(end - 1, "e") if timing else estimated[i + 1] - 0.45
        entry: dict = {
            "text": seg.text.strip(),
            "startMs": round((begin or 0) * 1000),
            "endMs": round((finish or 0) * 1000),
        }
        lamps = (facts.get("lamps") or {}).get("visible_sample") or []
        if seg.lamp is not None and 0 <= seg.lamp < len(lamps):
            lamp = lamps[seg.lamp]
            entry["lamp"] = lamp
            entry["star"] = {"name": f"street light, {lamp['distance_m']} m {lamp['compass']}",
                             "magnitude": 0,
                             "azimuthDeg": lamp["azimuthDeg"],
                             "altitudeDeg": lamp["altitudeDeg"]}
            # Wider than a star stop: a lamp is read in context — the road, the
            # poles either side — not as a point.
            entry["look"] = {"azimuthDeg": lamp["azimuthDeg"],
                             "altitudeDeg": lamp["altitudeDeg"],
                             "fovDeg": LAMP_FOV}
            entry["highlightMs"] = entry["startMs"] + 700

        star = facts["star_index"].get(seg.star or "")
        if star:
            az, alt = az_alt(star, pano)
            entry["star"] = {
                "name": star["name"],
                "constellation": star.get("constellation"),
                "magnitude": round(star["mag"], 2),
                "x": star["x"], "y": star["y"],
                "azimuthDeg": round(az, 2),
                "altitudeDeg": round(alt, 2),
            }
            # Where the camera should be while this is spoken.
            entry["look"] = {"azimuthDeg": round(az, 2),
                             "altitudeDeg": round(alt, 2),
                             "fovDeg": STOP_FOV}
            # When to ring it: the moment its name is actually said.
            said = seg.text.find(star["name"])
            if said >= 0 and timing:
                entry["highlightMs"] = round((at(start + said, "s") or 0) * 1000)
            else:
                # No alignment: ring it a beat after the segment opens.
                entry["highlightMs"] = entry["startMs"] + 600
        elif seg.star:
            print(f"    note: '{seg.star}' is not in the supplied list — no highlight")
        out_segments.append(entry)

    doc = {
        "zone": zdir.name,
        "place": facts["place"],
        "voice": args.voice if timing else None,
        "model": args.model,
        "audio": "narration.mp3" if timing else None,
        "timing": "measured" if timing else "estimated",
        "durationMs": out_segments[-1]["endMs"] if out_segments else 0,
        "segments": out_segments,
        "note": ("Script written by Claude from measured values only; star "
                 "positions are HYG catalogue entries placed by compass azimuth."),
    }
    (zdir / "narration.json").write_text(json.dumps(doc, indent=2), encoding="utf-8")
    return doc


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("city", nargs="?", default="toronto")
    ap.add_argument("--zone")
    ap.add_argument("--model", default="claude-opus-5")
    ap.add_argument("--voice", default=DEFAULT_VOICE)
    ap.add_argument("--max-stops", type=int, default=MAX_STOPS)
    ap.add_argument("--no-audio", action="store_true",
                    help="write the script without calling ElevenLabs")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    if not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("ANTHROPIC_API_KEY missing from pipeline/.env")

    zones = json.loads((DATA_DIR / args.city / "top.json").read_text(encoding="utf-8"))
    if args.zone:
        zones = [z for z in zones if z["id"] == args.zone] or sys.exit(f"no zone {args.zone}")

    built = skipped = 0
    for zone in zones:
        zdir = DATA_DIR / args.city / "zones" / zone["id"]
        if (zdir / "narration.json").exists() and not args.force:
            skipped += 1
            continue
        if build(zdir, args):
            built += 1
    print(f"done: {built} narrated, {skipped} cached")


if __name__ == "__main__":
    main()
