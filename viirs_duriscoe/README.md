# NASA VNP46A2 → Duriscoe 2018 sky-glow

Standalone pipeline. It does not modify the Expo app.

```
User GPS + date
  → NASA LAADS API V2  (VNP46A2 Collection 2)
  → DNB_BRDF-Corrected_NTL  (nW cm^-2 sr^-1)
  → Duriscoe 2018 neighborhood sum
  → ALR, all-sky luminance, limiting magnitude
```

## Setup

```
pip install -r viirs_duriscoe/requirements.txt
```

Create a LAADS app key at
https://ladsweb.modaps.eosdis.nasa.gov/profile/#app-keys
and set it (PowerShell):

```
$env:NASA_LAADS_TOKEN = "your-token"
```

## Fetch a radiance grid

```python
from viirs_duriscoe import get_viirs_radiance

radiance_grid, grid_lat, grid_lon = get_viirs_radiance(
    40.758, -73.985, "2024-01-15", radius_km=50
)
```

## Full Duriscoe product

```python
from viirs_duriscoe import skyglow_at

result, grid = skyglow_at(40.758, -73.985, "2024-01-15", radius_km=300)
print(result.alr, result.table3_class, result.nelm_crumey)
```

CLI:

```
python -m viirs_duriscoe.nasa_black_marble --lat 40.758 --lon -73.985 --date 2024-01-15 --radius-km 50
python -m viirs_duriscoe.pipeline --lat 40.758 --lon -73.985 --date 2024-01-15 --radius-km 50
```

HDF5 granules are cached in `viirs_duriscoe/.cache/` (override with `VIIRS_CACHE_DIR`).

## Compatibility with Duriscoe 2018

The paper did **not** use VNP46A2. It used NOAA EOG monthly cloud-free
VIIRS DNB composites (stray-light corrected, new moon), units
nW cm^-2 sr^-1, background < 0.5 set to 0.

VNP46A2 `DNB_BRDF-Corrected_NTL` is in the **same units** and is a
VIIRS DNB radiance product, but it is a daily lunar-BRDF- and
atmosphere-corrected *surface* NTL retrieval (Román et al. 2018). The
calibration constant C = 562.72 therefore still applies only
approximately. This code applies the paper's 0.5 nW noise floor, the
Eq. (11) distance weight, the Eq. (9) sum, and a cos(lat) area weight
so geographic 15-arcsec cells emulate Duriscoe's equal-area projection.

Tests (no NASA token required):

```
python -m unittest discover -s viirs_duriscoe/tests -v
```
