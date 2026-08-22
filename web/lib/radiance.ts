import {
  OBSERVED_YEAR_END,
  PROJECTED_YEAR_END,
  PROJECTED_YEAR_START,
} from "@/lib/constants";
import type { CellProperties } from "@/lib/schemas";

/** EOG VNL radiance for the scrubber year, or the cell default VNL field. */
export function radianceForYear(
  cell: CellProperties,
  year: number | null,
): { value: number; label: string } {
  if (year === null) {
    return {
      value: cell.radiance ?? cell.severity,
      label: "VNL",
    };
  }
  if (year <= OBSERVED_YEAR_END) {
    const v = cell.years?.[String(year)];
    if (v !== undefined) {
      return { value: v, label: `Observed ${year}` };
    }
  } else if (year >= PROJECTED_YEAR_START && year <= PROJECTED_YEAR_END) {
    const v = cell.proj?.[String(year)];
    if (v !== undefined) {
      return { value: v, label: `Predicted ${year}` };
    }
  }
  return { value: cell.radiance ?? cell.severity, label: `VNL (${year})` };
}
