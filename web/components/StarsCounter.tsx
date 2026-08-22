"use client";

// Animated stars-visible counter backed by Duriscoe NELM (or Bortle table).
import { useEffect, useState } from "react";
import { STARS_COUNTER_MS, STARS_EASE_EXPONENT } from "@/lib/constants";

interface StarsCounterProps {
  before: number;
  after: number;
  source?: string;
}

export default function StarsCounter({ before, after, source }: StarsCounterProps) {
  const [value, setValue] = useState(before);
  const unchanged = before === after;

  useEffect(() => {
    if (unchanged) {
      setValue(before);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min((now - start) / STARS_COUNTER_MS, 1);
      const eased = 1 - (1 - t) ** STARS_EASE_EXPONENT;
      setValue(Math.round(before + (after - before) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [before, after, unchanged]);

  return (
    <div className="rounded-lg bg-secondary/60 p-3 text-center">
      <div className="num text-3xl text-primary">{value.toLocaleString()}</div>
      <div className="num text-[10px] uppercase tracking-wide text-muted-foreground">
        {unchanged
          ? `estimated stars visible now (${before.toLocaleString()})`
          : `stars visible after retrofit (from ${before.toLocaleString()})`}
      </div>
      {source && (
        <p className="mt-2 text-[10px] leading-snug text-muted-foreground normal-case tracking-normal">
          {source}
        </p>
      )}
    </div>
  );
}
