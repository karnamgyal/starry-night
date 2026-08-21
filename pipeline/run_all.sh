#!/usr/bin/env bash
# Run the full pipeline top to bottom. Each step is idempotent and skips
# outputs that already exist, so re-running resumes where it left off.
set -euo pipefail
cd "$(dirname "$0")"

python 00_download.py
python 10_grid.py
python 20_trend.py
python 30_sample_streetview.py
python 40_classify.py
python 50_savings.py
python 60_diagnose.py
python 70_render.py
python 80_video.py
