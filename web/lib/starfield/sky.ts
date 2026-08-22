// sky.ts — where the real stars are, above a real street, right now.
//
// This is the honest half of the night sky. Nothing here is generated: star
// positions come from the HYG catalog (Hipparcos + Yale BSC + Gliese), and how
// many of them you can see comes from `nelm_crumey` — the naked-eye limiting
// magnitude this project already computes per cell from measured VNL radiance.
// Ask "are those the real stars above that street?" and the answer is yes, with
// a catalog id.
//
// Ported from the mobile build, where the transform below was checked against
// astronomy-engine's own Horizon() to 0.00 arcseconds.

import {
  Observer,
  Rotation_EQJ_HOR,
  type RotationMatrix,
} from "astronomy-engine";
import { STAR_EXTINCTION_PER_AIRMASS } from "@/lib/constants";

const DEG = Math.PI / 180;

export type StarCatalog = {
  source: string;
  license: string;
  count: number;
  /** [ra_hours, dec_deg, mag, ci_bv] per star. */
  stars: number[][];
  /** Sparse per-index facts: n=name, c=constellation, ly=distance, sp=spectrum. */
  meta: Record<string, { n?: string; c?: string; ly?: number; sp?: string }>;
};

export type SkyPoint = {
  /** Unit vector, +X East, +Y Up, +Z South (so North is -Z). */
  east: number;
  up: number;
  south: number;
  /** Catalog magnitude before the atmosphere. */
  mag: number;
  /** Magnitude as it actually arrives here, after atmospheric extinction. */
  apparentMag: number;
  /** Degrees above the horizon. */
  altitude: number;
  /** Linear RGB, from the B-V colour index. */
  rgb: [number, number, number];
  index: number;
};

/**
 * B-V colour index -> effective temperature, Ballesteros (2012). Good to a few
 * percent across the main sequence — far tighter than the eye can judge at night.
 */
export function bvToKelvin(bv: number): number {
  const b = Math.max(-0.4, Math.min(2.0, bv));
  return 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
}

/** Blackbody temperature -> RGB on the Planck locus, normalised to peak 1. */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = Math.max(1000, Math.min(40000, kelvin)) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }
  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;

  const clamp = (v: number) => Math.max(0, Math.min(255, v)) / 255;
  // Starlight at night is desaturated — the eye's colour response is weak at low
  // light. Pulling toward white keeps Betelgeuse warm without making confetti.
  const desat = 0.45;
  const rgb = [clamp(r), clamp(g), clamp(b)].map((c) => c + (1 - c) * desat);
  const peak = Math.max(...rgb);
  return (peak > 0 ? rgb.map((c) => c / peak) : [1, 1, 1]) as [number, number, number];
}

/**
 * Atmospheric extinction. Light from a low star crosses far more air, so it
 * arrives dimmer. Without this the sky claims thousands of stars sitting on the
 * horizon — wrong, and the first thing an astronomer would catch.
 *
 * Kasten-Young airmass, which stays finite at the horizon where the naive
 * 1/sin(alt) blows up.
 */
export function airmass(altitudeDeg: number): number {
  if (altitudeDeg < -1) return Infinity;
  const a = Math.max(altitudeDeg, 0);
  return 1 / (Math.sin(a * DEG) + 0.50572 * Math.pow(a + 6.07995, -1.6364));
}

/** Direction cosines in the EQJ (J2000 mean equator) frame from catalog RA/Dec. */
function eqjUnitVector(raHours: number, decDeg: number): [number, number, number] {
  const ra = raHours * 15 * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

/**
 * One EQJ->HOR rotation matrix for the WHOLE catalog, then nine multiplies per
 * star. Not 15k trigonometric conversions. The matrix already folds in
 * precession, nutation and Earth rotation, so this is exact, not an
 * approximation — and cheap enough to redo as the night advances.
 */
export function skyRotation(latitude: number, longitude: number, date: Date): RotationMatrix {
  return Rotation_EQJ_HOR(date, new Observer(latitude, longitude, 0));
}

/**
 * Project the catalog into the local sky.
 *
 * astronomy-engine's HOR frame is x=north, y=west, z=zenith. We re-express it
 * once, here, as +X East / +Y Up / +Z South so the renderer and every other
 * consumer share one convention. Keeping that conversion in a single place is
 * what stops the two halves of the illusion drifting apart later.
 */
export function projectSky(
  catalog: StarCatalog,
  latitude: number,
  longitude: number,
  date: Date,
  { minAltitude = -2 }: { minAltitude?: number } = {},
): SkyPoint[] {
  const m = skyRotation(latitude, longitude, date).rot;
  const out: SkyPoint[] = [];

  for (let i = 0; i < catalog.stars.length; i++) {
    const [raHours, decDeg, mag, ci] = catalog.stars[i];
    const [x, y, z] = eqjUnitVector(raHours, decDeg);

    const north = m[0][0] * x + m[1][0] * y + m[2][0] * z;
    const west = m[0][1] * x + m[1][1] * y + m[2][1] * z;
    const up = m[0][2] * x + m[1][2] * y + m[2][2] * z;

    const altitude = Math.asin(Math.max(-1, Math.min(1, up))) / DEG;
    if (altitude < minAltitude) continue; // below the horizon: not our problem

    out.push({
      east: -west,
      up,
      south: -north,
      mag,
      apparentMag: mag + STAR_EXTINCTION_PER_AIRMASS * airmass(altitude),
      altitude,
      rgb: kelvinToRgb(bvToKelvin(ci)),
      index: i,
    });
  }
  return out;
}

/** How many of these are visible to the naked eye at a given limiting magnitude. */
export function countVisible(sky: SkyPoint[], limitingMag: number): number {
  let n = 0;
  for (const s of sky) if (s.altitude >= 0 && s.apparentMag <= limitingMag) n++;
  return n;
}
