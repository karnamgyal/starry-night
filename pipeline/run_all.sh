#!/usr/bin/env bash
# Full pipeline for the demo city. Each step is idempotent (--force to redo).
# Other cities: rerun with CITY=<id>; the globe file: 10_grid.py --global.
set -euo pipefail
cd "$(dirname "$0")"
CITY="${CITY:-toronto}"
PY=".venv/bin/python"

$PY 00_download.py
$PY 10_grid.py "$CITY"
$PY 15_streetlights.py "$CITY"
$PY 20_trend.py "$CITY"
$PY 30_sample_streetview.py "$CITY"
$PY 40_classify.py "$CITY"
$PY 50_savings.py "$CITY"
$PY 60_diagnose.py "$CITY"
$PY 70_render.py "$CITY"
$PY 80_video.py "$CITY"
$PY validate.py
