"use client";

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Savings } from "@/lib/schemas";
import type { WasteMode } from "@/lib/savings";

interface SavingsCardProps {
  savings: Savings & { wasteMode?: WasteMode };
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
    </div>
  );
}
