# How this pipeline works

This folder turns **one observer coordinate** into **Duriscoe-style sky-glow numbers**. Two stages: NASA download, then local math. The NASA API never returns ALR or NELM.

```
lat, lon [, date]
        │
        ▼
nasa_black_marble.get_viirs_radiance
  Earthdata token → LAADS → VNP46A2 HDF5 tiles
  mosaic a window of DNB_BRDF-Corrected_NTL
        │
        ▼
grid of upward radiance (nW cm⁻² sr⁻¹)
        │
        ▼
duriscoe.skyglow_from_radiance_grid
  noise floor, distance weights, neighborhood sum
        │
        ▼
ALR, class, all-sky µ, Crumey NELM, Table 3 Bortle band
```

`pipeline.skyglow_at` is just those two functions in sequence. The CLI (`python -m viirs_duriscoe.pipeline`) and `server.py` (`GET /skyglow`) call the same function.

---

## 1. Input

You pass **latitude and longitude** in degrees (WGS84). Optional:

- **date** — `YYYY-MM-DD`, or `latest` / omitted. Lights for “tonight” use the **last complete NASA night**, not a live satellite pass.
- **radius_km** — how far around the observer we pull lights. Default **50 km** (this city). The paper’s radius of influence is **300 km**.

Place names (`uoft`, `toronto`, …) in `sites.py` are only CLI shortcuts for those coordinates.

---

## 2. NASA product (what the API actually is)

Product: **VNP46A2 Collection 2** (Black Marble daily nighttime lights), archive set **5200**.

- Grid: 15 arc-seconds, geographic lat/lon, 10° tiles, 2400×2400 pixels per tile.
- SDS we use: `DNB_BRDF-Corrected_NTL` (float, fill −999.9, units **nW cm⁻² sr⁻¹**).
- If that pixel is fill, we substitute `Gap_Filled_DNB_BRDF-Corrected_NTL` so the city is not a hole.

This is **surface** nighttime light after lunar-BRDF and atmosphere correction (Román et al.). Duriscoe 2018 was fit on **NOAA monthly cloud-free DNB composites**, same units, different product. The recipe is the same; the numeric ALR is approximate until C is refit (`TODO(recalibrate-C)`).

**Auth:** environment variable `NASA_LAADS_TOKEN` — an Earthdata JWT. Requests go to `https://ladsweb.modaps.eosdis.nasa.gov/api/v2` with `Authorization: Bearer …`. Downloads follow redirects to Earthdata; a custom session keeps the header so we do not get an HTML login page.

The API is **file search + file download**. It does not take GPS and return sky brightness.

---

## 3. Which tiles and which night

Tiles: `h = floor((lon + 180) / 10)`, `v = floor((90 − lat) / 10)`. Example: downtown Toronto sits on **h09v04**; a 50 km circle also hits **h10v04** because 80°W is a tile edge.

**Latest date** does not trust LAADS’s “newest availability” list (those days are often only partly produced). Instead we walk backward from yesterday (up to 120 days) until the **home tile** (the tile that contains the observer) actually has a file. Neighbor tiles missing that night are skipped so a boundary site still runs.

HDF5 files land in `viirs_duriscoe/.cache/` (or `VIIRS_CACHE_DIR`). A second run of the same night is local-disk only.

`mosaic_tiles` stitches granules and crops to a bounding box around the observer. Output: `ViirsRadianceGrid` — radiance, lat, lon, quality flags, NASA date, tile ids. **No Duriscoe noise floor yet.**

---

## 4. Duriscoe sum (the science)

`prepare_radiance` then:

1. Drop non-finite / negative (fill).
2. By default **keep** poor-quality pixels (holes under a city bias ALR low).
3. Set radiance **&lt; 0.5** nW cm⁻² sr⁻¹ to **0** (paper noise floor).

For every remaining pixel *i* at distance *dᵢ* km (haversine from the observer):

- αᵢ = 2.3 × (*dᵢ* / 350)^0.28  (Eq. 11; nearby lights decay slowly, distant ones faster)
- weight = *dᵢ*^(−αᵢ)  (limit as *d* → 0 is 1)
- extra **cos(lat)** so 15-arcsec cells are not over-counted at high latitude (Duriscoe used an equal-area plane)

**Eq. 9:** ALR = Σ (rᵢ × weightᵢ × areaᵢ) / **562.72**

Only pixels inside `radius_km` enter the sum.

**Eq. 6:** artificial all-sky luminance ASLa = ALR × 250 μcd m⁻² (250 is the paper’s natural all-sky mean). Total all-sky = ASLa + 250.

Convert luminance to V-band surface brightness µ (mag arcsec⁻²) with the Garstang/Cinzano log relation.

**Table 3** (from the paper) bins ALR into a class name, a NELM *range*, and a Bortle *band* (e.g. Good 0–0.33, Moderate/threatened 0.33–2, Poor 2–10, Milky Way invisible &gt; 10).

**Crumey NELM** is a single number from µ, with F = 1.8. That formula is **ours / the Expo app**, not Duriscoe. Use it for star counts; use Table 3 when you want to quote the paper.

---

## 5. Outputs (`SkyGlowResult`)

| Field | Meaning |
| --- | --- |
| `alr` | Artificial Light Ratio (Eq. 9) |
| `asl_artificial_ucd_m2` | Extra all-sky glow from lights |
| `mu_allsky` | All-sky surface brightness (mag arcsec⁻²) |
| `nelm_crumey` | Naked-eye limit from Crumey |
| `table3_class` | Good / Moderate / Poor / MW invisible |
| `bortle_class` | Table 3 band, e.g. `4` or `6–9` |
| `n_pixels` / `n_emitting` | Cells in the radius / cells above the floor |

Place name is optional extra: OpenStreetMap Nominatim reverse geocode. Not NASA.

`skyglow_payload` is that result as JSON for a future phone client.

---

## 6. What this is not

- Not a single-pixel sample at the phone. Distant lights still contribute (especially at 300 km).
- Not the Expo `radianceToMu` chain (that maps one radiance number → µ with a different constant). Do not pass ALR in as if it were nW radiance.
- Not tonight’s exact lights. It is the last good Black Marble night, used as an estimate for the current sky.

Tests that do not need NASA: `python -m unittest discover -s viirs_duriscoe/tests -v`.
