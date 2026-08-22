// nightLut.ts — custom colour grade for the Mapbox Standard basemap.
//
// Goals: night atmosphere that is still readable — land is dusky (not black),
// water stays blue, lit windows/roads stay warm. Pure luma grades crush water
// and parks into charcoal; this LUT branches on hue so blues/greens survive.
//
// Mapbox Standard accepts `theme: "custom"` plus `theme-data`, a base64 PNG
// holding a 3D colour lookup table (height <= 32, width == height^2).
// Docs: https://docs.mapbox.com/help/tutorials/create-a-custom-color-theme/

/** Neutral / warm grade for land, roads, buildings (luma → RGB). */
const LAND_GRADE: Array<[number, [number, number, number]]> = [
  [0.0, [32, 38, 52]], // shadow floor — readable earth, not black
  [0.28, [48, 54, 68]], // parks / unlit masses
  [0.5, [78, 82, 96]], // roads / midtones
  [0.72, [130, 128, 132]], // lit pavement
  [0.88, [220, 200, 170]], // warm windows
  [1.0, [255, 245, 230]], // blown-out glass
];

/** Blue grade for water / sky-ish blues. */
const WATER_GRADE: Array<[number, [number, number, number]]> = [
  [0.0, [18, 36, 68]], // deep water
  [0.35, [32, 64, 112]], // lake body
  [0.6, [48, 92, 148]], // shallows / harbour
  [0.85, [90, 140, 190]], // bright water
  [1.0, [150, 190, 230]], // specular
];

/** Soft green path so parks don't go charcoal. */
const GREEN_GRADE: Array<[number, [number, number, number]]> = [
  [0.0, [28, 42, 36]],
  [0.4, [42, 62, 48]],
  [0.7, [58, 82, 60]],
  [1.0, [90, 120, 88]],
];

/** Soft gamma (<1 lifts midtones; keep mild so detail isn't washed out). */
const LUMA_GAMMA = 0.85;

function sampleGrade(
  grade: Array<[number, [number, number, number]]>,
  luma: number,
): [number, number, number] {
  const t = Math.pow(Math.max(0, Math.min(1, luma)), LUMA_GAMMA);
  for (let i = 1; i < grade.length; i++) {
    const [t1, c1] = grade[i];
    if (t <= t1 || i === grade.length - 1) {
      const [t0, c0] = grade[i - 1];
      const span = t1 - t0 || 1;
      const k = Math.max(0, Math.min(1, (t - t0) / span));
      return [
        c0[0] + (c1[0] - c0[0]) * k,
        c0[1] + (c1[1] - c0[1]) * k,
        c0[2] + (c1[2] - c0[2]) * k,
      ];
    }
  }
  return grade[grade.length - 1][1];
}

function mix(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

/**
 * Build the LUT and return bare base64 (no data: prefix) for `theme-data`.
 * Returns null when there is no DOM (SSR).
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
        const rf = r / max;
        const gf = g / max;
        const bf = b / max;
        const luma = 0.299 * rf + 0.587 * gf + 0.114 * bf;

        // Hue bias in 0..1 channel space (Standard's water is blue-dominant).
        const blueBias = bf - Math.max(rf, gf);
        const greenBias = gf - Math.max(rf, bf);

        const land = sampleGrade(LAND_GRADE, luma);
        let out = land;

        if (blueBias > 0.04) {
          const water = sampleGrade(WATER_GRADE, luma);
          // Stronger pull as blue dominates — lakes stay blue even when dark.
          const w = Math.min(1, blueBias * 3.2);
          out = mix(land, water, w);
        } else if (greenBias > 0.05) {
          const green = sampleGrade(GREEN_GRADE, luma);
          out = mix(land, green, Math.min(1, greenBias * 2.5));
        }

        const x = b * size + r;
        const idx = (g * size * size + x) * 4;
        image.data[idx] = Math.round(out[0]);
        image.data[idx + 1] = Math.round(out[1]);
        image.data[idx + 2] = Math.round(out[2]);
        image.data[idx + 3] = 255;
      }
    }
  }

  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png").split(",")[1] ?? null;
}
