"use client";

// Savings tiles: kWh/yr, $/yr, t CO2/yr, payback years (SPEC §8, §9).
import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Savings } from "@/lib/schemas";

interface SavingsCardProps {
  savings: Savings;
  /** Short provenance line (e.g. poles × survey × Duriscoe Bortle). */
  sourceNote?: string;
}

const fmt = (n: number) =>
  n.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: NUMBER_MAX_DECIMALS });

export default function SavingsCard({ savings, sourceNote }: SavingsCardProps) {
  const tiles: Array<{ label: string; value: string }> = [
    { label: "kWh / yr", value: fmt(savings.wasted_kwh_yr) },
    { label: "CAD / yr", value: `$${fmt(savings.dollars_yr)}` },
    { label: "t CO2 / yr", value: fmt(savings.co2_t_yr) },
    // "n/a", not "0" — see the schema note. A zone with no unshielded stock has
    // no payback period, which is a different statement from an instant one.
    {
      label: "payback yrs",
      value: savings.payback_years === null ? "n/a" : fmt(savings.payback_years),
    },
  ];

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-medium">Savings if retrofitted</h3>
      <div className="grid grid-cols-2 gap-3">
        {tiles.map((tile) => (
          <div key={tile.label} className="rounded-lg bg-secondary/60 p-3">
            <div className="num text-lg text-foreground">{tile.value}</div>
            <div className="num text-[10px] uppercase tracking-wide text-muted-foreground">
              {tile.label}
            </div>
          </div>
        ))}
      </div>
      <p className="num text-xs text-muted-foreground">
        {fmt(savings.unshielded_est)} of ~{fmt(savings.fixtures_est)} fixtures
        unshielded · retrofit ${fmt(savings.retrofit_cost)}
      </p>
      {sourceNote && (
        <p className="text-[10px] text-muted-foreground">{sourceNote}</p>
      )}
    </div>
  );
}
