"use client";

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Savings } from "@/lib/schemas";
import { SAVINGS_CONSTANTS, type WasteMode } from "@/lib/savings";

interface SavingsCardProps {
  savings: Savings & { wasteMode?: WasteMode; wasteShare?: number };
}

const fmt = (n: number) =>
  n.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: NUMBER_MAX_DECIMALS });

export default function SavingsCard({ savings }: SavingsCardProps) {
  const mode = savings.wasteMode ?? "none";
  const title =
    mode === "skyglow-spill"
      ? "Savings if spill cut"
      : "Savings if retrofitted";
  const unitLabel =
    mode === "skyglow-spill" ? "spill heads" : "unshielded";

  // Show the working. A retrofit figure with no arithmetic behind it is a
  // number to be taken on trust, and this project's whole position is that
  // nothing should be. Both sentences below are generated from the same
  // constants the calculation uses, so they cannot drift from it.
  const c = SAVINGS_CONSTANTS;
  const sharePct = Math.round((savings.wasteShare ?? 0) * 100);
  const howWeCounted =
    mode === "survey"
      ? `From the Street View sample we scale the unshielded share onto about `
        + `${fmt(savings.fixtures_est)} street lights in this cell — roughly `
        + `${fmt(savings.unshielded_est)} lamps.`
      : mode === "skyglow-spill"
        ? `The photos look shielded, but the satellite still reads this block as `
          + `extra-bright. We treat about ${sharePct}% of ~${fmt(savings.fixtures_est)} `
          + `street lights as still spilling upward (~${fmt(savings.unshielded_est)} `
          + `lamps). That is an estimate, not a counted total.`
        : "No wasted-light estimate for this cell.";

  const tiles: Array<{ label: string; value: string }> = [
    { label: "kWh / yr", value: fmt(savings.wasted_kwh_yr) },
    { label: "CAD / yr", value: `$${fmt(savings.dollars_yr)}` },
    { label: "t CO2 / yr", value: fmt(savings.co2_t_yr) },
    {
      label: "payback yrs",
      value: savings.payback_years === null ? "n/a" : fmt(savings.payback_years),
    },
  ];

  return (
    <div className="space-y-3">
      <h3 className="text-base font-medium">{title}</h3>
      <div className="grid grid-cols-2 gap-3">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-lg bg-secondary/60 p-3">
            <div className="num text-xl text-foreground">{tile.value}</div>
            <div className="num text-xs uppercase tracking-wide text-muted-foreground">
              {tile.label}
            </div>
          </div>
        ))}
      </div>
      <p className="num text-sm text-muted-foreground">
        {fmt(savings.unshielded_est)} {unitLabel} of ~{fmt(savings.fixtures_est)} ·
        cost ${fmt(savings.retrofit_cost)}
      </p>

      {mode !== "none" && (
        <div className="panel-inset space-y-2.5 rounded-sm p-3.5 text-xs leading-relaxed
                        text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">How we counted lamps. </span>
            {howWeCounted}
          </p>
          <p>
            <span className="font-medium text-foreground">How we priced it. </span>
            Wasted kWh = those lamps × {c.wattsHps} W × {fmt(c.hoursPerYear)} hours
            × {Math.round(c.wasteFraction * 100)}% waste. Dollars = kWh ×
            ${c.pricePerKwhCad.toFixed(2)}/kWh (Toronto Hydro).
          </p>
          <p>
            <span className="font-medium text-foreground">Why carbon is small. </span>
            Ontario&apos;s grid is already clean at ~{c.gridGCo2PerKwh} g CO₂/kWh, so
            the saving here is {fmt(savings.co2_t_yr)} t/yr. The energy and the sky
            are the case, not the carbon.
          </p>
        </div>
      )}
    </div>
  );
}
