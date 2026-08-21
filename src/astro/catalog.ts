// catalog.ts — the star catalog and the live sky model built from it.
//
// Two responsibilities, deliberately separated:
//   * the CATALOG is immutable J2000 data, loaded once from the bundle;
//   * the SKY MODEL is where those stars are for this observer, right now.
//
// The sky model is rebuilt on a slow cadence (location changes, or every ~30 s
// as the Earth turns) and never per frame. Per frame we only move the camera.
// That is rule 3 of the anchoring design expressed in code: rebuilding the
// sphere every frame is what makes stars shimmer.

import raw from '../../assets/data/catalog.json';
import { eqjToWorld, eqjUnitVector, skyRotation, worldToAltAz, type SiteTime } from './horizon';

export type StarFacts = {
  /** proper name, e.g. "Betelgeuse" */
  n?: string;
  /** Bayer designation, e.g. "Alp" */
  b?: string;
  /** constellation abbreviation, e.g. "Ori" */
  c?: string;
  /** distance in light-years */
  ly?: number;
  /** spectral type, e.g. "M2Ib" */
  sp?: string;
  /** Flamsteed number */
  f?: string;
};

type RawCatalog = {
  source: string;
  license: string;
  magLimit: number;
  count: number;
  stars: number[][];
  meta: Record<string, StarFacts>;
};

const CATALOG = raw as unknown as RawCatalog;

export const catalogInfo = {
  source: CATALOG.source,
  license: CATALOG.license,
  magLimit: CATALOG.magLimit,
  count: CATALOG.count,
};

/** Columns, unpacked once into typed arrays for cheap per-frame maths. */
const N = CATALOG.stars.length;
const raHours = new Float64Array(N);
const decDeg = new Float64Array(N);
export const magnitude = new Float32Array(N);
export const colorIndex = new Float32Array(N);

for (let i = 0; i < N; i++) {
  const s = CATALOG.stars[i];
  raHours[i] = s[0];
  decDeg[i] = s[1];
  magnitude[i] = s[2];
  colorIndex[i] = s[3];
}

export function starFacts(index: number): StarFacts | undefined {
  return CATALOG.meta[String(index)];
}

/**
 * A readable label for a star, best-effort, in the order a human would use it.
 * Returns null when we genuinely have nothing — better for the agent to say
 * "an unnamed star" than to invent a designation.
 */
export function starLabel(index: number): string | null {
  const f = starFacts(index);
  if (!f) return null;
  if (f.n) return f.n;
  if (f.b && f.c) return `${f.b} ${f.c}`;
  if (f.f && f.c) return `${f.f} ${f.c}`;
  return null;
}

/**
 * Atmospheric extinction: light from a low star crosses far more air than light
 * from the zenith, so it arrives dimmer. Without this the app claims you can see
 * thousands of stars sitting on the horizon, which is both wrong and the exact
 * thing an astronomer in the audience would catch first.
 *
 * Kasten-Young airmass, which stays finite at the horizon where the naive
 * 1/sin(alt) blows up.
 */
const EXTINCTION_PER_AIRMASS = 0.2;

export function airmass(altitudeDeg: number): number {
  if (altitudeDeg < -1) return Infinity;
  const a = Math.max(altitudeDeg, 0);
  return 1 / (Math.sin((a * Math.PI) / 180) + 0.50572 * Math.pow(a + 6.07995, -1.6364));
}

export function extinction(altitudeDeg: number): number {
  const X = airmass(altitudeDeg);
  return Number.isFinite(X) ? EXTINCTION_PER_AIRMASS * X : Infinity;
}

/**
 * The sky as it is above one observer at one instant.
 *
 * `positions` holds unit vectors in the Three world frame (+X East, +Y Up,
 * +Z South), packed xyz-xyz-xyz. `apparentMag` is catalog magnitude plus
 * extinction — the brightness the eye actually receives, which is what the
 * limiting magnitude must be compared against.
 */
export class SkyModel {
  readonly positions = new Float32Array(N * 3);
  readonly altitude = new Float32Array(N);
  readonly apparentMag = new Float32Array(N);
  private builtAt = 0;
  private builtLat = NaN;
  private builtLon = NaN;

  get size() {
    return N;
  }

  get lastBuild() {
    return this.builtAt;
  }

  /**
   * Recompute where every star is. One EQJ->HOR rotation matrix for the whole
   * catalog, then nine multiplies per star — not 15k trigonometric conversions.
   */
  rebuild(site: SiteTime): void {
    const m = skyRotation(site);
    const v: [number, number, number] = [0, 0, 0];
    const w: [number, number, number] = [0, 0, 0];

    for (let i = 0; i < N; i++) {
      const u = eqjUnitVector(raHours[i], decDeg[i]);
      v[0] = u[0];
      v[1] = u[1];
      v[2] = u[2];
      eqjToWorld(m, v, w);

      this.positions[i * 3] = w[0];
      this.positions[i * 3 + 1] = w[1];
      this.positions[i * 3 + 2] = w[2];

      const alt = worldToAltAz(w).altitude;
      this.altitude[i] = alt;
      this.apparentMag[i] = magnitude[i] + extinction(alt);
    }

    this.builtAt = site.date.getTime();
    this.builtLat = site.latitude;
    this.builtLon = site.longitude;
  }

  /**
   * Whether the model is stale enough to be worth rebuilding. The sky turns at
   * ~15 arcsec/s, so 30 s of drift is about 0.125 degrees — a couple of pixels
   * at phone FOV, and well under the sensor noise we are already smoothing.
   */
  isStale(site: SiteTime, maxAgeMs = 30_000): boolean {
    if (!this.builtAt) return true;
    if (site.latitude !== this.builtLat || site.longitude !== this.builtLon) return true;
    return Math.abs(site.date.getTime() - this.builtAt) > maxAgeMs;
  }

  /** Indices of stars above the horizon and brighter than the limit. */
  visibleIndices(limitingMag: number, minAltitude = 0): Uint32Array {
    const out = new Uint32Array(N);
    let n = 0;
    for (let i = 0; i < N; i++) {
      if (this.altitude[i] >= minAltitude && this.apparentMag[i] <= limitingMag) out[n++] = i;
    }
    return out.subarray(0, n);
  }

  /** How many stars pass a limit — the number behind the counter. */
  countVisible(limitingMag: number, minAltitude = 0): number {
    let n = 0;
    for (let i = 0; i < N; i++) {
      if (this.altitude[i] >= minAltitude && this.apparentMag[i] <= limitingMag) n++;
    }
    return n;
  }

  /**
   * The star nearest a direction, within a cone. This is what the voice agent
   * narrates, so it is deliberately conservative: it prefers a brighter star
   * when two are comparably close, because that is the one a human believes
   * they are pointing at. Returns null rather than reaching for a faint star far
   * off the bore-sight — "I'm not sure what you're on" beats confidently wrong.
   */
  nearestTo(
    dir: { x: number; y: number; z: number },
    opts: { maxAngleDeg?: number; limitingMag?: number } = {}
  ): { index: number; angleDeg: number } | null {
    const { maxAngleDeg = 6, limitingMag = Infinity } = opts;
    const minDot = Math.cos((maxAngleDeg * Math.PI) / 180);

    let best = -1;
    let bestScore = -Infinity;
    let bestDot = -1;

    for (let i = 0; i < N; i++) {
      if (this.altitude[i] < 0 || this.apparentMag[i] > limitingMag) continue;
      const d =
        dir.x * this.positions[i * 3] +
        dir.y * this.positions[i * 3 + 1] +
        dir.z * this.positions[i * 3 + 2];
      if (d < minDot) continue;

      // Score trades angular distance against brightness. The 0.35 weight was
      // chosen so a mag-1 star beats a mag-5 star sitting ~1.5 degrees closer to
      // the bore-sight — which matches what a person means when they point.
      const angle = Math.acos(Math.min(1, d)) * (180 / Math.PI);
      const score = -angle - 0.35 * this.apparentMag[i];
      if (score > bestScore) {
        bestScore = score;
        best = i;
        bestDot = d;
      }
    }

    if (best < 0) return null;
    return { index: best, angleDeg: Math.acos(Math.min(1, bestDot)) * (180 / Math.PI) };
  }
}
