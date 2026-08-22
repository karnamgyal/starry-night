// nightLut.ts — a custom colour grade for the Mapbox Standard basemap.
//
// This is what makes the night city look right WITHOUT giving up Standard's own
// 3D objects. The alternative — drawing our own fill-extrusions — buys colour
// control but costs the landmark models (the CN Tower and Scotiabank Arena
// become boxes) and tiles the window pattern onto roofs.
//
// Mapbox Standard accepts `theme: "custom"` plus `theme-data`, a base64 PNG
// holding a 3D colour lookup table. Every pixel the basemap renders is passed
// through it, so Standard's baked window textures can be re-graded from the
// outside: the bright greys that ARE lit windows come out amber, and everything
// dark stays dark.
//
// LUT layout (per the Standard docs): height <= 32 px and width == height^2, so
// a 32-level table is a 1024x32 PNG. Blue slices run left to right; within a
// slice, x is red and y is green.
//
// Docs: https://docs.mapbox.com/help/tutorials/create-a-custom-color-theme/

/** Grade stops: [luma 0..1, colour]. Dark stays near-black, bright goes warm. */
const GRADE: Array<[number, [number, number, number]]> = [
  [0.0, [3, 5, 12]], // shadow — near black, faintly blue
  [0.34, [24, 26, 33]], // building masses: neutral, cold
  [0.62, [82, 84, 90]], // roads and mid greys: still NEUTRAL, deliberately
  [0.84, [186, 168, 138]], // warm, but only slightly — see the note below
  [1.0, [255, 240, 216]], // bright glass: warm WHITE, not gold
];

/**
 * NOTE ON THE TOP END: an earlier version ramped to a saturated [255,216,150].
 * Because this grade keys purely on luma, that split Standard's OWN facade models
 * apart — buildings whose baked glass sits near the top of the range came out
 * gold while marginally dimmer neighbours stayed grey-blue, so identical
 * architecture rendered in two different palettes on the same street. Keeping the
 * bright end close to warm white makes the grade consistent across whatever
 * brightness Standard happens to have baked in.
 *
 * Contrast applied to luma before the grade. Above 1 this pushes mid-greys down
 * and reserves the warm end for genuinely bright pixels. Tuned upward after a
 * first pass came out orange everywhere: roads sit around mid luma, so warming
 * the midtones warms the entire street grid and the "grey city, amber windows"
 * read is lost.
 */
const LUMA_GAMMA = 1.6;

function gradeAt(luma: number): [number, number, number] {
  const t = Math.pow(Math.max(0, Math.min(1, luma)), LUMA_GAMMA);
  for (let i = 1; i < GRADE.length; i++) {
    const [t1, c1] = GRADE[i];
    if (t <= t1 || i === GRADE.length - 1) {
      const [t0, c0] = GRADE[i - 1];
      const span = t1 - t0 || 1;
      const k = Math.max(0, Math.min(1, (t - t0) / span));
      return [
        c0[0] + (c1[0] - c0[0]) * k,
        c0[1] + (c1[1] - c0[1]) * k,
        c0[2] + (c1[2] - c0[2]) * k,
      ];
    }
  }
  return GRADE[GRADE.length - 1][1];
}

/**
 * Build the LUT and return it as bare base64 (no data: prefix, which is what
 * `theme-data` wants). Runs once at map init; 32k pixels is nothing.
 *
 * Returns null when there is no DOM to draw on (SSR), so callers can fall back
 * to a built-in theme rather than crash.
 */
export function buildNightLut(size = 32): string | null {
  if (typeof document === "undefined") return null;

  const canvas = document.createElement("canvas");
  canvas.width = size * size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const image = ctx.createImageData(size * size, size);
  const max = size - 1;

  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        // Rec. 601 luma — the basemap's greys are neutral, so this is just a
        // brightness read on the pixel Standard would have drawn.
        const luma = (0.299 * r + 0.587 * g + 0.114 * b) / max;
        const [outR, outG, outB] = gradeAt(luma);

        const x = b * size + r;
        const idx = (g * size * size + x) * 4;
        image.data[idx] = Math.round(outR);
        image.data[idx + 1] = Math.round(outG);
        image.data[idx + 2] = Math.round(outB);
        image.data[idx + 3] = 255;
      }
    }
  }

  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}
