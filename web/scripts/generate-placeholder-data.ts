// Generate PLACEHOLDER data so the site runs with no API keys and no rasters.
// Deterministic (seeded PRNG): re-running produces identical files.
// The real pipeline/ output replaces all of this file-for-file.
// Run with: npx tsx scripts/generate-placeholder-data.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  OBSERVED_YEARS,
  PROJECTED_YEARS,
  TOP_ZONE_COUNT,
} from "../lib/constants";
import {
  CellsGeoJSONSchema,
  CitiesSchema,
  DiagnosisSchema,
  FixturesSchema,
  SavingsSchema,
  TopZonesSchema,
  type Cell,
  type ZoneSummary,
} from "../lib/schemas";

const DATA_DIR = join(import.meta.dirname, "..", "public", "data");

// Toronto bbox [west, south, east, north] and downtown hotspot center.
const TORONTO_BBOX = [-79.6393, 43.581, -79.1156, 43.8555] as const;
const DOWNTOWN = [-79.3832, 43.6532] as const;
const GRID_COLS = 20;
const GRID_ROWS = 10; // 20 x 10 = 200 cells

// Placeholder names for the top-10 list (downtown-ish areas; fake data).
const ZONE_NAMES = [
  "Entertainment District",
  "Financial District",
  "Yonge–Dundas",
  "Bay Street Corridor",
  "Fashion District",
  "Harbourfront",
  "Church–Wellesley",
  "Kensington–Chinatown",
  "St. Lawrence",
  "Liberty Village",
];

// Savings constants mirror pipeline/constants.yaml (placeholder math only —
// the real numbers come from 50_savings.py reading the YAML).
const SAVINGS_CONSTS = {
  fixturesPerKmRoad: 33,
  roadKmInCell: 6,
  watts: 100,
  hoursPerYear: 4100,
  wasteFraction: 0.3,
  pricePerKwh: 0.13,
  gridGPerKwh: 30,
  costPerFixture: 350,
};

// mulberry32 — tiny seeded PRNG so output is deterministic.
function prng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = prng(20260821);

const round = (x: number, dp: number) => Number(x.toFixed(dp));

// Severity peaks downtown and decays outward, with noise.
function severityAt(lng: number, lat: number): number {
  const d = Math.hypot((lng - DOWNTOWN[0]) * 0.72, lat - DOWNTOWN[1]); // ~km-ish scaling
  const peak = 55;
  return Math.max(1.2, peak * Math.exp(-d * 14) + rand() * 6);
}

function bortleFor(severity: number): number {
  if (severity > 30) return 9;
  if (severity > 15) return 8;
  if (severity > 6) return 7;
  if (severity > 2.5) return 6;
  return 5;
}

function starsFor(bortle: number): number {
  // Rough visible-star counts per Bortle class (placeholder lookup).
  const table: Record<number, number> = { 5: 1200, 6: 500, 7: 200, 8: 80, 9: 35 };
  return table[bortle] ?? 2400;
}

// ── Build 200 cells ─────────────────────────────────────────────────────────
const [west, south, east, north] = TORONTO_BBOX;
const dLng = (east - west) / GRID_COLS;
const dLat = (north - south) / GRID_ROWS;

type CellDraft = Cell & { properties: Cell["properties"] };
const cells: CellDraft[] = [];

for (let row = 0; row < GRID_ROWS; row++) {
  for (let col = 0; col < GRID_COLS; col++) {
    const w = west + col * dLng;
    const s = south + row * dLat;
    const cLng = w + dLng / 2;
    const cLat = s + dLat / 2;
    const severity = severityAt(cLng, cLat);
    const bortle = bortleFor(severity);

    // Observed years: grow toward the 2024 value; hotter cells grew faster.
    const growthPctYr = round(1 + (severity / 55) * 6 + (rand() - 0.5) * 2, 2);
    const g = 1 + growthPctYr / 100;
    const years: Record<string, number> = {};
    const lastObserved = OBSERVED_YEARS[OBSERVED_YEARS.length - 1];
    for (const y of OBSERVED_YEARS) {
      const base = severity / g ** (lastObserved - y);
      years[String(y)] = round(base * (1 + (rand() - 0.5) * 0.08), 3);
    }
    const proj: Record<string, number> = {};
    for (const y of PROJECTED_YEARS) {
      proj[String(y)] = round(severity * g ** (y - lastObserved), 3);
    }

    cells.push({
      type: "Feature",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [round(w, 5), round(s, 5)],
            [round(w + dLng, 5), round(s, 5)],
            [round(w + dLng, 5), round(s + dLat, 5)],
            [round(w, 5), round(s + dLat, 5)],
            [round(w, 5), round(s, 5)],
          ],
        ],
      },
      properties: {
        id: `toronto-${String(row * GRID_COLS + col).padStart(3, "0")}`,
        severity: round(severity, 3),
        tier: 5, // filled below from quantiles
        rank: 0, // filled below
        bortle,
        stars_visible: starsFor(bortle),
        center: [round(cLng, 5), round(cLat, 5)],
        growth_pct_yr: growthPctYr,
        years,
        proj,
      },
    });
  }
}

// Rank by severity (1 = worst) and assign tiers by quantile.
const bySeverity = [...cells].sort(
  (a, b) => b.properties.severity - a.properties.severity,
);
bySeverity.forEach((cell, i) => {
  cell.properties.rank = i + 1;
  cell.properties.tier = Math.min(5, Math.floor((i / cells.length) * 5) + 1);
});

// ── Top 10 zones ────────────────────────────────────────────────────────────
const top: ZoneSummary[] = bySeverity.slice(0, TOP_ZONE_COUNT).map((cell, i) => ({
  id: cell.properties.id,
  name: ZONE_NAMES[i],
  rank: cell.properties.rank,
  tier: cell.properties.tier,
  severity: cell.properties.severity,
  bortle: cell.properties.bortle,
  stars_visible: cell.properties.stars_visible,
  center: cell.properties.center,
  growth_pct_yr: cell.properties.growth_pct_yr,
}));

// ── One fully populated zone folder (the rank-1 cell) ───────────────────────
const demo = top[0];
const c = SAVINGS_CONSTS;
const labels = ["unshielded", "unshielded", "partial", "unshielded", "shielded"] as const;
const fixtures = {
  n_images: labels.length,
  counts: {
    shielded: labels.filter((l) => l === "shielded").length,
    partial: labels.filter((l) => l === "partial").length,
    unshielded: labels.filter((l) => l === "unshielded").length,
  },
  pct_unshielded: labels.filter((l) => l === "unshielded").length / labels.length,
  per_image: labels.map((label, i) => ({
    file: `sv_${i + 1}.jpg`,
    label,
    confidence: round(0.55 + rand() * 0.4, 2),
  })),
};

// SPEC §9 arithmetic, from the placeholder constants above.
const fixturesEst = c.fixturesPerKmRoad * c.roadKmInCell;
const unshieldedEst = fixturesEst * fixtures.pct_unshielded;
const wastedKwhYr = (unshieldedEst * c.watts * c.hoursPerYear * c.wasteFraction) / 1000;
const dollarsYr = wastedKwhYr * c.pricePerKwh;
const savings = {
  fixtures_est: round(fixturesEst, 1),
  unshielded_est: round(unshieldedEst, 1),
  wasted_kwh_yr: round(wastedKwhYr, 0),
  dollars_yr: round(dollarsYr, 0),
  co2_t_yr: round((wastedKwhYr * c.gridGPerKwh) / 1e6, 2),
  retrofit_cost: round(unshieldedEst * c.costPerFixture, 0),
  payback_years: round((unshieldedEst * c.costPerFixture) / dollarsYr, 1),
  stars_before: starsFor(demo.bortle),
  stars_after: starsFor(demo.bortle - 2),
};

const diagnosis = {
  headline: "Placeholder: three in five fixtures here spill light upward.",
  cause:
    "Placeholder text. Unshielded cobra-head streetlights and floodlights dominate this block, sending roughly a third of their light into the sky.",
  fix: "Placeholder text. Retrofit shields or full-cutoff LED heads on the unshielded fixtures; pools of light stay on the pavement.",
  caveat:
    "Placeholder text. Estimates from five Street View samples; fixture counts are scaled from road length, not a full inventory.",
};

const cities = [
  {
    id: "toronto",
    name: "Toronto",
    center: [DOWNTOWN[0], DOWNTOWN[1]],
    bbox: [...TORONTO_BBOX],
  },
];

// ── Validate through the shared schemas, then write ─────────────────────────
const files: Array<[string, unknown, { parse(v: unknown): unknown }]> = [
  ["cities.json", cities, CitiesSchema],
  ["toronto/cells.geojson", { type: "FeatureCollection", features: cells }, CellsGeoJSONSchema],
  ["toronto/top.json", top, TopZonesSchema],
  [`toronto/zones/${demo.id}/fixtures.json`, fixtures, FixturesSchema],
  [`toronto/zones/${demo.id}/savings.json`, savings, SavingsSchema],
  [`toronto/zones/${demo.id}/diagnosis.json`, diagnosis, DiagnosisSchema],
];

for (const [rel, value, schema] of files) {
  schema.parse(value);
  const path = join(DATA_DIR, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
  console.log(`wrote ${rel}`);
}
console.log(`demo zone: ${demo.id} (${demo.name})`);
