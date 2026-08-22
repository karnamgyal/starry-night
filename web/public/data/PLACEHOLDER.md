# Data provenance

- `cities.json` — city config and bboxes.
- `toronto/cells.geojson` + `top.json` — Falchi atlas–derived severity/tier/rank/Bortle;
  `years` from EOG VIIRS annual VNL **2013–2024** (2012 omitted: partial Apr–Dec
  composite); `proj` 2025–2030 from an XGBoost residual regressor on that series
  (`pipeline/25_forecast_ml.py`, metrics in `pipeline/forecast_metrics.json`);
  `growth_pct_yr` from the 2024→2030 path.
- `toronto/zones/<id>/` — Street View samples, fixture classifier outputs
  (`model/metrics.json`), savings from `pipeline/constants.yaml`, diagnosis
  prose constrained to those numbers.
- `global/cells.geojson` — coarse globe overlay; regenerate with the atlas
  GeoTIFF via `10_grid.py --global --force` when available.

Validate with `npm run validate:data` (zod) or `python pipeline/validate.py`
(pydantic).
