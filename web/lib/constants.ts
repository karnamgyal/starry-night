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
export const cityCoveragePath = (cityId: string) =>
  `${DATA_ROOT}/${cityId}/coverage.geojson`;
export const cityStreetlightsPath = (cityId: string) =>
  `${DATA_ROOT}/${cityId}/streetlights.geojson`;
export const zoneDir = (cityId: string, zoneId: string) =>
  `${DATA_ROOT}/${cityId}/zones/${zoneId}`;

// ── Demo defaults ───────────────────────────────────────────────────────────
export const DEFAULT_CITY_ID = "toronto";
// The worldwide coarse grid lives alongside the city folders (SPEC §4).
export const GLOBAL_ID = "global";
// Rank-1 cell whose folder is fully populated. Not special-cased anywhere:
// every top-10 zone gets the same treatment (SPEC §5 rule 2).
export const DEMO_ZONE_ID = "toronto-15123"; // Downtown Yonge — has before/after renders
// Demo city geometry — map opens here; pan/zoom clamped to this metro area.
export const DEFAULT_CITY_CENTER: [number, number] = [-79.3832, 43.6532];
export const DEFAULT_CITY_BBOX: [number, number, number, number] = [
  -79.63926, 43.581, -79.11545, 43.85546,
];
/** Pad around city.bbox so the edge cells aren't clipped at min zoom. */
export const CITY_BOUNDS_PADDING_DEG = 0.04;
/** Can't zoom out past metro scale — keeps the globe from showing empty oceans. */
export const CITY_MIN_ZOOM = 9.8;

// ── Visual direction (SPEC §8) ──────────────────────────────────────────────
// Mirrored as CSS variables in app/globals.css — change both together.
// Mirrors the CSS custom properties in app/globals.css. The map and canvas
// layers cannot read CSS variables, so these must be changed together.
export const COLORS = {
  ground: "#ffffff",
  panel: "#ffffff",
  text: "#272b33",
  accent: "#1a74e9", // selected zone outline, slider handle, fixture box — map-facing
} as const;

// Interface chrome only. Kept separate from COLORS above, which the map layers
// read: the map's appearance is a data decision and must not move when the
// surrounding interface is restyled.
export const UI = {
  ground: "#0b0a16",
  surface: "#121225",
  surface2: "#1a1930",
  text: "#ede9f2",
  muted: "#9d98bd",
  cyan: "#28e6d5",
  magenta: "#f52d79",
  orange: "#ff8b63",
  yellow: "#f6d878",
} as const;

// Severity ramp, tier 1 = worst — red→green→blue (team call, supersedes the
// SPEC §8 sodium ramp; red reads instantly as "worst"). This is a DATA
// encoding, not chrome: it is deliberately left outside the interface palette
// so a restyle cannot silently change what the map means.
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
// (median ~44, core peaks ~150–230). High end punched hard so core cells
// read clearly over the night basemap.
export const RADIANCE_RAMP: Array<[number, string]> = [
  [15, "#050814"],
  [30, "#0e1630"],
  [45, "#1e2860"],
  [60, "#4a3d8c"],
  [75, "#ffb000"],
  [100, "#ffe14a"],
  [140, "#fff7a8"],
  [200, "#ffffff"],
];

export const FIXTURE_COLORS: Record<FixtureLabel, string> = {
  shielded: TIER_COLORS[4], // green = good
  partial: TIER_COLORS[3],
  unshielded: TIER_COLORS[1], // red = bad
};

// ── Continuous globe→street camera (one MapLibre map, globe projection) ─────
// The night texture drapes the globe in space and fades into the light
// basemap as the camera descends; global cells hand off to city cells.
// Gamma-lifted copy of the NASA night-lights mercator texture (city glows out
// of the JPEG's dark end, space stays black) — the raw asset reads near-black
// from orbit. Regenerate with the PIL one-liner in the repo README if the base
// texture changes.
export const NIGHT_TEXTURE_PATH = "/textures/earth-night-mercator-bright.jpg";
export const MERCATOR_MAX_LAT = 85.05112878; // image-overlay corner latitude
export const SPACE_ZOOM = 1.4; // starting altitude
export const SPIN_DEG_PER_SEC = 3; // idle auto-rotation in space
export const FLY_TO_CITY_MS = 4500; // cinematic descent
export const NIGHT_FADE_ZOOM: [number, number] = [3, 5.5]; // night → basemap
// Punch the NASA night-lights texture so city glows read from orbit — the
// raw JPEG is calibrated dim, and the light-pollution story starts here.
export const NIGHT_TEXTURE_CONTRAST = 0.15;
export const GLOBAL_CELLS_FADE_ZOOM: [number, number] = [5, 6.5]; // hand-off out
export const CITY_CELLS_FADE_ZOOM: [number, number] = [6.5, 8.5]; // hand-off in
export const GLOBAL_CELL_OPACITY = 0.65;
export const MAX_DEVICE_PIXEL_RATIO = 1.5; // keep recording smooth (SPEC §14)

/** City grid cell size — must match pipeline/constants.yaml `grid.cell_size_m`. */
export const CELL_SIZE_M = 250;
/** Metres per degree of latitude (spherical earth), same as pipeline/common.py. */
export const M_PER_DEG_LAT = 111_320;

// ── Mapbox basemap: 3D night view + 3D buildings ────────────────────────────
// Supersedes the SPEC §5 MapLibre + Carto choice. That pick existed to avoid an
// API key; Mapbox Standard buys real 3D buildings and a physically-lit night
// preset, which is what sells "the same street, fixed" at zone zoom.
//
// TRADE-OFF, stated so nobody rediscovers it in the demo: this breaks the SPEC
// §13 promise that a fresh clone runs with no API keys. The map now needs a
// token; every other part of the site still works from committed static data,
// and the map area explains itself when the token is absent instead of failing
// blank. `pk.*` tokens are public by design — restrict yours by URL on the
// Mapbox token page before committing or deploying one.
export const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "";
export const MAPBOX_STYLE_URL = "mapbox://styles/mapbox/standard";

// Style config applied at construction rather than after style.load, so the
// map never flashes daylight before switching to night.
export const MAPBOX_BASEMAP_CONFIG = {
  // Dusk keeps water blue and land readable; full night crushed both to black.
  // Custom LUT below still grades windows warm and holds a night feel.
  lightPreset: "dusk",
  // A custom colour grade rather than the built-in "monochrome". Monochrome
  // greys out Standard's lit-window textures along with everything else; our
  // LUT lifts land, keeps water blue, and sends bright pixels warm. See
  // lib/nightLut.ts. `theme-data` is filled in at map init (needs a canvas).
  theme: "custom",
  // Standard's own 3D buildings (default windows + landmarks). Custom
  // per-window shader layer was removed in favour of these.
  show3dObjects: true,
  show3dBuildings: true,
  show3dLandmarks: true,
  show3dFacades: true,
  showPointOfInterestLabels: false,
  showTransitLabels: false,
} as const;

// Standard style slot for ground overlays. NOT "bottom": despite the docs
// describing it as "above polygons", Standard's basemap draws over anything in
// that slot — the cell grid renders (queryRenderedFeatures returns it) but is
// invisible. "middle" puts it above roads and below 3D buildings, which is also
// what you want physically: the grid lies on the ground, buildings occlude it.
export const CELL_SLOT = "middle";

// Lights draw ABOVE the buildings rather than with the grid. In "middle" they
// sit under Standard's 3D objects, which occlude the ground almost completely
// downtown — 1,000 lamps rendering and none of them visible. Putting the glow
// on top is also closer to how light behaves: it scatters toward the viewer
// rather than being neatly hidden behind the nearest wall.
export const LIGHTS_SLOT = "top";

// Night sky around the globe (SPEC §8 — it is a night product, and stars are
// literally the subject). Lifted slightly so the horizon / distant land edge
// does not read as a black void.
export const SPACE_FOG = {
  color: "rgb(28, 36, 58)",
  "high-color": "rgb(40, 52, 88)",
  "horizon-blend": 0.12,
  "space-color": "rgb(8, 10, 22)",
  // ZERO on purpose. Mapbox's fog draws its own decorative stars — randomly
  // placed, not a catalog. This project's entire claim is that the sky above a
  // street is the REAL sky, so shipping invented stars alongside catalogued
  // ones would quietly undermine the one thing a judge is most likely to probe.
  // lib/starfield/ supplies every star on screen.
  "star-intensity": 0,
} as const;

// Camera tilt. Flat in space, a hint of depth over the city grid, and a real
// oblique at zone zoom where the buildings actually exist.
export const SPACE_PITCH = 0;
export const CITY_PITCH = 30;
export const ZONE_PITCH = 60;
export const ZONE_BEARING = -18;
export const MAX_PITCH = 80;

// ── City map (SPEC §8 state 2) ──────────────────────────────────────────────
export const CITY_ZOOM = 11;
export const ZONE_ZOOM = 16; // 3D buildings need ~15+ to render
export const MAP_FLY_MS = 1200;
export const CELL_FILL_OPACITY = 0.78;
// The grid is the city-scale story; the lamps are the street-scale one. Held at
// full strength both compete for the same warm end of the palette and the lamps
// never read. So the grid fades back as the camera descends — still legible as
// context, no longer washing the ground it sits on.
export const CELL_FADE_OUT_ZOOM: [number, number] = [13.5, 15.5];
export const CELL_STREET_OPACITY = 0.12;
export const CELL_SELECTED_LINE_WIDTH = 2.5;
export const TOOLTIP_OFFSET_PX = 12; // 12 px spacing grid (SPEC §8)

// ── Real star field (lib/starfield/) ────────────────────────────────────────
// HYG catalog stars at their true alt/az for this location and time, culled by
// the per-cell `nelm_crumey` limiting magnitude the pipeline already computes
// from measured VNL radiance. Nothing here is generated.
export const STAR_CATALOG_PATH = `${DATA_ROOT}/stars/catalog.json`;

// Extinction per airmass, V band, at a good site. Applied per star so low stars
// dim the way they really do — without it the horizon claims thousands of stars.
export const STAR_EXTINCTION_PER_AIRMASS = 0.2;

// Distance the celestial sphere is drawn at, metres. Only has to clear the
// tallest geometry so the depth test occludes stars behind buildings; the
// shader anchors it to the camera each frame, so there is no parallax and the
// exact value is not visible.
export const STAR_RADIUS_M = 12000;

export const STAR_MIN_POINT_PX = 1.1;
export const STAR_MAX_POINT_PX = 5.5;
// Stars fade out below this altitude: extinction is extreme there and the
// horizon geometry is the least trustworthy part of the scene.
export const STAR_HORIZON_FADE_DEG = 6;
export const STAR_TWINKLE_SPEED = 1.7;

// Used until a cell is selected. Toronto-wide naked-eye limit is around 4;
// a real per-cell `nelm_crumey` replaces this the moment a zone is chosen.
export const STAR_DEFAULT_LIMIT_MAG = 4.2;

// Pitch at which the sky becomes worth showing at all.
export const STAR_MIN_PITCH = 35;

// ── Coverage mask ───────────────────────────────────────────────────────────
// Everything outside the analysed grid is dimmed rather than cropped. A hard
// crop would imply the world ends at Steeles Ave; dimming says "we measured
// here, not there", which is the honest claim and keeps the surrounding
// geography legible as context.
export const COVERAGE_MASK_COLOR = "#05070e";
export const COVERAGE_MASK_OPACITY = 0.82;
export const COVERAGE_OUTLINE_COLOR = "#4a5a7a";
export const COVERAGE_OUTLINE_WIDTH = 1.2;
export const COVERAGE_OUTLINE_OPACITY = 0.55;
// Padding around the coverage bbox when clamping the camera, in degrees —
// enough that the edge cells are not jammed against the viewport border.
export const COVERAGE_BOUNDS_PAD_DEG = 0.02;

// ── Street lights (15_streetlights.py) ──────────────────────────────────────
// ~18k OSM lamps drawn as actual light sources. Each lamp's glow is scaled by
// the measured sky brightness of the cell it sits in, so the map shows the
// causal chain directly: these are the fixtures making that cell bright.
//
// Pointless in space and unreadable at city zoom, so they fade in as the camera
// descends past the point where individual streets resolve.
export const LIGHTS_FADE_ZOOM: [number, number] = [11.5, 13.5];

// Warm sodium through to blown-out white as intensity rises. One hue family —
// intensity is brightness here, not colour temperature, and implying otherwise
// would be a claim the data does not support.
// Matched to the warmth and brightness of Standard's lit windows so lamps and
// windows read as the same kind of thing — which they are. A lamp that is much
// dimmer than the windows above it looks like a bug, not like a streetlight.
export const LIGHT_COLOR_RAMP: Array<[number, string]> = [
  [0, "#ff9e21"],
  [0.5, "#ffd071"],
  [1, "#ffffff"],
];

/** Single source for anything that should read as "this is lamp light". */
export const LAMP_GLOW_COLOR = "#ffb347";

// Three stacked circle layers, because a single disc reads as a dot and never
// as a light. Radii are kept tight on purpose: with ~1,000 lamps on screen a
// generous bloom stops being light sources and becomes one undifferentiated
// smear over the whole downtown. Real fixtures give a blown-out core, a tight glow, and a wide
// atmospheric halo — that halo IS the skyglow this project is about, so drawing
// it is not decoration.
//
// Radii are px at the fade-in zoom and at street zoom, before each lamp's
// intensity multiplier is applied.
export const LIGHT_BLOOM_RADIUS: [number, number] = [12, 90];
export const LIGHT_GLOW_RADIUS: [number, number] = [6, 38];
export const LIGHT_CORE_RADIUS: [number, number] = [2.4, 9];

export const LIGHT_BLOOM_BLUR = 1.0;
export const LIGHT_GLOW_BLUR = 0.95;

export const LIGHT_BLOOM_OPACITY = 0.72;
export const LIGHT_GLOW_OPACITY = 1.0;
export const LIGHT_CORE_OPACITY = 1.0;

// Floor so the dimmest lamps still register as lamps rather than vanishing.
// Kept low so low-VNL tiles read clearly dimmer than downtown cores.
export const LIGHT_MIN_SCALE = 0.25;

// ── Streetlight glow circles (uniform bright amber, team-preferred look) ────
// Two stacked circles per lamp — soft amber halo under a warm-white core —
// at full strength regardless of cell VNL: every fixture reads as a light.
// Self-lit (emissive) so the basemap's scene lighting can't dim them.
export const STREETLIGHT_FADE_ZOOM: [number, number] = [12, 13.5];
export const STREETLIGHT_SIZE_ZOOM: [number, number] = [13, 17.5];
export const STREETLIGHT_CORE_RADIUS_PX: [number, number] = [1.5, 5];
export const STREETLIGHT_HALO_RADIUS_PX: [number, number] = [4, 16];
export const STREETLIGHT_CORE_COLOR = "#fff3c4"; // warm white core
export const STREETLIGHT_HALO_COLOR = "#ff9d2e"; // sodium-amber glow
export const STREETLIGHT_CORE_OPACITY = 1;
export const STREETLIGHT_HALO_OPACITY = 0.7;
export const STREETLIGHT_HALO_BLUR = 1; // full soft-edge blur
export const OVERLAY_EMISSIVE_STRENGTH = 1;
// Per-lamp measured intensity `i` scales the glow, floored high so even the
// dimmest fixture reads as clearly lit amber (never the murky gray the old
// 0.25 floor produced).
export const STREETLIGHT_INTENSITY_FLOOR = 0.45;

// ── 3D lamp posts (three.js custom layer, streetlightLayer.ts) ──────────────
// Past this zoom each rendered lamp also gets an instanced 3D model: a pole
// with a glowing head casting a translucent downward light cone. The circle
// glow above stays as the ground light pool; the model adds the fixture
// itself. Head/cone brightness scales with the lamp's measured intensity `i`
// (same value that drives the circle color), floored like LIGHT_MIN_SCALE so
// dim lamps stay visible. Dimensions are metres of a typical cobra-head
// installation.
export const STREETLIGHT_MODEL_MIN_ZOOM = 15.5;

// Zoom band over which the flat halo hands off to the 3D lamp posts.
//
// This is a CORRECTNESS fix, not a taste one. The halo is a `circle` layer in
// the "top" slot, and circle layers are 2D: they never depth-test against 3D
// geometry, so at street zoom every lamp glowed straight through the buildings
// in front of it. The 3D lamp models are a renderingMode:"3d" custom layer and
// occlude properly, so the halo fades out just as they arrive rather than being
// cut at a hard maxzoom, which would pop.
export const STREETLIGHT_HANDOFF_ZOOM: [number, number] = [14.4, 15.5];
export const STREETLIGHT_MODEL_MAX_INSTANCES = 4000; // per-viewport cap
export const LAMP_HEIGHT_M = 8;
export const LAMP_POLE_RADIUS_M = 0.14;
export const LAMP_HEAD_RADIUS_M = 0.45;
export const LAMP_CONE_RADIUS_M = 7; // light-pool radius on the ground
export const LAMP_POLE_COLOR = "#3a3f45";
export const LAMP_HEAD_COLOR = "#fff3c4"; // warm white, same family as LAMP_GLOW_COLOR
// Measured intensity scales head + particle brightness, floored like the
// circle glow so dim lamps stay visibly lit.
export const LAMP_MODEL_INTENSITY_FLOOR = 0.45;

// ── Lamp light particles (GPU points falling through the beam volume) ───────
// Instead of a solid cone, each lamp emits drifting light motes that spawn at
// the head and fall to the ground, spreading to LAMP_CONE_RADIUS_M — the
// beam's shape drawn as light itself. Seeded deterministically per particle
// (visual only, never data). Brightness follows the lamp's measured `i`.
export const LAMP_PARTICLES_PER_LAMP = 48;
export const LAMP_PARTICLE_SIZE_PX = 5;
export const LAMP_PARTICLE_COLOR = LAMP_GLOW_COLOR; // amber by the ground
export const LAMP_PARTICLE_HOT_COLOR = "#fff6d8"; // near-white at the head
export const LAMP_PARTICLE_OPACITY = 1;
export const LAMP_PARTICLE_FALL_SPEED = 0.35; // full head→ground cycles per second
export const LAMP_PARTICLE_TWINKLE = 0.25; // 0 = steady, 1 = full on/off flicker
// Bias particles toward the cone's lateral surface (1 = rim only, 0 = fill
// the volume). High values make the falling motes trace the beam's shape so
// the cone silhouette reads instead of a loose swarm.
export const LAMP_PARTICLE_EDGE_MIN = 0.6;

// ── Time-lapse playback (SPEC §10.3) ────────────────────────────────────────
export const YEAR_FRAME_MS = 300;

// Duriscoe skyglow API (EOG VNL → Duriscoe, default 3 km).
export const SKYGLOW_URL =
  process.env.NEXT_PUBLIC_SKYGLOW_URL ?? "http://localhost:8000";

/**
 * Whether to call the Duriscoe API at all.
 *
 * Same rule as STARRY_SERVICE_ENABLED: the fallback points at localhost, which
 * on a visitor's machine is THEIR computer, and an https page cannot make a
 * plain-http request anyway. If the deploy forgets the variable the panel
 * should say the metrics are unavailable, not spend every cell click on a
 * request the browser blocks before it leaves.
 */
export const SKYGLOW_ENABLED =
  Boolean(process.env.NEXT_PUBLIC_SKYGLOW_URL) ||
  process.env.NODE_ENV === "development";
export const SKYGLOW_RADIUS_KM = 3;

// ── Fixture box overlay (45_detect.py boxes on Street View thumbs) ──────────
export const SV_IMG_SIZE_PX = 640; // Street View Static request size (square)
export const BOX_STROKE_UNSHIELDED = COLORS.accent; // flagged fixture
export const BOX_STROKE_SHIELDED = "#9ca3af"; // neutral: nothing to fix

// ── Zone panel (SPEC §8 state 3) ────────────────────────────────────────────
export const PANEL_WIDTH_PX = 460;
export const STARS_COUNTER_MS = 1800;
export const STARS_EASE_EXPONENT = 3; // ease-out cubic

// ── Formatting ──────────────────────────────────────────────────────────────
export const NUMBER_LOCALE = "en-CA";
export const NUMBER_MAX_DECIMALS = 1;

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

// Where pipeline/serve_starry.py listens. It is a LOCAL, OPTIONAL companion to
// the static site: next.config.ts sets `output: "export"`, so the app itself
// has no server side, and the street-sky feature hides itself when this is not
// running rather than breaking the map.
export const STARRY_SERVICE_URL =
  process.env.NEXT_PUBLIC_STARRY_SERVICE_URL ?? "http://127.0.0.1:8787";

/**
 * Whether to try the local generator at all.
 *
 * A deployed build must not: the default points at 127.0.0.1, which on a
 * visitor's machine is THEIR computer, and over HTTPS the browser blocks the
 * plain-http request as mixed content before it is even attempted. Either way
 * it can only fail, so the attempt is skipped unless a service URL was
 * configured explicitly or we are running in development.
 */
export const STARRY_SERVICE_ENABLED =
  Boolean(process.env.NEXT_PUBLIC_STARRY_SERVICE_URL) ||
  process.env.NODE_ENV === "development";
