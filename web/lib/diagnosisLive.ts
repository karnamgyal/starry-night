// Plain-language copy for the Savings tab. Lead with payback and city-scale
// "if" — the per-block dollar figure is real but small.

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Fixtures } from "@/lib/schemas";
import { SAVINGS_CONSTANTS, type ComputedSavings } from "@/lib/savings";

function fmt(n: number, digits = NUMBER_MAX_DECIMALS): string {
  return n.toLocaleString(NUMBER_LOCALE, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

function money(n: number): string {
  if (n >= 1_000_000) {
    return `$${(n / 1_000_000).toLocaleString(NUMBER_LOCALE, {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    })} million`;
  }
  return `$${fmt(Math.round(n))}`;
}

export function liveDiagnosisCopy(args: {
  fixtures: Fixtures;
  savings: ComputedSavings;
}): { whatsGoingOn: string; whatToDo: string } {
  const { fixtures, savings } = args;
  const n = Math.max(1, fixtures.n_images);
  const { unshielded, partial } = fixtures.counts;
  const mode = savings.wasteMode;
  const payback =
    savings.payback_years != null
      ? `A ~$${fmt(SAVINGS_CONSTANTS.costShieldKitCad)} cap per lamp pays for itself in about ${fmt(savings.payback_years)} years.`
      : "";
  const cityIf =
    savings.cityIfSameWasteDollarsYr > 0
      ? ` If the whole city wasted light at this block's rate, that's about ${money(savings.cityIfSameWasteDollarsYr)} a year — not a measured city audit, the same math scaled to ${fmt(savings.cityLampCount)} street poles.`
      : "";

  let whatsGoingOn: string;
  if (unshielded === 0 && partial === 0) {
    whatsGoingOn =
      mode === "skyglow-spill"
        ? `The ${n} streetlights we photographed already have caps (light is meant to point down). This block is still very bright from space — leftover glow is likely storefronts, signs, windows, and lamps left brighter than they need to be.`
        : `The ${n} streetlights we photographed already have caps. Extra glow here is likely buildings, signs, and windows — not open streetlamps.`;
  } else if (unshielded > 0) {
    whatsGoingOn = `${unshielded} of ${n} streetlights in our photos have no cap, so light shoots up and sideways into the sky instead of staying on the street.`;
  } else {
    whatsGoingOn = `${partial} of ${n} streetlights in our photos are only half-capped, so some light still leaks up and sideways.`;
  }

  let whatToDo: string;
  if (mode === "survey" && savings.unshielded_est > 0) {
    whatToDo = `Put a cap on about ${fmt(savings.unshielded_est)} lamps in this square. ${payback} This block's wasted power is about ${money(savings.dollars_yr)} a year.${cityIf}`;
  } else if (mode === "skyglow-spill" && savings.dollars_yr > 0) {
    whatToDo = `Dim after midnight, switch decorative lights off when shops close, and keep light on the sidewalk. ${payback} This block's wasted slice is about ${money(savings.dollars_yr)} a year.${cityIf}`;
  } else {
    whatToDo =
      "No streetlight dollar estimate from this sample. The useful fix is storefronts, signs, and indoor lights — not swapping lamp caps.";
  }

  return { whatsGoingOn, whatToDo };
}
