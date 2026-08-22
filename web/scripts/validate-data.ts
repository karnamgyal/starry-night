// Validate every file under web/public/data against the shared schemas.
// Run with: npm run validate:data
// Exits 1 if any JSON fails its schema or any file is in an unexpected place.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { ZodType } from "zod";
import {
  CellsGeoJSONSchema,
  CitiesSchema,
  DiagnosisSchema,
  FixturesSchema,
  SavingsSchema,
  CoverageGeoJSONSchema,
  StreetlightsGeoJSONSchema,
  TopZonesSchema,
} from "../lib/schemas";

const DATA_DIR = join(import.meta.dirname, "..", "public", "data");

// Path patterns (relative to public/data) -> schema for JSON, or "media" for
// binary assets that only need to exist in the right place.
const RULES: Array<{ pattern: RegExp; schema: ZodType | "media" | "docs" }> = [
  { pattern: /^cities\.json$/, schema: CitiesSchema },
  { pattern: /^[^/]+\/cells\.geojson$/, schema: CellsGeoJSONSchema },
  { pattern: /^[^/]+\/top\.json$/, schema: TopZonesSchema },
  { pattern: /^[^/]+\/streetlights\.geojson$/, schema: StreetlightsGeoJSONSchema },
  { pattern: /^[^/]+\/coverage\.geojson$/, schema: CoverageGeoJSONSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/fixtures\.json$/, schema: FixturesSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/savings\.json$/, schema: SavingsSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/diagnosis\.json$/, schema: DiagnosisSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/(sv_\d+|sv_aim_\d+|before|after)\.jpg$/, schema: "media" },
  { pattern: /^[^/]+\/zones\/[^/]+\/timelapse\.mp4$/, schema: "media" },
  { pattern: /^stars\/catalog\.json$/, schema: "media" },
  // Street-sky renders: the stitched panorama, its geometry manifest, the
  // relit night frame, and the two skies composited from it.
  { pattern: /^[^/]+\/zones\/[^/]+\/(pano|night|starry_now|starry_restored)\.jpg$/, schema: "media" },
  { pattern: /^[^/]+\/zones\/[^/]+\/(pano|starfield|narration|pano_boxes)\.json$/, schema: "media" },
  // Spoken tour: Claude writes the script from measured values, ElevenLabs
  // speaks it, and the character alignment drives the star highlights.
  { pattern: /^[^/]+\/zones\/[^/]+\/narration\.mp3$/, schema: "media" },
  // Star lists per limiting magnitude. Written by emit-pano-stars.ts for the
  // compositor and read again by 33_narrate.py, which builds the narrator's
  // fact table from them — so they are an output, not scratch.
  { pattern: /^[^/]+\/zones\/[^/]+\/stars_mag[\d.]+\.json$/, schema: "media" },
  // On-demand renders for arbitrary map points. This is a runtime CACHE, not
  // shipped data: it is gitignored and rebuilt on demand, so it is skipped
  // rather than schema-checked.
  { pattern: /^[^/]+\/live\//, schema: "media" },
  { pattern: /^(README|DATA)\.md$/, schema: "docs" },
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

let ok = 0;
const failures: string[] = [];

for (const path of walk(DATA_DIR)) {
  // node:path.relative() returns backslashes on Windows; normalize before RULES match.
  const rel = relative(DATA_DIR, path).split(sep).join("/");
  const rule = RULES.find((r) => r.pattern.test(rel));

  if (!rule) {
    failures.push(`${rel}: unexpected file — not a known data path (see SPEC §4)`);
    continue;
  }
  if (rule.schema === "media" || rule.schema === "docs") {
    ok++;
    continue;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    failures.push(`${rel}: invalid JSON — ${(err as Error).message}`);
    continue;
  }

  const result = rule.schema.safeParse(parsed);
  if (result.success) {
    ok++;
  } else {
    const issues = result.error.issues
      .slice(0, 5)
      .map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    failures.push(`${rel}: schema mismatch\n${issues}`);
  }
}

console.log(`${ok} file(s) valid, ${failures.length} problem(s)`);
for (const f of failures) console.error(`✗ ${f}`);
process.exit(failures.length > 0 ? 1 : 0);
