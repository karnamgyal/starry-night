"use client";

// The sky is already there. You just cannot see it.
//
// The landing opens on blank cosmos, and moving the cursor uncovers the sky it
// passes over — stars, and the Milky Way band running across the frame. That is
// the project's argument stated as an interaction rather than a sentence:
// nothing is created by moving, the field is drawn from the first frame at zero
// brightness and the pointer only lifts it.
//
// Revealed sky fades back out behind the cursor, so it never stays uncovered.

import { useEffect, useRef } from "react";

/** Stars in the field. Dense enough that a sweep uncovers a sky, not a scatter. */
const STAR_COUNT = 2600;

/** Reveal radius in CSS pixels. Large — this is a window onto the sky, not a torch. */
const REACH = 340;

/** Per-frame decay of a revealed star. Slow enough to leave a real wake. */
const FADE = 0.9935;

/** Milky Way: a diagonal band of dense faint stars plus a soft glow. */
const BAND_TILT = -0.42;      // radians, so it crosses the composition
const BAND_HALF_WIDTH = 0.17; // fraction of the diagonal

type Star = {
  x: number; y: number; r: number;
  base: number; lit: number;
  tint: string;
};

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
    let stars: Star[] = [];
    let clouds: { x: number; y: number; r: number; lit: number }[] = [];

    // The Earth occupies a disc on the right. Stars belong BEHIND it, but this
    // canvas has to sit above the scrim for the reveal to reach the copy — so
    // rather than reorder the layers, the field simply keeps clear of the
    // planet. Measured from the element so it tracks the responsive size.
    let globe = { x: 0, y: 0, r: 0 };
    const findGlobe = () => {
      const el = document.querySelector("[data-globe]");
      if (!el) { globe = { x: 0, y: 0, r: 0 }; return; }
      const g = el.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      globe = {
        x: g.left + g.width / 2 - c.left,
        y: g.top + g.height / 2 - c.top,
        // The sphere is inscribed in its square container, plus the glow shell.
        r: Math.min(g.width, g.height) / 2 * 0.94,
      };
    };

    /** Distance from the Milky Way's centre line, 0 at the spine, 1 at the edge. */
    const bandDistance = (x: number, y: number) => {
      const cx = width / 2;
      const cy = height / 2;
      const dx = x - cx;
      const dy = y - cy;
      // Perpendicular distance to a line through centre at BAND_TILT.
      const perp = Math.abs(-Math.sin(BAND_TILT) * dx + Math.cos(BAND_TILT) * dy);
      return perp / (Math.hypot(width, height) * BAND_HALF_WIDTH);
    };

    const build = () => {
      findGlobe();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      stars = [];
      for (let i = 0; i < STAR_COUNT * 2 && stars.length < STAR_COUNT; i++) {
        // Two thirds scattered, one third crowded into the galactic band, which
        // is what makes crossing it feel like finding something.
        const inBand = i % 3 === 0;
        let x = Math.random() * width;
        let y = Math.random() * height;
        if (inBand) {
          for (let tries = 0; tries < 12 && bandDistance(x, y) > 1; tries++) {
            x = Math.random() * width;
            y = Math.random() * height;
          }
        }
        // Skewed so most stars are faint and a few blaze; uniform reads as noise.
        if (globe.r > 0 && Math.hypot(x - globe.x, y - globe.y) < globe.r) {
          continue;            // behind the Earth: not our sky to reveal
        }
        const t = Math.random() ** 2.4;
        const warm = Math.random() < 0.18;
        stars.push({
          x, y,
          r: 0.6 + t * 2.4,
          base: 0.5 + t * 0.5,
          lit: reduced ? 0.3 : 0,
          tint: warm ? "255, 214, 170" : t > 0.7 ? "198, 224, 255" : "236, 242, 255",
        });
      }

      // Soft galactic glow, as a handful of large blobs along the spine.
      clouds = [];
      const diag = Math.hypot(width, height);
      for (let i = 0; i < 14; i++) {
        const t = (i / 13 - 0.5) * diag * 0.95;
        const cx = width / 2 + Math.cos(BAND_TILT) * t + (Math.random() - 0.5) * 90;
        const cy = height / 2 + Math.sin(BAND_TILT) * t + (Math.random() - 0.5) * 90;
        const cr = 150 + Math.random() * 190;
        // Skip glow blobs whose bulk would wash over the planet.
        if (globe.r > 0 && Math.hypot(cx - globe.x, cy - globe.y) < globe.r + cr * 0.35) {
          continue;
        }
        clouds.push({ x: cx, y: cy, r: cr, lit: reduced ? 0.18 : 0 });
      }
    };

    build();
    const onResize = () => build();
    window.addEventListener("resize", onResize);

    // Off-screen until the pointer arrives, so nothing is lit on load.
    let px = -99999;
    let py = -99999;
    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      px = e.clientX - rect.left;
      py = e.clientY - rect.top;
    };
    const onLeave = () => { px = -99999; py = -99999; };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerleave", onLeave);

    const reachSq = REACH * REACH;
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      ctx.clearRect(0, 0, width, height);
      // Additive: overlapping glows sum the way light does. This is what turns
      // a field of dots into something that reads as luminous.
      ctx.globalCompositeOperation = "lighter";

      // Galactic glow first, so stars sit on top of it.
      for (const c of clouds) {
        if (!reduced) {
          const d2 = (c.x - px) ** 2 + (c.y - py) ** 2;
          if (d2 < (REACH * 1.5) ** 2) {
            const t = 1 - Math.sqrt(d2) / (REACH * 1.5);
            c.lit = Math.max(c.lit, t * t);
          }
          c.lit *= FADE;
        }
        if (c.lit < 0.01) continue;
        const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, c.r);
        g.addColorStop(0, `rgba(126, 148, 224, ${c.lit * 0.2})`);
        g.addColorStop(1, "rgba(126, 148, 224, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const s of stars) {
        if (!reduced) {
          const d2 = (s.x - px) ** 2 + (s.y - py) ** 2;
          if (d2 < reachSq) {
            // Squared falloff: linear leaves a visible disc edge chasing the
            // cursor, which reads as a torch instead of a sky.
            const t = 1 - Math.sqrt(d2) / REACH;
            s.lit = Math.max(s.lit, t * t);
          }
          s.lit *= FADE;
        }
        if (s.lit < 0.006) continue;

        const a = s.lit * s.base;

        // Halo, then core. The halo is what makes a bright star feel bright
        // rather than merely large.
        const halo = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 7);
        halo.addColorStop(0, `rgba(${s.tint}, ${a * 0.5})`);
        halo.addColorStop(1, `rgba(${s.tint}, 0)`);
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 7, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${s.tint}, ${Math.min(1, a * 1.25)})`;
        ctx.fill();
      }

      ctx.globalCompositeOperation = "source-over";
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
