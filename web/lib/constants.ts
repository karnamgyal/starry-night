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
  lightPreset: "night",
  // A custom colour grade rather than the built-in "monochrome". Monochrome
  // greys out Standard's lit-window textures along with everything else; our
  // LUT keeps the city dark and neutral but sends the BRIGHT pixels — which are
  // exactly the lit windows — to amber. See lib/nightLut.ts. `theme-data` is
  // filled in at map init because building the LUT needs a canvas.
  theme: "custom",
  // Standard's own 3D objects, deliberately. A hand-rolled fill-extrusion layer
  // was tried and was worse in four specific ways: lower-quality geometry, no
  // landmark models (the CN Tower and Scotiabank Arena became generic boxes),
  // fill-extrusion-pattern tiles onto ROOFS as well as walls, and emissive
  // strength lifts the whole facade rather than only the windows. Standard's
  // night preset already lights windows correctly and keeps landmarks intact.
  show3dObjects: true,
  // Standard only textures its FACADE models — generic buildings render as
  // flat unlit boxes with no windows at all. So we switch off its generic
  // buildings and draw those ourselves with a window pattern, while keeping
  // its landmarks and detailed facades (the CN Tower, Scotiabank Arena and
  // the good downtown towers) exactly as they are.
  show3dBuildings: false,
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
// literally the subject).
export const SPACE_FOG = {
  color: "rgb(9, 11, 26)",
  "high-color": "rgb(20, 27, 61)",
  "horizon-blend": 0.06,
  "space-color": "rgb(3, 4, 12)",
  "star-intensity": 0.55,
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
export const CELL_FILL_OPACITY = 0.55;
// The grid is the city-scale story; the lamps are the street-scale one. Held at
// full strength both compete for the same warm end of the palette and the lamps
// never read. So the grid fades back as the camera descends — still legible as
// context, no longer washing the ground it sits on.
export const CELL_FADE_OUT_ZOOM: [number, number] = [13.5, 15.5];
export const CELL_STREET_OPACITY = 0.12;
export const CELL_SELECTED_LINE_WIDTH = 2.5;
export const TOOLTIP_OFFSET_PX = 12; // 12 px spacing grid (SPEC §8)

// ── Generic buildings ───────────────────────────────────────────────────────
// Drawn by a Mapbox `CustomLayerInterface` (lib/building3d/), so the fragment
// shader is ours and each window can be switched on independently. Three
// style-spec routes were tried first; all three are dead ends:
//
//   * `fill-extrusion` + a window PATTERN — fillExtrusionPatternFrag has no
//     emissive code path at all, so pattern texels can only ever land as flat
//     albedo. Verified in the shipped shader source, not inferred.
//   * the `building` LAYER TYPE — genuinely better than fill-extrusion (per-part
//     colour, emissive up to 5, its own flood-light path), but a "part" is
//     wall / roof / window / door as a WHOLE. Every window on a tower takes the
//     same value, which reads as a uniformly glowing slab, not a lit city.
//   * `building-facade` — the one property that does light windows one at a
//     time, and it is gated on companion LineString features (source_id,
//     cross_perc, entrances) that ship only in Mapbox's own 3D-buildings
//     tileset. Set on mapbox-streets-v8 it renders nothing.
//
// So we own the shader. It hashes a grid measured in METRES across each facade
// and lights each cell on its own, which is why a 12-storey tower gets 12 rows
// of windows and a 3-storey shop gets 3 with no per-building tuning. Standard's
// landmarks and detailed facades are untouched (see MAPBOX_BASEMAP_CONFIG):
// show3dBuildings off, show3dLandmarks / show3dFacades on.
export const BUILDING_SOURCE_URL = "mapbox://mapbox.mapbox-streets-v8";
export const BUILDING_SOURCE_LAYER = "building";
// Below this mapbox-streets-v8 simplifies footprints into blobs and a window is
// far under a pixel, so there is nothing to buy for the cost of the mesh.
export const BUILDING_MIN_ZOOM = 14;

// These three reach the GPU as raw `uniform3fv` values, which means they bypass
// BOTH the night light preset and the custom colour-theme LUT: nothing lights,
// grades or desaturates them, and the hex here is the pixel on screen. Same
// reasoning as `circle-color-use-theme: none` on the street lamps below.
//
// Matched to Mapbox Standard's own facade models so generic buildings sit in the
// same palette instead of reading as a separate layer next to them. Standard
// renders unlit facade masonry as a dark blue-grey at the night preset and
// reserves warm tones for the glass; painting our walls warm made them look like
// a different city grafted onto the same street. Because there is no lighting
// pass in front of these, they are the FINAL values — the old `building` layer
// needed a brighter wall only because emissive strength lifted it afterwards.
export const BUILDING_WALL_COLOR = "#1c2233";
// Roofs darker than the walls, so the skyline reads as mass against sky rather
// than a lit plane seen from above.
export const BUILDING_ROOF_COLOR = "#12172a";
// Warm interior tungsten/sodium, the same family as LIGHT_COLOR_RAMP below, so
// lit windows and street lamps read as the same kind of thing. They are.
export const BUILDING_WINDOW_COLOR = "#ffd9a0";

// Window emissive multiplier. Not the old `building-emissive-strength`: this is
// a plain multiply inside our shader, uncapped, and exceeding 1 is the point.
// The brightest windows clip past white in the 8-bit buffer, which is what a
// blown-out window actually looks like through a camera. At 1.8 roughly 40% of
// windows keep an unclipped amber red channel and the rest bloom toward white,
// which is the mix a real skyline shows. Walls and roofs have no emissive term
// at all now (the shader has no per-part emissive), so those constants are gone.
export const BUILDING_WINDOW_EMISSIVE = 1.8;

// Fraction of windows switched on. Under ~0.2 the towers look derelict; over
// ~0.5 the dark cells stop registering and the facade flattens back into the
// glowing slab this whole layer exists to avoid.
export const BUILDING_LIT_CHANCE = 0.35;

// The window grid, in metres — the shader divides real facade distance by these,
// so they are storey height and structural bay width, not texture coordinates.
// Both sit at the generous end of plausible (residential floors are ~3.0 m and
// office ~3.9 m; a curtain-wall PANE is ~1.5 m but a BAY with its mullion and
// spandrel is ~3.5 m) because cell size in metres is what decides whether a
// window survives to the screen at all. At ZONE_ZOOM over Toronto one pixel is
// ~0.86 m, so a 3.4 m cell is ~4 px and stays resolved; at 1.5 m every window
// would fall under the shader's anti-shimmer LOD fade and the facade would go
// back to being a flat glow. Raise these, never lower them, to push visible
// windows further from the camera.
export const BUILDING_FLOOR_HEIGHT_M = 3.4;
export const BUILDING_WINDOW_WIDTH_M = 3.6;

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
export const LIGHT_BLOOM_RADIUS: [number, number] = [6, 52];
export const LIGHT_GLOW_RADIUS: [number, number] = [3.4, 21];
export const LIGHT_CORE_RADIUS: [number, number] = [1.4, 5.2];

export const LIGHT_BLOOM_BLUR = 1.0;
export const LIGHT_GLOW_BLUR = 0.9;

export const LIGHT_BLOOM_OPACITY = 0.38;
export const LIGHT_GLOW_OPACITY = 1.0;
export const LIGHT_CORE_OPACITY = 1.0;

// Floor so the dimmest lamps still register as lamps rather than vanishing.
export const LIGHT_MIN_SCALE = 0.5;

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
