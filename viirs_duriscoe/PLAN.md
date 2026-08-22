# Plan: phone coordinates → this Python → sky metrics

The Expo app should **not** invent radiance or run Duriscoe itself. The phone only supplies **latitude and longitude**. This folder owns NASA Black Marble (VNP46A2) and the Duriscoe 2018 neighborhood sum. The app displays whatever JSON this code returns.

Do not feed Duriscoe ALR into the app’s old `radianceToMu` as if it were nW/cm²/sr. Those are different quantities. When this path is live, the HUD / star counts / agent should use **µ, NELM, Bortle, and ALR from this pipeline**, not the labeled estimate of 25.

---

## What already exists here

| Piece | Role |
| --- | --- |
| Phone GPS (Expo `useSky`) | Observer lat/lon only. Not implemented in this folder. |
| `nasa_black_marble.py` | LAADS download + cache of VNP46A2 `DNB_BRDF-Corrected_NTL`. |
| `duriscoe.py` | Noise floor 0.5, Eq. 11 weights, Eq. 9 ALR, Table 3 class, all-sky µ, Crumey NELM. |
| `pipeline.py` | `skyglow_at(lat, lon)` + JSON-shaped `skyglow_payload`. |
| `server.py` | `GET /skyglow?lat=&lon=` wrapping the pipeline. |

CLI check (no phone):

```
python -m viirs_duriscoe.pipeline --lat 43.6629 --lon -79.3957
```

---

## End-to-end flow

```
Phone (Expo)
  expo-location → lat, lon
  GET {SKYGLOW_URL}/skyglow?lat=&lon=&radius_km=50
        │
        ▼
Laptop / cloud (this package)
  NASA_LAADS_TOKEN stays here (never in the app)
  latest VNP46A2 day that has the home tile
  mosaic pixels within radius_km
  Duriscoe sum → ALR, class, µ, NELM, Bortle band, NASA date, place
        │
        ▼
Phone
  use µ + NELM for star visibility
  show ALR / Table 3 class / Bortle from the JSON
  if the request fails, keep today’s labeled estimate (25) so the demo still runs
```

Lights use the **last complete NASA night** as an estimate for tonight. Star positions still use the **actual datetime**. Do not wait for tonight’s granule.

Default radius is **50 km** (this city). Paper radius of influence is **300 km** (distant cities still wash a dark park). Demo uses 50 unless we add a mode switch.

---

## Why the phone cannot run this locally

Expo Go cannot:

- authenticate to LAADS with a NASA token
- read HDF5 VNP46A2 granules
- mosaic ~50–300 km of 15-arcsec pixels in a reasonable time on device

So this Python stays on a machine we control. The phone is a thin client.

---

## Steps (when we wire the app)

1. **Keep the server as the only NASA door.** Run from repo root with token set:

   ```
   python -m viirs_duriscoe.server
   ```

   Listens on `0.0.0.0:8000`. Phone must use the **laptop LAN IP**, not `localhost`.

2. **Contract.** `GET /skyglow` already returns the fields the UI should consume:

   - `alr`, `class` (Table 3)
   - `mu_allsky`, `nelm_crumey`
   - `bortle_class` (Table 3 band, e.g. `6–9`)
   - `nasa_date`, `place`, `tiles`, `radius_km`

3. **Expo seam.** Later, `radianceAt(lat, lon)` (or a sibling `skyglowAt`) `fetch`es that URL. On success, set `source: 'viirs'` and attach the Duriscoe fields. On failure or unset URL, keep `DEFAULT_ESTIMATE = 25` and the honest “estimated” label. Manual presets stay as a demo override.

4. **Do not delete** `lightPollution.ts` yet. Presets still need radiance → µ. Only the **GPS path** should switch to this JSON.

5. **Optional offline bake.** For a demo with no Wi‑Fi to NASA, precompute Toronto + a dark site JSON and ship those as fallbacks. Still produced by this code, not by the 25 estimate.

---

## Scientific notes (do not paper over)

- Duriscoe 2018 calibrated **C = 562.72** on NOAA monthly DNB composites, not VNP46A2. Same units, different product. Ranking city vs dark is fine; exact ALR is “Duriscoe recipe on Black Marble.” Recalibrate C later (`TODO(recalibrate-C)` in `duriscoe.py`).
- First `latest` date probe can take ~1 minute; granules cache under `.cache/`.
- Toronto at 50 km often needs both `h09v04` and `h10v04` (boundary at 80°W).

---

## Out of scope for this folder

- Star catalog, AR camera, ElevenLabs.
- Porting HDF5 or the NASA token into the React Native app.
- Treating ALR as the old single-pixel “radiance” number.
