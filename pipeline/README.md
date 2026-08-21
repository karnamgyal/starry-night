# pipeline/

Python 3.11 offline data pipeline. Run top to bottom once; every step writes into
`web/public/data/` and skips outputs that already exist (idempotent, resumable).

```
pip install -r requirements.txt
cp .env.example .env   # fill in keys
./run_all.sh
```

## Steps (see SPEC §7)

| Step | Input → Output |
|---|---|
| `00_download.py` | fetch rasters + night texture into `raw/` |
| `10_grid.py` | atlas GeoTIFF + city bbox → `cells.geojson`, `top.json` |
| `20_trend.py` | VIIRS 2012–24 stack → adds `growth_pct_yr`, `years{}`, `proj{}` |
| `30_sample_streetview.py` | top zones → `zones/<id>/sv_1..5.jpg` |
| `40_classify.py` | JPGs → `zones/<id>/fixtures.json` (via `model/predict.py`) |
| `50_savings.py` | fixtures + `constants.yaml` → `zones/<id>/savings.json` |
| `60_diagnose.py` | cell + fixtures + savings → `zones/<id>/diagnosis.json` (Claude, structured) |
| `70_render.py` | best SV JPG → `zones/<id>/before.jpg`, `after.jpg` (Gemini 2.5 Flash Image) |
| `80_video.py` | before + after → `zones/<id>/timelapse.mp4` (Seedance 2.0 via fal.ai) |

## Raster downloads (`raw/`)

- **World Atlas of Artificial Night Sky Brightness (Falchi 2016)** — GeoTIFF from GFZ
  Data Services (open, CC BY-NC). Severity layer.
- **VIIRS annual nighttime lights 2012–2024** — Earth Observation Group (Colorado School
  of Mines) annual composites; free account (`EOG_USERNAME`/`EOG_PASSWORD` in `.env`).
  Download only the tile covering Toronto.
- **NASA Black Marble 2016** — NASA Visible Earth, public domain. Downscale to 4k →
  `web/public/textures/earth-night.jpg`.

Fallback if downloads stall: lightpollutionmap.info XYZ tiles (decide by hour 6, SPEC §6).

## Contracts

All JSON outputs must validate against `schemas.py` (pydantic), which mirrors
`web/lib/schemas.ts` (zod). Check committed data with `cd web && npm run validate:data`.
