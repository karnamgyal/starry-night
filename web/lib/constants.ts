// Single source of truth for every number, color, and id the site uses.
// Components and schemas import from here — no literals anywhere else (SPEC §5).

// ── Years (SPEC §7, 20_trend.py) ────────────────────────────────────────────
export const OBSERVED_YEAR_START = 2013; // drop partial EOG 2012 (Apr–Dec)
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
export const DEMO_ZONE_ID = "toronto-11007"; // Weston (rank 1 after VIIRS recolor)

// ── Visual direction (SPEC §8) ──────────────────────────────────────────────
// Mirrored as CSS variables in app/globals.css — change both together.
export const COLORS = {
  ground: "#ffffff",
  panel: "#ffffff",
  text: "#272b33",
  accent: "#1a74e9", // Eco-Pulse blue: selected zone, primary actions, slider handle
} as const;

// Severity ramp, tier 1 = worst — Eco-Pulse red→green→blue (team call,
// supersedes the SPEC §8 sodium ramp; red reads instantly as "worst").
export const TIER_COLORS: Record<number, string> = {
  1: "#ef4444",
  2: "#f97316",
  3: "#eab308",
  4: "#22c55e",
  5: "#3b82f6",
};

// Growth layer: single-hue violet ramp so it can never be confused with the
// severity ramp. Stops are [growth %/yr, color].
export const GROWTH_RAMP: Array<[number, string]> = [
  [0, "#ede9fe"],
  [3, "#a78bfa"],
  [8, "#6d28d9"],
];

// Bortle from Duriscoe ALR: dark = easier stars (low class), light = washed
// sky (high class). Used for the default city fill.
export const BORTLE_COLORS: Record<number, string> = {
  1: "#050814",
  2: "#0b1229",
  3: "#121a3a",
  4: "#1a2744",
  5: "#2a3366",
  6: "#3b2f8c",
  7: "#6b4ea8",
  8: "#e4c35a",
  9: "#fff6d8",
};

// EOG VNL annual radiance (nW cm^-2 sr^-1) for the static map.
// Dark = less upward light, light = more. Stops fit Toronto VNL 2024
// (median ~44, core peaks ~150–230).
export const RADIANCE_RAMP: Array<[number, string]> = [
  [15, "#050814"],
  [30, "#121a3a"],
  [45, "#2a3366"],
  [65, "#5c4d9a"],
  [90, "#e8c547"],
  [140, "#f5e6a8"],
  [220, "#fffdf5"],
];

export const FIXTURE_COLORS: Record<FixtureLabel, string> = {
  shielded: TIER_COLORS[4], // green = good
  partial: TIER_COLORS[3],
  unshielded: TIER_COLORS[1], // red = bad
};

// ── Continuous globe→street camera (one MapLibre map, globe projection) ─────
// The night texture drapes the globe in space and fades into the light
// basemap as the camera descends; global cells hand off to city cells.
export const NIGHT_TEXTURE_PATH = "/textures/earth-night-mercator.jpg";
export const MERCATOR_MAX_LAT = 85.05112878; // image-overlay corner latitude
export const SPACE_ZOOM = 1.4; // starting altitude
export const SPIN_DEG_PER_SEC = 3; // idle auto-rotation in space
export const FLY_TO_CITY_MS = 4500; // cinematic descent
export const NIGHT_FADE_ZOOM: [number, number] = [3, 5.5]; // night → basemap
export const GLOBAL_CELLS_FADE_ZOOM: [number, number] = [5, 6.5]; // hand-off out
export const CITY_CELLS_FADE_ZOOM: [number, number] = [6.5, 8.5]; // hand-off in
export const GLOBAL_CELL_OPACITY = 0.65;
export const MAX_DEVICE_PIXEL_RATIO = 1.5; // keep recording smooth (SPEC §14)

// ── City map (SPEC §8 state 2) ──────────────────────────────────────────────
export const BASEMAP_STYLE_URL =
  "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";
export const CITY_ZOOM = 11;
export const ZONE_ZOOM = 15;
export const MAP_FLY_MS = 1200;
export const CELL_FILL_OPACITY = 0.55;
export const CELL_SELECTED_LINE_WIDTH = 2.5;
export const TOOLTIP_OFFSET_PX = 12; // 12 px spacing grid (SPEC §8)

// ── Time-lapse playback (SPEC §10.3) ────────────────────────────────────────
export const YEAR_FRAME_MS = 300;

// Duriscoe skyglow API (EOG VNL → Duriscoe, default 3 km).
export const SKYGLOW_URL =
  process.env.NEXT_PUBLIC_SKYGLOW_URL ?? "http://localhost:8000";
export const SKYGLOW_RADIUS_KM = 3;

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
