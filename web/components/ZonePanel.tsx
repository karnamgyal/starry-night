"use client";

// State 3 (SPEC §8): right panel that slides in on cell click. Street-level
// analysis still comes from loadZone(); Duriscoe metrics are computed live
// from the cell center via viirs_duriscoe.server.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import BeforeAfter from "@/components/BeforeAfter";
import StreetSky from "@/components/StreetSky";
import FixtureBreakdown from "@/components/FixtureBreakdown";
import SavingsCard from "@/components/SavingsCard";
import Timelapse from "@/components/Timelapse";
import { Badge } from "@/components/ui/badge";
import { DURISCOE_SOURCES, NELM_SOURCE, SAVINGS_SOURCES } from "@/lib/sources";
import {
  BOX_STROKE_SHIELDED,
  BOX_STROKE_UNSHIELDED,
  NUMBER_LOCALE,
  NUMBER_MAX_DECIMALS,
  OBSERVED_YEAR_END,
  SKYGLOW_ENABLED,
  PANEL_WIDTH_PX,
  SV_IMG_SIZE_PX,
} from "@/lib/constants";
import { fetchSkyglow, loadZone } from "@/lib/data";
import { liveDiagnosisCopy } from "@/lib/diagnosisLive";
import { estimateCellPoleCount } from "@/lib/lampIntensity";
import { radianceForYear } from "@/lib/radiance";
import { computeSavings } from "@/lib/savings";
import type {
  CellProperties,
  City,
  Skyglow,
  StreetlightsGeoJSON,
  Zone,
  ZoneSummary,
} from "@/lib/schemas";

interface ZonePanelProps {
  cityId: string;
  city: City | null;
  cell: CellProperties;
  streetlights: StreetlightsGeoJSON | null;
  topZones: ZoneSummary[];
  year: number | null;
  onClose: () => void;
}

type PanelState =
  | { status: "loading" }
  | { status: "loaded"; zone: Zone }
  | { status: "unanalyzed" }
  | { status: "error"; message: string };

type SkyglowState =
  | { status: "loading" }
  | { status: "loaded"; skyglow: Skyglow }
  | { status: "error"; message: string };

function fmt(n: number, digits = NUMBER_MAX_DECIMALS): string {
  return n.toLocaleString(NUMBER_LOCALE, {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  });
}

export default function ZonePanel({
  cityId,
  city,
  cell,
  streetlights,
  topZones,
  year,
  onClose,
}: ZonePanelProps) {
  const [state, setState] = useState<PanelState>({ status: "loading" });
  const [skyglow, setSkyglow] = useState<SkyglowState>({ status: "loading" });

  const [lng, lat] = cell.center;
  const vnl = radianceForYear(cell, year);

  // Whether this cell is one of the surveyed zones. Everything street-level —
  // fixtures, savings, panorama, narration — exists only for those.
  const surveyed = topZones.some((z) => z.id === cell.id);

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
    if (!surveyed) {
      setState({ status: "unanalyzed" });
      return;
    }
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
  }, [cityId, cell.id, surveyed]);

  useEffect(() => {
    let cancelled = false;
    if (!SKYGLOW_ENABLED) {
      setSkyglow({ status: "error", message: "live metrics not configured" });
      return;
    }
    setSkyglow({ status: "loading" });
    fetchSkyglow(lat, lng, undefined, year)
      .then((result) => {
        if (cancelled) return;
        setSkyglow({ status: "loaded", skyglow: result });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSkyglow({
          status: "error",
          message:
            err instanceof Error
              ? err.message
              : "Duriscoe skyglow request failed",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [lat, lng, year]);

  return (
    <aside
      className="zone-panel panel-edge absolute inset-y-0 right-0 z-20 overflow-y-auto p-7 animate-in slide-in-from-right duration-300"
      style={{ width: PANEL_WIDTH_PX }}
    >
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl">{summary.name}</h2>
          <div className="mt-1 flex items-center gap-2">
            <Badge variant="default" className="num">
              #{summary.rank}
            </Badge>
            <span className="num text-sm text-muted-foreground">
              {lat.toFixed(5)}°N, {Math.abs(lng).toFixed(5)}°W
            </span>
          </div>
          <div className="num mt-1 text-sm text-muted-foreground">
            {skyglow.status === "loaded" ? (
              <>
                Duriscoe ALR {fmt(skyglow.skyglow.alr, 2)}
                {" · "}Bortle {skyglow.skyglow.bortle_class}
                {" · "}NELM {fmt(skyglow.skyglow.nelm_crumey, 2)}
              </>
            ) : (
              <>
                {vnl.label} {fmt(vnl.value)} nW
                {cell.growth_pct_yr !== undefined &&
                  ` · ${cell.growth_pct_yr > 0 ? "▲" : "▼"} ${Math.abs(cell.growth_pct_yr)}%/yr`}
              </>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
          >
            Export one-pager
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="rounded-lg px-2 py-1 text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
          >
            ✕
          </button>
        </div>
      </div>

      <SkyglowBlock state={skyglow} year={year} />

      {/* Available for ANY clicked point, not just the pre-rendered zones:
          the panorama and the star field are generated on demand. */}
      <div className="mt-6">
        <StreetSky
          lat={lat}
          lng={lng}
          cityId={cityId}
          zoneId={surveyed ? cell.id : undefined}
          label={summary.name}
        />
      </div>

      {state.status === "loading" && (
        <p className="mt-6 text-sm text-muted-foreground">Loading zone…</p>
      )}

      {state.status === "unanalyzed" && (
        <p className="mt-6 text-sm text-muted-foreground">
          No street-level analysis for this cell yet. {topZones.length} surveyed
          zones have full fixture, savings and imagery data — pick the featured
          corner, or one of the brightest cells on the map.
        </p>
      )}

      {state.status === "error" && (
        <p className="mt-6 text-sm text-destructive">{state.message}</p>
      )}

      {state.status === "loaded" && (
        <ZoneContent
          zone={state.zone}
          cell={cell}
          city={city}
          streetlights={streetlights}
          name={summary.name}
          vnl={vnl}
          skyglow={skyglow.status === "loaded" ? skyglow.skyglow : null}
        />
      )}
    </aside>
  );
}

function Lightbox({
  url,
  label,
  boxes,
  onClose,
}: {
  url: string;
  label: string;
  boxes: Array<{ xyxy: [number, number, number, number]; label: string; label3: string; confidence: number }>;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid cursor-zoom-out place-items-center bg-black/85 p-6"
      onClick={onClose}
    >
      <div
        className="relative max-h-[90vh] max-w-[90vh] cursor-default"
        onClick={(e) => e.stopPropagation()}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- local static image */}
        <img src={url} alt={label} className="max-h-[85vh] w-auto rounded-lg" />
        {boxes.map((box, j) => {
          const [x1, y1, x2, y2] = box.xyxy;
          const stroke =
            box.label === "unshielded" ? BOX_STROKE_UNSHIELDED : BOX_STROKE_SHIELDED;
          return (
            <div
              key={j}
              className="pointer-events-none absolute rounded-sm border-2"
              style={{
                left: `${(x1 / SV_IMG_SIZE_PX) * 100}%`,
                top: `${(y1 / SV_IMG_SIZE_PX) * 100}%`,
                width: `${((x2 - x1) / SV_IMG_SIZE_PX) * 100}%`,
                height: `${((y2 - y1) / SV_IMG_SIZE_PX) * 100}%`,
                borderColor: stroke,
              }}
            >
              <span
                className="num absolute -top-5 left-0 whitespace-nowrap text-xs"
                style={{ color: stroke }}
              >
                {box.label3} {(box.confidence * 100).toFixed(0)}%
              </span>
            </div>
          );
        })}
        <p className="num mt-2 text-center text-xs text-white/70">{label}</p>
      </div>
    </div>,
    document.body,
  );
}

const DURISCOE_GLOSSARY: Array<{ term: string; meaning: string }> = [
  {
    term: "ALR",
    meaning: "Artificial Light Ratio — how much of the sky glow is man-made vs natural.",
  },
  {
    term: "Table 3 class",
    meaning: "Duriscoe sky-quality label (Excellent → Severe) from ALR bands in the 2018 paper.",
  },
  {
    term: "ASLa",
    meaning: "Artificial all-sky luminance in μcd/m² — brighter = more washed-out sky.",
  },
  {
    term: "μ all-sky",
    meaning: "All-sky surface brightness in mag/arcsec² — higher number = darker sky.",
  },
  {
    term: "NELM",
    meaning: "Naked-Eye Limiting Magnitude — faintest star you can see; higher is better.",
  },
  {
    term: "Bortle",
    meaning: "1–9 sky darkness scale. 1 = pristine dark; 8–9 = bright city sky.",
  },
  {
    term: "Table 3 NELM",
    meaning: "Expected NELM range for this Table 3 class in Duriscoe’s calibration table.",
  },
  {
    term: "Radius",
    meaning: "Neighborhood radius (km) of VIIRS cells summed into the Duriscoe integral.",
  },
];


/**
 * The measured sky over this cell, with its jargon explained on demand.
 *
 * Every row is a term someone would otherwise have to look up — ALR, ASLa,
 * Table 3 class — so the panel carries its own glossary rather than assuming
 * the reader already speaks Duriscoe. Collapsed by default: the numbers are
 * the point, the definitions are there when they are not.
 */
function SkyglowBlock({
  state,
  year,
}: {
  state: SkyglowState;
  year: number | null;
}) {
  const [showInfo, setShowInfo] = useState(false);
  const yearLabel = year ?? OBSERVED_YEAR_END;

  return (
    <section className="panel-inset space-y-4 rounded-sm p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-foreground">Duriscoe sky glow</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {yearLabel <= OBSERVED_YEAR_END ? "Observed" : "Forecast"} {yearLabel}{" "}
            VNL → Duriscoe (3 km)
          </p>
        </div>
        {state.status === "loaded" && (
          <button
            type="button"
            onClick={() => setShowInfo((v) => !v)}
            aria-expanded={showInfo}
            className="shrink-0 rounded-sm border border-[var(--border)] px-2.5 py-1
                       text-[11px] text-muted-foreground transition-colors
                       hover:border-[var(--line-firm)] hover:text-foreground"
          >
            {showInfo ? "Hide info" : "What is this?"}
          </button>
        )}
      </div>

      {state.status === "loading" && (
        <p className="text-xs text-muted-foreground">
          Recomputing Duriscoe for {yearLabel}…
        </p>
      )}

      {/* The API is optional. A visitor cannot start it, so the developer hint
          stays behind NODE_ENV — same rule as the panorama generator. */}
      {state.status === "error" && (
        <p className="text-xs text-muted-foreground">
          Live metrics unavailable for this cell.
          {process.env.NODE_ENV === "development" && (
            <span className="mt-1 block">
              Start the API: <code className="num">python -m viirs_duriscoe.server</code>
            </span>
          )}
        </p>
      )}

      {state.status === "loaded" && (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Metric label="ALR" value={fmt(state.skyglow.alr, 2)} />
            <Metric label="Table 3 class" value={state.skyglow.class} />
            <Metric
              label="ASLa"
              value={`${fmt(state.skyglow.asl_artificial_ucd_m2, 0)} μcd/m²`}
            />
            <Metric label="μ all-sky" value={`${fmt(state.skyglow.mu_allsky, 2)} mag/″²`} />
            <Metric label="NELM" value={fmt(state.skyglow.nelm_crumey, 2)} />
            <Metric label="Bortle" value={String(state.skyglow.bortle_class)} />
            {state.skyglow.table3_nelm_lo != null &&
              state.skyglow.table3_nelm_hi != null && (
                <Metric
                  label="Table 3 NELM"
                  value={`${fmt(state.skyglow.table3_nelm_lo, 1)}–${fmt(state.skyglow.table3_nelm_hi, 1)}`}
                />
              )}
            <Metric label="Radius" value={`${fmt(state.skyglow.radius_km, 0)} km`} />
            {state.skyglow.place && (
              <div className="col-span-2">
                <dt className="meta">Place</dt>
                <dd className="mt-1.5 text-sm text-foreground">{state.skyglow.place}</dd>
              </div>
            )}
          </dl>

          {showInfo && (
            <table className="w-full border-collapse text-left">
              <thead>
                <tr>
                  <th className="meta border-b border-[var(--border)] py-2 pr-4 font-normal">
                    Metric
                  </th>
                  <th className="meta border-b border-[var(--border)] py-2 font-normal">
                    Meaning
                  </th>
                </tr>
              </thead>
              <tbody>
                {DURISCOE_GLOSSARY.map((row) => (
                  <tr key={row.term} className="align-top">
                    <td className="num whitespace-nowrap border-b border-[var(--border)]
                                   py-2.5 pr-4 text-xs text-foreground">
                      {row.term}
                    </td>
                    <td className="border-b border-[var(--border)] py-2.5 text-xs
                                   leading-relaxed text-muted-foreground">
                      {row.meaning}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="meta">{label}</dt>
      <dd className="num mt-1.5 text-sm text-foreground">{value}</dd>
    </div>
  );
}

function ZoneContent({
  zone,
  cell,
  city,
  streetlights,
  name,
  vnl,
  skyglow,
}: {
  zone: Zone;
  cell: CellProperties;
  city: City | null;
  streetlights: StreetlightsGeoJSON | null;
  name: string;
  vnl: { value: number; label: string };
  skyglow: Skyglow | null;
}) {
  const { fixtures, media } = zone;
  const [expanded, setExpanded] = useState<number | null>(null);


  const poleCount = city
    ? estimateCellPoleCount(cell, city, streetlights)
    : cell.fixtures ?? null;

  const savings = computeSavings({
    fixtures,
    cellFixtures: poleCount,
    vnl: vnl.value,
    skyglow,
  });

  const { why, fix } = liveDiagnosisCopy({ fixtures, savings, skyglow });
  const sources = [...DURISCOE_SOURCES, NELM_SOURCE, ...SAVINGS_SOURCES];

  return (
    <div className="mt-6 space-y-6">
      {/* Team call (merge of street-sky): keep the Gemini slider alongside
          the StreetSky panorama above — compare, then delete one later. */}
      {media.before && media.after && (
        <>
          <div className="print:hidden">
            <BeforeAfter beforeUrl={media.before} afterUrl={media.after} />
          </div>
          <div className="hidden grid-cols-2 gap-2 print:grid">
            {/* eslint-disable-next-line @next/next/no-img-element -- print layout */}
            <img src={media.before} alt="Tonight" className="w-full rounded" />
            {/* eslint-disable-next-line @next/next/no-img-element -- print layout */}
            <img src={media.after} alt="After shielding" className="w-full rounded" />
          </div>
        </>
      )}

      {media.streetview.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-medium">Street View samples</h3>
          <div className="grid grid-cols-5 gap-2">
            {media.streetview.map((url, i) => {
              const detected =
                fixtures.boxes?.find((b) => url.endsWith(`/${b.file}`))?.boxes ?? [];
              return (
                <button
                  key={url}
                  type="button"
                  onClick={() => setExpanded(i)}
                  className="relative aspect-square cursor-zoom-in overflow-hidden rounded-lg"
                  aria-label={`Expand Street View sample ${i + 1}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- local static thumbs */}
                  <img
                    src={url}
                    alt={`Street View sample ${i + 1}: ${fixtures.per_image[i]?.label ?? ""}`}
                    title={fixtures.per_image[i]?.label}
                    className="h-full w-full object-cover"
                  />
                  {detected.map((box, j) => {
                    const [x1, y1, x2, y2] = box.xyxy;
                    const stroke =
                      box.label === "unshielded" ? BOX_STROKE_UNSHIELDED : BOX_STROKE_SHIELDED;
                    return (
                      <div
                        key={j}
                        className="pointer-events-none absolute rounded-sm border"
                        style={{
                          left: `${(x1 / SV_IMG_SIZE_PX) * 100}%`,
                          top: `${(y1 / SV_IMG_SIZE_PX) * 100}%`,
                          width: `${((x2 - x1) / SV_IMG_SIZE_PX) * 100}%`,
                          height: `${((y2 - y1) / SV_IMG_SIZE_PX) * 100}%`,
                          borderColor: stroke,
                        }}
                        title={`${box.label3} ${(box.confidence * 100).toFixed(0)}%`}
                      >
                        <span
                          className="num absolute -top-3 left-0 text-[7px] leading-3"
                          style={{ color: stroke }}
                        >
                          {(box.confidence * 100).toFixed(0)}
                        </span>
                      </div>
                    );
                  })}
                </button>
              );
            })}
          </div>
          {expanded !== null && media.streetview[expanded] && (
            <Lightbox
              url={media.streetview[expanded]}
              label={`${name} — sample ${expanded + 1} of ${media.streetview.length}`}
              boxes={
                fixtures.boxes?.find((b) =>
                  media.streetview[expanded].endsWith(`/${b.file}`),
                )?.boxes ?? []
              }
              onClose={() => setExpanded(null)}
            />
          )}
          <div className="num flex justify-between text-[10px] text-muted-foreground">
            {fixtures.per_image.map((p) => (
              <span key={p.file}>{p.label.slice(0, 6)}</span>
            ))}
          </div>
        </div>
      )}

      <FixtureBreakdown fixtures={fixtures} poleCount={poleCount} />
      <SavingsCard savings={savings} />

      <div className="space-y-3 rounded-lg border border-border/60 p-4">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Why
          </div>
          <p className="mt-1 text-base leading-relaxed">{why}</p>
        </div>
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Fix
          </div>
          <p className="mt-1 text-base leading-relaxed">{fix}</p>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Sources:{" "}
          {sources.map((s, i) => (
            <span key={s.href}>
              {i > 0 && " · "}
              <a
                href={s.href}
                target="_blank"
                rel="noreferrer"
                className="underline-offset-2 hover:text-foreground hover:underline"
              >
                {s.label.split(" — ")[0].split(" (")[0]}
              </a>
            </span>
          ))}
        </p>
      </div>

      {media.timelapse && (
        <div className="print:hidden">
          <Timelapse src={media.timelapse} />
        </div>
      )}

      <footer className="hidden border-t pt-3 text-[10px] leading-4 text-muted-foreground print:block">
        Sources: EOG VIIRS VNL 2013–2024 (radiance) · Falchi et al. 2016 atlas
        (severity/Bortle) · City of Toronto pole census (fixture counts) ·
        Google Street View (fixture photos; detector boxes from our fine-tuned
        YOLOv11n) · savings are arithmetic from sourced constants
        (pipeline/constants.yaml). Before/after images are AI renders of a real
        photo and feed no numbers. starry-night · Ignition Hacks 2026.
      </footer>
    </div>
  );
}
