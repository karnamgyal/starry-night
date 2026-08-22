"""cell + fixtures + savings -> diagnosis.json via Claude (SPEC section 7).

  python 60_diagnose.py <city> [--force]

Structured output through a forced tool call: {headline, cause, fix, caveat},
each <= 30 words, temperature 0. The prompt contains only numbers we already
computed — the model writes prose, it does not invent values.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import requests
from dotenv import load_dotenv

from common import DATA_DIR, PIPELINE_DIR, write_json
from schemas import Diagnosis

API_URL = "https://api.anthropic.com/v1/messages"
MODEL = "claude-sonnet-5"
MAX_WORDS = 30

FIELD = {"type": "string", "description": f"at most {MAX_WORDS} words"}
TOOL = {
    "name": "diagnosis",
    "description": "Plain-English diagnosis of one light-pollution zone.",
    "input_schema": {
        "type": "object",
        "properties": {"headline": FIELD, "cause": FIELD, "fix": FIELD, "caveat": FIELD},
        "required": ["headline", "cause", "fix", "caveat"],
    },
}
SYSTEM = (
    "You write two-sentence diagnoses of urban light pollution for a city dashboard. "
    "Use ONLY the numbers provided in the JSON — never invent, estimate, or extrapolate "
    "figures, and never attach units or scales that are not given. Units: severity is "
    "the artificial-to-natural sky-brightness ratio (unitless, ~1 rural to ~60 downtown); "
    "growth_pct_yr is %/year; savings fields are per year. "
    f"Each field at most {MAX_WORDS} words, plain English, no emoji, no hype."
)


def diagnose(key: str, payload: dict) -> Diagnosis:
    resp = requests.post(API_URL, timeout=120, headers={
        "x-api-key": key, "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    }, json={
        # SPEC says temperature 0; the claude-5 family deprecates the param and
        # is deterministic-by-default, so it is omitted. Thinking off: not
        # useful for two sentences of prose over fixed numbers.
        "model": MODEL, "max_tokens": 600,
        "thinking": {"type": "disabled"},
        "system": SYSTEM,
        "tools": [TOOL], "tool_choice": {"type": "tool", "name": "diagnosis"},
        "messages": [{"role": "user", "content": json.dumps(payload)}],
    })
    resp.raise_for_status()
    block = next(b for b in resp.json()["content"] if b["type"] == "tool_use")
    out = block["input"]
    for field, text in out.items():
        if len(str(text).split()) > MAX_WORDS:
            print(f"  warning: {field} over {MAX_WORDS} words")
    return Diagnosis(**out)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key:
        sys.exit("ANTHROPIC_API_KEY missing from pipeline/.env")

    top_path = DATA_DIR / args.city / "top.json"
    if not top_path.exists():
        sys.exit(f"{top_path} missing — run 10_grid.py {args.city} first")

    for zone in json.loads(top_path.read_text()):
        zone_dir = DATA_DIR / args.city / "zones" / zone["id"]
        out = zone_dir / "diagnosis.json"
        fixtures_path, savings_path = zone_dir / "fixtures.json", zone_dir / "savings.json"
        if not (fixtures_path.exists() and savings_path.exists()):
            print(f"{zone['id']}: needs fixtures.json + savings.json first, skipping")
            continue
        if out.exists() and not args.force:
            print(f"{zone['id']}: diagnosis.json exists (--force to redo)")
            continue
        payload = {
            "zone": zone,
            "fixtures": json.loads(fixtures_path.read_text()),
            "savings": json.loads(savings_path.read_text()),
        }
        diagnosis = diagnose(key, payload)
        write_json(out, diagnosis.model_dump(mode="json"))
        print(f"  {diagnosis.headline}")


if __name__ == "__main__":
    main()
