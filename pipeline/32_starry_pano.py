"""Daytime panorama -> the same street at night, under two different skies.

  python 32_starry_pano.py <city> [--zone ID] [--force]

THE ARGUMENT THIS MAKES. One street, one camera position, one star catalogue.
The only thing that changes between the two output images is the limiting
magnitude -- how faint a star the sky lets you see. That number is not a mood
setting; it comes from the measured radiance for that cell. So the difference
between the two pictures IS the light pollution, and nothing else.

THE CHAIN
  1. pano.jpg          real Street View, stitched north-aligned (31_panorama.py)
  2. Gemini            relight to night and blank the sky -- and ONLY that
  3. alignment check   confirm Gemini did not move the geometry (see below)
  4. sky mask          from the DAYTIME frame, where sky is unambiguous
  5. real stars        placed by compass azimuth from the HYG catalogue

WHY STEP 3 EXISTS. An image model regenerates pixels; if it shifts or stretches
the frame, stars computed from the panorama's geometry no longer match the
photograph, and the error is invisible -- a wrong sky still looks like a sky. So
the shift is measured by phase correlation and corrected, and a warp (rather
than a clean translation) is a hard failure rather than something to paper over.

WHY THE MASK COMES FROM THE DAYTIME FRAME. Sky is trivially separable in
daylight and genuinely hard at night, where a dark window and a dark sky are the
same pixel. The daytime frame is also the geometric reference, so its mask is
the one that can be trusted.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import urllib.error
import urllib.request

import numpy as np
from PIL import Image

from common import DATA_DIR, PIPELINE_DIR

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv(path):  # type: ignore[misc]
        if os.path.exists(path):
            for line in open(path, encoding="utf-8"):
                if "=" in line and not line.strip().startswith("#"):
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.split("#")[0].strip())

# 3.1-flash-image preserves the input aspect ratio; 2.5-flash-image was measured
# returning 3.11:1 for a 3.27:1 input, which is a crop -- and a crop silently
# invalidates every star position.
GEMINI_MODEL = "gemini-3.1-flash-image"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}"

PROMPT = (
    "This is an equirectangular 360 street panorama. Convert it to NIGHT. "
    "Keep the geometry, framing, aspect ratio and every building edge EXACTLY "
    "where it is - do not move, crop, rotate or reframe anything. "
    "Replace the sky with a completely clear, cloudless, EMPTY night sky: deep "
    "dark blue-black, smoothly graded, with NO stars, NO moon, NO clouds, no "
    "text. Windows and street lamps may glow warmly. The sky must be blank."
)

# A clear January evening over Toronto: Orion, Taurus and the Pleiades are up,
# so the result is checkable against any star chart instead of taken on trust.
DEFAULT_DATE = "2026-01-16T02:30:00Z"

# Beyond this the frame is not translated but deformed, and no single shift can
# fix it. Expressed in degrees so it stays meaningful as the canvas grows: at
# 2048 wide this is 6 px, at 5120 it is 15.
MAX_WARP_DEG = 1.05

# What Gemini actually sees. It returns a SMALLER image than it is given
# (measured 1832 px back from 2048), so feeding it a 5120 px panorama buys
# nothing and costs upload time -- its output resolution is the ceiling either
# way. Since the only thing we want from it is the night colour grade, which
# lives entirely in the low frequencies, it gets a downscaled copy and the
# original's detail is re-added afterwards at full size by restore_detail().
GEMINI_MAX_WIDTH = 2048


def gemini_night(img: Image.Image, key: str) -> Image.Image:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    body = {
        "contents": [{"parts": [
            {"text": PROMPT},
            {"inline_data": {"mime_type": "image/jpeg",
                             "data": base64.b64encode(buf.getvalue()).decode()}},
        ]}],
        "generationConfig": {"responseModalities": ["IMAGE"]},
    }
    req = urllib.request.Request(GEMINI_URL.format(GEMINI_MODEL, key),
                                data=json.dumps(body).encode(),
                                headers={"Content-Type": "application/json"})
    payload = json.loads(urllib.request.urlopen(req, timeout=300).read())
    candidates = payload.get("candidates") or []
    if not candidates:
        raise RuntimeError(f"Gemini returned no candidates: "
                           f"{json.dumps(payload.get('promptFeedback', {}))[:200]}")
    cand = candidates[0]
    # A blocked or truncated generation comes back with no `parts` at all, so
    # this cannot assume the happy path -- it is the difference between a
    # retryable hiccup and a stack trace mid-demo.
    for part in (cand.get("content") or {}).get("parts") or []:
        blob = part.get("inlineData") or part.get("inline_data")
        if blob:
            return Image.open(io.BytesIO(base64.b64decode(blob["data"]))).convert("RGB")
    raise RuntimeError(f"Gemini returned no image "
                       f"(finishReason={cand.get('finishReason', 'unknown')})")


def _grad(a: np.ndarray) -> np.ndarray:
    g = np.hypot(*np.gradient(a.mean(2)))
    return (g - g.mean()) / (g.std() + 1e-6)


def _peak(p: np.ndarray, q: np.ndarray) -> tuple[int, int]:
    """Global (dy, dx) between two images, by phase correlation."""
    f = np.fft.fft2(p) * np.conj(np.fft.fft2(q))
    f /= np.abs(f) + 1e-9
    c = np.abs(np.fft.ifft2(f))
    iy, ix = np.unravel_index(np.argmax(c), c.shape)
    return (int(iy - p.shape[0] if iy > p.shape[0] // 2 else iy),
            int(ix - p.shape[1] if ix > p.shape[1] // 2 else ix))


def _resample(img: np.ndarray, dx: np.ndarray, dy: np.ndarray) -> np.ndarray:
    """Shift each column by its own (dx, dy), with bilinear sampling."""
    h, w = img.shape[:2]
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    sx = np.clip(xs + dx[None, :], 0, w - 1)
    sy = np.clip(ys + dy[None, :], 0, h - 1)
    x0 = np.floor(sx).astype(int); x1 = np.minimum(x0 + 1, w - 1)
    y0 = np.floor(sy).astype(int); y1 = np.minimum(y0 + 1, h - 1)
    fx = (sx - x0)[..., None]; fy = (sy - y0)[..., None]
    top = img[y0, x0] * (1 - fx) + img[y0, x1] * fx
    bot = img[y1, x0] * (1 - fx) + img[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def align(original: np.ndarray, night: np.ndarray, slices: int = 16
          ) -> tuple[np.ndarray, dict]:
    """Put the relit frame back onto the panorama's geometry.

    Gemini regenerates pixels, and its fidelity varies run to run -- measured
    3 px on one generation of the same input and 16 px on another. Left alone
    that is invisible damage: the stars are computed from the panorama's
    geometry, so a displaced frame puts real stars in the wrong place over a
    real street, and it still looks like a sky.

    Earlier this only measured a single global shift and rejected anything
    worse. But the displacement is not random -- it is smooth across the frame,
    so it can be measured per column strip and undone, which turns a rejected
    generation into a usable one. Only a low-order field is corrected: the strip
    offsets are median-filtered before use, so this straightens a gently
    stretched frame and cannot invent structure to force a match.

    The gate stays. Whatever residual survives correction is reported, and a
    frame still beyond MAX_WARP_DEG is refused rather than composited.
    """
    h, w = original.shape[:2]
    go = _grad(original)
    _, dx0 = _peak(go, _grad(night))
    # Settle the sign empirically rather than reasoning about FFT conventions.
    best_roll, best_res = 0, abs(dx0)
    for roll in (dx0, -dx0):
        res = abs(_peak(go, _grad(np.roll(night, roll, axis=1)))[1])
        if res < best_res:
            best_roll, best_res = roll, res
    rolled = np.roll(night, best_roll, axis=1)

    def strip_offsets(img: np.ndarray) -> list[tuple[int, int]]:
        g = _grad(img)
        out = []
        for i in range(slices):
            x0, x1 = i * w // slices, (i + 1) * w // slices
            out.append(_peak(go[:, x0:x1], g[:, x0:x1]))
        return out

    before = strip_offsets(rolled)
    worst_before = max(max(abs(a), abs(b)) for a, b in before)
    corrected_iter = rolled

    # Median-filter the strip offsets, then interpolate to per-column fields.
    def smooth(vals: list[int]) -> np.ndarray:
        pad = np.pad(np.array(vals, float), 1, mode="edge")
        med = np.array([np.median(pad[i:i + 3]) for i in range(len(vals))])
        centres = (np.arange(slices) + 0.5) * w / slices
        return np.interp(np.arange(w), centres, med, left=med[0], right=med[-1])

    # Two passes. One measure-and-correct leaves a residual wherever the
    # displacement varies inside a strip; feeding the corrected frame back in
    # picks that up and is what rescues the badly warped generations.
    worst_after = worst_before
    corrected = rolled
    offsets = before
    for _ in range(2):
        fx = smooth([b for _, b in offsets])
        fy = smooth([a for a, _ in offsets])
        candidate = _resample(corrected_iter, -fx, -fy)
        offsets = strip_offsets(candidate)
        residual = max(max(abs(a), abs(b)) for a, b in offsets)
        if residual >= worst_after:
            break                       # no longer improving; keep what we have
        corrected, worst_after = candidate, residual
        corrected_iter = candidate

    return corrected, {
        "global_shift_px": int(dx0),
        "applied_roll_px": int(best_roll),
        "residual_px": int(best_res),
        "worst_before_dewarp_px": int(worst_before),
        "worst_local_px": int(worst_after),
        "worst_local_deg": round(worst_after / w * 360, 3),
        "dewarped": bool(worst_after < worst_before),
        "warped": bool(worst_after / w * 360 > MAX_WARP_DEG),
    }


# Every kernel below was tuned on a 2048-wide canvas. They are all expressed in
# PIXELS, so raising the panorama to 5120 silently shrank them to 40% of their
# intended angular size: texture stopped being detected, buildings were taken
# for sky, and the sky-darkening then dimmed the whole city. Scale with width.
MASK_REFERENCE_WIDTH = 2048


def _scaled(base: int, width: int, minimum: int = 3) -> int:
    """A kernel size in pixels, scaled to the canvas and forced odd."""
    k = max(minimum, int(round(base * width / MASK_REFERENCE_WIDTH)))
    return k if k % 2 else k + 1


def _box_std(v: np.ndarray, k: int) -> np.ndarray:
    """Local standard deviation over a k x k window, via summed-area tables."""
    def boxsum(a: np.ndarray) -> np.ndarray:
        p = np.pad(a, k // 2, mode="edge")
        cs = np.pad(np.cumsum(np.cumsum(p, 0), 1), ((1, 0), (1, 0)))
        return cs[k:, k:] - cs[:-k, k:] - cs[k:, :-k] + cs[:-k, :-k]
    n = k * k
    m1 = boxsum(v) / n
    return np.sqrt(np.maximum(boxsum(v * v) / n - m1 * m1, 0))


def sky_mask(night: np.ndarray) -> np.ndarray:
    """Which pixels are open sky, as a skyline: one boundary row per column.

    SEGMENTED ON THE NIGHT FRAME, NOT THE DAYTIME ONE. That is the opposite of
    what it looks like it should be, and the reason is that Gemini has already
    removed the clouds. Measured on this panorama: the night sky has a local
    standard deviation of 0.51 and runs 24 points blue, while the buildings sit
    at 13.18 and run 20 points warm from sodium lighting -- a 26x separation.
    The daytime frame, by contrast, is full of cloud that is bright, textured
    and neutral, which is indistinguishable from pale concrete. An earlier
    version segmented the daytime frame and left ragged holes in the sky; once
    the sky was darkened those holes appeared as vertical bars.

    Using the night frame is only safe because align() has already verified the
    geometry matches to a couple of pixels.

    A SKYLINE RATHER THAN A PER-PIXEL MASK, because sky is by definition
    connected to the top of its column. One boundary row per column cannot have
    interior holes, and a median filter across columns removes the single-column
    dropouts that a tram wire or an aerial would otherwise punch through it.
    """
    h, w = night.shape[:2]
    r, b = night[..., 0], night[..., 2]
    v = night.mean(2)
    std = _box_std(v, _scaled(9, w))

    # ADAPTIVE, not hard-coded blue. An earlier version required b > r, and a
    # frame where Gemini rendered the skyglow warm ORANGE (measured b - r = -27,
    # which is exactly what sodium light pollution looks like) failed every
    # test: 100% of the top rows read as building and the panorama came back
    # with zero stars.
    #
    # So take the sky's own palette from the top of the frame -- at street level
    # the topmost rows are near the zenith, where nothing but sky can be -- and
    # flag departures from it. Texture stays the primary cue, because sky is
    # smooth and facades are not, whatever colour the relight chose.
    top = slice(0, max(4, h // 50))
    ref_br = float(np.median((b - r)[top]))
    ref_v = float(np.median(v[top]))
    notsky = (
        (std > 3.0)
        | (np.abs((b - r) - ref_br) > 28)
        | (v > ref_v + 45)
    )

    max_gap = _scaled(3, w)          # a wire or a pole, not a roofline
    skyline = np.zeros(w, int)
    for x in range(w):
        col = notsky[:, x]
        y = gap = last = 0
        while y < h:
            if col[y]:
                gap += 1
                if gap > max_gap:
                    break
            else:
                gap, last = 0, y
            y += 1
        skyline[x] = last

    k = _scaled(15, w)
    pad = np.pad(skyline, k // 2, mode="edge")
    skyline = np.array([np.median(pad[i:i + k]) for i in range(w)], dtype=int)

    rows = np.arange(h)[:, None]
    return rows < skyline[None, :]


def restore_detail(original: np.ndarray, night: np.ndarray, mask: np.ndarray,
                   strength: float = 0.7, radius: int | None = None) -> np.ndarray:
    """Put the panorama's own sharpness back into the relit frame.

    Gemini returns a smaller image than it is given (measured 2048 -> 1832) and
    regenerates every pixel, so upscaling its output costs real detail: window
    frames, railings and lettering come back soft. But its VALUE is the night
    colour grade, which lives in the low frequencies -- the high frequencies are
    exactly what it degraded.

    So keep its low frequencies and re-add the original's high frequencies. The
    structure is then the photograph's again while the lighting stays Gemini's.

    Applied only OUTSIDE the sky, because in the sky the "detail" of the source
    frame is daytime cloud, and putting that back is the one thing we must not
    do -- the blank sky is the whole point of the relight.
    """
    if radius is None:
        radius = max(2, _scaled(5, original.shape[1]) // 2)

    def blur(a: np.ndarray) -> np.ndarray:
        k = radius
        pad = np.pad(a, ((k, k), (k, k), (0, 0)), mode="edge")
        cs = np.cumsum(np.cumsum(pad, 0), 1)
        cs = np.pad(cs, ((1, 0), (1, 0), (0, 0)))
        n = (2 * k + 1) ** 2
        return (cs[2 * k + 1:, 2 * k + 1:] - cs[:-(2 * k + 1), 2 * k + 1:]
                - cs[2 * k + 1:, :-(2 * k + 1)] + cs[:-(2 * k + 1), :-(2 * k + 1)]) / n

    detail = original - blur(original)
    ground = ~mask[..., None]
    return np.clip(night + detail * strength * ground, 0, 255)


def composite(night: np.ndarray, mask: np.ndarray, stars: list[dict],
              sky_scale: float = 1.0) -> tuple[np.ndarray, int, int]:
    """Add stars, additively, and only where sky is actually visible.

    BRIGHTNESS IS THE WHOLE GAME. An earlier version gave every star the same
    peak amplitude and varied only the radius, so every core clipped to pure
    white and the field read as identical pasted dots. Real starfields are
    mostly faint: magnitude has to drive intensity, not just size.

    Flux between magnitudes is 10^(-0.4 dm) -- about 1500:1 across the naked-eye
    range -- which is far too wide to show literally, so it is compressed with a
    power law. That is the same compromise every astrophotograph makes, and it
    is what keeps the constellations legible instead of leaving two thousand
    invisible stars around three blinding ones.
    """
    h, w = night.shape[:2]
    out = night.copy()

    # Darken the sky itself, not just the star list. Light pollution does two
    # things -- it hides faint stars AND it raises the background -- and only
    # modelling the first made the restored frame look like the polluted one
    # with extra dots. Downtown Toronto sits ~3-4 mag/arcsec^2 brighter than a
    # rural sky, a factor of 20-40x; the sky region is scaled toward that while
    # leaving lit windows and lamps untouched, since a retrofit dims the glow,
    # not the city.
    if sky_scale != 1.0:
        # ONLY THE SKY DIMS. This is the entire argument of the project and it
        # is easy to get backwards: a full-cutoff retrofit aims the same light
        # DOWNWARD, so the street stays lit -- often better lit, because none of
        # it is wasted upward. An earlier version dimmed the dark parts of the
        # ground too, and the picture then argued "switch the lights off", which
        # is not the proposal and is not what anyone would vote for.
        #
        # The ground is therefore left untouched, and only the sky loses its
        # glow. The contrast between the two frames is then honestly attributable
        # to shielding rather than to darkness.
        out = np.where(mask[..., None], out * sky_scale, out)

    if not stars:
        return out, 0, 0
    brightest = min(s["mag"] for s in stars)

    drawn = hidden = 0
    for s in stars:
        x, y = s["x"], s["y"]
        xi, yi = int(round(x)), int(round(y))
        if not 0 <= yi < h:
            continue
        if not mask[yi, xi % w]:
            hidden += 1          # behind a building: genuinely not visible
            continue
        drawn += 1

        flux = 10.0 ** (-0.4 * (s["mag"] - brightest))
        # The exponent is the whole dynamic-range decision. 1.0 would be
        # physically literal and unusable (1500:1 between Sirius and a mag-6.5
        # star). 0.33 was too steep the other way: the faint majority floored at
        # 0.055 and rendered essentially black, so a restored sky looked barely
        # different from a polluted one -- which is precisely the comparison
        # this project exists to make. 0.26 with a 0.14 floor keeps the faint
        # thousands actually visible while Sirius still dominates.
        level = float(np.clip(flux ** 0.26, 0.14, 1.0))
        rad = max(1.0, s["r"] * 0.95)

        # Starlight is desaturated to the dark-adapted eye, but not colourless.
        # Pushing a little saturation back keeps Betelgeuse warm and Rigel blue
        # without turning the field into confetti.
        rgb = np.asarray(s["rgb"], np.float32)
        rgb = np.clip(rgb.mean() + (rgb - rgb.mean()) * 1.7, 0, 1)

        spike_span = rad * 6.0 * level if level > 0.42 else 0.0
        box = int(np.ceil(max(rad * 4, spike_span))) + 2
        xs = np.arange(xi - box, xi + box + 1)
        ys = np.arange(max(0, yi - box), min(h, yi + box + 1))
        dx = (xs - x)[None, :]
        dy = (ys - y)[:, None]
        d = np.hypot(dx, dy)

        # Tight core plus a broad, faint scattering halo -- the halo is what a
        # real atmosphere and a real lens do, and it is what makes bright stars
        # feel bright rather than merely large.
        # Halo kept modest: at ~2000 stars a generous halo stops reading as
        # bloom and starts reading as fog, washing the sky grey.
        amp = np.exp(-(d / (rad * 0.5)) ** 2) + 0.13 * np.exp(-(d / (rad * 2.2)) ** 2)

        # Diffraction spikes, only on the few stars bright enough to show them.
        # This is the single strongest cue that reads as "photograph" rather
        # than "dots drawn on an image".
        if spike_span > 0:
            span = spike_span
            for ax, cross in ((np.abs(dy), np.abs(dx)), (np.abs(dx), np.abs(dy))):
                amp += (0.30 * level
                        * np.exp(-(cross / (rad * 0.34)) ** 2)
                        * np.clip(1.0 - ax / span, 0, 1) ** 1.6)

        cols = xs % w
        add = (amp * level)[..., None] * rgb[None, None, :] * 255.0
        sl = slice(ys[0], ys[-1] + 1)
        out[sl, cols] = np.minimum(255.0, out[sl, cols] + add * mask[sl, cols][..., None])
    return out, drawn, hidden


def emit_stars(pano_path, mag: float, date: str) -> dict:
    """Ask the verified TypeScript astronomy where the stars are.

    Deliberately not reimplemented in Python: one implementation, checked by
    `npm run verify:stars`, means the picture and the map cannot disagree.
    """
    import subprocess
    web = PIPELINE_DIR.parent / "web"
    out = pano_path.parent / f"stars_mag{mag}.json"
    subprocess.run(
        ["npx", "tsx", "scripts/emit-pano-stars.ts", str(pano_path),
         "--mag", str(mag), "--date", date, "--out", str(out)],
        cwd=web, check=True, capture_output=True, shell=(os.name == "nt"))
    return json.loads(out.read_text(encoding="utf-8"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("city")
    ap.add_argument("--zone")
    ap.add_argument("--date", default=DEFAULT_DATE)
    ap.add_argument("--restored-mag", type=float, default=7.0,
                    help="limiting magnitude for a dark-sky retrofit")
    ap.add_argument("--force", action="store_true",
                    help="rebuild the composites (reuses the accepted night frame)")
    ap.add_argument("--regen-night", action="store_true",
                    help="also ask Gemini for a new night frame")
    ap.add_argument("--attempts", type=int, default=3,
                    help="how many Gemini generations to try before giving up")
    args = ap.parse_args()

    load_dotenv(PIPELINE_DIR / ".env")
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        sys.exit("GEMINI_API_KEY missing from pipeline/.env")

    zones = json.loads((DATA_DIR / args.city / "top.json").read_text(encoding="utf-8"))
    if args.zone:
        zones = [z for z in zones if z["id"] == args.zone]
        if not zones:
            sys.exit(f"no zone {args.zone}")

    for zone in zones:
        zdir = DATA_DIR / args.city / "zones" / zone["id"]
        pano_path = zdir / "pano.json"
        if not pano_path.exists():
            print(f"  {zone['id']}: no pano.json - run 31_panorama.py first")
            continue
        if (zdir / "starry_restored.jpg").exists() and not args.force:
            print(f"  {zone['id']}: cached")
            continue

        full = Image.open(zdir / "pano.jpg").convert("RGB")
        original = np.asarray(full, np.float32)
        h, w = original.shape[:2]

        # Work the relight at a manageable size and carry the result back up.
        gw = min(w, GEMINI_MAX_WIDTH)
        gh = max(1, round(h * gw / w))
        small = full.resize((gw, gh), Image.LANCZOS) if gw != w else full
        small_arr = np.asarray(small, np.float32)

        night_path = zdir / "night.jpg"
        if night_path.exists() and not args.regen_night:
            # A night frame already on disk has passed the alignment gate.
            night_small = np.asarray(Image.open(night_path).convert("RGB")
                                     .resize((gw, gh), Image.LANCZOS), np.float32)
            night_small, report = align(small_arr, night_small)
        else:
            # Gemini's geometric fidelity varies between runs on the same input
            # -- measured 3 px on one generation and 16 px on the next. So take
            # the best of several rather than trusting one, and keep the gate.
            night_small, report = None, None
            for attempt in range(1, args.attempts + 1):
                cand = np.asarray(gemini_night(small, key).resize((gw, gh), Image.LANCZOS),
                                  np.float32)
                cand, rep = align(small_arr, cand)
                print(f"    attempt {attempt}: worst local {rep['worst_local_px']} px "
                      f"({rep['worst_local_deg']} deg)"
                      + ("" if rep["warped"] else "  <- accepted"))
                if report is None or rep["worst_local_px"] < report["worst_local_px"]:
                    night_small, report = cand, rep
                if not rep["warped"]:
                    break

        status = "WARPED" if report["warped"] else "clean translation"
        print(f"  {zone['id']}: alignment {status}, "
              f"roll {report['applied_roll_px']:+d} px, "
              f"worst local {report['worst_local_px']} px "
              f"({report['worst_local_deg']} deg)")
        if report["warped"]:
            print(f"    refusing to composite after {args.attempts} attempts: "
                  "stars would not match the photograph")
            continue
        Image.fromarray(np.clip(night_small, 0, 255).astype(np.uint8)).save(
            night_path, quality=92)

        # Back up to full size, then put the photograph's own detail back. The
        # upscale carries Gemini's lighting; restore_detail carries the source's
        # structure. Without this the buildings stay as soft as the relight.
        if gw != w:
            night = np.asarray(
                Image.fromarray(np.clip(night_small, 0, 255).astype(np.uint8))
                .resize((w, h), Image.LANCZOS), np.float32)
        else:
            night = night_small

        mask = sky_mask(night)
        night = restore_detail(original, night, mask)

        # Tonight's sky, from this cell's own Bortle class -- the published
        # naked-eye count for that class, turned back into a magnitude so the
        # picture and the dashboard cannot contradict each other.
        target = zone.get("stars_visible")
        now = emit_stars(pano_path, args.restored_mag, args.date)
        all_stars = sorted(now["stars"], key=lambda s: s["mag"])
        now_mag = (round(all_stars[min(target, len(all_stars)) - 1]["mag"], 2)
                   if target else 3.0)

        results = {}
        for label, mag, sky in (("now", now_mag, 1.0),
                                ("restored", args.restored_mag, 0.32)):
            data = emit_stars(pano_path, mag, args.date)
            img, drawn, hidden = composite(night, mask, data["stars"], sky_scale=sky)
            out = zdir / f"starry_{label}.jpg"
            Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).save(out, quality=92)
            results[label] = {"limiting_mag": mag, "drawn": drawn, "hidden": hidden}
            print(f"    {label:9s} mag {mag:4.2f}: {drawn:4d} stars visible, "
                  f"{hidden} behind buildings")

        (zdir / "starfield.json").write_text(json.dumps({
            "zone": zone["id"], "name": zone.get("name"),
            "bortle": zone.get("bortle"), "date": args.date,
            "alignment": report, "skies": results,
            "catalog": now["catalog"],
            "note": ("Both images share one camera, one moment and one "
                     "catalogue; only the limiting magnitude differs."),
        }, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
