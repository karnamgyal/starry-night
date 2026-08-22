"use client";

// What the photos show vs how many streetlights are on this block.
import { FIXTURE_COLORS, FIXTURE_LABELS, NUMBER_LOCALE } from "@/lib/constants";
import type { Fixtures } from "@/lib/schemas";

interface FixtureBreakdownProps {
  fixtures: Fixtures;
  poleCount?: number | null;
}

const HUMAN: Record<(typeof FIXTURE_LABELS)[number], string> = {
  shielded: "Capped",
  partial: "Half-capped",
  unshielded: "Open (no cap)",
};

export default function FixtureBreakdown({ fixtures, poleCount }: FixtureBreakdownProps) {
  const total = FIXTURE_LABELS.reduce(
    (sum, label) => sum + fixtures.counts[label],
    0,
  );
  const photoN = fixtures.n_images || total;
  const openPct = Math.round(fixtures.pct_unshielded * 100);

  return (
    <section className="space-y-3 rounded-lg border border-border/60 p-4">
      <div>
        <h3 className="text-base font-medium">Lamps we looked at</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {photoN} Street View photos
          {poleCount != null && (
            <>
              {" "}
              · about {poleCount.toLocaleString(NUMBER_LOCALE)} streetlights in
              this whole square
            </>
          )}
        </p>
      </div>

      {total > 0 && (
        <div className="flex h-3 w-full overflow-hidden rounded-lg">
          {FIXTURE_LABELS.map((label) => (
            <div
              key={label}
              style={{
                width: `${(fixtures.counts[label] / total) * 100}%`,
                backgroundColor: FIXTURE_COLORS[label],
              }}
            />
          ))}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-sm">
        {FIXTURE_LABELS.map((label) => (
          <div key={label} className="flex items-start gap-1.5">
            <span
              className="mt-1 inline-block size-2 shrink-0 rounded-full"
              style={{ backgroundColor: FIXTURE_COLORS[label] }}
            />
            <span>
              <span className="block text-muted-foreground">{HUMAN[label]}</span>
              <span className="num">{fixtures.counts[label]}</span>
            </span>
          </div>
        ))}
      </div>

      <p className="text-sm text-muted-foreground">
        {openPct === 0
          ? "None of the photos show an open, uncapped streetlight."
          : `${openPct}% of the photos show an open, uncapped streetlight.`}
      </p>
    </section>
  );
}
