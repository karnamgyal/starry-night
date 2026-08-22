// Live savings + stars from cell metrics + fixture survey + Duriscoe NELM.
// Mirrors pipeline/50_savings.py; star counts use the same NELM fit as
// viirs_duriscoe/grid_toronto.py `stars_from_nelm`.
//
// When the Street View sample is all shielded but VNL/Duriscoe still show a
// washed sky (Downtown Yonge, Carlton–Yonge, …), we attribute a skyglow-based
// spill share so retrofit savings aren't stuck at $0 for the brightest cells.

import { BORTLE_MAX, BORTLE_MIN, CELL_SIZE_M, RADIANCE_RAMP } from "@/lib/constants";
import type { Fixtures, Savings, Skyglow } from "@/lib/schemas";

/** Sourced constants — same values as pipeline/constants.yaml. */
export const SAVINGS_CONSTANTS = {
  wattsHps: 100,
  hoursPerYear: 4100,
  wasteFraction: 0.3,
  fixturesPerKmRoad: 33,
  roadDensityKmPerKm2: 7.8,
  pricePerKwhCad: 0.13,
  gridGCo2PerKwh: 30,
  costShieldKitCad: 40,
  /** Fallback when NELM is unavailable (Bortle class → stars). */
  starsVisible: {
    1: 5000,
    2: 3500,
    3: 2400,
    4: 1500,
    5: 1200,
    6: 500,
    7: 200,
    8: 80,
    9: 35,
  } as Record<number, number>,
} as const;

const VNL_WARM = RADIANCE_RAMP.find(([v]) => v >= 75)?.[0] ?? 75;

/** Parse Duriscoe `bortle_class` strings like `9` or `6–9` → integer 1..9. */
export function parseBortleClass(raw: string | number | null | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return clampBortle(raw);
  }
  if (typeof raw !== "string") return BORTLE_MAX;
  const nums = [...raw.matchAll(/\d+/g)].map((m) => Number(m[0]));
  if (nums.length === 0) return BORTLE_MAX;
  return clampBortle(Math.max(...nums));
}

function clampBortle(n: number): number {
  return Math.min(BORTLE_MAX, Math.max(BORTLE_MIN, Math.round(n)));
}

/**
 * Rough naked-eye star count from Crumey NELM.
 * Same fit as viirs_duriscoe/grid_toronto.py `stars_from_nelm`.
 */
export function starsFromNelm(nelm: number): number {
  if (!Number.isFinite(nelm)) return 0;
  return Math.max(0, Math.round(35 * 10 ** (0.4 * (nelm - 4))));
}

export function starsForBortle(bortle: number): number {
  return SAVINGS_CONSTANTS.starsVisible[clampBortle(bortle)] ?? 35;
}

/**
 * Share of stock treated as wasting light upward.
 * Unshielded = full waste; partial = half (glare / incomplete cutoff).
 */
export function surveyWasteShare(fixtures: Fixtures): number {
  const n =
    fixtures.n_images ||
    fixtures.counts.shielded + fixtures.counts.partial + fixtures.counts.unshielded;
  if (n <= 0) return 0;
  return (fixtures.counts.unshielded + 0.5 * fixtures.counts.partial) / n;
}

/**
 * When SV samples are all shielded but the cell is still bright, estimate the
 * share of lighting energy that is still spilling (facades, decorative, missed
 * heads). Scales with VNL and Duriscoe ALR — Downtown Yonge / Carlton land
 * around 25–40%.
 */
export function skyglowSpillShare(vnl: number, skyglow: Skyglow | null): number {
  const fromVnl = Math.min(0.4, Math.max(0, (vnl - VNL_WARM) / 250));
  let fromAlr = 0;
  if (skyglow && Number.isFinite(skyglow.alr)) {
    fromAlr = Math.min(0.4, Math.max(0, (skyglow.alr - 5) / 50));
  }
  return Math.max(fromVnl, fromAlr);
}

export type WasteMode = "survey" | "skyglow-spill" | "none";

export function effectiveWasteShare(args: {
  fixtures: Fixtures;
  vnl: number;
  skyglow: Skyglow | null;
}): { share: number; mode: WasteMode } {
  const survey = surveyWasteShare(args.fixtures);
  if (survey > 0) return { share: survey, mode: "survey" };

  const spill = skyglowSpillShare(args.vnl, args.skyglow);
  if (spill >= 0.08) return { share: spill, mode: "skyglow-spill" };

  return { share: 0, mode: "none" };
}

export type StarEstimate = {
  before: number;
  after: number;
  source: string;
};

/** Current + post-mitigation stars from Duriscoe NELM when available. */
export function estimateStars(args: {
  skyglow: Skyglow | null;
  bortle: number;
  wasteShare: number;
  wasteMode: WasteMode;
}): StarEstimate {
  const { skyglow, bortle, wasteShare, wasteMode } = args;

  let before: number;
  let source: string;
  let nelm: number | null = null;

  if (skyglow && Number.isFinite(skyglow.nelm_crumey)) {
    nelm = skyglow.nelm_crumey;
    before = starsFromNelm(nelm);
    source = `Duriscoe NELM ${nelm.toFixed(2)} → star estimate`;
  } else {
    before = starsForBortle(bortle);
    source = `Bortle ${bortle} table (start Duriscoe API for NELM-based stars)`;
  }

  if (wasteShare <= 0 || wasteMode === "none") {
    return { before, after: before, source: `${source} · no mitigation gain modeled` };
  }

  const nelmGain = Math.min(1.5, 0.4 + 1.2 * wasteShare);
  let after: number;
  if (nelm != null) {
    after = starsFromNelm(nelm + nelmGain);
    source =
      wasteMode === "skyglow-spill"
        ? `${source} · +${nelmGain.toFixed(1)} mag if spill cut (survey heads already shielded)`
        : `${source} · +${nelmGain.toFixed(1)} mag if wasteful heads shielded`;
  } else {
    after = starsForBortle(bortle - 2);
    source = `${source} · after ≈ Bortle ${clampBortle(bortle - 2)}`;
  }

  return { before, after: Math.max(after, before), source };
}

/**
 * Compute savings for a zone from waste share, pole count (or road density),
 * and current sky quality / VNL.
 */
export function computeSavings(args: {
  fixtures: Fixtures;
  cellFixtures: number | null | undefined;
  bortle: number;
  vnl: number;
  skyglow?: Skyglow | null;
}): Savings & { starSource: string; wasteShare: number; wasteMode: WasteMode } {
  const c = SAVINGS_CONSTANTS;
  const { fixtures, cellFixtures, bortle, vnl, skyglow = null } = args;

  let fixturesEst: number;
  if (cellFixtures != null && cellFixtures > 0) {
    fixturesEst = cellFixtures;
  } else {
    const cellAreaKm2 = (CELL_SIZE_M / 1000) ** 2;
    const roadKm = c.roadDensityKmPerKm2 * cellAreaKm2;
    fixturesEst = c.fixturesPerKmRoad * roadKm;
  }

  const { share: wasteShare, mode: wasteMode } = effectiveWasteShare({
    fixtures,
    vnl,
    skyglow,
  });

  const unshieldedEst = fixturesEst * wasteShare;
  const wastedKwhYr =
    (unshieldedEst * c.wattsHps * c.hoursPerYear * c.wasteFraction) / 1000;
  const dollarsYr = wastedKwhYr * c.pricePerKwhCad;
  const co2TYr = (wastedKwhYr * c.gridGCo2PerKwh) / 1e6;
  const retrofitCost = unshieldedEst * c.costShieldKitCad;
  const paybackYears =
    dollarsYr > 0 ? Math.round((retrofitCost / dollarsYr) * 10) / 10 : null;

  const stars = estimateStars({ skyglow, bortle, wasteShare, wasteMode });

  return {
    fixtures_est: Math.round(fixturesEst * 10) / 10,
    unshielded_est: Math.round(unshieldedEst * 10) / 10,
    wasted_kwh_yr: Math.round(wastedKwhYr),
    dollars_yr: Math.round(dollarsYr),
    co2_t_yr: Math.round(co2TYr * 100) / 100,
    retrofit_cost: Math.round(retrofitCost),
    payback_years: paybackYears,
    stars_before: stars.before,
    stars_after: stars.after,
    starSource: stars.source,
    wasteShare,
    wasteMode,
  };
}
