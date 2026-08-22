# ⚠️ PARTIALLY REAL DATA — read before demoing

Current state of this directory:

- `cities.json` — real config (six cities, hand-checked bboxes).
- `toronto/cells.geojson` + `top.json` — **real measurements end to end**:
  severity/tier/rank/bortle/stars from the Falchi 2015 atlas (via the
  lightpollutionmap.info tile fallback, SPEC §6 — inverted from the legend
  color ramp, so coarser than the source GeoTIFF), and growth/years/proj
  from real VIIRS annual composites 2012–2024 (per-cell OLS backtest
  R²=0.944, MAE=3.99 nW — see pipeline/trend_metrics.json). Note: the 2012
  composite covers Apr–Dec only.
- `toronto/zones/<id>/` — **real**: Street View Static photos, classifier
  predictions (see model/metrics.json for honest accuracy), savings computed
  from sourced constants (SPEC §9), Claude-written diagnosis over those
  numbers only. `before.jpg`/`after.jpg`/`timelapse.mp4` are Phase 5.
- `global/cells.geojson` — still fully synthetic (fallback is city-only;
  needs the real atlas GeoTIFF, then `10_grid.py --global --force`).

Check with `npm run validate:data` (zod) or `python pipeline/validate.py`
(pydantic). Delete this file only when every number here traces to a real
raster or a sourced constant.
