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

// ── Demo defaults ───────────────────────────────────────────────────────────
export const DEFAULT_CITY_ID = "toronto";
// The worldwide coarse grid lives alongside the city folders (SPEC §4).
export const GLOBAL_ID = "global";
// Rank-1 cell whose folder is fully populated. Not special-cased anywhere:
// every top-10 zone gets the same treatment (SPEC §5 rule 2).
export const DEMO_ZONE_ID = "toronto-3736"; // Bay Street Corridor

// ── Visual direction (SPEC §8) ──────────────────────────────────────────────
// Mirrored as CSS variables in app/globals.css — change both together.
export const COLORS = {
  ground: "#0F1020",
  panel: "#171934",
  text: "#ECEAF6",
  accent: "#E8A33D", // sodium-vapor amber: selected zone, primary button, hot end of ramp
} as const;

// Severity ramp, tier 1 = worst (SPEC §8 lists it tier 5 → 1).
export const TIER_COLORS: Record<number, string> = {
  1: "#E2715C",
  2: "#E8A33D",
  3: "#C7A24A",
  4: "#4C6FC2",
  5: "#2F3F8F",
};

// Growth layer: single-hue teal ramp so it can never be confused with the
// severity ramp. Stops are [growth %/yr, color].
export const GROWTH_RAMP: Array<[number, string]> = [
  [0, "#122A33"],
  [3, "#1E6E7A"],
  [8, "#43D0DE"],
];

// Radiance ramp for the year time-lapse: same hues as the severity ramp,
// applied to per-year values (VIIRS nW/cm²/sr; downtown Toronto peaks ~135).
// Stops are [radiance value, color].
export const RADIANCE_RAMP: Array<[number, string]> = [
  [0, "#171934"],
  [10, "#2F3F8F"],
  [30, "#4C6FC2"],
  [60, "#C7A24A"],
  [95, "#E8A33D"],
  [135, "#E2715C"],
];

export const FIXTURE_COLORS: Record<FixtureLabel, string> = {
  shielded: TIER_COLORS[5],
  partial: TIER_COLORS[3],
  unshielded: TIER_COLORS[1],
};

// ── Globe (SPEC §8 state 1) ─────────────────────────────────────────────────
export const GLOBE_TEXTURE_PATH = "/textures/earth-night.jpg";
export const GLOBE_AUTO_ROTATE_SPEED = 0.35;
export const GLOBE_INITIAL_ALTITUDE = 2.2;
export const GLOBE_CITY_ALTITUDE = 0.25; // where the fly-to ends before crossfade
export const GLOBE_FLY_MS = 1500;
export const GLOBE_ATMOSPHERE_ALTITUDE = 0.12;
export const GLOBE_BACKGROUND = "rgba(0,0,0,0)"; // transparent, page ground shows
export const MAX_DEVICE_PIXEL_RATIO = 1.5; // keep recording smooth (SPEC §14)
// Global hotspot cells drawn on the globe, colored by tier.
export const GLOBE_CELL_OPACITY = 0.6;
export const GLOBE_CELL_ALTITUDE = 0.006; // just above the texture
export const GLOBE_MAX_CELLS = 5000; // display cap by rank; real global file is large

// ── City map (SPEC §8 state 2) ──────────────────────────────────────────────
export const BASEMAP_STYLE_URL =
  "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
export const CITY_ZOOM = 11;
export const ZONE_ZOOM = 15;
export const MAP_FLY_MS = 1200;
export const CELL_FILL_OPACITY = 0.55;
export const CELL_SELECTED_LINE_WIDTH = 2.5;
export const TOOLTIP_OFFSET_PX = 12; // 12 px spacing grid (SPEC §8)

// ── Time-lapse playback (SPEC §10.3) ────────────────────────────────────────
export const YEAR_FRAME_MS = 300;

// ── Zone panel (SPEC §8 state 3) ────────────────────────────────────────────
export const PANEL_WIDTH_PX = 420;
export const STARS_COUNTER_MS = 1800;
export const STARS_EASE_EXPONENT = 3; // ease-out cubic

// ── Formatting ──────────────────────────────────────────────────────────────
export const NUMBER_LOCALE = "en-CA";
export const NUMBER_MAX_DECIMALS = 1;

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
