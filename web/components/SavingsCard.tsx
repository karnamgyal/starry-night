"use client";

import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS } from "@/lib/constants";
import type { Skyglow } from "@/lib/schemas";
import {
  SAVINGS_CONSTANTS,
  starsFromNelm,
  type ComputedSavings,
} from "@/lib/savings";
import { SAVINGS_SOURCES } from "@/lib/sources";

interface SavingsCardProps {
  savings: ComputedSavings;
  skyglow: Skyglow | null;
}

const fmt = (n: number, digits = NUMBER_MAX_DECIMALS) =>
  n.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: digits });

function money(n: number): string {
  if (n >= 1_000_000) {
    return `$${(n / 1_000_000).toLocaleString(NUMBER_LOCALE, {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    })} million`;
  }
  return `$${fmt(Math.round(n))}`;
}

export default function SavingsCard({ savings, skyglow }: SavingsCardProps) {
  const mode = savings.wasteMode;
  const c = SAVINGS_CONSTANTS;
  const sharePct = Math.round(savings.wasteShare * 100);
  const empty = mode === "none" || savings.dollars_yr <= 0;
  const starsHere =
    skyglow && Number.isFinite(skyglow.nelm_crumey)
      ? starsFromNelm(skyglow.nelm_crumey)
      : null;

  const howWeCounted =
    mode === "survey"
      ? `From the photos, we scale the uncapped share onto about ${fmt(savings.fixtures_est)} streetlights in this square → roughly ${fmt(savings.unshielded_est)} lamps.`
      : mode === "skyglow-spill"
        ? `Photos look capped, but the satellite still sees this block as extra-bright. We treat about ${sharePct}% of ~${fmt(savings.fixtures_est)} streetlights as still wasting power (~${fmt(savings.unshielded_est)} lamps). That is an estimate, not a counted lamp total.`
        : "No wasted-streetlight estimate for this square.";

  return (
    <section className="space-y-4 rounded-lg border border-border/60 p-4">
      <div>
        <h3 className="text-base font-medium">The hit</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Same energy math as the pipeline — estimates, not a hydro bill.
        </p>
      </div>

      {empty ? (
        <p className="text-base leading-relaxed text-muted-foreground">
          Nothing to price from this sample.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3">
            <Stat
              value={
                savings.payback_years == null
                  ? "n/a"
                  : `${fmt(savings.payback_years)} years`
              }
              label={`Pays for itself (at ~$${fmt(c.costShieldKitCad)} per lamp)`}
              large
            />
            <Stat
              value={money(savings.cityIfSameWasteDollarsYr)}
              label={`If all ${fmt(savings.cityLampCount)} Toronto street poles wasted light at this block's rate`}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Stat
              value={money(savings.dollars_yr)}
              label={`wasted on this block / yr`}
            />
            <Stat
              value={money(savings.cellBillDollarsYr)}
              label="to run every lamp here / yr"
            />
          </div>

          {starsHere != null && skyglow && (
            <p className="text-sm leading-relaxed">
              <span className="font-medium">The real win is the sky. </span>
              <span className="text-muted-foreground">
                From here you'd see about {fmt(starsHere)} stars (NELM{" "}
                {fmt(skyglow.nelm_crumey, 1)}). A dark park is hundreds. Open{" "}
                <span className="text-foreground">Sky</span> for the street
                view.
              </span>
            </p>
          )}

          <p className="text-sm text-muted-foreground">
            {fmt(savings.wasted_kwh_yr)} kWh/yr wasted on this block. Ontario's
            grid is already clean (~{c.gridGCo2PerKwh} g CO₂/kWh), so carbon
            here is only {fmt(savings.co2_t_yr)} t/yr — not the headline.
          </p>

          <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
            <p>
              <span className="font-medium text-foreground">How we counted lamps. </span>
              {howWeCounted}
            </p>
            <p>
              <span className="font-medium text-foreground">How we priced it. </span>
              Wasted kWh = those lamps × {c.wattsHps} W × {fmt(c.hoursPerYear)}{" "}
              hours × {Math.round(c.wasteFraction * 100)}% waste. Dollars = kWh × $
              {fmt(c.pricePerKwhCad, 2)}/kWh (Toronto Hydro). City figure uses
              the street-pole census, not a new measurement.
            </p>
          </div>
        </>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">
        Sources:{" "}
        {SAVINGS_SOURCES.map((s, i) => (
          <span key={s.href}>
            {i > 0 && " · "}
            <a
              href={s.href}
              target="_blank"
              rel="noreferrer"
              className="underline-offset-2 hover:text-foreground hover:underline"
            >
              {s.label.split(" — ")[0]}
            </a>
          </span>
        ))}
      </p>
    </section>
  );
}

function Stat({
  value,
  label,
  large,
}: {
  value: string;
  label: string;
  large?: boolean;
}) {
  return (
    <div className="rounded-lg bg-secondary/60 p-3">
      <div className={`num text-foreground ${large ? "text-3xl" : "text-xl"}`}>
        {value}
      </div>
      <div className="mt-0.5 text-xs text-muted-foreground">{label}</div>
    </div>
  );
}
