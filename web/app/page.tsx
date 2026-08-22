"use client";

import { useCallback, useState } from "react";
import LandingScreen from "@/components/LandingScreen";
import TorontoDemo from "@/components/TorontoDemo";

type Phase = "landing" | "entering" | "map";

export default function HomePage() {
  const [phase, setPhase] = useState<Phase>("landing");

  const explore = useCallback(() => {
    if (phase !== "landing") return;
    setPhase("entering");
    window.setTimeout(() => setPhase("map"), 750);
  }, [phase]);

  const goHome = useCallback(() => {
    setPhase("landing");
  }, []);

  return (
    <main className="relative h-dvh w-dvw overflow-hidden bg-[#050814]">
      {/* Map preloads under the landing overlay so enter feels instant. */}
      <TorontoDemo
        visible={phase !== "landing"}
        active={phase === "map"}
        playEnter={phase === "entering"}
        onGoHome={goHome}
      />

      {phase !== "map" && (
        <LandingScreen exiting={phase === "entering"} onExplore={explore} />
      )}
    </main>
  );
}
