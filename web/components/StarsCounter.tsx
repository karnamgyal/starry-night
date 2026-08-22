"use client";

// Animated stars-visible counter, e.g. 38 → 2,400 (SPEC §8).
import { useEffect, useState } from "react";
import { STARS_COUNTER_MS, STARS_EASE_EXPONENT } from "@/lib/constants";

interface StarsCounterProps {
  before: number;
  after: number;
}

export default function StarsCounter({ before, after }: StarsCounterProps) {
  const [value, setValue] = useState(before);

  useEffect(() => {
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
  }, [before, after]);

  return (
    <div className="rounded-lg bg-secondary/60 p-3 text-center">
      <div className="num text-3xl text-primary">{value.toLocaleString()}</div>
      <div className="num text-[10px] uppercase tracking-wide text-muted-foreground">
        stars visible after retrofit (from {before.toLocaleString()})
      </div>
    </div>
  );
}
