# Progress — street-level night sky

Branch: `street-sky`. See `RESEARCH_TODOS.md` for what is still open.

## What this adds

Click any cell on the map and get a 360° panorama of that street corner at
night, with the stars that are actually above it, in a full-screen viewer you
drag to look around. A toggle switches between tonight's sky and the sky a
full-cutoff retrofit would give back.

**The claim being made:** both frames share one camera position, one instant and
one star catalogue. The only thing that differs is the naked-eye limiting
magnitude measured for that cell. So the difference between the two pictures is
the light pollution, isolated from everything else — not an illustration of it.

## The chain

```
Street View Static tiles  ──►  31_panorama.py    north-aligned equirectangular
                               32_starry_pano.py  relight → geometry gate →
                                                  sky mask → real stars
                               starry_at.py       same chain, arbitrary lat/lng
                               serve_starry.py    local HTTP service
                               prewarm_zones.py   fill the cache before a demo
web/lib/starfield/  catalogue → alt/az → pixel, shared by map and panorama
web/components/PanoramaViewer.tsx   full-screen drag-to-look viewer
web/components/StreetSky.tsx        on-demand generation from the zone panel
```

## Verified, with the evidence

These are measured, not asserted. `npm run verify:stars` reproduces the first two.

| Claim | Evidence |
|---|---|
| Star positions are real | Agreement with astronomy-engine's independent `Horizon()` to **< 0.001 mas**, 400 stars × 4 sites including southern hemisphere. Off-meridian stars, so a mirrored sky is ruled out. |
| Polaris anchors correctly | Altitude = latitude, azimuth = north, in Toronto / near-equator / Reykjavík |
| Naked-eye counts are sane | mag 3.0 → 46 stars, 4.5 → 236, 6.5 → 2472 — textbook figures |
| `heading` is true compass | 73.0° street: road appears at 90/270, facades at 0/180, vanishing point 17° off centre as predicted |
| The stitch is geometrically sound | Overlapping frames agree to **3.99/255** mean absolute difference (worst pair 6.28); wrong geometry would give 30–60. Coverage 99.15% |
| The panorama is north-aligned | Landmark bearings computed from the pano's own coordinates land on those landmarks; Bay St recedes at 169.8° and the financial district sits due south |
| Star projection inverts exactly | Pixel → direction round-trip < 0.0001″, including across the 0/360 seam |

## The geometry gate — why it exists

An image model regenerates pixels. Gemini's fidelity varies run to run: the
*same input* produced a 3 px displacement on one generation and 16 px on
another. Left uncorrected this is invisible damage — stars computed from the
panorama's geometry land wrong over a real street, and it still looks like a
sky.

So `align()` measures the displacement by phase correlation, corrects it per
column strip in two passes (rescued one case from 16 px → 3 px), and **refuses**
anything still beyond ~1°, rather than compositing something wrong.

`gemini-3.1-flash-image` is used specifically because it preserves the input
aspect ratio (3.27:1 in, 3.27:1 out). `gemini-2.5-flash-image` returned 3.11:1 —
a crop, which silently invalidates every star position.

## Bugs found and fixed along the way

Recorded because each one looked fine on screen while being wrong:

- **Black viewer.** `geometry.scale(-1,1,1)` *and* `side: BackSide` each reverse
  the winding; together they cancel and every face is culled from inside the
  sphere. No error — just black.
- **Viewer trapped in the panel.** The zone panel slides in with a CSS
  transform, and a transformed ancestor becomes the containing block for
  `position: fixed`. The "full screen" overlay rendered at 404 px wide. Fixed
  with a portal to `document.body`.
- **Stars painted on buildings.** The sky mask allowed bright neutral pixels as
  "cloud", and pale concrete walked straight through it.
- **A sky with no sky.** One relight came back with **warm sodium skyglow**
  (b−r = −27). A blue-only rule found 0% sky and the zone rendered zero stars.
  The mask now reads each frame's own palette instead of assuming blue.
- **Vertical bars in the dark sky.** A per-pixel mask had interior holes; once
  the sky was darkened they showed as stripes. Replaced with a skyline — one
  boundary row per column, median-filtered — which cannot have holes.
- **Identical-looking stars.** Every star had the same peak amplitude and only
  the radius varied, so every core clipped to white. Brightness now follows real
  flux (10^(−0.4Δm), power-compressed).
- **"Turn the lights off" instead of "aim them down".** Darkening dim ground
  pixels alongside the sky made the retrofit look like a blackout. Only the sky
  dims now; the street is untouched.

## Current state

- **4 of 6** top zones pre-warmed (instant on click). Others take the ~40 s
  cold path. Bloor–Yonge fails outright — Gemini returns `NO_IMAGE`.
- Cold generation: ~40 s. Cached: ~0.5 s.
- `tsc` 0 errors, eslint clean, both data validators 160/160, `verify:stars`
  passing.
- `npm run build` still produces a static export — `output: "export"` is intact,
  which is why generation lives in a separate local service rather than a
  Next.js route.

## Running it

```bash
python pipeline/serve_starry.py
```

```bash
python pipeline/prewarm_zones.py toronto
```

The map hides the feature entirely when the service is not running, so the
static site is unaffected by its absence.

Requires `pipeline/.env` (gitignored) with `GOOGLE_MAPS_API_KEY` and
`GEMINI_API_KEY`.

## Not started

Audio narration of the sky, with the named star highlighting as it is spoken
(ElevenLabs). Specced in `RESEARCH_TODOS.md` §2.6 — the star names, magnitudes,
altitudes and both visibility counts are already on disk, so the script can be
built entirely from measured values. Needs an `ELEVENLABS_API_KEY`.

## Known-stale

The committed `starry_restored.jpg` files were generated **before** the
"street stays lit" fix and still dim the ground. Re-run `prewarm_zones.py
--force` after wiring `restore_detail()` and raising `--tile-fov`; see
`RESEARCH_TODOS.md` §2.1–2.3.
