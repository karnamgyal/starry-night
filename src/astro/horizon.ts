// horizon.ts — J2000 catalog coordinates -> a fixed star sphere in world space.
//
// The key performance and correctness decision: we do NOT convert each star
// individually. astronomy-engine hands us a single EQJ->HOR rotation matrix for
// a given time and observer, which already folds in precession, nutation, and
// Earth rotation. We build that matrix once, then push ~15k unit vectors through
// it with nine multiplies each. One trig-heavy call instead of fifteen thousand.
//
// This also enforces rule 3 of the anchoring design: the sphere is rebuilt on a
// slow cadence (location/time), never per frame. Per frame we only move the
// camera. Stars that get rebuilt every frame are stars that shimmer.

import {
  Observer,
  Rotation_EQJ_HOR,
  Refraction,
  type RotationMatrix,
} from 'astronomy-engine';

const DEG = Math.PI / 180;

export type SiteTime = {
  latitude: number;
  longitude: number;
  /** metres above sea level; refraction is barely sensitive to this. */
  height?: number;
  date: Date;
};

/**
 * Direction cosines in the EQJ (J2000 mean equator) frame from catalog RA/Dec.
 * RA arrives in hours because that is how HYG stores it; Dec in degrees.
 */
export function eqjUnitVector(raHours: number, decDeg: number): [number, number, number] {
  const ra = raHours * 15 * DEG;
  const dec = decDeg * DEG;
  const cd = Math.cos(dec);
  return [cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec)];
}

export function skyRotation(site: SiteTime): RotationMatrix {
  const observer = new Observer(site.latitude, site.longitude, site.height ?? 0);
  return Rotation_EQJ_HOR(site.date, observer);
}

/**
 * Apply an EQJ->HOR matrix. astronomy-engine's HOR frame is x=north, y=west,
 * z=zenith. We immediately re-express it in the Three world frame used by the
 * renderer and by attitude.ts: +X East, +Y Up, +Z South (so North is -Z).
 *
 *   east  = -y_hor      (y points west)
 *   up    =  z_hor
 *   south = -x_hor      (x points north)
 *
 * Keeping this conversion in exactly one place is what stops the two halves of
 * the app -- where a star is, and where the phone is looking -- from drifting
 * apart under later edits.
 */
export function eqjToWorld(
  m: RotationMatrix,
  v: [number, number, number],
  out: [number, number, number] = [0, 0, 0]
): [number, number, number] {
  const r = m.rot;
  const [x, y, z] = v;
  const north = r[0][0] * x + r[1][0] * y + r[2][0] * z;
  const west = r[0][1] * x + r[1][1] * y + r[2][1] * z;
  const up = r[0][2] * x + r[1][2] * y + r[2][2] * z;

  out[0] = -west;
  out[1] = up;
  out[2] = -north;
  return out;
}

/** Altitude/azimuth (degrees) of a Three-world direction. Azimuth: North->East. */
export function worldToAltAz(v: [number, number, number]): { altitude: number; azimuth: number } {
  const [x, y, z] = v;
  const altitude = Math.asin(Math.max(-1, Math.min(1, y))) / DEG;
  let azimuth = Math.atan2(x, -z) / DEG;
  if (azimuth < 0) azimuth += 360;
  return { altitude, azimuth };
}

/**
 * Atmospheric refraction lifts objects near the horizon -- about 0.5 degrees at
 * the horizon itself, and essentially nothing above ~20 degrees. It is a real
 * effect and cheap to include, but only worth applying to stars low in the sky,
 * where it is also the least visible. We apply it as a small altitude bump and
 * renormalise, rather than redoing the whole rotation.
 */
export function applyRefraction(v: [number, number, number]): [number, number, number] {
  const { altitude, azimuth } = worldToAltAz(v);
  if (altitude > 20 || altitude < -2) return v;

  const bumped = altitude + Refraction('normal', altitude);
  const a = bumped * DEG;
  const az = azimuth * DEG;
  const ca = Math.cos(a);
  v[0] = ca * Math.sin(az);
  v[1] = Math.sin(a);
  v[2] = -ca * Math.cos(az);
  return v;
}
