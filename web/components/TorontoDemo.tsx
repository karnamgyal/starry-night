"use client";

import { useEffect, useRef, useState } from "react";
import LayerToggle from "@/components/LayerToggle";
import WorldMap, { type MapLayer, type WorldMapHandle } from "@/components/WorldMap";
import YearScrubber from "@/components/YearScrubber";
import ZonePanel from "@/components/ZonePanel";
import {
  DEFAULT_CITY_ID,
  GROWTH_RAMP,
  RADIANCE_RAMP,
} from "@/lib/constants";
import {
  loadCells,
  loadCities,
  loadCoverage,
  loadStreetlights,
  loadTopZones,
} from "@/lib/data";
import type {
  CellProperties,
  CellsGeoJSON,
  City,
  CoverageGeoJSON,
  StreetlightsGeoJSON,
  ZoneSummary,
} from "@/lib/schemas";

interface TorontoDemoProps {
  /** Map visible (under or over landing). */
  visible: boolean;
  /** Sidebar + cell clicks enabled. */
  active: boolean;
  /** Play the wide → city camera move (landing enter or direct /toronto load). */
  playEnter?: boolean;
  onEnterComplete?: () => void;
  onGoHome?: () => void;
}

export default function TorontoDemo({
  visible,
  active,
  playEnter = false,
  onEnterComplete,
  onGoHome,
}: TorontoDemoProps) {
  const mapRef = useRef<WorldMapHandle>(null);
  const enteredRef = useRef(false);

  const [cities, setCities] = useState<City[]>([]);
  const [cells, setCells] = useState<CellsGeoJSON | null>(null);
  const [topZones, setTopZones] = useState<ZoneSummary[]>([]);

  // The demo features one corner. Yorkville by name, falling back to the
  // highest-ranked zone if the dataset ever stops containing it.
  const featuredZone =
    topZones.find((z) => z.name.toLowerCase().includes("yorkville")) ??
    topZones[0] ??
    null;
  const [streetlights, setStreetlights] = useState<StreetlightsGeoJSON | null>(null);
  const [coverage, setCoverage] = useState<CoverageGeoJSON | null>(null);
  const [showCells, setShowCells] = useState(true);
  // Lite fallback for weak machines and screen recording: 3D buildings and the
  // lamp models off. Lives here rather than in page.tsx because this is where
  // the map and its controls are mounted.
  const [threeD, setThreeD] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [layer, setLayer] = useState<MapLayer>("vnl");
  const [year, setYear] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [selectedCell, setSelectedCell] = useState<CellProperties | null>(null);

  const city = cities.find((c) => c.id === DEFAULT_CITY_ID) ?? null;

  useEffect(() => {
    if (visible) return;
    setSelectedCell(null);
    setPlaying(false);
    setYear(null);
  }, [visible]);

  useEffect(() => {
    loadCities()
      .then(setCities)
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "failed to load cities"),
      );
  }, []);

  useEffect(() => {
    setCells(null);
    setTopZones([]);
    setStreetlights(null);
    setCoverage(null);
    loadStreetlights(DEFAULT_CITY_ID).then(setStreetlights).catch(() => setStreetlights(null));
    loadCoverage(DEFAULT_CITY_ID).then(setCoverage).catch(() => setCoverage(null));
    Promise.all([loadCells(DEFAULT_CITY_ID), loadTopZones(DEFAULT_CITY_ID)])
      .then(([loadedCells, loadedTop]) => {
        setCells(loadedCells);
        setTopZones(loadedTop);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "failed to load city data"),
      );
  }, []);

  useEffect(() => {
    if (!playEnter) {
      enteredRef.current = false;
      return;
    }
    if (!city || enteredRef.current) return;
    enteredRef.current = true;
    mapRef.current?.descendToCity(city, onEnterComplete);
  }, [playEnter, city, onEnterComplete]);

  const resetView = () => {
    setSelectedCell(null);
    setPlaying(false);
    setYear(null);
    if (city) mapRef.current?.resetToCity(city);
  };

  return (
    <div
      className={`relative h-full w-full transition-opacity duration-700 ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    >
      <WorldMap
        ref={mapRef}
        city={city}
        globalCells={null}
        cells={cells}
        streetlights={streetlights}
        coverage={coverage}
        showCells={showCells}
        threeD={threeD}
        layer={layer}
        year={year}
        selectedId={selectedCell?.id ?? null}
        interactive={active}
        onSelectCell={setSelectedCell}
      />

      {active && onGoHome && (
        <button
          type="button"
          onClick={onGoHome}
          className="absolute left-4 top-4 z-30 rounded-lg border border-white/15 bg-[#050814]/75 px-4 py-2 text-sm font-medium text-white shadow-lg backdrop-blur-md transition-colors hover:bg-[#050814]/90"
        >
          ← Home
        </button>
      )}

      {active && city && cells && (
        <div className="absolute inset-y-0 left-0 z-10 flex w-72 flex-col gap-3 overflow-y-auto p-3 pt-16 animate-in fade-in slide-in-from-left-4 duration-700">
          <div className="panel rounded-md p-3">
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <h1 className="text-lg font-semibold">{city.name}</h1>
              <button
                type="button"
                onClick={resetView}
                className="shrink-0 text-xs text-muted-foreground hover:text-foreground"
              >
                Reset view
              </button>
            </div>
            {loadError && <p className="mb-2 text-xs text-destructive">{loadError}</p>}
            <LayerToggle
              layer={layer}
              onLayerChange={setLayer}
              showCells={showCells}
              threeD={threeD}
              onThreeDChange={setThreeD}
              onShowCellsChange={setShowCells}
            />
            {showCells && (
              <div className="mt-3 space-y-1">
                <div className="num text-xs text-muted-foreground">
                  {layer === "vnl"
                    ? "EOG VNL · dark = less light up"
                    : "Growth %/yr"}
                </div>
                {layer === "vnl" ? (
                  <>
                    <div
                      className="h-2 rounded-lg"
                      style={{
                        background: `linear-gradient(to right, ${RADIANCE_RAMP.map(([, c]) => c).join(", ")})`,
                      }}
                    />
                    <div className="num flex justify-between text-xs text-muted-foreground">
                      <span>easy stars</span>
                      <span>hard</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div
                      className="h-2 rounded-lg"
                      style={{
                        background: `linear-gradient(to right, ${GROWTH_RAMP.map(([, c]) => c).join(", ")})`,
                      }}
                    />
                    <div className="num flex justify-between text-xs text-muted-foreground">
                      <span>+{GROWTH_RAMP[0][0]}%/yr</span>
                      <span>+{GROWTH_RAMP[GROWTH_RAMP.length - 1][0]}%/yr</span>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="panel rounded-md p-3">
            <YearScrubber
              year={year}
              playing={playing}
              onYearChange={setYear}
              onPlayingChange={setPlaying}
            />
          </div>

          {/* One featured corner rather than a ranked list. The list invited
              reading six rows of near-identical numbers; a single named place
              is what the demo is actually about. */}
          {featuredZone && (
            <button
              type="button"
              onClick={() => {
                const cell = cells?.features.find(
                  (f) => f.properties.id === featuredZone.id,
                );
                if (cell) setSelectedCell(cell.properties);
              }}
              className={`panel w-full rounded-md p-3 text-left transition-colors
                          hover:bg-[var(--surface-2)] ${
                            selectedCell?.id === featuredZone.id
                              ? "bg-[var(--surface-2)]"
                              : ""
                          }`}
            >
              <span className="meta">Featured corner</span>
              <span className="mt-1.5 block text-base text-foreground">
                {featuredZone.name}
              </span>
              <span className="num mt-1 block text-xs text-muted-foreground">
                Bortle {featuredZone.bortle} · {featuredZone.stars_visible} stars visible
              </span>
            </button>
          )}
        </div>
      )}

      {active && city && selectedCell && (
        <ZonePanel
          cityId={DEFAULT_CITY_ID}
          city={city}
          cell={selectedCell}
          streetlights={streetlights}
          topZones={topZones}
          year={year}
          onClose={() => setSelectedCell(null)}
        />
      )}
    </div>
  );
}
