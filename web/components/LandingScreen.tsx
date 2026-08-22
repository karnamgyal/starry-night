"use client";

import LandingGlobe from "@/components/LandingGlobe";
import { GLOBAL_LIGHT_STATS } from "@/lib/sources";

interface LandingScreenProps {
  exiting: boolean;
  onExplore: () => void;
}

export default function LandingScreen({ exiting, onExplore }: LandingScreenProps) {
  return (
    <div
      className={`absolute inset-0 z-20 grid min-h-dvh bg-[#050814] transition-[opacity,transform] duration-700 ease-in-out lg:grid-cols-2 ${
        exiting
          ? "pointer-events-none scale-[1.04] opacity-0"
          : "scale-100 opacity-100"
      }`}
    >
      <section className="relative z-10 flex flex-col justify-center px-8 py-14 sm:px-14 lg:px-16">
        <h1
          className={`text-5xl font-semibold tracking-tight text-white transition-[opacity,transform] delay-75 duration-700 sm:text-6xl ${
            exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
          }`}
        >
          Starry Night
        </h1>
        <p
          className={`mt-4 max-w-md text-lg text-white/80 transition-[opacity,transform] delay-100 duration-700 ${
            exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
          }`}
        >
          Worldwide light pollution, mapped block by block.
        </p>
        <button
          type="button"
          onClick={onExplore}
          disabled={exiting}
          className={`mt-10 inline-flex w-fit rounded-lg bg-primary px-8 py-3.5 text-base font-medium text-primary-foreground transition-[opacity,transform] delay-150 duration-700 hover:opacity-90 disabled:opacity-60 ${
            exiting ? "translate-y-3 opacity-0" : "translate-y-0 opacity-100"
          }`}
        >
          Explore Toronto
        </button>
      </section>

      <section className="relative flex flex-col items-center justify-center gap-5 px-6 py-10 sm:gap-6 lg:min-h-dvh lg:px-10 lg:py-12">
        <div
          className={`w-full max-w-md transition-[opacity,transform] duration-700 ${
            exiting ? "translate-y-2 opacity-0" : "translate-y-0 opacity-100"
          }`}
        >
          <p className="num mb-3 text-center text-[11px] uppercase tracking-widest text-white/45">
            Global light pollution
          </p>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {GLOBAL_LIGHT_STATS.map((stat) => (
              <div
                key={stat.value}
                className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-3 text-center sm:px-3"
              >
                <p className="num text-lg font-medium text-white sm:text-xl">{stat.value}</p>
                <p className="mt-1 text-[10px] leading-snug text-white/60 sm:text-xs">
                  {stat.label}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div
          className={`relative aspect-square w-full max-w-[260px] overflow-visible p-3 transition-[opacity,transform] duration-700 sm:max-w-[300px] lg:max-w-[min(34vw,360px)] ${
            exiting ? "scale-110 opacity-0" : "scale-100 opacity-100"
          }`}
        >
          <LandingGlobe />
        </div>

        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-20 bg-gradient-to-r from-[#050814] to-transparent lg:w-28"
          aria-hidden
        />
      </section>
    </div>
  );
}
