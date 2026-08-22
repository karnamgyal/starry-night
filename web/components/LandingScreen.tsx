"use client";

// The opening composition.
//
// One large idea holding the page — a planet that runs off the right edge —
// with the information arranged around it rather than tiled into equal cards.
// The orbital geometry is a diagram sitting UNDER the interface: if it is
// noticed before the words, there is too much of it.
//
// Deliberately NOT a hero card on a gradient. Surfaces are opaque, corners are
// small or absent, and the only saturated colour is on the planet itself and
// one action.

import CursorSky from "@/components/CursorSky";
import LandingGlobe from "@/components/LandingGlobe";
import { GLOBAL_LIGHT_STATS } from "@/lib/sources";

interface LandingScreenProps {
  exiting: boolean;
  onExplore: () => void;
}

export default function LandingScreen({ exiting, onExplore }: LandingScreenProps) {
  return (
    <div
      className={`absolute inset-0 z-20 min-h-dvh overflow-hidden bg-[var(--ground)] transition-[opacity,transform] duration-700 ease-in-out ${
        exiting ? "pointer-events-none scale-[1.03] opacity-0" : "scale-100 opacity-100"
      }`}
    >
      <BackdropGeometry />

      {/* The planet is an anchor, not an illustration slotted into a column:
          it is oversized and crosses the right edge on purpose. */}
      <div
        data-globe
        className={`pointer-events-none absolute right-[-22vmin] top-1/2 h-[92vmin] w-[92vmin]
                    -translate-y-1/2 transition-[opacity,transform] duration-1000
                    lg:right-[-14vmin] lg:h-[86vmin] lg:w-[86vmin] ${
                      exiting ? "scale-110 opacity-0" : "scale-100 opacity-100"
                    }`}
        aria-hidden
      >
        <LandingGlobe />
      </div>

      {/* Ground the planet reads against, so it does not float on the void.
          Softened from a solid two-thirds wash: it now only has to seat the
          planet's edge, not blanket the half of the page the copy sits on. */}
      <div
        className="pointer-events-none absolute inset-y-0 left-0 w-[46%]
                   bg-gradient-to-r from-[var(--ground)] via-[var(--ground)]/70 to-transparent"
        aria-hidden
      />

      {/* Blank cosmos until the pointer moves over it. Mounted after the scrim
          so the reveal reaches the whole frame, including behind the copy. */}
      <CursorSky />

      <Nav exiting={exiting} />

      <main className="relative z-10 flex min-h-dvh flex-col justify-center px-8 sm:px-14 lg:px-20">
        <div className="max-w-[36rem]">
          <p
            className={`meta transition-[opacity,transform] duration-700 ${
              exiting ? "translate-y-2 opacity-0" : "translate-y-0 opacity-100"
            }`}
          >
            Orbital survey / VIIRS day-night band
          </p>

          <h1
            className={`display mt-5 text-[clamp(3.2rem,9vw,7rem)] text-foreground
                        transition-[opacity,transform] delay-75 duration-700 ${
                          exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
                        }`}
          >
            STARRY
            <br />
            NIGHT
          </h1>

          <p
            className={`mt-7 max-w-md text-base leading-relaxed text-muted-foreground
                        transition-[opacity,transform] delay-100 duration-700 ${
                          exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
                        }`}
          >
            Light pollution measured from orbit and resolved to the street corner —
            with the sky you have lost, and what it costs to get it back.
          </p>

          <div
            className={`mt-10 flex items-center gap-6 transition-[opacity,transform]
                        delay-150 duration-700 ${
                          exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
                        }`}
          >
            <button
              type="button"
              onClick={onExplore}
              disabled={exiting}
              className="rounded-sm bg-[var(--cyan)] px-7 py-3 text-sm font-medium
                         tracking-wide text-[var(--primary-foreground)]
                         transition-colors hover:bg-[#4af0e1] disabled:opacity-60"
            >
              Explore Toronto
            </button>
            <span className="meta">06 zones surveyed</span>
          </div>

          {/* Technical metadata as a measured row, not three equal cards. */}
          <dl
            className={`mt-14 flex flex-wrap gap-x-12 gap-y-6 border-t border-[var(--border)]
                        pt-7 transition-[opacity,transform] delay-200 duration-700 ${
                          exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
                        }`}
          >
            {GLOBAL_LIGHT_STATS.map((stat) => (
              <div key={stat.value}>
                <dt className="meta">{stat.label}</dt>
                <dd className="num mt-2 text-2xl text-foreground">{stat.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      </main>
    </div>
  );
}

function Nav({ exiting }: { exiting: boolean }) {
  return (
    <nav
      className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between
                  px-8 py-7 sm:px-14 lg:px-20 transition-opacity duration-700 ${
                    exiting ? "opacity-0" : "opacity-100"
                  }`}
    >
      <span className="meta text-foreground">Starry Night</span>
      <div className="hidden items-center gap-10 sm:flex">
        <span className="meta">Survey</span>
        <span className="meta">Method</span>
        <span className="meta">Sources</span>
      </div>
      <span className="meta">43.65°N 79.38°W</span>
    </nav>
  );
}

/**
 * Concentric arcs, dotted paths and coordinate ticks — an astronomical diagram
 * printed beneath the interface. Everything here is at or below 14% opacity
 * and turns over minutes, so it registers as texture rather than decoration.
 */
function BackdropGeometry() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 1600 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden
    >
      {/* Concentric system centred on the planet. */}
      <g style={{ transformOrigin: "1180px 450px" }} className="orbit-slower">
        <circle cx="1180" cy="450" r="600" className="orbit-line" />
        <circle cx="1180" cy="450" r="470" className="orbit-dotted" />
      </g>
      <g style={{ transformOrigin: "1180px 450px" }} className="orbit-reverse">
        <circle cx="1180" cy="450" r="340" className="orbit-line" />
        {/* A single marker on one ring, so the rotation is perceptible without
            anything appearing to blink. */}
        <circle cx="1180" cy="110" r="3.5" fill="var(--cyan)" opacity="0.5" />
      </g>

      {/* One accented arc, crossing the composition rather than enclosing it. */}
      <path
        d="M -100 760 A 900 900 0 0 1 1180 -140"
        className="orbit-line-accent"
        opacity="0.5"
      />

      {/* Coordinate ticks down the left margin: technical, quiet, unlabelled
          except at the ends. */}
      <g opacity="0.5">
        {Array.from({ length: 9 }, (_, i) => (
          <line
            key={i}
            x1="64"
            x2={i % 4 === 0 ? 88 : 76}
            y1={150 + i * 75}
            y2={150 + i * 75}
            stroke="rgb(255 255 255 / 0.14)"
            strokeWidth="1"
          />
        ))}
      </g>
    </svg>
  );
}
