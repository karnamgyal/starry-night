"use client";

// SPEC §10.3: plays 2012→2024 observed then 2025→2030 predicted by swapping
// the map's per-year fill expression — real data, no AI.
import { useEffect } from "react";
import { Slider } from "@/components/ui/slider";
import {
  ALL_YEARS,
  OBSERVED_YEAR_END,
  OBSERVED_YEAR_START,
  PROJECTED_YEAR_END,
  YEAR_FRAME_MS,
} from "@/lib/constants";

interface YearScrubberProps {
  /** null = time-lapse off (map shows the static tier colors). */
  year: number | null;
  playing: boolean;
  onYearChange: (year: number | null) => void;
  onPlayingChange: (playing: boolean) => void;
}

export default function YearScrubber({
  year,
  playing,
  onYearChange,
  onPlayingChange,
}: YearScrubberProps) {
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const current = year ?? OBSERVED_YEAR_START - 1;
      const next = current + 1;
      if (next > PROJECTED_YEAR_END) {
        onPlayingChange(false);
      } else {
        onYearChange(next);
      }
    }, YEAR_FRAME_MS);
    return () => window.clearInterval(timer);
  }, [playing, year, onYearChange, onPlayingChange]);

  const shown = year ?? OBSERVED_YEAR_START;
  const label =
    year === null
      ? "All years"
      : `${year <= OBSERVED_YEAR_END ? "Observed" : "Predicted"} ${year}`;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="num text-xs uppercase tracking-wide text-muted-foreground">
          Time-lapse
        </span>
        <span
          className={`num text-sm ${
            year !== null && year > OBSERVED_YEAR_END
              ? "text-primary"
              : "text-foreground"
          }`}
        >
          {label}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            if (!playing && year === PROJECTED_YEAR_END) {
              onYearChange(OBSERVED_YEAR_START); // replay from the start
            }
            onPlayingChange(!playing);
          }}
          className="rounded-lg bg-primary px-3 py-1 text-sm font-medium text-primary-foreground"
        >
          {playing ? "Pause" : "Play"}
        </button>
        <Slider
          value={[shown]}
          min={OBSERVED_YEAR_START}
          max={PROJECTED_YEAR_END}
          step={1}
          onValueChange={(v) => {
            const next = Array.isArray(v) ? v[0] : v;
            onPlayingChange(false);
            onYearChange(next);
          }}
        />
        {year !== null && (
          <button
            type="button"
            onClick={() => {
              onPlayingChange(false);
              onYearChange(null);
            }}
            className="text-xs text-muted-foreground hover:text-foreground"
          >
            Reset
          </button>
        )}
      </div>
      <div className="num flex justify-between text-[10px] text-muted-foreground">
        <span>{ALL_YEARS[0]}</span>
        <span>{OBSERVED_YEAR_END} ─ observed | predicted</span>
        <span>{PROJECTED_YEAR_END}</span>
      </div>
    </div>
  );
}
