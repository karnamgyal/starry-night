"use client";

// Stacked bar of shielded / partial / unshielded with counts (SPEC §8).
import { FIXTURE_COLORS, FIXTURE_LABELS, NUMBER_LOCALE } from "@/lib/constants";
import type { Fixtures } from "@/lib/schemas";

interface FixtureBreakdownProps {
  fixtures: Fixtures;
  /** Counted light-emitting poles in this cell (15_streetlights.py). */
  poleCount?: number | null;
}

export default function FixtureBreakdown({ fixtures, poleCount }: FixtureBreakdownProps) {
  const total = FIXTURE_LABELS.reduce(
    (sum, label) => sum + fixtures.counts[label],
    0,
  );

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-base font-medium">Fixtures</h3>
        <span className="num text-base text-primary">
          {Math.round(fixtures.pct_unshielded * 100)}% unshielded
        </span>
      </div>
      {poleCount != null && (
        <p className="num text-sm text-muted-foreground">
          {poleCount.toLocaleString(NUMBER_LOCALE)} street lights in this cell (census)
        </p>
      )}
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
      <p className="meta">In {total} sampled photo{total === 1 ? "" : "s"}</p>
      <div className="flex gap-3 text-sm text-muted-foreground">
        {FIXTURE_LABELS.map((label) => (
          <span key={label} className="flex items-center gap-1">
            <span
              className="inline-block size-2 rounded-full"
              style={{ backgroundColor: FIXTURE_COLORS[label] }}
            />
            {label} <span className="num">{fixtures.counts[label]}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
