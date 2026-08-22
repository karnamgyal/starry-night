"use client";

import { useRouter } from "next/navigation";
import TorontoDemo from "@/components/TorontoDemo";

/** Direct link to the demo — skips landing, still plays the city fly-in. */
export default function TorontoPage() {
  const router = useRouter();

  return (
    <main className="relative h-dvh w-dvw overflow-hidden">
      <TorontoDemo
        visible
        active
        playEnter
        onGoHome={() => router.push("/")}
      />
    </main>
  );
}
