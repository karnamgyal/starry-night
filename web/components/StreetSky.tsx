"use client";

// The sky over one actual street corner, tonight and if the lights were fixed.
//
// Prefers committed zone assets (starry_now / starry_restored) so the demo works
// without the local generator. Falls back to pipeline/serve_starry.py for any
// other clicked point.

import { useCallback, useEffect, useState } from "react";
import PanoramaViewer, {
  type Narration,
  type PanoFixtures,
  type PanoramaBand,
} from "@/components/PanoramaViewer";
import { STARRY_SERVICE_ENABLED, STARRY_SERVICE_URL, zoneDir } from "@/lib/constants";

interface StreetSkyProps {
  lat: number;
  lng: number;
  cityId: string;
  /** Cell / zone id — used to load precomputed panoramas when present. */
  zoneId?: string;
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
  /** Where the generator serves this run's files (absolute when deployed). */
  asset_base?: string;
  skies?: { now: Sky; restored: Sky };
  /** Guided tour, when one has been generated for this spot. */
  narration?: Narration | null;
  /** Committed detector output for this panorama, when present. */
  fixtures?: PanoFixtures | null;
  /** Folder the assets live in, for resolving the audio file. */
  assetBase?: string;
};

type State =
  | { status: "checking" }
  | { status: "offline" }
  | { status: "ready" }
  | { status: "working" }
  | { status: "done"; result: Result }
  | { status: "error"; message: string };

type PanoMeta = {
  centerAltDeg: number;
  vFovDeg: number;
  leftAzimuthDeg: number;
  attribution?: string;
  pano_id?: string;
  date?: string;
};

type StarfieldMeta = {
  bortle?: number;
  skies: {
    now: { limiting_mag: number; drawn: number; hidden: number };
    restored: { limiting_mag: number; drawn: number; hidden: number };
  };
};

async function loadPrecomputed(
  cityId: string,
  zoneId: string,
): Promise<Result | null> {
  const base = zoneDir(cityId, zoneId);
  const [panoRes, starsRes, nowHead, restoredHead] = await Promise.all([
    fetch(`${base}/pano.json`, { cache: "no-cache" }),
    fetch(`${base}/starfield.json`, { cache: "no-cache" }),
    fetch(`${base}/starry_now.jpg`, { method: "HEAD", cache: "no-cache" }),
    fetch(`${base}/starry_restored.jpg`, { method: "HEAD", cache: "no-cache" }),
  ]);

  if (!panoRes.ok || !starsRes.ok || !nowHead.ok || !restoredHead.ok) {
    return null;
  }

  const pano = (await panoRes.json()) as PanoMeta;
  const stars = (await starsRes.json()) as StarfieldMeta;

  // Optional: committed detector output. Read as a plain static file so the
  // markers work on a static deploy with no generator running; the live
  // /detect endpoint remains the fallback for arbitrary clicked points.
  let fixtures: PanoFixtures | null = null;
  try {
    const res = await fetch(`${base}/pano_boxes.json`, { cache: "no-cache" });
    if (res.ok) fixtures = (await res.json()) as PanoFixtures;
  } catch {
    // no detections for this spot
  }

  // Optional: a zone without a narration file simply has no tour button.
  let narration: Narration | null = null;
  try {
    const res = await fetch(`${base}/narration.json`, { cache: "no-cache" });
    if (res.ok) narration = (await res.json()) as Narration;
  } catch {
    // no tour for this spot
  }

  return {
    ok: true,
    cached: true,
    fixtures,
    narration,
    assetBase: base,
    pano: {
      pano_id: pano.pano_id ?? zoneId,
      date: pano.date,
      attribution: pano.attribution,
    },
    cell: { bortle: stars.bortle },
    band: {
      centerAltDeg: pano.centerAltDeg,
      vFovDeg: pano.vFovDeg,
      leftAzimuthDeg: pano.leftAzimuthDeg,
    },
    skies: {
      now: {
        limiting_mag: stars.skies.now.limiting_mag,
        visible: stars.skies.now.drawn,
        occluded: stars.skies.now.hidden,
        url: `${base}/starry_now.jpg`,
      },
      restored: {
        limiting_mag: stars.skies.restored.limiting_mag,
        visible: stars.skies.restored.drawn,
        occluded: stars.skies.restored.hidden,
        url: `${base}/starry_restored.jpg`,
      },
    },
  };
}

export default function StreetSky({
  lat,
  lng,
  cityId,
  zoneId,
  label,
}: StreetSkyProps) {
  const [state, setState] = useState<State>({ status: "checking" });
  const [open, setOpen] = useState(false);
  // Fixture boxes from our detector over the day panorama — arrives after the
  // sky does, and the viewer highlights them in 3D when it lands.
  const [fixtures, setFixtures] = useState<PanoFixtures | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "checking" });
    setOpen(false);

    (async () => {
      if (zoneId) {
        try {
          const pre = await loadPrecomputed(cityId, zoneId);
          if (cancelled) return;
          if (pre?.skies && pre.band) {
            setFixtures(pre.fixtures ?? null);
            setState({ status: "done", result: pre });
            return;
          }
        } catch {
          // fall through to live service
        }
      }

      if (!STARRY_SERVICE_ENABLED) {
        // Deployed build: there is no local generator to reach.
        if (!cancelled) setState({ status: "offline" });
        return;
      }
      try {
        const r = await fetch(`${STARRY_SERVICE_URL}/health`, { cache: "no-store" });
        if (!r.ok) throw new Error("unhealthy");
        if (!cancelled) setState({ status: "ready" });
      } catch {
        if (!cancelled) setState({ status: "offline" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [lat, lng, cityId, zoneId]);

  const generate = useCallback(() => {
    setState({ status: "working" });
    const url =
      `${STARRY_SERVICE_URL}/starry?lat=${lat}&lng=${lng}` +
      `&city=${encodeURIComponent(cityId)}`;
    fetch(url, { cache: "no-store" })
      .then((r) => r.json())
      .then((result: Result) => {
        if (!result.ok || !result.skies || !result.band) {
          setState({
            status: "error",
            message: result.error ?? "generation failed",
          });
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

  if (state.status === "checking") {
    return (
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Stand on this street</h3>
        <p className="text-xs text-muted-foreground">Loading street sky…</p>
      </div>
    );
  }

  if (state.status === "offline") {
    // The generator is a LOCAL tool. On a deployed static build it can never be
    // running, so telling a visitor to start it is both useless and reads as
    // unfinished — the instruction only belongs in front of a developer.
    return (
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Stand on this street</h3>
        <p className="text-xs text-muted-foreground">
          No sky has been built for this corner yet — Street View almost
          certainly covers it, but the panorama is generated on demand and the
          generator is not running. The six surveyed zones each have one ready.
        </p>
        {process.env.NODE_ENV === "development" && (
          <code className="mt-1 block rounded-sm bg-[var(--surface-2)] px-2 py-1 text-[10px]">
            python pipeline/serve_starry.py
          </code>
        )}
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
            type="button"
            onClick={generate}
            className="w-full rounded-md bg-secondary/60 px-3 py-2 text-xs transition-colors hover:bg-secondary"
          >
            Build the real sky over this corner
          </button>
          <p className="text-[10px] text-muted-foreground">
            Stitches a 360° Street View panorama, relights it to night, then
            places the stars actually above this spot. About 40 s the first time.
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
            type="button"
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
            type="button"
            onClick={() => setOpen(true)}
            className="w-full overflow-hidden rounded-lg border border-border/60"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- local static / generated */}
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
            {done.cached ? " · precomputed" : ""}
          </p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="w-full rounded-md bg-secondary/60 px-3 py-2 text-xs transition-colors hover:bg-secondary"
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
          narration={done.narration}
          assetBase={done.assetBase ?? done.asset_base}
          fixtures={fixtures}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
