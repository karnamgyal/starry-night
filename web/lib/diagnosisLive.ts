// Short live copy. Survey waste → shield retrofit. Bright all-shielded cells
// → skyglow-spill dimming / cutoff estimate so Downtown Yonge isn't $0.

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Fixtures, Savings, Skyglow } from "@/lib/schemas";
import type { WasteMode } from "@/lib/savings";

function fmt(n: number, digits = NUMBER_MAX_DECIMALS): string {
  return n.toLocaleString(NUMBER_LOCALE, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

type SavingsWithMode = Savings & { wasteMode?: WasteMode; wasteShare?: number };

export function liveDiagnosisCopy(args: {
  fixtures: Fixtures;
  savings: SavingsWithMode;
  skyglow: Skyglow | null;
}): { why: string; fix: string } {
  const { fixtures, savings, skyglow } = args;
  const n = Math.max(1, fixtures.n_images);
  const { unshielded, partial } = fixtures.counts;
  const mode = savings.wasteMode ?? "none";

  // Deliberately NOT the ALR/NELM figures: those are in the sky-glow block a
  // few centimetres up the same panel. Say what they amount to instead.
  const sky = skyglow
    ? `Man-made light is ${fmt(skyglow.alr, 0)}x the natural sky here`
    : "Sky glow is high";

  let why: string;
  if (unshielded === 0 && partial === 0) {
    why =
      mode === "skyglow-spill"
        ? `${sky}. All ${n} sampled fixtures are shielded — leftover glow is spill from facades, signs, and over-bright heads.`
        : `${sky}. All ${n} sampled fixtures are shielded — leftover glow is buildings, signs, and windows.`;
  } else if (unshielded > 0) {
    why = `${sky}. ${unshielded} of ${n} samples are unshielded, so light goes up and sideways.`;
  } else {
    why = `${sky}. ${partial} of ${n} samples are only partly shielded.`;
  }

  let fix: string;
  if (mode === "survey" && savings.unshielded_est > 0) {
    // The dollars and the payback are already two of the four savings tiles.
    fix = `Shield ~${fmt(savings.unshielded_est)} heads on this block.`;
  } else if (mode === "skyglow-spill" && savings.dollars_yr > 0) {
    const pct = Math.round((savings.wasteShare ?? 0) * 100);
    fix =
      `Cut spill (~${pct}% of stock) with dimming, curfews, and tighter cutoff — ~$${fmt(savings.dollars_yr)}/yr` +
      (savings.payback_years != null ? ` · ${fmt(savings.payback_years)} yr payback.` : ".");
  } else {
    fix = "No streetlight retrofit from this sample. Cut facade, sign, and indoor spill instead.";
  }

  return { why, fix };
}
