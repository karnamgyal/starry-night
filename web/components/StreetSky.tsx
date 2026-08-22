"use client";

// The sky over one actual street corner, tonight and if the lights were fixed.
//
// Both skies come from the same Street View panorama, the same instant, and the
// same star catalogue; the only difference between them is the naked-eye
// limiting magnitude measured for this cell. So the toggle in the viewer is not
// an artist's impression of light pollution -- it IS the light pollution,
// isolated from everything else.
//
// Generation runs in a local service (pipeline/serve_starry.py) rather than a
// Next.js route, because next.config.ts sets `output: "export"` and the site
// must stay buildable as static files. When that service is not running this
// component says so; the rest of the map is unaffected.

import { useCallback, useEffect, useState } from "react";
import PanoramaViewer, {
  type PanoFixtures,
  type PanoramaBand,
} from "@/components/PanoramaViewer";
import { STARRY_SERVICE_URL } from "@/lib/constants";

interface StreetSkyProps {
  lat: number;
  lng: number;
  cityId: string;
  label: string;
}

type Sky = { limiting_mag: number; visible: number; occluded: number; url: string };
type Result = {
  ok: boolean;
  error?: string;
  cached?: boolean;
  pano?: { pano_id: string; date?: string; attribution?: string };
  pano_url?: string;
  cell?: { bortle?: number };
  band?: PanoramaBand;
  skies?: { now: Sky; restored: Sky };
};

type State =
  | { status: "checking" }
  | { status: "offline" }
  | { status: "ready" }
  | { status: "working" }
  | { status: "done"; result: Result }
  | { status: "error"; message: string };

export default function StreetSky({ lat, lng, cityId, label }: StreetSkyProps) {
  const [state, setState] = useState<State>({ status: "checking" });
  const [open, setOpen] = useState(false);
  // Fixture boxes from our detector over the day panorama — arrives after the
  // sky does, and the viewer highlights them in 3D when it lands.
  const [fixtures, setFixtures] = useState<PanoFixtures | null>(null);

  // Is the generator running at all? Checked per selection so the button never
  // promises something that cannot happen.
  useEffect(() => {
    let cancelled = false;
    setState({ status: "checking" });
    setOpen(false);
    fetch(`${STARRY_SERVICE_URL}/health`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("unhealthy"))))
      .then(() => !cancelled && setState({ status: "ready" }))
      .catch(() => !cancelled && setState({ status: "offline" }));
    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  const generate = useCallback(() => {
    setState({ status: "working" });
    const url = `${STARRY_SERVICE_URL}/starry?lat=${lat}&lng=${lng}`
      + `&city=${encodeURIComponent(cityId)}`;
    fetch(url, { cache: "no-store" })
      .then((r) => r.json())
      .then((result: Result) => {
        if (!result.ok || !result.skies || !result.band) {
          setState({ status: "error", message: result.error ?? "generation failed" });
          return;
        }
        setState({ status: "done", result });
        setOpen(true); // the point of pressing the button is to look at it
        // Kick off fixture detection on the day pano (non-blocking).
        setFixtures(null);
        if (result.pano_url) {
          fetch(`${STARRY_SERVICE_URL}/detect?pano=${encodeURIComponent(result.pano_url)}`,
            { cache: "no-store" })
            .then((r) => r.json())
            .then((d: PanoFixtures & { ok: boolean }) =>
              d.ok && setFixtures({ w: d.w, h: d.h, boxes: d.boxes }))
            .catch(() => setFixtures(null));
        }
      })
      .catch((err: Error) => setState({ status: "error", message: err.message }));
  }, [lat, lng, cityId]);

  if (state.status === "checking") return null;

  if (state.status === "offline") {
    return (
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Stand on this street</h3>
        <p className="text-xs text-muted-foreground">
          Start the generator to build a 360° night panorama for this spot:
        </p>
        <code className="block rounded bg-secondary/60 px-2 py-1 text-[10px]">
          python pipeline/serve_starry.py
        </code>
      </div>
    );
  }

  const done = state.status === "done" ? state.result : null;

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">Stand on this street</h3>

      {state.status === "ready" && (
        <>
          <button
            onClick={generate}
            className="w-full rounded-md bg-secondary/60 px-3 py-2 text-xs
                       hover:bg-secondary transition-colors"
          >
            Build the real sky over this corner
          </button>
          <p className="text-[10px] text-muted-foreground">
            Stitches a 360° Street View panorama, relights it to night, then places
            the stars actually above this spot. About 40 s the first time.
          </p>
        </>
      )}

      {state.status === "working" && (
        <p className="text-xs text-muted-foreground">
          Building the panorama, relighting it, placing the stars…
        </p>
      )}

      {state.status === "error" && (
        <>
          <p className="text-xs text-muted-foreground">
            Could not build it here: {state.message}
          </p>
          <button
            onClick={generate}
            className="text-[10px] text-muted-foreground underline"
          >
            try again
          </button>
        </>
      )}

      {done?.skies && done.band && (
        <>
          <button
            onClick={() => setOpen(true)}
            className="w-full overflow-hidden rounded-lg border border-border/60"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- locally generated */}
            <img
              src={done.skies.restored.url}
              alt="360° night panorama of this corner"
              className="h-24 w-full object-cover"
            />
          </button>
          <p className="num text-[10px] text-muted-foreground">
            {done.skies.now.visible} stars tonight
            {" · "}
            {done.skies.restored.visible} if the lights were shielded
            {done.cell?.bortle ? ` · Bortle ${done.cell.bortle}` : ""}
          </p>
          <button
            onClick={() => setOpen(true)}
            className="w-full rounded-md bg-secondary/60 px-3 py-2 text-xs
                       hover:bg-secondary transition-colors"
          >
            Look around ↗
          </button>
        </>
      )}

      {open && done?.skies && done.band && (
        <PanoramaViewer
          nowUrl={done.skies.now.url}
          restoredUrl={done.skies.restored.url}
          band={done.band}
          nowStars={done.skies.now.visible}
          restoredStars={done.skies.restored.visible}
          label={label}
          attribution={done.pano?.attribution}
          fixtures={fixtures}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
