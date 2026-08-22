// Live diagnosis copy: Duriscoe metrics only (ALR / Bortle / NELM).
// Qualitative cause/caveat stay from diagnosis.json; numbers never come from
// stale Falchi "severity" or homemade star tables when Duriscoe is available.

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Fixtures, Savings, Skyglow } from "@/lib/schemas";
import type { WasteMode } from "@/lib/savings";

function fmt(n: number, digits = NUMBER_MAX_DECIMALS): string {
  return n.toLocaleString(NUMBER_LOCALE, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

type SavingsWithMode = Savings & { wasteMode?: WasteMode };

export function liveDiagnosisCopy(args: {
  name: string;
  growthPctYr: number | undefined;
  skyglow: Skyglow | null;
  fixtures: Fixtures;
  savings: SavingsWithMode;
  bortle: number;
}): { headline: string; fix: string } {
  const { name, growthPctYr, skyglow, fixtures, savings, bortle } = args;

  const glowBits = skyglow
    ? `Duriscoe ALR ${fmt(skyglow.alr, 2)}, Bortle ${skyglow.bortle_class}, NELM ${fmt(skyglow.nelm_crumey, 2)}`
    : `Bortle ${bortle} (start Duriscoe API for ALR/NELM)`;

  let headline: string;
  const wastePct = Math.round(
    ((fixtures.counts.unshielded + 0.5 * fixtures.counts.partial) /
      Math.max(1, fixtures.n_images)) *
      100,
  );
  if (fixtures.counts.unshielded === 0 && fixtures.counts.partial === 0) {
    headline =
      `${name} has severe sky glow (${glowBits}) despite all sampled ` +
      `fixtures being properly shielded.`;
  } else if (wastePct >= 50) {
    headline =
      `${name} has severe light pollution (${glowBits}), with ` +
      `~${wastePct}% of surveyed stock treated as wasteful (unshielded/partial).`;
  } else {
    headline =
      `${name} shows elevated sky glow (${glowBits}); ` +
      `~${wastePct}% of surveyed stock is wasteful (unshielded or partial).`;
  }

  if (growthPctYr !== undefined) {
    const arrow = growthPctYr > 0 ? "rising" : "declining";
    headline += ` VNL trend is ${arrow} ${fmt(Math.abs(growthPctYr))}%/yr.`;
  }

  let fix: string;
  if (savings.unshielded_est <= 0) {
    fix =
      "No streetlight retrofit needed from this sample — focus on reducing " +
      "decorative/commercial lighting and window spill if further reduction is desired.";
  } else {
    const pay =
      savings.payback_years == null
        ? "payback n/a"
        : `paying back in ${fmt(savings.payback_years)} years`;
    const target =
      savings.wasteMode === "skyglow-spill"
        ? "spill sources (facades / decorative / remaining upward light)"
        : "unshielded fixtures";
    const nelmBit = skyglow
      ? ` Current Duriscoe NELM ${fmt(skyglow.nelm_crumey, 2)}` +
        (savings.stars_after > savings.stars_before
          ? ` could improve toward ~${fmt(savings.stars_after, 0)} estimated visible stars.`
          : ".")
      : "";
    fix =
      `Address an estimated ${fmt(savings.unshielded_est)} ${target} ` +
      `at a cost of $${fmt(savings.retrofit_cost)}, ${pay}, saving ` +
      `~$${fmt(savings.dollars_yr)}/yr.${nelmBit}`;
  }

  return { headline, fix };
}
