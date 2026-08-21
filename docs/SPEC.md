# Starry Night — Build Spec v1.2

Ignition Hacks 2026 · Environment track · Team of 4 · ~30 h remaining · Demo city: Toronto

> From space to the streetlight: a globe of where the night is disappearing, a model that predicts where it's getting worse, and a fixture-level diagnosis of how to fix it and what it saves.

---

## 1. What we are building

A web dashboard that opens on a spinning night-side Earth textured with real satellite night lights, flies into Toronto, shows a grid of light-pollution hotspots ranked by severity and growth, and, when you click a block, explains the cause (what kinds of fixtures are there, from Street View), the fix (shield or retrofit), the payoff (kWh, dollars, CO2 per year), and the wow: a before/after slider and a short generated time-lapse of that street at night with the stars returned.

### Reference project: Eco-Pulse

Our product shape is deliberately modeled on **Eco-Pulse** ("Mapping heat. Planting relief."), winner of GenAI Genesis 2026 (top 2, online). Links: [Devpost](https://devpost.com/software/eco-pulse-fpbo15) · [GitHub](https://github.com/Lushenwar/Eco-Pulse). Read both before building; the repo is small (~1,500 lines of real code) and worth an hour.

What they built: a web dashboard (Vite + React + Tailwind + shadcn, FastAPI backend) showing Montreal urban-heat priority zones on a Google Map, a side panel listing the top 10 "ML risk zones," and, on click, a Gemini-generated "intervention blueprint" (planting sites, cost, annual benefit) plus a Street View photo transformed by Gemini 2.5 Flash Image into a "with trees" version, shown in a before/after slider.

What actually won, and what we copy:

| Eco-Pulse element | What it really was | Our version |
|---|---|---|
| Heatmap of priority zones | One Montreal open-data GeoJSON with a 1–5 planning score, colored red→blue | Satellite-measured light pollution (sky-brightness atlas / VIIRS) gridded to cells, 5 tiers. A measurement, not a score. |
| "ML risk zones" (K-Means) | K-Means on the planning score plus **randomly generated** canopy and population values (`np.random.uniform` in `ml_risk_modeler.py`) | Optional K-Means on real features (radiance, growth, population). Plus a genuine trend model on 12 years of VIIRS. |
| Top-10 zone list + click-to-analyze panel | Precomputed `top_10_ml_zones.json`; demo zone `MTL_ZONE_1` hardcoded in `main.py` ("Override for Hackathon Wow Factor") | Same pattern, but every top-10 zone is fully precomputed so no zone is special-cased (§3, §5). |
| Cost / benefit numbers | Gemini prompt instructed to stay within $30k–$120k | Arithmetic in `50_savings.py` from public constants with source URLs (§9). |
| Cause analysis | None; LLM prose | Our trained fixture classifier run on Street View samples (§11). |
| Before/after slider | Street View → Gemini 2.5 Flash Image edit (add trees) | Street View → Gemini edit ×2 (current night / shielded night with stars), plus a Seedance time-lapse between them (§10). |
| Tech stack | FastAPI, React, Tailwind, shadcn, Gemini, Google Maps/Street View | Same family: Next.js, Tailwind, shadcn, Gemini, Street View; MapLibre instead of Google Maps; static data instead of a live backend. |

Why it won (and the formula we follow): real city data on a map → click a hotspot → a decision with dollars and degrees a judge can relate to → a before/after image. Technical depth was not the differentiator; a clear decision loop and one wow image were.

Where we are stronger: our severity layer is a direct satellite measurement, not a planning score; our cause analysis runs a model we trained; our savings are arithmetic, not an LLM guess; we have a real 12-year observed time series to animate; and the same pipeline runs for any city on the globe.

Lessons we take from their shortcuts: precompute the demo path so the live demo cannot fail (they hardcoded one zone; we cache all ten), constrain the LLM to writing prose from numbers we computed (they let it invent costs inside a range), and be honest in the README about what is measured vs. modeled vs. generated.

### The 3-minute demo, in order

| Time | What's on screen | Voiceover |
|---|---|---|
| 0:00–0:20 | Globe spinning, night lights | "Every year the night sky gets ~10% brighter. Most of that light is wasted." |
| 0:20–0:45 | Fly to Toronto; hotspot grid fades in; toggle Growth layer | "These are the blocks that got worse since 2012, measured from orbit." |
| 0:45–1:10 | Play the data time-lapse 2012→2024, then it keeps running to 2030 labeled "predicted" | "Our trend model projects where it goes next." |
| 1:10–1:50 | Click the top zone. Panel: Street View thumbs, fixture counts from classifier, diagnosis, savings tiles | "Our classifier looked at the street and found 60% of fixtures are unshielded. Fixing them saves X kWh and $Y a year." |
| 1:50–2:20 | Before/after slider, then Seedance time-lapse plays: glare fades, stars appear. Stars counter 38 → 2,400 | "This is the same street, fixed." |
| 2:20–2:40 | Zoom out. Same pipeline works for any city. Roadmap: phone app for citizen reports | |
| 2:40–3:00 | Tech slide: data sources, two models, pipeline | |

---

## 2. Scope

**Must**
- Globe → city → block zoom (night-lights globe, fly-to Toronto, hotspot grid, click-to-analyze panel)
- Measured severity layer: sky-brightness / VIIRS radiance gridded to ~500 m cells, 5 tiers, top-10 list
- Fixture analysis: Street View samples per cell → our shielding classifier → counts and % unshielded
- Savings math: kWh, $, CO2 per year from fixture counts and published constants (pure Python, no LLM)
- Before/after render: two generated night images per top-10 zone, precomputed and committed

**Nice**
- Growth / trend layer: per-cell 2012→2024 radiance trend, projected to 2030 (second model in the pitch)
- Observed time-lapse: loop the 12 yearly VIIRS layers on the map with a year counter, then continue with projected years
- LLM diagnosis text: structured Claude call that turns the numbers into two sentences of plain English
- Seedance street time-lapse: `before.jpg` → `after.jpg` interpolation clip for the demo zone (then all 10 if good)
- Any-city search: type a city, fly there, grid computes on the fly (only if the Toronto path is bulletproof)

**Cut**
- Phone AR star view → becomes the roadmap slide; keep sensor code in a branch
- Live citizen reports / auth / database → "what's next"

---

## 3. Architecture

**Core principle: compute offline, serve static.** Everything slow, paid, or flaky (satellite rasters, Street View, the classifier, image generation, video generation, the LLM) runs once in `pipeline/` and writes JSON, JPGs, and MP4s into `web/public/data/`. The website reads files. The API exists only for the "any city" stretch goal and is never on the demo's critical path. This also makes "hardcoding the demo" unnecessary: the demo zone is just a cached result like every other zone.

```
DATA (once, offline)                               SITE (static, Vercel)
--------------------                               ---------------------
sky-brightness GeoTIFF --+                         globe.gl  -- night texture (jpg)
VIIRS annual 2012-24 ----+-> 10_grid.py  -> cells.geojson --------> MapLibre -- severity layer
                         +-> 20_trend.py -> cells.geojson (+growth) -> MapLibre -- growth layer + year time-lapse
Street View Static API --+-> 30_sample.py -> zones/<id>/sv_*.jpg
shield_classifier.pt ----+-> 40_classify.py -> zones/<id>/fixtures.json
constants.yaml ----------+-> 50_savings.py -> zones/<id>/savings.json --> ZonePanel
Claude (structured) -----+-> 60_diagnose.py -> zones/<id>/diagnosis.json
Gemini 2.5 Flash Image --+-> 70_render.py -> zones/<id>/before.jpg, after.jpg --> BeforeAfter slider
Seedance 2.0 (fal.ai) ---+-> 80_video.py -> zones/<id>/timelapse.mp4 --> <video> loop

OPTIONAL API (FastAPI on Railway): same scripts wrapped as endpoints for un-cached cities
```

---

## 4. Repository layout

```
starry-night/
├── README.md                  # setup, data sources, how to run demo, team, tracks
├── web/                       # Next.js 15 (App Router) + TypeScript + Tailwind + shadcn/ui
│   ├── app/
│   │   ├── layout.tsx
│   │   ├── page.tsx           # single page: Globe -> Map -> Panel, state-driven
│   │   └── globals.css
│   ├── components/
│   │   ├── Globe.tsx          # react-globe.gl, night texture, flyTo(lat,lng)
│   │   ├── CityMap.tsx        # MapLibre GL: dark basemap + cells.geojson layers
│   │   ├── YearScrubber.tsx   # plays 2012..2024 observed, 2025..2030 predicted
│   │   ├── ZonePanel.tsx      # right panel: header, fixtures, savings, diagnosis, media
│   │   ├── FixtureBreakdown.tsx
│   │   ├── SavingsCard.tsx
│   │   ├── BeforeAfter.tsx    # react-compare-image
│   │   ├── Timelapse.tsx      # <video muted loop playsInline> of timelapse.mp4
│   │   ├── StarsCounter.tsx   # 38 -> 2,400 animated number
│   │   ├── LayerToggle.tsx    # severity | growth
│   │   └── ui/                # shadcn generated
│   ├── lib/
│   │   ├── schemas.ts         # zod: Cell, Zone, Fixtures, Savings, Diagnosis
│   │   ├── data.ts            # loaders: fetch('/data/...') parsed through zod
│   │   └── constants.ts       # tier colors, Toronto bbox, demo zone id, year range
│   ├── public/
│   │   ├── textures/earth-night.jpg   # NASA Black Marble (public domain), 4k
│   │   └── data/
│   │       ├── cities.json            # [{id, name, center, bbox}]
│   │       ├── toronto/cells.geojson  # grid: severity, tier, rank, growth, years{2012..2030}
│   │       ├── toronto/top.json       # top 10 zone ids with summary
│   │       └── toronto/zones/<id>/    # sv_1..5.jpg, fixtures.json, savings.json,
│   │                                  # diagnosis.json, before.jpg, after.jpg, timelapse.mp4
│   ├── package.json
│   └── .env.example           # NEXT_PUBLIC_API_URL (optional)
├── pipeline/                  # Python 3.11, run top to bottom once
│   ├── README.md              # where to download rasters, expected paths
│   ├── requirements.txt
│   ├── constants.yaml         # wattage, hours/yr, $/kWh, gCO2/kWh, retrofit $, waste fraction (+ source URLs)
│   ├── 00_download.py         # fetch rasters + night texture (with login notes)
│   ├── 10_grid.py             # raster -> cells.geojson (severity, tier, rank, bortle, stars_visible)
│   ├── 20_trend.py            # VIIRS time series -> growth %, per-year values, 2030 projection
│   ├── 30_sample_streetview.py# N points per top zone -> sv_*.jpg
│   ├── 40_classify.py         # shield_classifier.pt -> fixtures.json
│   ├── 50_savings.py          # fixtures + constants -> savings.json
│   ├── 60_diagnose.py         # Claude structured output -> diagnosis.json
│   ├── 70_render.py           # Gemini 2.5 Flash Image -> before.jpg / after.jpg
│   ├── 80_video.py            # Seedance 2.0 via fal.ai -> timelapse.mp4
│   ├── run_all.sh
│   └── raw/                   # gitignored rasters
├── model/                     # from today: train.py, predict.py, shield_classifier.pt, labels.json, metrics.json
├── api/                       # OPTIONAL FastAPI wrapper; reuse model/server.py
└── docs/
    ├── SPEC.md                # this document
    └── video-script.md
```

---

## 5. Stack, and the tools that remove hardcoding

| Layer | Choice | Why / what it saves you |
|---|---|---|
| Framework | Next.js 15 + TypeScript | Vercel deploys from GitHub in one click. Static export works since data is files. |
| UI kit | Tailwind + shadcn/ui | Same as Eco-Pulse. `npx shadcn add card tabs slider badge` gives polished primitives. |
| UI scaffolding | v0.dev (or Lovable) | Paste the ZonePanel spec (§8) and get a shadcn React component in minutes; wire it to real data after. Layout only, not logic. |
| Globe | react-globe.gl | Textured Three.js globe in ~40 lines; `pointOfView()` for fly-to. No API key. |
| City map | MapLibre GL JS + Carto "dark matter" basemap | Free, no Google key for the map; data-driven fill color in one style expression; per-year layer switching is a filter change. |
| Data contracts | zod (TS) + pydantic (Py) | Pipeline writes JSON validated by pydantic; site reads through zod. Mismatch fails at build, not in the demo. |
| Data fetching | plain `fetch` + React state | Static files; one `loadZone(id)` function. |
| Before/after | react-compare-image | Done in 5 minutes; matches Eco-Pulse's ImageSlider. |
| Rasters | rasterio + numpy + geopandas | Clip, grid, aggregate in ~60 lines. |
| Trend model | scikit-learn | Per-cell OLS slope on log radiance; optional GradientBoosting on neighbors. Minutes to train. |
| Fixture model | Our MobileNetV3 (`model/`) | Already trained: 75.8% val, 0.90 recall on unshielded. CPU inference. |
| Imagery | Google Street View Static API | `size=640x640&location=lat,lng&radius=200&source=outdoor`. ~$7 per 1,000; we need < 100. |
| Night renders | Gemini 2.5 Flash Image ("Nano Banana") | Image *editing* model: keeps buildings/road/signs, changes lighting and sky. Same trick Eco-Pulse won with. Fallback: OpenAI gpt-image-1 edits. |
| Street time-lapse | Seedance 2.0 image-to-video on fal.ai | Accepts start image + end image + prompt; 4–15 s, 480/720/1080p; ~$0.24–0.30/s. One 8 s clip ≈ $2–2.50. |
| Data time-lapse | MapLibre layer switching (no AI) | 12 real yearly VIIRS layers + projected years, 300 ms per frame. Free, credible, one hour of work. |
| Diagnosis text | Claude with a JSON schema | Structured output guarantees the shape; it only writes prose from numbers we computed. |
| Hosting | Vercel (web), Railway (optional API) | Free tiers; Vercel preview URLs per push make iteration visible to the team. |
| Config | `constants.yaml` + `.env.example` | Every number a judge could ask about lives in one YAML with a source comment. No numerics in components. |

### Anti-hardcoding rules

1. No literal numbers in React. Colors, tiers, bboxes, demo zone id, year range → `lib/constants.ts`. Physics and prices → `pipeline/constants.yaml`.
2. The demo zone is not special-cased. It is the rank-1 cell whose folder is fully populated. Every top-10 zone gets the same treatment so any click works.
3. One loader, one schema. `loadZone(id)` returns a zod-validated `Zone`; components never touch raw JSON.
4. Pipeline is idempotent and resumable: each step skips outputs that already exist.
5. Generated assets (JPG, MP4, JSON) are committed. The site must demo with the network off except basemap tiles.
6. Media are optional in the schema (`before`, `after`, `timelapse` may be null); the panel hides what's missing instead of breaking.

---

## 6. Data sources

| Dataset | Use | Access |
|---|---|---|
| NASA Black Marble 2016 (image) | Globe texture | NASA Visible Earth, public domain. Downscale to 4k. |
| World Atlas of Artificial Night Sky Brightness (Falchi 2016) | Severity layer, Bortle class, stars-visible counter | GeoTIFF from GFZ Data Services (open, CC BY-NC). Values = artificial/natural sky brightness ratio. |
| VIIRS annual nighttime lights 2012–2024 | Growth/trend layer, observed time-lapse, alternative severity | Earth Observation Group (Colorado School of Mines) annual composites, free account. Download only the tile covering Toronto. |
| Google Street View Static | Fixture photos per zone | API key; enable Street View Static API. 5 images × 10 zones = 50 calls. |
| Toronto streetlight facts | Constants | City of Toronto / Toronto Hydro public reports: ~160k streetlights, LED conversion status, ~$0.13/kWh, Ontario grid ≈ 30 gCO2/kWh. Cite in YAML. |
| Nachtlichter (Nature Cities 2025) | Pitch stats, category scheme | Open data from GFZ. Cite for share of lights that are unshielded / private. |

**Fallback if raster downloads stall:** lightpollutionmap.info exposes the same atlas as XYZ tiles. Render those as the severity layer and sample tile pixel values for the grid. Decide by hour 6.

---

## 7. Pipeline spec

| Step | Input → Output | Notes |
|---|---|---|
| `10_grid.py` | atlas GeoTIFF + city bbox → `cells.geojson` | Cell ≈ 500 m. Fields: `id, severity, tier (1–5, quantiles, 1 = worst), rank, bortle, stars_visible, center`. Top 10 by severity → `top.json`. |
| `20_trend.py` | VIIRS 2012–24 stack → adds `growth_pct_yr, years{2012..2024}, proj{2025..2030}` | Per-cell OLS slope on log radiance. Optional GradientBoosting on (slope, mean, neighbor mean) to smooth. Validate by predicting 2024 from 2012–2021; report R² in README. |
| `30_sample_streetview.py` | top zones → 5 JPGs each | Sample on the road grid (cell center + 4 offsets of 150 m, or `osmnx` roads). Cache aggressively. |
| `40_classify.py` | JPGs → `fixtures.json` | Use `model/predict.py`. Output `{n_images, counts:{shielded,partial,unshielded}, pct_unshielded, per_image:[{file,label,confidence}]}`. Drop predictions with confidence < 0.45. |
| `50_savings.py` | fixtures + constants → `savings.json` | See §9. Output all intermediate terms so the panel can show the math. |
| `60_diagnose.py` | cell + fixtures + savings → `diagnosis.json` | Claude, JSON schema `{headline, cause, fix, caveat}`, each ≤ 30 words, temperature 0. |
| `70_render.py` | best SV JPG → `before.jpg`, `after.jpg` | Gemini 2.5 Flash Image, two edits of the same photo. Prompts in §10. |
| `80_video.py` | `before.jpg` + `after.jpg` → `timelapse.mp4` | Seedance 2.0 via fal.ai, start + end frame. Prompt in §10. Run on the demo zone first; batch only if it looks right. |

---

## 8. UI spec

One page, three states, no routing. Keep it quiet: the imagery is the color; the chrome is near-monochrome.

**Visual direction**
- Dark UI by default (it's a night product). Ground `#0F1020`, panels `#171934`, text `#ECEAF6`.
- One accent: sodium-vapor amber `#E8A33D`, used only for the selected zone, the primary button, and the hot end of the severity ramp.
- Severity ramp (tier 5 → 1): `#2F3F8F → #4C6FC2 → #C7A24A → #E8A33D → #E2715C`. Growth layer uses a single-hue ramp so the two layers are never confused.
- Type: Bricolage Grotesque for headings, IBM Plex Sans for body, IBM Plex Mono for numbers and labels (`tabular-nums`).
- No cards inside cards, no gradients, no emoji. Radius 8 px everywhere. 12 px spacing grid.

**States**
1. **Globe.** Full-bleed. Top-left wordmark, one line of copy, city picker (Toronto preselected), "Explore". Auto-rotates until interaction.
2. **City.** Globe flies to the city (1.5 s), cross-fades to MapLibre at zoom 11. Left: layer toggle (Severity / Growth), legend, year scrubber with Play (2012→2024 observed, 2025→2030 predicted, label changes), top-10 list with tier chip and growth arrow. Hover on a cell: tier, Bortle class, stars visible.
3. **Zone.** Map zooms to the cell (zoom 15); a 420 px right panel slides in: zone name and rank; five Street View thumbs with predicted labels; fixture breakdown bar (shielded / partial / unshielded) with counts; savings tiles (kWh/yr, $/yr, t CO2/yr, payback years); diagnosis (headline, cause, fix); before/after slider; time-lapse video (muted, loop) below it; stars counter; "Export one-pager" (stretch).

---

## 9. Savings math (`50_savings.py`, shown in the panel)

```
fixtures_est     = fixtures_per_km_road * road_km_in_cell        # or Street View count * scale factor
unshielded_est   = fixtures_est * pct_unshielded
wasted_kwh_yr    = unshielded_est * watts * hours_per_year * waste_fraction / 1000
                   # watts: 100 (HPS) or 60 (LED); hours: 4,100; waste_fraction: 0.30 (DarkSky)
dollars_yr       = wasted_kwh_yr * price_per_kwh                  # 0.13 CAD
co2_t_yr         = wasted_kwh_yr * grid_g_per_kwh / 1e6           # Ontario ~ 30 g/kWh
retrofit_cost    = unshielded_est * cost_per_fixture              # shield kit ~ 40, LED full-cutoff ~ 350
payback_years    = retrofit_cost / dollars_yr
stars_before     = stars_visible(bortle_now);  stars_after = stars_visible(bortle_now - 2)
```

Every constant lives in `constants.yaml` with a source URL in a comment. In the video say "these are public constants, not model outputs."

---

## 10. Generative media

### 10.1 Night renders — Gemini 2.5 Flash Image (`70_render.py`)

Why this model: it edits a supplied photo rather than generating from scratch, so buildings, road, and signs stay put and only lighting and sky change. That fidelity is what makes the slider convincing. Cost ≈ $0.04 per image; 20 images for 10 zones. Key from Google AI Studio. Fallback: OpenAI gpt-image-1 image edit.

Shared constraints appended to both prompts:
> Realistic documentary photograph, same camera position and focal length. Do not add or remove any object, vehicle, person, sign, or building. Change only the lighting and the sky.

Prompt A — `before.jpg`:
> Render this exact street at night as it is today: unshielded streetlights and floodlights with visible glare, orange sodium skyglow washing out the sky, no stars visible.

Prompt B — `after.jpg`:
> Render this exact street at night after every fixture has been replaced with a fully shielded, downward-facing warm LED: pools of light on the pavement, no glare, a dark sky with the Milky Way and thousands of stars visible.

Process: iterate prompts on one zone (5–10 variants) until the after image is believable (watch for over-bright or fantasy looks), then batch.

### 10.2 Street time-lapse — Seedance 2.0 on fal.ai (`80_video.py`)

Endpoint: `bytedance/seedance-2.0/image-to-video`. Inputs: `image_url` = `before.jpg`, `end_image_url` = `after.jpg`, `prompt`, `resolution: 720p`, `duration: 8`. Output saved as `zones/<id>/timelapse.mp4`. Pricing ≈ $0.24–0.30 per second (≈ $2–2.50 per 8 s clip). One clip for the demo zone first; all 10 only if it looks right.

Prompt:
> Time-lapse of the same street at night. The unshielded streetlights are replaced one by one with shielded downward-facing fixtures; glare fades, the orange skyglow dims, and stars appear across the sky until the Milky Way is visible. Static camera, no new objects, realistic.

Panel: `<video src=timelapse.mp4 muted loop playsInline autoPlay>` below the slider; hidden when the file is absent.

### 10.3 Observed + predicted time-lapse — real data, no AI (`YearScrubber.tsx`)

Not generated. `20_trend.py` writes per-year radiance into each cell (`years.2012 … years.2024`, `proj.2025 … proj.2030`). The map swaps the fill-color expression per year at 300 ms per frame; the label reads "Observed 2017" then "Predicted 2028". This is the globe/city "how it will look as time passes" moment, and it's a stronger claim than a generated video because it's measurement plus our own model.

---

## 11. Models

**Fixture shielding classifier (done).** MobileNetV3-Large fine-tuned on 620 web images (3 classes). Val accuracy 75.8%; unshielded recall 0.90. TorchScript, CPU inference ~30 ms. If time: add ~50 Toronto Street View crops and retrain (10 min on GPU).

**Radiance trend model (build).** Per-cell slope on 12 years of VIIRS; optional sklearn GradientBoostingRegressor predicting 2024 from 2012–2021 to validate, then project 2030. Trained on all cells (or several cities) so it is not Toronto-specific; Toronto is only the demo.

---

## 12. Team split and timeline

| Person | Owns | Done when |
|---|---|---|
| A · Front | Next.js shell, Globe, CityMap, fly-to, layer toggle, YearScrubber | Globe → Toronto → cells render from committed GeoJSON; year playback works; deployed on Vercel. |
| B · Data | Rasters, `10_grid`, `20_trend`, `constants.yaml` | `cells.geojson` (with per-year values) and `top.json` committed with real numbers; R² in README. |
| C · Analysis | Street View sampling, classifier, savings, diagnosis | Ten zone folders fully populated; `ZonePanel` reads them. |
| D · Story | Night renders, Seedance clip, BeforeAfter/Timelapse components, README, video, Devpost text | before/after for all 10 zones; time-lapse for demo zone; 3-min video cut; README passes checklist. |

| Hours | Milestone |
|---|---|
| 0–2 | Repo scaffold; write `schemas.ts` and pydantic models first, everyone codes against them. A ships the globe with a placeholder GeoJSON of 10 fake cells. |
| 2–6 | B gets real rasters in, produces `cells.geojson`. C gets Street View + classifier on one zone. D gets one before/after pair that looks good (prompt iteration). |
| 6–12 | Integrate: real cells on map, one fully working zone end to end. Record a rough 60-s screen capture and watch it as a judge. |
| 12–20 | Fill all 10 zones. Trend layer + year scrubber. Panel polish. Sleep in shifts. |
| 20–24 | Seedance clip for demo zone (then batch if good). Feature freeze at h 24. |
| 24–28 | Video script and recording, README, Devpost description, tracks/categories. |
| 28–30 | Buffer. Final deploy, fresh-clone test of README, submit early. |

---

## 13. Submission checklist (Ignition Hacks rules)

- [ ] Video ≤ 3:00, shows the deployed site working, follows §1 storyboard. 1440p, voice over music.
- [ ] Description: what / problem / how / tech / notable decisions / tracks / category (Environment). Include `metrics.json` numbers and the top zone's savings.
- [ ] Public GitHub repo with README: setup for `web/` and `pipeline/`, data sources and licenses, `.env.example`, model metrics, attributions, team.
- [ ] Fresh-clone test: `cd web && npm i && npm run dev` works with no API keys because data is committed.
- [ ] Tracks and categories selected on the submission form.

---

## 14. Risks and fallbacks

| Risk | Fallback |
|---|---|
| Raster download needs an account / is slow | XYZ tiles from lightpollutionmap.info as the layer; sample tile pixels for the grid. |
| Night renders look fake | Use the best single pair in the video; iterate 5–10 prompt variants on one image before batch. |
| Seedance clip is a crossfade, not a transition | Tighten prompt (name the change explicitly); try 5 s; if still weak, drop the clip and keep the slider. Nothing depends on it. |
| Classifier confuses glare for bulbs | Confidence threshold 0.45; show per-image thumbnails with labels so judges see it working on real photos. |
| Globe heavy on a laptop during recording | 4k texture, cap devicePixelRatio at 1.5, pre-warm the page. |
| Basemap tiles fail offline | Record on good Wi-Fi; for live demo, a screenshot behind the cells is an acceptable emergency layer. |

---

## 15. Environment variables (`.env.example`)

```
# pipeline/
GOOGLE_MAPS_API_KEY=        # Street View Static
GEMINI_API_KEY=             # Gemini 2.5 Flash Image
ANTHROPIC_API_KEY=          # diagnosis text
FAL_KEY=                    # Seedance 2.0 via fal.ai
EOG_USERNAME= / EOG_PASSWORD=   # VIIRS annual composites download

# web/
NEXT_PUBLIC_API_URL=        # optional; leave blank to use committed static data
```
