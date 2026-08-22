"use client";

// The sky is already there. You just cannot see it.
//
// The landing opens on blank cosmos, and moving the cursor uncovers the stars
// it passes over — which is the project's argument stated as an interaction
// rather than a sentence. Nothing is added when you move; the field is drawn
// from the start at zero brightness. The pointer only reveals.
//
// Revealed stars fade back out over a couple of seconds, so the trail behind
// the cursor closes again. That is the part that lands: the sky does not stay
// uncovered.

import { useEffect, useRef } from "react";

/** Stars in the field. Enough to feel continuous, few enough to stay cheap. */
const STAR_COUNT = 900;

/** Reveal radius in CSS pixels. */
const REACH = 190;

/** How fast a revealed star fades back to invisible (per frame, 60fps-ish). */
const FADE = 0.982;

export default function CursorSky() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let stars: { x: number; y: number; r: number; base: number; lit: number }[] = [];

    const build = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      stars = Array.from({ length: STAR_COUNT }, () => {
        // Skewed so most stars are faint and a few are bright — a uniform
        // distribution reads as noise, not as a sky.
        const t = Math.random() ** 2.6;
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          r: 0.5 + t * 1.5,
          base: 0.35 + t * 0.65,
          // Reduced motion gets a dim static field instead of a reveal, so the
          // page still reads as a sky without anything chasing the pointer.
          lit: reduced ? 0.22 : 0,
        };
      });
    };

    build();
    const onResize = () => build();
    window.addEventListener("resize", onResize);

    // Off-screen until the pointer actually arrives, so nothing is lit on load.
    let px = -9999;
    let py = -9999;
    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      px = e.clientX - rect.left;
      py = e.clientY - rect.top;
    };
    const onLeave = () => {
      px = -9999;
      py = -9999;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerleave", onLeave);

    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      ctx.clearRect(0, 0, width, height);

      for (const s of stars) {
        if (!reduced) {
          const dx = s.x - px;
          const dy = s.y - py;
          const d2 = dx * dx + dy * dy;
          if (d2 < REACH * REACH) {
            // Squared falloff: a linear one makes the reveal edge a visible
            // disc, which turns the effect into a torch rather than a sky.
            const t = 1 - Math.sqrt(d2) / REACH;
            s.lit = Math.max(s.lit, t * t);
          }
          s.lit *= FADE;
        }
        if (s.lit < 0.004) continue;

        const a = s.lit * s.base;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(233, 238, 255, ${a})`;
        ctx.fill();

        // A little bloom on the brighter ones, so the field has depth rather
        // than reading as evenly sized dots.
        if (s.base > 0.8 && s.lit > 0.25) {
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r * 3.2, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(160, 210, 255, ${a * 0.14})`;
          ctx.fill();
        }
      }
    };
    draw();

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden
    />
  );
}
