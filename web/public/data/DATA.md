# Data provenance

Every file the site serves, and where its numbers come from.

- **MEASURED** — read off an instrument or an authoritative census; we did not model it.
- **MODELED** — output of a model we trained/fit on measured data.
- **COMPUTED** — deterministic arithmetic from measured/modeled inputs and sourced constants.
- **GENERATED** — produced by a generative model; illustrative, never used in any calculation.

| File | Class | Source |
|---|---|---|
| `cities.json` | COMPUTED | Hand-maintained config: city ids, centers, bboxes. |
| `toronto/cells.geojson` — `severity`, `radiance`, `years{2013..2024}`, `bortle`, `stars_visible` | MEASURED | EOG VIIRS VNL annual composites (Colorado School of Mines) + Falchi 2016 atlas; 2012 omitted (partial Apr–Dec composite). |
| `toronto/cells.geojson` — `fixtures` | MEASURED | City of Toronto street pole census (Open Government Licence – Toronto), light-emitting subtypes only, joined per cell by `15_streetlights.py`. |
| `toronto/cells.geojson` — `proj{2025..2030}`, `growth_pct_yr`, `proj_source` | MODELED | XGBoost residual regressor on the 2013–2024 VNL series (`25_forecast_ml.py`; backtest metrics in `pipeline/forecast_metrics.json`). |
| `toronto/cells.geojson` — `tier`, `rank` | COMPUTED | Quantiles/ordering of the measured severity. |
| `toronto/streetlights.geojson` — positions | MEASURED | Toronto pole census (or OSM `highway=street_lamp` fallback; the `coverage` block names which). Render set is a deterministic spatial sample — counts live in `cells.geojson`. |
| `toronto/streetlights.geojson` — `i` intensity | COMPUTED | Linear rescale of the containing cell's measured severity (scale documented in the file's `coverage.intensity_scale`). |
| `toronto/top.json` | COMPUTED | Top cells by measured severity; names from the neighbourhood gazetteer in `pipeline/constants.yaml`. |
| `toronto/zones/<id>/sv_*.jpg` | MEASURED | Google Street View Static photographs (Google imagery, displayed under its terms). |
| `toronto/zones/<id>/fixtures.json` | MODELED | Our MobileNetV3 shielding classifier on the Street View photos (`model/metrics.json`); low-confidence predictions dropped. |
| `toronto/zones/<id>/savings.json` | COMPUTED | Arithmetic in `50_savings.py` from fixture counts and sourced constants in `pipeline/constants.yaml` (wattage, hours, $/kWh, gCO2/kWh). No model, no LLM. |
| `toronto/zones/<id>/diagnosis.json` | GENERATED | Claude structured output, constrained to prose about the computed numbers above (it invents no values). |
| `toronto/zones/<id>/before.jpg`, `after.jpg` | GENERATED | Gemini 2.5 Flash Image edits of one real Street View photo (lighting/sky only). Illustrative. |
| `toronto/zones/<id>/timelapse.mp4` (when present) | GENERATED | Seedance 2.0 interpolation between the two renders. Illustrative. |
| `global/cells.geojson` | GENERATED | Currently derived from the synthetic test raster — the real global atlas GeoTIFF has not been downloaded. Regenerate with `10_grid.py --global --force` once it is; until then the globe view relies on the real NASA night texture, not these cells. |

Validate everything against the shared schemas with `npm run validate:data`
(zod) or `python pipeline/validate.py` (pydantic).
