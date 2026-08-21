# ⚠️ NOT REAL DATA YET — DO NOT DEMO THIS

Current state of this directory:

- `cities.json` — real config (six cities, hand-checked bboxes).
- `toronto/cells.geojson`, `toronto/top.json`, `global/cells.geojson` —
  produced by the real pipeline (`10_grid.py`, `20_trend.py`) but run on
  **synthetic rasters** from `pipeline/make_synthetic_raster.py` because the
  real Falchi/VIIRS downloads haven't landed. Shapes and schemas are final;
  the numbers are fake.
- `toronto/zones/toronto-049/` — hand-made placeholder zone folder (fake
  JSON, labeled placeholder JPGs) from Phase 1 so ZonePanel could be built.
  Its cell id no longer exists; Phase 4 replaces it with real zone folders
  and deletes it.

When the real rasters land: `pipeline/00_download.py`, place the atlas, then
rerun `10_grid.py`/`20_trend.py` with `--force` (Toronto first). Check with
`npm run validate:data` (zod) or `python pipeline/validate.py` (pydantic).
Delete this file only when every number here traces to a real raster or a
sourced constant.
