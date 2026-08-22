// Remap streetlight glow from each lamp's containing cell VNL radiance
// (same metric as the grid fill), including the year scrubber.

import {
  CELL_SIZE_M,
  M_PER_DEG_LAT,
  RADIANCE_RAMP,
} from "@/lib/constants";
import { radianceForYear } from "@/lib/radiance";
import type {
  CellProperties,
  CellsGeoJSON,
  City,
  StreetlightsGeoJSON,
} from "@/lib/schemas";

const RADIANCE_AT_0 = RADIANCE_RAMP[0][0];
const RADIANCE_AT_1 = RADIANCE_RAMP[RADIANCE_RAMP.length - 1][0];
const RADIANCE_SPAN = Math.max(RADIANCE_AT_1 - RADIANCE_AT_0, 1e-6);

/** Lamps that fall outside the grid keep a faint glow rather than vanishing. */
const OUTSIDE_GRID_I = 0.05;

export type CellGridKey = `${number},${number}`;

export type CellGridIndex = {
  steps: { dLat: number; dLng: number; north: number; west: number };
  byKey: Map<CellGridKey, CellProperties>;
};

function gridSteps(city: City): CellGridIndex["steps"] {
  const [west, , , north] = city.bbox;
  const dLat = CELL_SIZE_M / M_PER_DEG_LAT;
  const dLng = CELL_SIZE_M / (M_PER_DEG_LAT * Math.cos((city.center[1] * Math.PI) / 180));
  return { dLat, dLng, north, west };
}

function cellKey(lat: number, lng: number, steps: CellGridIndex["steps"]): CellGridKey {
  const row = Math.floor((steps.north - lat) / steps.dLat);
  const col = Math.floor((lng - steps.west) / steps.dLng);
  return `${row},${col}`;
}

/** Build row,col → cell properties using the same keying as pipeline/15_streetlights.py. */
export function buildCellGridIndex(
  city: City,
  cells: CellsGeoJSON,
): CellGridIndex {
  const steps = gridSteps(city);
  const byKey = new Map<CellGridKey, CellProperties>();
  for (const feature of cells.features) {
    const [lng, lat] = feature.properties.center;
    byKey.set(cellKey(lat, lng, steps), feature.properties);
  }
  return { steps, byKey };
}

/** Map VNL radiance onto 0..1 using the same domain as RADIANCE_RAMP. */
export function radianceToIntensity(radiance: number): number {
  return Math.min(1, Math.max(0, (radiance - RADIANCE_AT_0) / RADIANCE_SPAN));
}

/**
 * Copy streetlights with `i` driven by the containing cell's radiance for
 * `year` (null = static cell severity / default VNL).
 */
export function remapStreetlightIntensity(
  streetlights: StreetlightsGeoJSON,
  index: CellGridIndex,
  year: number | null,
): StreetlightsGeoJSON {
  const features = streetlights.features.map((feature) => {
    const [lng, lat] = feature.geometry.coordinates;
    const cell = index.byKey.get(cellKey(lat, lng, index.steps));
    const i = cell
      ? radianceToIntensity(radianceForYear(cell, year).value)
      : OUTSIDE_GRID_I;
    return {
      ...feature,
      properties: {
        ...feature.properties,
        i: Math.round(i * 1000) / 1000,
      },
    };
  });

  return { ...streetlights, features };
}

/**
 * Estimate light-emitting poles in one cell. Prefer `cell.fixtures` when the
 * pipeline wrote a census count; otherwise scale the rendered lamp sample by
 * coverage.n_total / n_rendered (same ratio as 15_streetlights.py).
 */
export function estimateCellPoleCount(
  cell: CellProperties,
  city: City,
  streetlights: StreetlightsGeoJSON | null,
): number | null {
  if (cell.fixtures != null && cell.fixtures > 0) return cell.fixtures;
  if (!streetlights) return null;

  const steps = gridSteps(city);
  const [clng, clat] = cell.center;
  const target = cellKey(clat, clng, steps);
  let rendered = 0;
  for (const feature of streetlights.features) {
    const [lng, lat] = feature.geometry.coordinates;
    if (cellKey(lat, lng, steps) === target) rendered += 1;
  }
  if (rendered === 0) return 0;

  const { n_total, n_rendered } = streetlights.coverage;
  const scale = n_rendered > 0 ? n_total / n_rendered : 1;
  return Math.max(1, Math.round(rendered * scale));
}
