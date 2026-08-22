// Live savings from fixture survey + VNL/Duriscoe when samples are all shielded.
// Mirrors pipeline/50_savings.py energy maths; spill fallback keeps bright
// downtown cells (Downtown Yonge, Carlton–Yonge, …) from showing $0.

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
} as const;

const VNL_WARM = RADIANCE_RAMP.find(([v]) => v >= 75)?.[0] ?? 75;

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

export function starsFromNelm(nelm: number): number {
  if (!Number.isFinite(nelm)) return 0;
  return Math.max(0, Math.round(35 * 10 ** (0.4 * (nelm - 4))));
}

/** Share of stock treated as wasting light upward from the Street View sample. */
export function surveyWasteShare(fixtures: Fixtures): number {
  const n =
    fixtures.n_images ||
    fixtures.counts.shielded + fixtures.counts.partial + fixtures.counts.unshielded;
  if (n <= 0) return 0;
  return (fixtures.counts.unshielded + 0.5 * fixtures.counts.partial) / n;
}

/**
 * When SV samples are all shielded but the cell is still bright, estimate the
 * share of lighting energy still spilling (facades, decorative, missed heads).
 * Scales with VNL and Duriscoe ALR — Downtown Yonge / Carlton land ~25–40%.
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

export function computeSavings(args: {
  fixtures: Fixtures;
  cellFixtures: number | null | undefined;
  vnl: number;
  skyglow?: Skyglow | null;
}): Savings & { wasteShare: number; wasteMode: WasteMode } {
  const c = SAVINGS_CONSTANTS;
  const { fixtures, cellFixtures, vnl, skyglow = null } = args;

  let fixturesEst: number;
  if (cellFixtures != null && cellFixtures > 0) {
    fixturesEst = cellFixtures;
  } else {
    const cellAreaKm2 = (CELL_SIZE_M / 1000) ** 2;
    fixturesEst = c.fixturesPerKmRoad * c.roadDensityKmPerKm2 * cellAreaKm2;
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
  // Shield-kit cost only for survey waste; spill uses the same unit cost as a
  // stand-in for dimming / cutoff / facade work so payback stays comparable.
  const retrofitCost = unshieldedEst * c.costShieldKitCad;
  const paybackYears =
    dollarsYr > 0 ? Math.round((retrofitCost / dollarsYr) * 10) / 10 : null;

  return {
    fixtures_est: Math.round(fixturesEst * 10) / 10,
    unshielded_est: Math.round(unshieldedEst * 10) / 10,
    wasted_kwh_yr: Math.round(wastedKwhYr),
    dollars_yr: Math.round(dollarsYr),
    co2_t_yr: Math.round(co2TYr * 100) / 100,
    retrofit_cost: Math.round(retrofitCost),
    payback_years: paybackYears,
    stars_before: 0,
    stars_after: 0,
    wasteShare,
    wasteMode,
  };
}

export type { Skyglow };
