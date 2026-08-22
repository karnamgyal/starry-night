// Validate every file under web/public/data against the shared schemas.
// Run with: npm run validate:data
// Exits 1 if any JSON fails its schema or any file is in an unexpected place,
// so pipeline output problems surface here instead of in the demo.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { ZodType } from "zod";
import {
  CellsGeoJSONSchema,
  CitiesSchema,
  DiagnosisSchema,
  FixturesSchema,
  SavingsSchema,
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
  { pattern: /^[^/]+\/zones\/[^/]+\/fixtures\.json$/, schema: FixturesSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/savings\.json$/, schema: SavingsSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/diagnosis\.json$/, schema: DiagnosisSchema },
  { pattern: /^[^/]+\/zones\/[^/]+\/(sv_\d+|before|after)\.jpg$/, schema: "media" },
  { pattern: /^[^/]+\/zones\/[^/]+\/timelapse\.mp4$/, schema: "media" },
  { pattern: /^(README|PLACEHOLDER)\.md$/, schema: "docs" },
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
  // Normalise to forward slashes before matching. node:path.relative() returns
  // backslashes on Windows, which matches none of the RULES patterns above, so
  // every file reads as "unexpected" — 103 false failures on a clean checkout.
  // The fresh-clone test in the README runs this, so it has to pass on Windows.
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
