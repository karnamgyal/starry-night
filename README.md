# Starry Night
<img width="1280" height="720" alt="Starry Night — a night Earth ringed by streetlights under a starry sky" src="https://github.com/user-attachments/assets/106d626e-5178-43de-93f3-8b922217577f" />

**Starry Night** opens on a spinning Earth wearing its real satellite night
lights, flies down into Toronto, and shows a 250 m grid of light-pollution
hotspots measured from orbit — then, when you click a block, aims Street View
at that block's actual streetlight poles, detects each fixture with a model we
trained, tells you which ones waste light, what shielding them saves in
dollars, kilowatt-hours, and CO₂, and shows the same street re-rendered with
the stars returned.

Ignition Hacks 2026 · **Environment track** · Demo city: Toronto

## The problem

Skyglow is wasted energy pointed at the sky. It erases the stars, disorients
migrating birds and nocturnal insects, and disrupts human sleep — and it is
getting worse fast: citizen-science measurements show the night sky brightened
by **~9.6% per year** from 2011–2022, doubling sky brightness in under 8 years
(Kyba et al., *Science* 379, 2023, doi:10.1126/science.abq7781). Most of that
light comes from fixtures that could simply be shielded.

## Who it's for

- **Municipal lighting departments** deciding which blocks to retrofit first,
  with a payback period attached.
- **DarkSky chapters** who need measured, per-block evidence instead of
  anecdotes.
- **Residents** who want to point a 311 report at a specific pole.

## How it works

Everything slow, paid, or flaky runs **once, offline**, and commits its
outputs; the site reads static files.

```
DATA (offline, pipeline/)                                  SITE (static, web/)
─────────────────────────                                  ───────────────────
EOG VIIRS VNL 2013–24  ─┬─> 10_grid + 20_trend ─> cells.geojson ─> Mapbox globe → city grid
Falchi atlas (tiles)   ─┘        └─> 25_forecast_ml (XGBoost) ─> proj 2025–30 ─> year scrubber
Toronto pole census ────> 15_streetlights ─> per-cell fixture counts + lamp layer
                    └───> 45_detect: pole-aimed Street View ─> YOLO fixture boxes ─> panel thumbs
model/shield_yolo11n.pt ─┘
constants.yaml ─────────> 50_savings ─> kWh / $ / CO₂ / payback  (pure arithmetic)
Claude (structured) ────> 60_diagnose ─> two sentences about the numbers above
Gemini 2.5 Flash Image ─> 70_render ─> before.jpg / after.jpg ─> slider
```

## Key technologies

Next.js 15 + TypeScript + Tailwind/shadcn · Mapbox GL v3 (globe → 3D city,
custom three.js lamp layer with GPU particle beams) · Python pipeline
(rasterio, geopandas, XGBoost) · YOLO-World + fine-tuned YOLOv11n +
MobileNetV3 (PyTorch) · Google Street View Static · Gemini 2.5 Flash Image ·
Claude structured output · zod + pydantic twin data contracts.

## Notable technical decisions

- **Compute offline, serve static.** Every generated or fetched artifact is
  committed under `web/public/data/` and validated by twin schemas (zod +
  pydantic) so a contract mismatch fails at build time, not mid-demo. The site
  runs with **no API keys** because the data is committed (the basemap needs a
  free Mapbox public token; everything else works without it).
- **A real census, not an estimate.** Toronto's open pole dataset (305,237
  poles → 220,714 light-emitting) gives true per-cell fixture counts, so the
  savings math multiplies real poles — not a per-km guess.
- **Per-fixture detection with zero hand labels.** Street View is aimed at
  individual census poles by bearing math; a YOLOv11n detector fine-tuned on
  775 auto-labeled images (labels from folder names, a public dataset, and
  Edmonton's official LED-conversion inventory — provenance for every image in
  `model/detect/provenance.csv`) finds and classifies each fixture.
- **Trend + forecast on 12 years of measurements.** Per-cell OLS on VIIRS
  radiance, upgraded by an XGBoost residual model that beats the OLS baseline
  by 26% MAE on a 2022–24 holdout.
- **The LLM writes prose, never numbers.** Diagnosis text is a structured
  Claude call constrained to the computed values.

## Model results (all honest, held-out)

**Trend / forecast** (`pipeline/trend_metrics.json`, `forecast_metrics.json`)
— predict recent radiance per cell from earlier years, 10,388 Toronto cells:

| Model | R² | MAE (nW) |
|---|---|---|
| OLS on log radiance (2012–21 → 2024) | 0.938 | 4.26 |
| XGBoost residual (2022–24 holdout) | 0.943 | 4.64 — **25.7% better MAE than the OLS baseline on the same holdout** (6.24) |

**Fixture models** (`model/metrics.json`, `model/detect/metrics.json`):

- Stage 1 classifier (MobileNetV3, 3-class, 551 weakly-labeled images): val
  accuracy 0.764, unshielded recall 0.833. Confusion matrix (rows = true
  partial / shielded / unshielded): `[20,4,6] / [6,24,2] / [4,4,40]`.
- Stage 2 detector (YOLOv11n fine-tune, 641/134 split): held-out **mAP50
  0.642** (mAP50-95 0.486); on the Edmonton inventory-labeled subset alone,
  mAP50 0.607 with shielded precision 0.92. Stage 1 scored **0.42** on the
  same held-out boxes, so Stage 2 is the production path
  (`pipeline/45_detect.py --model model/detect/shield_yolo11n.pt`).

## Measured vs. modeled vs. generated

Severity, radiance history, and pole counts are **measured**; growth and
2025–30 are **modeled**; savings are **computed** arithmetic from sourced
constants; before/after renders and diagnosis prose are **generated** and
never feed any number. The per-file table lives in
[web/public/data/DATA.md](web/public/data/DATA.md).

## Data sources & licenses

| Source | Use | License |
|---|---|---|
| EOG VIIRS VNL annual composites (Colorado School of Mines) | radiance 2013–2024 | free registration, cite EOG |
| Falchi et al. 2016 World Atlas (via lightpollutionmap.info tiles) | severity/Bortle | CC BY-NC 4.0 |
| NASA Black Marble 2016 | globe texture | public domain |
| City of Toronto — Topographic Mapping: Poles | fixture census | Open Government Licence – Toronto |
| City of Edmonton — LED Streetlight Conversion (`rxke-mcvd`) | detector training labels | Open Data Licence (Edmonton) |
| Team16Project/Street-Light-Dataset | detector training images | per repo |
| OpenStreetMap `highway=street_lamp` | lamp fallback for cities without a census | ODbL 1.0 |
| Google Street View Static | fixture photos (displayed under Google's terms) | API |

## Running it locally

The site works on committed data with nothing else running. Two optional
services add live behaviour; each one degrades to a message rather than an
error when it is absent.

### 1. The site (required)

```bash
cd web
npm install
cp .env.example .env.local     # add a free Mapbox public token, or the map stays blank
npm run dev                    # http://localhost:3000
```

That alone gives you the landing, the map, the timelapse, and the six surveyed
corners with their panoramas, narration and detected fixtures — all from
committed data.

### 2. Duriscoe sky glow (optional)

Computes ALR, NELM and Bortle live for whatever cell you click, instead of the
values baked into the grid.

```bash
pip install -r viirs_duriscoe/requirements.txt
python -m viirs_duriscoe.server        # http://localhost:8000
```

Without it the panel says the live metrics are unavailable and the rest of the
cell data still shows.

### 3. On-demand sky generator (optional)

Lets you click ANY cell — not just the six surveyed ones — and build a 360°
night panorama for it.

```bash
pip install -r pipeline/requirements-service.txt
cp pipeline/.env.example pipeline/.env  # needs GOOGLE_MAPS_API_KEY + GEMINI_API_KEY
python pipeline/serve_starry.py         # http://localhost:8787
```

A cold generation takes about 40 seconds and costs ~37 Street View requests
plus one Gemini image generation; the result is cached by location. Without it
the panel says the sky has not been built for that corner yet.

### Which variable turns which service on

Both default to localhost, and both are skipped entirely unless the variable is
set or you are in development — otherwise a deployed page would spend every
click on a request to the *visitor's* own machine, which an https page blocks
before it is even sent.

| Service | Set this on the site | Frontend flag |
|---|---|---|
| Duriscoe sky glow | `NEXT_PUBLIC_SKYGLOW_URL` | `SKYGLOW_ENABLED` |
| Sky generator | `NEXT_PUBLIC_STARRY_SERVICE_URL` | `STARRY_SERVICE_ENABLED` |

Deploying either as a web service: see [pipeline/README-DEPLOY.md](pipeline/README-DEPLOY.md).

### Regenerating data

Pipeline steps are optional and documented in [pipeline/README.md](pipeline/README.md).
Validate any data change with `npm run validate:data` (zod) or
`python pipeline/validate.py` (pydantic) — they are mirrors and must agree.
Star positions have their own check: `npm run verify:stars`.

## Team

| Person | Owns |
|---|---|
| A · Front | Map/globe, lamp layer, panels, deploy |
| B · Data | Rasters, grid, trend + forecast |
| C · Analysis | Street View, detector/classifier, savings, diagnosis |
| D · Story | Renders, video, README, submission |

## Tracks & category

Environment track. Also relevant: Best Use of AI (two trained models + three
generative APIs, each constrained to what it is good at).
