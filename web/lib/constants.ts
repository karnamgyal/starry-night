// Single source of truth for every number, color, and id the site uses.
// Components and schemas import from here — no literals anywhere else (SPEC §5).

// ── Years (SPEC §7, 20_trend.py) ────────────────────────────────────────────
export const OBSERVED_YEAR_START = 2012;
export const OBSERVED_YEAR_END = 2024;
export const PROJECTED_YEAR_START = 2025;
export const PROJECTED_YEAR_END = 2030;

export const OBSERVED_YEARS = range(OBSERVED_YEAR_START, OBSERVED_YEAR_END);
export const PROJECTED_YEARS = range(PROJECTED_YEAR_START, PROJECTED_YEAR_END);
export const ALL_YEARS = [...OBSERVED_YEARS, ...PROJECTED_YEARS];

// ── Data-domain bounds (SPEC §7) ────────────────────────────────────────────
export const TIER_MIN = 1; // 1 = worst
export const TIER_MAX = 5;
export const BORTLE_MIN = 1;
export const BORTLE_MAX = 9;
export const TOP_ZONE_COUNT = 10;

// ── Fixture classes (SPEC §7, 40_classify.py) ───────────────────────────────
export const FIXTURE_LABELS = ["shielded", "partial", "unshielded"] as const;
export type FixtureLabel = (typeof FIXTURE_LABELS)[number];

// ── Data paths (SPEC §4, web/public/data/) ──────────────────────────────────
export const DATA_ROOT = "/data";
export const CITIES_PATH = `${DATA_ROOT}/cities.json`;
export const cityCellsPath = (cityId: string) =>
  `${DATA_ROOT}/${cityId}/cells.geojson`;
export const cityTopPath = (cityId: string) => `${DATA_ROOT}/${cityId}/top.json`;
export const zoneDir = (cityId: string, zoneId: string) =>
  `${DATA_ROOT}/${cityId}/zones/${zoneId}`;

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
