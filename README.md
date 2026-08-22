# Starry Night
<img width="1280" height="720" alt="image" src="https://github.com/user-attachments/assets/106d626e-5178-43de-93f3-8b922217577f" />

From space to the streetlight: a globe of where the night is disappearing, a model that
predicts where it's getting worse, and a fixture-level diagnosis of how to fix it and
what it saves.

Ignition Hacks 2026 · Environment track · Demo city: Toronto

Full build spec: [docs/SPEC.md](docs/SPEC.md)

## Layout

```
web/       Next.js 15 (App Router) + TypeScript + Tailwind + shadcn/ui — the site
pipeline/  Python 3.11 offline data pipeline — writes JSON/JPG/MP4 into web/public/data/
model/     Fixture shielding classifier (train.py, predict.py, shield_classifier.pt)
docs/      SPEC.md, video script
```

**Core principle: compute offline, serve static.** Everything slow, paid, or flaky runs
once in `pipeline/` and commits its outputs into `web/public/data/`. The site only reads
files — no backend, no API keys needed to run it.

## Run the site

```
cd web
npm install
npm run dev
```

Works with no API keys because data is committed. See
[web/public/data/PLACEHOLDER.md](web/public/data/PLACEHOLDER.md) for what is currently
placeholder vs. real.

## Validate data contracts

Pipeline output must match the shared schemas (`web/lib/schemas.ts` /
`pipeline/schemas.py`):

```
cd web
npm run validate:data
```

## Run the pipeline

See [pipeline/README.md](pipeline/README.md) — requires raster downloads and API keys
(`pipeline/.env.example`). Steps are idempotent and resumable; each skips outputs that
already exist.

## Team

| Person | Owns |
|---|---|
| A · Front | Next.js shell, Globe, CityMap, layer toggle, YearScrubber |
| B · Data | Rasters, `10_grid`, `20_trend`, `constants.yaml` |
| C · Analysis | Street View sampling, classifier, savings, diagnosis |
| D · Story | Night renders, Seedance clip, BeforeAfter/Timelapse, README, video |
