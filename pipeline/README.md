# pipeline/

Python 3.11+ offline data pipeline. Run top to bottom once; every step writes
into `web/public/data/` and skips outputs that already exist unless `--force`
(idempotent, resumable). All JSON is validated through `schemas.py` (pydantic,
mirror of `web/lib/schemas.ts`) before it is written.

```
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # fill in keys for 00/30/60/70/80
```

## Where rasters go (`raw/`, gitignored)

| Path | What | Where it comes from |
|---|---|---|
| `raw/atlas/World_Atlas_2015.tif` | Falchi 2016 World Atlas of Artificial Night Sky Brightness (GeoTIFF, values = artificial/natural sky-brightness ratio) | GFZ Data Services, doi:10.5880/GFZ.1.4.2016.001 — free but click-through; `00_download.py` prints the steps |
| `raw/viirs/VNL_2012.tif` … `VNL_2024.tif` | VIIRS annual nighttime lights composites (average-masked radiance, nW/cm²/sr) | Earth Observation Group (Colorado School of Mines), free account; `00_download.py` downloads with `EOG_USERNAME`/`EOG_PASSWORD` |
| `raw/texture/BlackMarble_2016.jpg` | NASA Black Marble 2016 (globe texture source, public domain) | NASA Visible Earth; `00_download.py` fetches it |
| `raw/synthetic/atlas.tif`, `raw/synthetic/viirs_2012..2024.tif` | **Fake** test rasters for the Toronto bbox | `make_synthetic_raster.py` (the only script allowed to invent values) |

`10_grid.py` / `20_trend.py` use the real files when present, otherwise fall
back to `raw/synthetic/` with a loud warning. After real rasters land, rerun
with `--force` to overwrite the synthetic-derived outputs.

## Steps (SPEC section 7)

| Step | Input → Output |
|---|---|
| `00_download.py` | fetches/instructs for the three raster sources above |
| `make_synthetic_raster.py` | fake atlas + VIIRS 2012–2024 for immediate testing |
| `10_grid.py` | atlas + bbox → `toronto/cells.geojson` (severity, tier, rank, bortle, stars_visible, center) + `top.json` |
| `20_trend.py` | VIIRS 2012–24 stack → adds `growth_pct_yr`, `years{}`, `proj{}`; writes `trend_metrics.json` (R², MAE of 2012–21 → 2024 backtest) |
| `30_sample_streetview.py` | top zones → `zones/<id>/sv_1..5.jpg` (Person C) |
| `40_classify.py` | JPGs → `fixtures.json` via `model/predict.py` (Person C) |
| `50_savings.py` | fixtures + `constants.yaml` → `savings.json` (Person C) |
| `60_diagnose.py` | numbers → `diagnosis.json`, Claude structured output (Person C) |
| `70_render.py` | best SV JPG → `before.jpg`/`after.jpg`, Gemini (Person D) |
| `80_video.py` | before+after → `timelapse.mp4`, Seedance via fal.ai (Person D) |

Check committed output anytime with `cd web && npm run validate:data`.

Trend-model backtest numbers for the main README live in
`trend_metrics.json` after `20_trend.py` runs.
