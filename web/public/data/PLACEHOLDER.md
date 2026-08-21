# ⚠️ PARTIALLY REAL DATA — read before demoing

Current state of this directory:

- `cities.json` — real config (six cities, hand-checked bboxes).
- `toronto/cells.geojson` + `top.json` — **severity/tier/rank/bortle/stars
  are real measurements** (Falchi 2015 atlas via the lightpollutionmap.info
  tile fallback, SPEC §6; values are continuous but inverted from the legend
  color ramp, so coarser than the source GeoTIFF). **growth_pct_yr / years /
  proj are still SYNTHETIC** until the VIIRS downloads finish, then
  `20_trend.py toronto --force` makes them real.
- `global/cells.geojson` — still fully synthetic (fallback is city-only;
  needs the real atlas GeoTIFF, then `10_grid.py --global --force`).
- `toronto/zones/toronto-049/` — hand-made placeholder zone folder from
  Phase 1; its cell id no longer exists. Phase 4 replaces it with real zone
  folders and deletes it.

Check with `npm run validate:data` (zod) or `python pipeline/validate.py`
(pydantic). Delete this file only when every number here traces to a real
raster or a sourced constant.
