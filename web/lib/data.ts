// The one place the site reads data. Everything comes from committed static
// files under /public/data and is parsed through zod before components see it
// (SPEC §5 rule 3). No external APIs.
import {
  CITIES_PATH,
  GLOBAL_ID,
  cityCellsPath,
  cityStreetlightsPath,
  cityTopPath,
  zoneDir,
} from "./constants";
import {
  CellsGeoJSONSchema,
  CitiesSchema,
  DiagnosisSchema,
  FixturesSchema,
  SavingsSchema,
  StreetlightsGeoJSONSchema,
  TopZonesSchema,
  ZoneSchema,
  type CellsGeoJSON,
  type City,
  type StreetlightsGeoJSON,
  type Zone,
  type ZoneSummary,
} from "./schemas";

async function loadJson<T>(
  url: string,
  schema: { parse(v: unknown): T },
): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`failed to load ${url}: ${res.status} ${res.statusText}`);
  }
  return schema.parse(await res.json());
}

/** null instead of throwing when the file simply isn't there (optional media). */
async function loadJsonIfPresent<T>(
  url: string,
  schema: { parse(v: unknown): T },
): Promise<T | null> {
  const res = await fetch(url);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`failed to load ${url}: ${res.status} ${res.statusText}`);
  }
  return schema.parse(await res.json());
}

async function mediaUrlIfPresent(url: string): Promise<string | null> {
  const res = await fetch(url, { method: "HEAD" });
  return res.ok ? url : null;
}

export function loadCities(): Promise<City[]> {
  return loadJson(CITIES_PATH, CitiesSchema);
}

export function loadCells(cityId: string): Promise<CellsGeoJSON> {
  return loadJson(cityCellsPath(cityId), CellsGeoJSONSchema);
}

/** Coarse worldwide grid for the globe; null when the file isn't built yet. */
export async function loadGlobalCells(): Promise<CellsGeoJSON | null> {
  const res = await fetch(cityCellsPath(GLOBAL_ID));
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`failed to load global cells: ${res.status} ${res.statusText}`);
  }
  return CellsGeoJSONSchema.parse(await res.json());
}

/** OSM street lamps for a city; null when the step has not been run for it. */
export async function loadStreetlights(
  cityId: string,
): Promise<StreetlightsGeoJSON | null> {
  return loadJsonIfPresent(cityStreetlightsPath(cityId), StreetlightsGeoJSONSchema);
}

export function loadTopZones(cityId: string): Promise<ZoneSummary[]> {
  return loadJson(cityTopPath(cityId), TopZonesSchema);
}

/**
 * Assemble a full Zone from its precomputed folder. Returns null when the
 * cell has no analyzed folder (only the top zones do). Media that is missing
 * on disk comes back null and the panel hides it (SPEC §5 rule 6).
 */
export async function loadZone(
  cityId: string,
  summary: ZoneSummary,
): Promise<Zone | null> {
  const dir = zoneDir(cityId, summary.id);

  const fixtures = await loadJsonIfPresent(`${dir}/fixtures.json`, FixturesSchema);
  if (fixtures === null) return null;

  const [savings, diagnosis, before, after, timelapse] = await Promise.all([
    loadJson(`${dir}/savings.json`, SavingsSchema),
    loadJson(`${dir}/diagnosis.json`, DiagnosisSchema),
    mediaUrlIfPresent(`${dir}/before.jpg`),
    mediaUrlIfPresent(`${dir}/after.jpg`),
    mediaUrlIfPresent(`${dir}/timelapse.mp4`),
  ]);

  return ZoneSchema.parse({
    summary,
    fixtures,
    savings,
    diagnosis,
    media: {
      streetview: fixtures.per_image.map((p) => `${dir}/${p.file}`),
      before,
      after,
      timelapse,
    },
  });
}
