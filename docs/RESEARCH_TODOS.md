# What survived the research, and what to do about it

Two research passes ran during this session. The Street View / panorama pass
**completed**. The World Labs (Marble) pass **died on a session limit before
writing anything** — see the last section.

Everything below is tagged by how much it can be trusted:

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Measured in this repo, in this session. Reproducible. |
| **[CITED]** | From primary docs the researcher quoted. Not independently re-checked here. |
| **[LOST]** | The work did not finish. Treat as unknown, not as done. |

---

## 1. Things already acted on — do not redo

- **[VERIFIED] Static API `heading` is true compass degrees.** Tested on a
  street whose bearing was measured at 73.0° from consecutive pano positions
  (three hops agreeing to 0.01°): frames at `heading` 0/180 show building
  facades, 90/270 show the road receding, with the vanishing point ~17° off
  centre — exactly the 73−90 offset compass heading predicts, and the opposite
  of what a camera-relative heading would give.
  → `alt/az → pixel` is an exact formula, not a registration. Already relied on.

- **[VERIFIED] The astronomy is right.** `npm run verify:stars` compares our
  matrix path against astronomy-engine's independent `Horizon()` for 400 stars
  at each of four sites (including southern hemisphere): agreement < 0.001
  milliarcseconds. Uses off-meridian stars, which is what actually rules out a
  mirrored sky — Polaris alone cannot, because it sits on the mirror's axis.

- **[VERIFIED] `fov` is HORIZONTAL only.** Vertical extent follows from the
  aspect ratio. Our tiles are square so the two coincide; they will not if
  anyone changes `TILE_PX` to a non-square size. `31_panorama.py` computes
  `half_v` from the aspect for this reason.

- **[VERIFIED] Points behind the camera must be culled** (`z > 0`) before the
  gnomonic divide, or the scene projects a second time, mirrored.

---

## 2. Open to-dos, highest value first

### 2.1 Raise panorama resolution — **[VERIFIED] measurement, not yet run**

640×640 is the Static API's hard cap, so detail comes from covering *less angle
per frame*. Measured from `capture_plan()`:

| `--tile-fov` | frames | native width | px/degree | approx cost |
|---|---|---|---|---|
| 90 (current) | 13 | 2560 px | 7.11 | $0.09 |
| 60 | 28 | 3840 px | 10.67 | $0.20 |
| 45 | 37 | 5120 px | 14.22 | $0.26 |
| 30 | 91 | 7680 px | 21.33 | $0.64 |

The viewer needs ~25 px/degree (75° field on a ~1900 px screen), so at the
current setting it magnifies roughly 5×. **That is where the picture visibly
softens.** The plumbing is in `31_panorama.py`; nothing has been re-captured.

```bash
python pipeline/31_panorama.py toronto --tile-fov 45 --force
```

### 2.2 Wire in `restore_detail()` — written, never called

`32_starry_pano.py` defines it and nothing invokes it. It keeps Gemini's low
frequencies (the night colour grade) and re-adds the original panorama's high
frequencies outside the sky mask, so buildings get their sharpness back.

This also makes Gemini's output resolution irrelevant, which matters:
**[VERIFIED]** `gemini-3.1-flash-image` returns 1832×560 for a 2048×626 input —
it downscales by ~11%, and upscaling that back is where building detail is lost.

Do **not** solve this by asking Gemini to upscale: that regenerates pixels and
invents architecture that was never photographed, which is the same category of
problem as inventing stars.

### 2.3 Re-run the zone pre-warm after 2.1 and 2.2

The committed `starry_restored.jpg` files **predate the "street stays lit" fix**
and still dim the ground, which argues "switch the lights off" rather than
"aim them down". The code is fixed; the images are stale.

```bash
python pipeline/prewarm_zones.py toronto --force
```

### 2.4 Two zones will not generate

- **Bloor–Yonge**: Gemini returns `finishReason=NO_IMAGE` — it refuses that
  frame outright. Retrying does not help. Needs either a reworded prompt or a
  different sample point within the cell.
- One other zone previously failed the geometry gate. The two-pass de-warp
  (**[VERIFIED]** rescued one case from 16 px → 3 px) may now clear it; unknown
  until re-run.

Currently **4 of 6** top zones are pre-warmed. The rest fall back to the ~40 s
cold path, or show an error state.

### 2.5 Reconcile the two star counts

`ZonePanel` shows `stars_visible` from the Bortle lookup table (class 9 → 35)
while the map starfield uses `nelm_crumey` = 4.90, which puts ~350 stars above
the horizon. **These disagree by about 10×** and both are on screen. A judge
could notice. This is a science call — which source wins — so it was flagged
rather than changed.

### 2.6 Traps not yet hit, but real — **[CITED]**

Worth knowing before anyone changes the capture code:

- **`pitch` is not guaranteed level.** Google's own docs say pitch 0 is *"often,
  but not always, flat horizontal."* We assume it is.
- **Per-pano roll exists and the Static API cannot expose it.** The Tiles API
  metadata returns `heading`, `tilt` and `roll` (Google's own example has
  `tilt = 88.4`, not 90, and `roll = 1.72`, not 0). None of that is available
  through the Static API's metadata endpoint, so a residual roll of ~1.7° is
  uncorrectable on our path — about 6 px of error at 2048 wide.
- **`fov` caps at 120**, and angular resolution varies ~4× centre-to-edge at
  that width, which is why wide tiles are a poor way to buy coverage.
- **A 4-heading ring with no caps leaves ~48% of the sphere uncovered.** Our
  plan adds a zenith frame for exactly this reason.
- **A 6-face cubemap tiles the sphere exactly** (0 gaps, 0 overlap) if anyone
  wants a cheaper full-sphere plan than overlapping rows.

### 2.7 Licence-clean imagery, if the sponsor permission ever lapses — **[CITED, partly VERIFIED]**

Not needed now (Google sponsors the hackathon and permission was granted), but
recorded because it was researched and the option is strictly better technically:

**[VERIFIED]** Panoramax (`https://api.panoramax.xyz/api/search?bbox=...`) has
≥1000 pictures in downtown Toronto, 196/200 sampled are true 360° spheres, all
CC-BY-SA-4.0, served as **5760×2880 native equirectangular** (aspect exactly
2.0000) from permanent unsigned URLs, no API key. Their GPano XMP carries
`PoseHeadingDegrees` matching the API's `view:azimuth` exactly, with pitch and
roll both 0.0 — so north alignment is one `np.roll`, with no stitching at all.

That is 8× our current pixel count and removes the stitch, the seams, the
exposure blending and the per-pano roll problem in one move.

---

## 3. [LOST] World Labs / Marble

**Nothing usable was produced.** Two agents were dispatched and both terminated
on the session limit before writing `docs/WORLD_LABS.md`. Their only surviving
output was two progress fragments, which are **not findings and must not be
treated as such**:

> "Confirmed on a second scene — the mapping is exact and rigid."
> "Now let me check Spark's WASM/worker requirements … plus the renderer docs."

The second fragment hints they were looking at Spark (a Gaussian-splat renderer)
for web embedding. That is a lead, not a conclusion.

**Still entirely unknown** and needs a fresh research pass:

- What Marble takes as input, and whether it accepts an equirectangular
  panorama directly or needs perspective crops
- Whether output is genuinely free-roam walkable or confined to a small viewing
  volume near the origin — this decides whether "walkable" is an honest claim
- API base URL, auth scheme, endpoints, async job/poll flow, latency
- Credits per generation, and what 35,000 credits actually buys
- **Whether the generated world preserves compass orientation.** This is the
  one that matters most to us: we place stars by azimuth, so a world with no
  recoverable north cannot host our starfield correctly.
- Whether we can overlay our own WebGL starfield inside their viewer and drive
  the camera, and whether any of it survives `output: "export"`
- Per-scene generation time and splat file size — decides pre-baked vs live

The API key is already in the gitignored `pipeline/.env` as `WORLDLABS_API_KEY`,
so a fresh pass can test against the live API rather than guess.

**A sponsor prize depends on this being used at all**, so it is the highest
priority remaining item despite being last in this file.
