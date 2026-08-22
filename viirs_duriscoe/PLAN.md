# Plan: coordinates → Duriscoe sky metrics

The client supplies **latitude and longitude**. This package owns VIIRS
radiance (EOG VNL preferred; NASA VNP46A2 optional) and the Duriscoe 2018
neighborhood sum. The app displays the JSON this code returns.

Do not feed Duriscoe ALR into a single-pixel radiance→µ converter — those are
different quantities. Use **µ, NELM, Bortle, and ALR from this pipeline**.

---

## What exists here

| Piece | Role |
| --- | --- |
| `eog_vnl.py` | Annual VNL / forecast radiance from Toronto `cells.geojson`. |
| `nasa_black_marble.py` | LAADS download + cache of VNP46A2 `DNB_BRDF-Corrected_NTL`. |
| `duriscoe.py` | Noise floor 0.5, Eq. 11 weights, Eq. 9 ALR, Table 3 class, all-sky µ, Crumey NELM. |
| `pipeline.py` | `skyglow_at(lat, lon, …)` + `skyglow_payload`. |
| `server.py` | `GET /skyglow?lat=&lon=&year=&radius_km=` |

CLI:

```
python -m viirs_duriscoe.pipeline --lat 43.6629 --lon -79.3957
```

---

## End-to-end flow

```
Client lat/lon (+ optional year)
  → GET /skyglow
  → EOG VNL grid for that year (or VNP46A2)
  → Duriscoe Eq. 9 neighborhood sum
  → ALR, ASLa, µ, NELM, Bortle JSON
```

Default radius is **3 km** (local structure). Paper radius of influence is **300 km**.

---

## Notes

- Duriscoe 2018 calibrated **C = 562.72** on NOAA/EOG DNB composites. EOG annual
  VNL is the closer input; VNP46A2 remains available via `source=vnp46a2`.
- Year scrubber passes `year=` so Duriscoe uses the same `years` / `proj`
  radiance as the map for that year. `proj` comes from
  `pipeline/25_forecast_ml.py` (XGBoost residual regressor).
