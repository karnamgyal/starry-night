// Prove the star positions are real, not decorative.
// Run with: npm run verify:stars
//
// The project's whole claim is "those are the actual stars above that street."
// That claim is only worth making if the maths is checked against something
// independent, so this file checks it three ways:
//
//   1. PHYSICS   Polaris must sit due north at an altitude equal to the
//                observer's latitude. That is a fact you can verify by walking
//                outside, and it exercises the entire chain at once: catalog ->
//                rotation matrix -> EQJ/HOR frame swap -> azimuth -> pixel.
//   2. INDEPENDENT CODE  Every bright star is re-derived through
//                astronomy-engine's own Horizon(), which shares no code with
//                our matrix path. Agreement to arcseconds means our transform
//                is right, not merely self-consistent.
//   3. ROUND TRIP  Pixel <-> direction must invert exactly, including across
//                the 0/360 seam where wrap bugs hide.
//
// Exits 1 on any failure, so it can gate a commit.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EquatorFromVector,
  Horizon,
  MakeTime,
  Observer,
  RotateVector,
  Rotation_EQJ_EQD,
  Vector,
} from "astronomy-engine";
import { airmass, countVisible, projectSky, type StarCatalog } from "../lib/starfield/sky";
import { azimuthOf, directionAtPixel, projectToPanorama } from "../lib/starfield/panorama";

const DEG = Math.PI / 180;
const CATALOG: StarCatalog = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "public", "data", "stars", "catalog.json"), "utf8"),
);

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

/**
 * Angular separation via the chord, not acos(dot). acos loses precision to
 * catastrophic cancellation as the angle approaches zero, which is exactly
 * where we are measuring: an agreement of 0.1" would read as 40" of noise.
 */
function sepArcsec(altA: number, azA: number, altB: number, azB: number): number {
  const unit = (alt: number, az: number): [number, number, number] => {
    const c = Math.cos(alt * DEG);
    return [c * Math.cos(az * DEG), c * Math.sin(az * DEG), Math.sin(alt * DEG)];
  };
  const a = unit(altA, azA);
  const b = unit(altB, azB);
  const chord = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return ((2 * Math.asin(Math.min(1, chord / 2))) / DEG) * 3600;
}

// ---------------------------------------------------------------- 1. physics

console.log("\n1. Polaris sits due north at altitude = latitude");
const POLARIS = 1381; // catalog index: RA 2.52975h, Dec +89.264
for (const [place, lat, lng] of [
  ["Toronto", 43.6532, -79.3832],
  ["Near equator", 0.5, 0],
  ["Reykjavik", 64.1466, -21.9426],
] as const) {
  const local = projectSky(CATALOG, lat, lng, new Date("2026-01-15T04:00:00Z"));
  const p = local.find((s) => s.index === POLARIS);
  if (!p) {
    check(`${place}: Polaris above the horizon`, false, "missing");
    continue;
  }
  const az = azimuthOf(p);
  const offNorth = Math.min(az, 360 - az);
  // Polaris is 0.736 deg from the true pole, so it circles that far from the
  // pole's altitude, and that far from true north amplified by 1/cos(alt).
  const azTol = 0.74 / Math.cos(p.altitude * DEG) + 0.05;
  check(
    `${place}: altitude ~ latitude`,
    Math.abs(p.altitude - lat) < 0.8,
    `alt ${p.altitude.toFixed(3)} vs lat ${lat} (d=${(p.altitude - lat).toFixed(3)})`,
  );
  check(
    `${place}: azimuth ~ true north`,
    offNorth < azTol,
    `az ${az.toFixed(3)} (${offNorth.toFixed(3)} off north, tol ${azTol.toFixed(2)})`,
  );
}

// ------------------------------------------------- 2. independent code path

console.log("\n2. Agreement with astronomy-engine Horizon() (independent path)");

/**
 * Horizon() wants RA/Dec OF DATE, not J2000. Feeding it catalog coordinates
 * directly is the classic error: precession alone is ~20 arcmin since 2000, so
 * a correct transform would appear to "disagree" by a thousand times its real
 * error and you would go and break working code to chase it.
 */
function horizonRef(raJ2000: number, decJ2000: number, date: Date, lat: number, lng: number) {
  const time = MakeTime(date);
  const ra = raJ2000 * 15 * DEG;
  const dec = decJ2000 * DEG;
  const cd = Math.cos(dec);
  const eqj = new Vector(cd * Math.cos(ra), cd * Math.sin(ra), Math.sin(dec), time);
  const eqd = RotateVector(Rotation_EQJ_EQD(time), eqj);
  const c = EquatorFromVector(eqd);
  return Horizon(time, new Observer(lat, lng, 0), c.ra, c.dec, undefined); // undefined = no refraction model
}

for (const [place, lat, lng, iso] of [
  ["Toronto, winter", 43.6532, -79.3832, "2026-01-15T04:00:00Z"],
  ["Toronto, summer", 43.6532, -79.3832, "2026-07-04T05:30:00Z"],
  ["Sydney (southern)", -33.8688, 151.2093, "2026-03-21T12:00:00Z"],
  ["Quito (equatorial)", -0.1807, -78.4678, "2026-09-23T06:00:00Z"],
] as const) {
  const date = new Date(iso);
  const local = projectSky(CATALOG, lat, lng, date);
  const sample = local
    .filter((s) => s.altitude > 5)
    .sort((a, b) => a.mag - b.mag)
    .slice(0, 400);
  let worst = 0;
  let worstIdx = -1;
  for (const s of sample) {
    const [raH, decD] = CATALOG.stars[s.index];
    const ref = horizonRef(raH, decD, date, lat, lng);
    const d = sepArcsec(s.altitude, azimuthOf(s), ref.altitude, ref.azimuth);
    if (d > worst) {
      worst = d;
      worstIdx = s.index;
    }
  }
  const name = worstIdx >= 0 ? CATALOG.meta[String(worstIdx)]?.n ?? `#${worstIdx}` : "-";
  check(
    `${place}: ${sample.length} brightest stars agree`,
    worst < 0.05,
    `max ${(worst * 1000).toFixed(3)} mas (worst: ${name})`,
  );
}

// --------------------------------------------------------- 3. panorama maths

console.log("\n3. Panorama projection inverts exactly, including across the seam");
const pano = { width: 4096, height: 1024, leftAzimuthDeg: 0, centerAltDeg: 45, vFovDeg: 90 };
const sky = projectSky(CATALOG, 43.6532, -79.3832, new Date("2026-01-15T04:00:00Z"));
const placed = projectToPanorama(sky, pano, { limitingMag: 6.5, minAltitude: 0 });

let worstRT = 0;
const byIndex = new Map(sky.map((s) => [s.index, s]));
for (const s of placed) {
  const back = directionAtPixel(pano, s.x, s.y);
  const fwd = byIndex.get(s.index)!;
  worstRT = Math.max(worstRT, sepArcsec(fwd.altitude, azimuthOf(fwd), back.altitude, back.azimuth));
}
check("pixel -> direction round trip", worstRT < 0.5, `max ${worstRT.toFixed(4)}"`);

// Nothing may land outside the canvas: a star drawn at x = -3 is silently
// clipped, which reads to the viewer as "that star is missing from the sky".
const xs = placed.map((s) => s.x);
const inBounds = placed.every((s) => s.x >= 0 && s.x < pano.width && s.y >= 0 && s.y <= pano.height);
check(
  "every placed star is inside the canvas",
  inBounds,
  `${placed.length} stars, x in [${Math.min(...xs).toFixed(1)}, ${Math.max(...xs).toFixed(1)}]`,
);

// The seam. A panorama whose left edge is not 0 must still wrap continuously.
// The failure this catches is real and easy to write: stars either side of the
// 0/360 crossing land at opposite ends of the image, tearing the sky in half.
//
// So rather than recompute x with the same formula we are testing, place two
// real stars that straddle the crossing and require them to stay NEIGHBOURS.
const seamPano = { ...pano, leftAzimuthDeg: 300 };
const pxPerDeg = seamPano.width / 360;
for (const crossing of [300, 0, 180]) {
  // Synthetic directions 1 degree either side of the crossing, at 45 deg up.
  const dirAt = (azDeg: number) => {
    const a = azDeg * DEG;
    const alt = 45 * DEG;
    return {
      east: Math.cos(alt) * Math.sin(a),
      up: Math.sin(alt),
      south: -Math.cos(alt) * Math.cos(a),
      mag: 1,
      apparentMag: 1,
      altitude: 45,
      rgb: [1, 1, 1] as [number, number, number],
      index: 0,
    };
  };
  const before = projectToPanorama([dirAt((crossing - 1 + 360) % 360)], seamPano, {})[0];
  const after = projectToPanorama([dirAt((crossing + 1) % 360)], seamPano, {})[0];
  // Two degrees apart on the sky, so two degrees apart on the canvas — measured
  // the short way round, because the canvas is a cylinder.
  const gap = Math.abs(before.x - after.x);
  const shortest = Math.min(gap, seamPano.width - gap);
  check(
    `azimuth ${crossing}: neighbours stay adjacent across the wrap`,
    Math.abs(shortest - 2 * pxPerDeg) < 0.01,
    `${shortest.toFixed(2)} px apart, expected ${(2 * pxPerDeg).toFixed(2)}`,
  );
}

// And the inverse must return the azimuth it was given, anywhere on the canvas.
for (const az of [300, 359, 1, 299]) {
  const rel = (((az - seamPano.leftAzimuthDeg) % 360) + 360) % 360;
  const back = directionAtPixel(seamPano, rel * pxPerDeg, 0);
  const d = Math.abs(((back.azimuth - az + 540) % 360) - 180);
  check(`azimuth ${az} survives the pixel round trip`, d < 1e-9, `got ${back.azimuth.toFixed(4)}`);
}

// Stars outside the captured band are dropped, not clamped: clamping would
// smear the sky along one edge and invent stars that are not there.
const narrow = { width: 1024, height: 256, leftAzimuthDeg: 0, centerAltDeg: 60, vFovDeg: 40 };
const narrowed = projectToPanorama(sky, narrow, { limitingMag: 6.5, minAltitude: 0 });
const allInBand = narrowed.every((s) => s.altitude >= 40 - 1e-9 && s.altitude <= 80 + 1e-9);
check(
  "stars outside the vertical band are dropped",
  allInBand && narrowed.length < placed.length,
  `${narrowed.length} of ${placed.length} kept in the 40-80 deg band`,
);

// ------------------------------------------------------------- 4. atmosphere

console.log("\n4. Atmosphere and naked-eye counts");
check("airmass at zenith = 1", Math.abs(airmass(90) - 1) < 0.001, airmass(90).toFixed(4));
check("airmass at 30 deg ~ 2", Math.abs(airmass(30) - 2) < 0.02, airmass(30).toFixed(4));
check(
  "airmass stays finite at the horizon",
  airmass(0) > 30 && airmass(0) < 45,
  airmass(0).toFixed(2),
);

// Naked-eye star counts are a published quantity, so these compare against a
// textbook rather than against ourselves.
for (const [mag, lo, hi] of [
  [3.0, 25, 60],
  [4.5, 200, 320],
  [6.5, 2000, 3000],
] as const) {
  const n = countVisible(sky, mag);
  check(`limiting mag ${mag}: ${n} stars up`, n >= lo && n <= hi, `expected ${lo}-${hi}`);
}

console.log(
  failures === 0
    ? `\nAll checks passed. Catalog: ${CATALOG.count} stars, ${CATALOG.source}\n`
    : `\n${failures} CHECK(S) FAILED\n`,
);
process.exit(failures === 0 ? 0 : 1);
