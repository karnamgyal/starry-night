"use client";

// State 3 (SPEC §8): right panel that slides in on cell click. Street-level
// analysis still comes from loadZone(); Duriscoe metrics are computed live
// from the cell center via viirs_duriscoe.server.
import { useEffect, useState } from "react";
import StreetSky from "@/components/StreetSky";
import FixtureBreakdown from "@/components/FixtureBreakdown";
import SavingsCard from "@/components/SavingsCard";
import Timelapse from "@/components/Timelapse";
import { Badge } from "@/components/ui/badge";
import { DURISCOE_SOURCES, NELM_SOURCE, SAVINGS_SOURCES } from "@/lib/sources";
import { NUMBER_LOCALE, NUMBER_MAX_DECIMALS, OBSERVED_YEAR_END, PANEL_WIDTH_PX } from "@/lib/constants";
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

  useEffect(() => {
    let cancelled = false;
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
      className="glass-strong absolute inset-y-0 right-0 z-20 overflow-y-auto p-6 animate-in slide-in-from-right duration-300"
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
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="rounded-lg px-2 py-1 text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
        >
          ✕
        </button>
      </div>

      <SkyglowBlock state={skyglow} year={year} />

      {/* Available for ANY clicked point, not just the pre-rendered zones:
          the panorama and the star field are generated on demand. */}
      <div className="mt-6">
        <StreetSky
          lat={lat}
          lng={lng}
          cityId={cityId}
          zoneId={cell.id}
          label={summary.name}
        />
      </div>

      {state.status === "loading" && (
        <p className="mt-6 text-sm text-muted-foreground">Loading zone…</p>
      )}

      {state.status === "unanalyzed" && (
        <p className="mt-6 text-sm text-muted-foreground">
          No street-level analysis for this cell yet — the top {topZones.length}{" "}
          zones have full fixture, savings, and imagery data. Click one from the
          list or the brightest cells on the map.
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
    <section className="space-y-3 rounded-lg border border-border/60 bg-secondary/30 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-medium">Duriscoe sky glow</h3>
          <p className="text-sm text-muted-foreground">
            {yearLabel <= OBSERVED_YEAR_END ? "Observed" : "Forecast"} {yearLabel}{" "}
            VNL → Duriscoe (3 km)
          </p>
        </div>
        {state.status === "loaded" && (
          <button
            type="button"
            onClick={() => setShowInfo((v) => !v)}
            aria-expanded={showInfo}
            className="shrink-0 rounded-md border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            {showInfo ? "Hide info" : "What is this?"}
          </button>
        )}
      </div>

      {state.status === "loading" && (
        <p className="text-sm text-muted-foreground">
          Recomputing Duriscoe for {yearLabel}…
        </p>
      )}

      {state.status === "error" && (
        <p className="text-sm text-destructive">
          {state.message}
          <span className="mt-1 block text-sm text-muted-foreground">
            Start the API:{" "}
            <code className="num">python -m viirs_duriscoe.server</code>
          </span>
        </p>
      )}

      {state.status === "loaded" && (
        <>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-3 text-base">
            <Metric label="ALR" value={fmt(state.skyglow.alr, 2)} />
            <Metric label="Table 3 class" value={state.skyglow.class} />
            <Metric
              label="ASLa"
              value={`${fmt(state.skyglow.asl_artificial_ucd_m2, 0)} μcd/m²`}
            />
            <Metric label="μ all-sky" value={`${fmt(state.skyglow.mu_allsky, 2)} mag/″²`} />
            <Metric label="NELM" value={fmt(state.skyglow.nelm_crumey, 2)} />
            <Metric label="Bortle" value={state.skyglow.bortle_class} />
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
                <dt className="text-xs uppercase tracking-wide text-muted-foreground">
                  Place
                </dt>
                <dd className="text-base">{state.skyglow.place}</dd>
              </div>
            )}
          </dl>

          {showInfo && (
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Metric</th>
                  <th className="py-2 font-medium">Meaning</th>
                </tr>
              </thead>
              <tbody>
                {DURISCOE_GLOSSARY.map((row) => (
                  <tr key={row.term} className="border-b border-border/40 align-top">
                    <td className="num whitespace-nowrap py-2 pr-3 font-medium">{row.term}</td>
                    <td className="py-2 text-muted-foreground">{row.meaning}</td>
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
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="num text-base">{value}</dd>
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

      {media.streetview.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-base font-medium">Street View samples</h3>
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

      {media.timelapse && <Timelapse src={media.timelapse} />}
    </div>
  );
}
