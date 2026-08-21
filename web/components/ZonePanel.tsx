"use client";

// State 3 (SPEC §8): right panel that slides in on cell click. Everything it
// shows comes from loadZone(); media that's missing is simply not rendered.
import { useEffect, useState } from "react";
import BeforeAfter from "@/components/BeforeAfter";
import FixtureBreakdown from "@/components/FixtureBreakdown";
import SavingsCard from "@/components/SavingsCard";
import StarsCounter from "@/components/StarsCounter";
import Timelapse from "@/components/Timelapse";
import { Badge } from "@/components/ui/badge";
import { PANEL_WIDTH_PX } from "@/lib/constants";
import { loadZone } from "@/lib/data";
import type { CellProperties, Zone, ZoneSummary } from "@/lib/schemas";

interface ZonePanelProps {
  cityId: string;
  cell: CellProperties;
  topZones: ZoneSummary[];
  onClose: () => void;
}

type PanelState =
  | { status: "loading" }
  | { status: "loaded"; zone: Zone }
  | { status: "unanalyzed" }
  | { status: "error"; message: string };

export default function ZonePanel({
  cityId,
  cell,
  topZones,
  onClose,
}: ZonePanelProps) {
  const [state, setState] = useState<PanelState>({ status: "loading" });

  const summary: ZoneSummary =
    topZones.find((z) => z.id === cell.id) ?? {
      id: cell.id,
      name: `Cell ${cell.id}`,
      rank: cell.rank,
      tier: cell.tier,
      severity: cell.severity,
      bortle: cell.bortle,
      stars_visible: cell.stars_visible,
      center: cell.center,
      growth_pct_yr: cell.growth_pct_yr,
    };

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    loadZone(cityId, summary)
      .then((zone) => {
        if (cancelled) return;
        setState(zone ? { status: "loaded", zone } : { status: "unanalyzed" });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: err instanceof Error ? err.message : "failed to load zone",
        });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- summary derives from cell.id
  }, [cityId, cell.id]);

  return (
    <aside
      className="absolute inset-y-0 right-0 z-20 overflow-y-auto border-l bg-card p-6 animate-in slide-in-from-right duration-300"
      style={{ width: PANEL_WIDTH_PX }}
    >
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl">{summary.name}</h2>
          <div className="mt-1 flex items-center gap-2">
            <Badge variant="default" className="num">
              #{summary.rank}
            </Badge>
            <span className="num text-xs text-muted-foreground">
              tier {summary.tier} · Bortle {summary.bortle}
              {summary.growth_pct_yr !== undefined &&
                ` · ${summary.growth_pct_yr > 0 ? "▲" : "▼"} ${Math.abs(summary.growth_pct_yr)}%/yr`}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="rounded-lg px-2 py-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          ✕
        </button>
      </div>

      {state.status === "loading" && (
        <p className="text-sm text-muted-foreground">Loading zone…</p>
      )}

      {state.status === "unanalyzed" && (
        <p className="text-sm text-muted-foreground">
          No street-level analysis for this cell yet — the top {topZones.length}{" "}
          zones have full fixture, savings, and imagery data. Click one from the
          list or the brightest cells on the map.
        </p>
      )}

      {state.status === "error" && (
        <p className="text-sm text-destructive">{state.message}</p>
      )}

      {state.status === "loaded" && <ZoneContent zone={state.zone} />}
    </aside>
  );
}

function ZoneContent({ zone }: { zone: Zone }) {
  const { fixtures, savings, diagnosis, media } = zone;
  return (
    <div className="space-y-6">
      {media.streetview.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Street View samples</h3>
          <div className="grid grid-cols-5 gap-2">
            {media.streetview.map((url, i) => (
              // eslint-disable-next-line @next/next/no-img-element -- local static thumbs
              <img
                key={url}
                src={url}
                alt={`Street View sample ${i + 1}: ${fixtures.per_image[i]?.label ?? ""}`}
                title={fixtures.per_image[i]?.label}
                className="aspect-square rounded-lg object-cover"
              />
            ))}
          </div>
          <div className="num flex justify-between text-[10px] text-muted-foreground">
            {fixtures.per_image.map((p) => (
              <span key={p.file}>{p.label.slice(0, 6)}</span>
            ))}
          </div>
        </div>
      )}

      <FixtureBreakdown fixtures={fixtures} />
      <SavingsCard savings={savings} />

      <div className="space-y-2">
        <h3 className="text-base">{diagnosis.headline}</h3>
        <p className="text-sm text-muted-foreground">{diagnosis.cause}</p>
        <p className="text-sm">{diagnosis.fix}</p>
        <p className="text-xs italic text-muted-foreground">{diagnosis.caveat}</p>
      </div>

      {media.before && media.after && (
        <BeforeAfter beforeUrl={media.before} afterUrl={media.after} />
      )}
      {media.timelapse && <Timelapse src={media.timelapse} />}

      <StarsCounter before={savings.stars_before} after={savings.stars_after} />
    </div>
  );
}
