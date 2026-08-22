# Starry Night

<img width="1280" height="720" alt="Starry Night, a night Earth ringed by streetlights under a starry sky" src="https://github.com/user-attachments/assets/106d626e-5178-43de-93f3-8b922217577f" />

**See where your city is erasing the night sky, down to the individual streetlight, and what fixing it would save.**

Starry Night opens on a spinning Earth wearing its real satellite night lights. Fly into Toronto and it shows a 250 m grid of light pollution measured from orbit across 12 years. Click any block and it aims Street View at that block's actual streetlight poles, detects each fixture with a model we trained, classifies it as shielded or unshielded, and turns the result into a retrofit plan with dollars, kilowatt hours, tonnes of CO2, and a payback period. Then it shows you the same street corner under the night sky it could have.

Built at Ignition Hacks 2026 for the Environment track. Demo city is Toronto, and the pipeline runs for any city.

## The problem

Skyglow is wasted energy pointed at the sky. It erases the stars, disorients migrating birds and nocturnal insects, and disrupts human sleep. It is also getting worse fast. Citizen science measurements show the night sky brightened by roughly 9.6% per year from 2011 to 2022, which doubles sky brightness in under 8 years (Kyba et al., Science 379, 2023, doi:10.1126/science.abq7781).

Most of that light comes from fixtures that could simply be shielded. The hard part is knowing which ones. Cities own hundreds of thousands of poles and nobody has walked them all.

## The solution

Starry Night closes that loop with measurements at three scales:

1. **From orbit.** VIIRS satellite radiance, gridded to 250 m cells, 2013 to 2024 observed and 2025 to 2030 forecast by a model we trained. This finds the blocks that are worst and getting worse.
2. **From the street.** For each hotspot block, the camera is aimed at real poles from the city's own pole census. A detector we trained finds every fixture in frame and classifies its shielding.
3. **In dollars.** Fixture counts multiply through published constants (wattage, hours, price per kWh, grid carbon intensity) into savings and payback. Pure arithmetic, no model and no LLM in any number.

The payoff is standing on the street itself. A 360 degree panorama of the clicked corner is relit to night and the real star catalogue is placed above it twice, once with the sky measured tonight and once with the sky a shielded retrofit gives back. Same corner, same instant, one number different.

## The impact

- **Municipal lighting departments** get a ranked retrofit list with a payback period per block instead of a citywide average.
- **Dark sky advocates** get per block, per fixture evidence instead of anecdotes.
- **Residents** get a specific pole to point a 311 report at.

For the top ranked Toronto block alone, the panel computes thousands of kWh and hundreds of dollars wasted per year with a payback of about 2.5 years, from a real census count of 44 poles in that single 250 m cell.

## Models we trained

| Model | Task | Training data | Key metrics |
|---|---|---|---|
| YOLOv11n fixture detector (Stage 2) | Detect every streetlight in an image and classify shielded vs unshielded in one pass | 775 auto labeled images, zero hand labels | mAP50 **0.642** held out, 0.607 on the inventory labeled subset, shielded precision 0.92 |
| MobileNetV3 shielding classifier (Stage 1) | 3 class shielded, partial, unshielded on a fixture crop | 551 weakly labeled Wikimedia Commons images | val accuracy **0.764**, unshielded recall 0.833 |
| XGBoost radiance forecaster | Project per cell radiance 2025 to 2030 | 12 years of VIIRS over 10,388 Toronto cells | backtest R2 **0.943**, MAE 4.64 nW, 25.7% better than the OLS baseline |

Supporting models we run but did not train: YOLO World for zero shot box proposals, Gemini 2.5 Flash Image for the night renders, and Claude for diagnosis prose that is constrained to numbers we computed. The Duriscoe skyglow model and the Crumey limiting magnitude formula (both physics, not ML) turn measured radiance into how many stars are actually visible.

### How the detector was trained without hand labels

Every training label traces to a folder name, a public dataset, or a city inventory field. The full derivation of all 775 images is committed in `model/detect/provenance.csv`.

| Source | Images | Label comes from |
|---|---|---|
| Wikimedia Commons search | 212 | The search phrase that found the image (globe and acorn lamps are unshielded by construction) |
| Team16 Street-Light-Dataset | 300 | A curated set of functioning cobra head fixtures, labeled shielded |
| City of Edmonton LED conversion inventory | 263 | The city's own `type` field per pole. LED maps to shielded, legacy HPS/MH to unshielded. One Street View image aimed at each sampled pole |

Boxes come from YOLO World. Training ran 40 epochs on an RTX 4090 in about 4 minutes. The Stage 1 classifier scored 0.42 on the same held out boxes, so Stage 2 is the production path.

Detailed metrics live in `model/metrics.json` (classifier, including the confusion matrix), `model/detect/metrics.json` (detector), `pipeline/trend_metrics.json` and `pipeline/forecast_metrics.json` (trend and forecast backtests).

Classifier confusion matrix, rows are true partial, shielded, unshielded:

```
[20  4  6]
[ 6 24  2]
[ 4  4 40]
```

## How it works

Everything slow, paid, or flaky runs once offline and commits its outputs. The site reads static files.

```
DATA (offline, pipeline/)                              SITE (static, web/)
EOG VIIRS VNL 2013-24  --+--> 10_grid + 20_trend --> cells.geojson --> globe and city grid
Falchi atlas (tiles)   --+       +--> 25_forecast_ml (XGBoost) --> 2025-30 --> year scrubber
Toronto pole census -------> 15_streetlights --> per cell fixture counts + lamp layer
                       +---> 45_detect: pole aimed Street View --> YOLO boxes --> panel
model/detect/shield_yolo11n.pt
constants.yaml ------------> 50_savings --> kWh, dollars, CO2, payback (arithmetic)
Claude (structured) -------> 60_diagnose --> two sentences about the numbers above
Gemini 2.5 Flash Image ----> 70_render --> before and after night renders
star catalogue ------------> 31_panorama + 32_starry_pano --> 360 degree night sky
```

## Project structure

```
starry-night/
├── web/                          Next.js 15 site, static export, no backend
│   ├── app/page.tsx              one page: globe -> city -> zone panel
│   ├── components/
│   │   ├── WorldMap.tsx          Mapbox GL globe to 3D city, one continuous camera
│   │   ├── ZonePanel.tsx         fixtures, savings, diagnosis, lightbox, one pager export
│   │   ├── StreetSky.tsx         "stand on this street" panorama entry
│   │   └── PanoramaViewer.tsx    360 viewer with detector highlights in 3D
│   ├── lib/
│   │   ├── constants.ts          every number and color the site uses, nothing inline
│   │   ├── schemas.ts            zod data contracts (mirror of pipeline/schemas.py)
│   │   ├── streetlightLayer.ts   three.js lamp posts with GPU particle beams
│   │   └── starfield/            real star catalogue rendering
│   └── public/data/              all committed pipeline output, see DATA.md
├── pipeline/                     Python 3.12, run top to bottom, idempotent
│   ├── 00_download.py            rasters, textures, the Toronto pole census
│   ├── 10_grid.py .. 25_forecast_ml.py   grid, trend, forecast
│   ├── 15_streetlights.py        pole census -> per cell counts + lamp layer
│   ├── 30_sample_streetview.py   road facing zone photos
│   ├── 45_detect.py              pole aimed photos -> per fixture boxes
│   ├── 50_savings.py .. 80_video.py      savings, diagnosis, renders
│   ├── 31_panorama.py, 32_starry_pano.py, starry_at.py, serve_starry.py
│   │                             360 panorama, night relight, star placement
│   ├── detect_pano.py            detector over the panorama, cached
│   ├── schemas.py, validate.py   pydantic contracts + full data validation
│   └── constants.yaml            physics and prices, each with a source URL
├── model/
│   ├── train.py, predict.py, shield_classifier.pt    Stage 1 classifier
│   ├── metrics.json              honest held out classifier numbers
│   └── detect/
│       ├── zeroshot.py           YOLO World zero shot boxes
│       ├── aim.py                bearing math to aim Street View at a pole
│       ├── build_dataset.py      auto labeled dataset assembly
│       ├── train_yolo.py         YOLOv11n fine tune + evaluation
│       ├── shield_yolo11n.pt     trained detector weights
│       ├── metrics.json          detector metrics
│       └── provenance.csv        where every training label came from
├── viirs_duriscoe/               live Duriscoe skyglow API (optional local)
└── docs/                         build spec and video script
```

## Running it locally

The demo needs only Node. All data is committed, so the site runs without any API keys. The map basemap needs one free Mapbox public token.

```
git clone https://github.com/karnamgyal/starry-night.git
cd starry-night/web
npm install
cp .env.example .env.local     # paste a free Mapbox public token (pk.*)
npm run dev                    # http://localhost:3000
```

Get the token at console.mapbox.com under Access Tokens. The default public scopes are fine and the map shows a setup hint until it is set.

### Optional local services

Two features generate content on demand and use small local servers. Everything else works without them and the panel says how to start them when they are off.

```
cd starry-night
python3.12 -m venv pipeline/.venv
pipeline/.venv/bin/pip install -r pipeline/requirements.txt -r model/detect/requirements.txt

pipeline/.venv/bin/python -m viirs_duriscoe.server        # live Duriscoe skyglow metrics
pipeline/.venv/bin/python pipeline/serve_starry.py        # on demand 360 night panoramas
```

### Regenerating the data

The full offline pipeline needs raster downloads and API keys (Street View, Gemini, Claude). See `pipeline/README.md` and `pipeline/.env.example`. Every step skips outputs that already exist and validates its JSON before writing. Check any data change with:

```
cd web && npm run validate:data          # zod
python pipeline/validate.py              # pydantic, same contract
```

## Data honesty

Severity, radiance history, and pole counts are **measured**. Growth and the 2025 to 2030 projection are **modeled**. Savings are **computed** arithmetic from sourced constants. The night renders and the diagnosis prose are **generated** and never feed any number. The per file provenance table is [web/public/data/DATA.md](web/public/data/DATA.md).

## Data sources and licenses

| Source | Use | License |
|---|---|---|
| EOG VIIRS VNL annual composites (Colorado School of Mines) | radiance 2013 to 2024 | free registration, cite EOG |
| Falchi et al. 2016 World Atlas | severity and Bortle class | CC BY-NC 4.0 |
| NASA Black Marble | globe texture, skyglow inputs | public domain |
| City of Toronto, Topographic Mapping: Poles | fixture census | Open Government Licence, Toronto |
| City of Edmonton, LED Streetlight Conversion | detector training labels | Edmonton Open Data Licence |
| Team16Project/Street-Light-Dataset | detector training images | per repo |
| OpenStreetMap street_lamp nodes | lamp fallback for other cities | ODbL 1.0 |
| Google Street View Static | fixture photos and panoramas | displayed under Google's terms |


Built for Ignition Hacks 2026, Environment track.
