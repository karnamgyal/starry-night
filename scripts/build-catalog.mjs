// build-catalog.mjs — HYG database -> the trimmed catalog the app ships.
//
// Raw HYG v4.1 is ~34 MB and 119k rows, almost all of it far below anything a
// human eye or a phone screen can resolve. We cut to mag <= 7.0 (a touch past
// the best possible naked-eye limit under perfect skies) and emit a columnar
// JSON that parses fast on a phone.
//
//   node scripts/build-catalog.mjs
//
// Deliberately a BUILD step, not a runtime fetch: the app must work on a rooftop
// with no signal, and a demo that depends on a network call is a demo that fails
// in front of judges.

import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_URL =
  'https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv';
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'hygdata_v41.csv');
const OUT = path.join(ROOT, 'assets', 'data', 'catalog.json');

/** Past this, stars are invisible to the naked eye under any sky. */
const MAG_LIMIT = 7.0;

async function fetchCatalog() {
  try {
    const s = await stat(CACHE);
    if (s.size > 1_000_000) {
      console.log(`Using cached HYG (${(s.size / 1e6).toFixed(1)} MB)`);
      return;
    }
  } catch {
    /* not cached yet */
  }
  console.log('Downloading HYG v4.1 (~34 MB)...');
  await mkdir(path.dirname(CACHE), { recursive: true });
  const res = await fetch(SRC_URL);
  if (!res.ok) throw new Error(`HYG download failed: ${res.status} ${res.statusText}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(CACHE));
  const s = await stat(CACHE);
  if (s.size < 1_000_000) {
    await unlink(CACHE);
    throw new Error('HYG download truncated');
  }
  console.log(`Downloaded ${(s.size / 1e6).toFixed(1)} MB`);
}

/** Minimal CSV splitter that respects double-quoted fields (HYG names contain commas). */
function splitCsv(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const PARSECS_TO_LY = 3.261563777;

function build(csv) {
  const lines = csv.split('\n');
  const header = splitCsv(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (name) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`HYG column "${name}" not found. Header: ${header.join(',')}`);
    return i;
  };
  // Look columns up by name -- HYG has reordered them between releases.
  const C = {
    ra: col('ra'), dec: col('dec'), mag: col('mag'), ci: col('ci'),
    proper: col('proper'), con: col('con'), dist: col('dist'),
    bayer: col('bayer'), flam: col('flam'), spect: col('spect'), hip: col('hip'),
  };

  const stars = [];
  const meta = {};
  let skippedSun = 0;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = splitCsv(line);
    if (f.length < header.length) continue;

    const mag = parseFloat(f[C.mag]);
    if (!Number.isFinite(mag) || mag > MAG_LIMIT) continue;

    const ra = parseFloat(f[C.ra]);
    const dec = parseFloat(f[C.dec]);
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) continue;

    // HYG row 0 is the Sun, at distance 0. It is not part of the night sky.
    if (ra === 0 && dec === 0 && mag < -20) { skippedSun++; continue; }

    // B-V colour index. Missing for a minority; 0.65 (roughly solar) is a
    // neutral stand-in that renders as near-white rather than a wrong colour.
    const ciRaw = parseFloat(f[C.ci]);
    const ci = Number.isFinite(ciRaw) ? ciRaw : 0.65;

    const index = stars.length;
    stars.push([
      Math.round(ra * 1e5) / 1e5,
      Math.round(dec * 1e5) / 1e5,
      Math.round(mag * 100) / 100,
      Math.round(ci * 100) / 100,
    ]);

    // Rich per-star facts only for stars the agent might actually name. Carrying
    // them for all 15k would triple the bundle to describe stars nobody can see.
    const proper = f[C.proper]?.trim();
    const bayer = f[C.bayer]?.trim();
    const con = f[C.con]?.trim();
    if (proper || (mag <= 4.0 && (bayer || con))) {
      const distPc = parseFloat(f[C.dist]);
      // HYG encodes "unknown parallax" as 100000 pc. Treat it as unknown rather
      // than telling the user a star is 326,000 light-years away.
      const ly =
        Number.isFinite(distPc) && distPc > 0 && distPc < 100000
          ? Math.round(distPc * PARSECS_TO_LY * 10) / 10
          : null;
      const entry = {};
      if (proper) entry.n = proper;
      if (bayer) entry.b = bayer;
      if (con) entry.c = con;
      if (ly !== null) entry.ly = ly;
      const spect = f[C.spect]?.trim();
      if (spect) entry.sp = spect;
      const flam = f[C.flam]?.trim();
      if (flam) entry.f = flam;
      meta[index] = entry;
    }
  }

  return { stars, meta, skippedSun };
}

const t0 = Date.now();
await fetchCatalog();
console.log('Parsing...');
const csv = await readFile(CACHE, 'utf8');
const { stars, meta, skippedSun } = build(csv);

const payload = {
  source: 'HYG Database v4.1 (astronexus) — Hipparcos + Yale BSC + Gliese',
  license: 'CC BY-SA 4.0',
  magLimit: MAG_LIMIT,
  fields: ['ra_hours', 'dec_deg', 'mag', 'ci_bv'],
  count: stars.length,
  stars,
  meta,
};

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(payload));
const size = (await stat(OUT)).size;

const named = Object.values(meta).filter((m) => m.n).length;
console.log(
  `\nWrote ${OUT}\n` +
    `  ${stars.length.toLocaleString()} stars to mag ${MAG_LIMIT}` +
    (skippedSun ? ` (skipped the Sun)` : '') + `\n` +
    `  ${Object.keys(meta).length.toLocaleString()} with facts, ${named} with proper names\n` +
    `  ${(size / 1e6).toFixed(2)} MB in ${((Date.now() - t0) / 1000).toFixed(1)}s`
);
