"""fixtures.json + constants.yaml -> savings.json (SPEC section 9, exactly).

  python 50_savings.py <city> [--force]

Pure arithmetic from sourced constants — no model, no LLM. Every
intermediate term is written so the panel can show the math.
"""
from __future__ import annotations

import argparse
import json
import sys

from common import DATA_DIR, load_constants, write_json
from schemas import Fixtures, Savings


def compute(
    constants: dict, fixtures: Fixtures, bortle: int, cell_fixtures: int | None = None
) -> Savings:
    fx, en, retro = constants["fixtures"], constants["energy"], constants["retrofit"]
    grid = constants["grid"]
    stars = {int(k): v for k, v in constants["bortle"]["stars_visible"].items()}

    if cell_fixtures is not None:
        # COUNTED, not estimated: the actual number of light-emitting poles the
        # city records inside this cell (15_streetlights.py). The fallback below
        # multiplies a city-wide average road density by a constant cell area,
        # which is identical for every cell in every city — it produced 16.1
        # fixtures everywhere and made the savings figures meaningless.
        fixtures_est = float(cell_fixtures)
    else:
        cell_area_km2 = (grid["cell_size_m"] / 1000) ** 2
        road_km_in_cell = fx["road_density_km_per_km2"] * cell_area_km2
        fixtures_est = fx["fixtures_per_km_road"] * road_km_in_cell
    unshielded_est = fixtures_est * fixtures.pct_unshielded
    # Unshielded stock is legacy heads, so HPS wattage (SPEC section 9).
    wasted_kwh_yr = unshielded_est * fx["watts_hps"] * fx["hours_per_year"] * fx["waste_fraction"] / 1000
    dollars_yr = wasted_kwh_yr * en["price_per_kwh_cad"]
    co2_t_yr = wasted_kwh_yr * en["grid_g_co2_per_kwh"] / 1e6
    # Cheapest intervention that achieves shielding: the retrofit shield kit.
    retrofit_cost = unshielded_est * retro["cost_shield_kit_cad"]
    # None, not 0.0. With no unshielded stock this is 0/0, and writing 0 made the
    # panel display "payback: 0 years" — instant profit on a zone that saves
    # nothing. The schema allows null and the UI hides the tile.
    payback_years = round(retrofit_cost / dollars_yr, 1) if dollars_yr else None

    return Savings(
        fixtures_est=round(fixtures_est, 1),
        unshielded_est=round(unshielded_est, 1),
        wasted_kwh_yr=round(wasted_kwh_yr, 0),
        dollars_yr=round(dollars_yr, 0),
        co2_t_yr=round(co2_t_yr, 2),
        retrofit_cost=round(retrofit_cost, 0),
        payback_years=payback_years,
        stars_before=stars[bortle],
        stars_after=stars[max(min(bortle - 2, 9), 1)],
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("city")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    constants = load_constants()
    top_path = DATA_DIR / args.city / "top.json"
    if not top_path.exists():
        sys.exit(f"{top_path} missing — run 10_grid.py {args.city} first")
    bortle_by_id = {z["id"]: z["bortle"] for z in json.loads(top_path.read_text())}

    # Real per-cell fixture counts, if 15_streetlights.py has run.
    cells_path = DATA_DIR / args.city / "cells.geojson"
    counts: dict[str, int] = {}
    if cells_path.exists():
        with open(cells_path, encoding="utf-8") as f:
            for feature in json.load(f)["features"]:
                props = feature["properties"]
                if props.get("fixtures") is not None:
                    counts[props["id"]] = props["fixtures"]
    if counts:
        print(f"using counted fixtures for {len(counts):,} cells")
    else:
        print("WARNING: no per-cell fixture counts - falling back to the "
              "city-average estimate, which is the same value for every cell. "
              "Run 15_streetlights.py first.")

    for zone_id, bortle in bortle_by_id.items():
        zone_dir = DATA_DIR / args.city / "zones" / zone_id
        fixtures_path = zone_dir / "fixtures.json"
        out = zone_dir / "savings.json"
        if not fixtures_path.exists():
            print(f"{zone_id}: no fixtures.json yet, skipping")
            continue
        if out.exists() and not args.force:
            print(f"{zone_id}: savings.json exists (--force to redo)")
            continue
        fixtures = Fixtures(**json.loads(fixtures_path.read_text()))
        savings = compute(constants, fixtures, bortle, counts.get(zone_id))
        write_json(out, savings.model_dump(mode="json"))


if __name__ == "__main__":
    main()
