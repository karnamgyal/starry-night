// Shared data contracts between pipeline/ (writer) and web/ (reader).
// Mirrors pipeline/schemas.py — keep the two in sync by hand.
// Validate committed data with `npm run validate:data`.
import { z } from "zod";
import {
  BORTLE_MAX,
  BORTLE_MIN,
  FIXTURE_LABELS,
  OBSERVED_YEAR_END,
  OBSERVED_YEAR_START,
  PROJECTED_YEAR_END,
  PROJECTED_YEAR_START,
  TIER_MAX,
  TIER_MIN,
} from "./constants";

// ── Shared scalars ──────────────────────────────────────────────────────────

const LngLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

// [west, south, east, north]
const Bbox = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

const Tier = z.number().int().min(TIER_MIN).max(TIER_MAX);
const Bortle = z.number().int().min(BORTLE_MIN).max(BORTLE_MAX);

const yearRecord = (start: number, end: number) =>
  z
    .record(z.string().regex(/^\d{4}$/), z.number().nonnegative())
    .refine(
      (rec) =>
        Object.keys(rec).every((y) => Number(y) >= start && Number(y) <= end),
      { message: `year keys must be within ${start}..${end}` },
    );

// ── cities.json ─────────────────────────────────────────────────────────────

export const CitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  center: LngLat,
  bbox: Bbox,
});
export const CitiesSchema = z.array(CitySchema);
export type City = z.infer<typeof CitySchema>;

// ── cells.geojson (SPEC §7: 10_grid.py + 20_trend.py) ───────────────────────

export const CellPropertiesSchema = z.object({
  id: z.string().min(1),
  // Legacy name; for Toronto EOG rebuild this holds VNL radiance (nW).
  severity: z.number().nonnegative(),
  radiance: z.number().nonnegative().optional(),
  tier: Tier, // 1 = worst (quantiles)
  rank: z.number().int().positive(),
  bortle: Bortle,
  stars_visible: z.number().int().nonnegative(),
  // Real per-cell light-emitting pole count (15_streetlights.py). Optional so
  // 10_grid.py output alone still validates before the join has run.
  fixtures: z.number().int().nonnegative().optional(),
  center: LngLat,
  // Added by 20_trend.py — optional so 10_grid.py output alone still validates.
  growth_pct_yr: z.number().optional(),
  years: yearRecord(OBSERVED_YEAR_START, OBSERVED_YEAR_END).optional(),
  proj: yearRecord(PROJECTED_YEAR_START, PROJECTED_YEAR_END).optional(),
  proj_source: z.string().optional(),
  // Duriscoe sky-quality fields. Optional because 10_grid.py output alone must
  // still validate, but `nelm_crumey` in particular is load-bearing: it is the
  // naked-eye limiting magnitude derived from this cell's measured radiance,
  // and it is what decides how many real stars the star field draws.
  mu_allsky: z.number().optional(),
  nelm_crumey: z.number().optional(),
});
export type CellProperties = z.infer<typeof CellPropertiesSchema>;

export const CellFeatureSchema = z.object({
  type: z.literal("Feature"),
  geometry: z.object({
    type: z.literal("Polygon"),
    coordinates: z.array(z.array(LngLat)),
  }),
  properties: CellPropertiesSchema,
});
export type Cell = z.infer<typeof CellFeatureSchema>;

export const CellsGeoJSONSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(CellFeatureSchema),
});
export type CellsGeoJSON = z.infer<typeof CellsGeoJSONSchema>;

// ── streetlights.geojson (15_streetlights.py) ───────────────────────────────
// OpenStreetMap `highway=street_lamp` nodes, each joined to the grid cell that
// contains it. Properties are terse because there are ~18k of them and the file
// ships to the browser: `t` = tier of the containing cell, `i` = 0..1 intensity
// derived from that cell's measured severity, `cell` = the cell id.

export const StreetlightFeatureSchema = z.object({
  type: z.literal("Feature"),
  geometry: z.object({
    type: z.literal("Point"),
    coordinates: LngLat,
  }),
  properties: z.object({
    t: Tier,
    i: z.number().min(0).max(1),
  }),
});

export const StreetlightsGeoJSONSchema = z.object({
  type: z.literal("FeatureCollection"),
  // Provenance travels with the data so the UI can be honest about coverage
  // without hardcoding a caveat in a component.
  coverage: z.object({
    source: z.string(),
    license: z.string(),
    note: z.string(),
    n_total: z.number().int().nonnegative(),
    n_rendered: z.number().int().nonnegative(),
    n_cells_with_fixtures: z.number().int().nonnegative(),
    intensity_scale: z.object({
      severity_at_0: z.number(),
      severity_at_1: z.number(),
      relative_to: z.string(),
    }),
  }),
  features: z.array(StreetlightFeatureSchema),
});
export type StreetlightsGeoJSON = z.infer<typeof StreetlightsGeoJSONSchema>;

// ── coverage.geojson (12_coverage.py) ───────────────────────────────────────
// The exact outline of the analysed grid. Two features: a "mask" polygon that
// covers the world with the coverage punched out as holes, and an "outline"
// MultiLineString of the same rings for a border stroke.

export const CoverageGeoJSONSchema = z.object({
  type: z.literal("FeatureCollection"),
  coverage: z.object({
    n_cells: z.number().int().nonnegative(),
    n_rings: z.number().int().nonnegative(),
    cell_size_m: z.number().positive(),
    bbox: Bbox,
    note: z.string(),
  }),
  features: z.array(
    z.object({
      type: z.literal("Feature"),
      properties: z.object({ role: z.enum(["mask", "outline"]) }),
      geometry: z.union([
        z.object({
          type: z.literal("Polygon"),
          coordinates: z.array(z.array(LngLat)),
        }),
        z.object({
          type: z.literal("MultiLineString"),
          coordinates: z.array(z.array(LngLat)),
        }),
      ]),
    }),
  ),
});
export type CoverageGeoJSON = z.infer<typeof CoverageGeoJSONSchema>;

// ── top.json (SPEC §7: top 10 zone ids with summary) ────────────────────────

export const ZoneSummarySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  rank: z.number().int().positive(),
  tier: Tier,
  severity: z.number().nonnegative(),
  bortle: Bortle,
  stars_visible: z.number().int().nonnegative(),
  // Real per-cell light-emitting pole count (15_streetlights.py). Optional so
  // 10_grid.py output alone still validates before the join has run.
  fixtures: z.number().int().nonnegative().optional(),
  center: LngLat,
  growth_pct_yr: z.number().optional(),
});
export const TopZonesSchema = z.array(ZoneSummarySchema);
export type ZoneSummary = z.infer<typeof ZoneSummarySchema>;

// ── zones/<id>/fixtures.json (SPEC §7: 40_classify.py) ──────────────────────

// 45_detect.py: individual fixtures found by the zero-shot detector, each
// classified by the shielding model. `label` collapses partial → unshielded;
// `label3` keeps the raw 3-class prediction.
export const DetectedBoxSchema = z.object({
  xyxy: z.tuple([z.number(), z.number(), z.number(), z.number()]), // px
  label: z.enum(FIXTURE_LABELS), // collapsed: never "partial"
  label3: z.enum(FIXTURE_LABELS),
  confidence: z.number().min(0).max(1), // classifier confidence on the crop
  det_confidence: z.number().min(0).max(1).optional(),
});
export type DetectedBox = z.infer<typeof DetectedBoxSchema>;

export const FixturesSchema = z.object({
  n_images: z.number().int().nonnegative(),
  counts: z.object({
    shielded: z.number().int().nonnegative(),
    partial: z.number().int().nonnegative(),
    unshielded: z.number().int().nonnegative(),
  }),
  pct_unshielded: z.number().min(0).max(1),
  per_image: z.array(
    z.object({
      file: z.string().min(1),
      label: z.enum(FIXTURE_LABELS),
      confidence: z.number().min(0).max(1),
    }),
  ),
  // Present once 45_detect.py has run; the UI draws nothing without it.
  boxes: z
    .array(z.object({ file: z.string().min(1), boxes: z.array(DetectedBoxSchema) }))
    .optional(),
});
export type Fixtures = z.infer<typeof FixturesSchema>;

// ── zones/<id>/savings.json (SPEC §9: all intermediate terms) ───────────────

export const SavingsSchema = z.object({
  fixtures_est: z.number().nonnegative(),
  unshielded_est: z.number().nonnegative(),
  wasted_kwh_yr: z.number().nonnegative(),
  dollars_yr: z.number().nonnegative(),
  co2_t_yr: z.number().nonnegative(),
  retrofit_cost: z.number().nonnegative(),
  // Null when there is nothing to retrofit: retrofit_cost / dollars_yr is 0/0
  // there, and writing 0 made the panel claim "payback: 0 years" — instant
  // profit on a zone that saves nothing.
  payback_years: z.number().nonnegative().nullable(),
  stars_before: z.number().int().nonnegative(),
  stars_after: z.number().int().nonnegative(),
});
export type Savings = z.infer<typeof SavingsSchema>;

// ── zones/<id>/diagnosis.json (SPEC §7: 60_diagnose.py) ─────────────────────

export const DiagnosisSchema = z.object({
  headline: z.string().min(1),
  cause: z.string().min(1),
  fix: z.string().min(1),
  caveat: z.string().min(1),
});
export type Diagnosis = z.infer<typeof DiagnosisSchema>;

// ── Zone (assembled by loadZone(), not a file on disk) ──────────────────────
// Media fields are optional: the panel hides what's missing (SPEC §5 rule 6).

export const ZoneMediaSchema = z.object({
  streetview: z.array(z.string()), // urls of sv_*.jpg thumbs
  before: z.string().nullable(),
  after: z.string().nullable(),
  timelapse: z.string().nullable(),
});
export type ZoneMedia = z.infer<typeof ZoneMediaSchema>;

export const ZoneSchema = z.object({
  summary: ZoneSummarySchema,
  fixtures: FixturesSchema,
  savings: SavingsSchema,
  diagnosis: DiagnosisSchema,
  media: ZoneMediaSchema,
});
export type Zone = z.infer<typeof ZoneSchema>;

// ── Duriscoe /skyglow live response (viirs_duriscoe.pipeline.skyglow_payload) ─

export const SkyglowSchema = z.object({
  lat: z.number(),
  lon: z.number(),
  place: z.string().nullable().optional(),
  nasa_date: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  radius_km: z.number(),
  alr: z.number(),
  class: z.string(),
  asl_artificial_ucd_m2: z.number(),
  mu_allsky: z.number(),
  nelm_crumey: z.number(),
  table3_nelm_lo: z.number().nullable().optional(),
  table3_nelm_hi: z.number().nullable().optional(),
  bortle_class: z.string(),
  tiles: z.array(z.string()).optional(),
});
export type Skyglow = z.infer<typeof SkyglowSchema>;
