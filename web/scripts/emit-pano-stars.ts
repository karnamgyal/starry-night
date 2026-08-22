// Emit the real star positions for one stitched Street View panorama.
//
//   npx tsx scripts/emit-pano-stars.ts <pano.json> [--date ISO] [--mag N] [--out FILE]
//
// This exists so the compositor never re-implements the astronomy. The maths
// lives once, in lib/starfield, and is checked by `npm run verify:stars`; this
// script only reads a panorama's geometry and asks that verified code where the
// stars fall on it. A second implementation in another language would drift,
// and the drift would be invisible -- a sky that is subtly wrong still looks
// like a sky.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { projectSky, type StarCatalog } from "../lib/starfield/sky";
import { projectToPanorama, starRadiusPx, type Equirect } from "../lib/starfield/panorama";

type PanoManifest = Equirect & {
  location: { lat: number; lng: number };
  pano_id: string;
  date?: string;
  attribution?: string;
};

const argv = process.argv.slice(2);
if (!argv[0]) {
  console.error("usage: emit-pano-stars.ts <pano.json> [--date ISO] [--mag N] [--out FILE]");
  process.exit(2);
}
const flag = (name: string, fallback?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const panoPath = resolve(argv[0]);
const pano: PanoManifest = JSON.parse(readFileSync(panoPath, "utf8"));
// A clear January evening over Toronto: Orion is up, which makes the result
// checkable by eye against any star chart rather than only by assertion.
const date = new Date(flag("date", "2026-01-16T02:30:00Z")!);
const limitingMag = Number(flag("mag", "6.0"));
const outPath = flag("out", join(dirname(panoPath), "stars.json"))!;

const catalog: StarCatalog = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "public", "data", "stars", "catalog.json"), "utf8"),
);

const sky = projectSky(catalog, pano.location.lat, pano.location.lng, date);
const placed = projectToPanorama(sky, pano, { limitingMag, minAltitude: 0 });

const stars = placed.map((s) => {
  const meta = catalog.meta[String(s.index)] ?? {};
  return {
    x: Math.round(s.x * 100) / 100,
    y: Math.round(s.y * 100) / 100,
    r: Math.round(starRadiusPx(s.apparentMag, limitingMag) * 100) / 100,
    mag: Math.round(s.apparentMag * 100) / 100,
    rgb: s.rgb.map((c) => Math.round(c * 1000) / 1000),
    name: meta.n,
    constellation: meta.c,
  };
});
stars.sort((a, b) => b.mag - a.mag); // faintest first, so bright stars draw on top

writeFileSync(outPath, JSON.stringify({
  pano_id: pano.pano_id,
  location: pano.location,
  date: date.toISOString(),
  limitingMag,
  canvas: { width: pano.width, height: pano.height },
  band: {
    topAltDeg: pano.centerAltDeg + pano.vFovDeg / 2,
    bottomAltDeg: pano.centerAltDeg - pano.vFovDeg / 2,
  },
  count: stars.length,
  catalog: catalog.source,
  stars,
}, null, 1));

const named = stars.filter((s) => s.name);
console.log(`${stars.length} stars above the horizon at limiting magnitude ${limitingMag}`);
console.log(`${named.length} of them named; brightest few:`);
for (const s of [...named].sort((a, b) => a.mag - b.mag).slice(0, 6)) {
  const az = (s.x / pano.width) * 360 + pano.leftAzimuthDeg;
  const alt = pano.centerAltDeg + pano.vFovDeg / 2 - (s.y / pano.height) * pano.vFovDeg;
  console.log(`  ${(s.name ?? "").padEnd(12)} mag ${s.mag.toFixed(2).padStart(5)}  `
    + `az ${az.toFixed(1).padStart(6)}  alt ${alt.toFixed(1).padStart(5)}  (${s.constellation ?? "?"})`);
}
console.log(`-> ${outPath}`);
