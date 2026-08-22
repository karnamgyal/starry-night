"use client";

// One page, one continuous camera. The single WorldMap flies from the
// night-lights globe down to street level; only the floating chrome swaps:
// space shows the wordmark + city picker, city shows the rail, a cell click
// slides the zone panel in.
import { useEffect, useRef, useState } from "react";
import LayerToggle from "@/components/LayerToggle";
import WorldMap, { type MapLayer, type WorldMapHandle } from "@/components/WorldMap";
import YearScrubber from "@/components/YearScrubber";
import ZonePanel from "@/components/ZonePanel";
import { Badge } from "@/components/ui/badge";
import {
  DEFAULT_CITY_ID,
  GROWTH_RAMP,
  TIER_COLORS,
  TIER_MAX,
  TIER_MIN,
} from "@/lib/constants";
import {
  loadCells,
  loadCities,
  loadGlobalCells,
  loadStreetlights,
  loadTopZones,
} from "@/lib/data";
import type {
  CellProperties,
  CellsGeoJSON,
  City,
  StreetlightsGeoJSON,
  ZoneSummary,
} from "@/lib/schemas";

type View = "space" | "city";

export default function Home() {
  const mapRef = useRef<WorldMapHandle>(null);
  const [view, setView] = useState<View>("space");
  const [flying, setFlying] = useState(false);

  const [cities, setCities] = useState<City[]>([]);
  const [globalCells, setGlobalCells] = useState<CellsGeoJSON | null>(null);
  const [cityId, setCityId] = useState(DEFAULT_CITY_ID);
  const [cells, setCells] = useState<CellsGeoJSON | null>(null);
  const [topZones, setTopZones] = useState<ZoneSummary[]>([]);
  const [streetlights, setStreetlights] = useState<StreetlightsGeoJSON | null>(null);
  const [showCells, setShowCells] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [layer, setLayer] = useState<MapLayer>("severity");
  const [year, setYear] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [selectedCell, setSelectedCell] = useState<CellProperties | null>(null);

  const city = cities.find((c) => c.id === cityId) ?? null;

  useEffect(() => {
    loadCities()
      .then(setCities)
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "failed to load cities"),
      );
    // Globe hotspot overlay is progressive enhancement — absence is fine.
    loadGlobalCells().then(setGlobalCells).catch(() => setGlobalCells(null));
  }, []);

  // Pre-load the city's cells while still in space so the descent lands on
  // a ready grid.
  useEffect(() => {
    setCells(null);
    setTopZones([]);
    setStreetlights(null);
    // Lamps are optional per city: a city without the 15_streetlights.py step
    // still works, it just has no light sources (SPEC §5 rule 6).
    loadStreetlights(cityId).then(setStreetlights).catch(() => setStreetlights(null));
    Promise.all([loadCells(cityId), loadTopZones(cityId)])
      .then(([loadedCells, loadedTop]) => {
        setCells(loadedCells);
        setTopZones(loadedTop);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof Error ? err.message : "failed to load city data"),
      );
  }, [cityId]);

  const explore = () => {
    if (!city || flying) return;
    setFlying(true);
    mapRef.current?.flyToCity(city, () => {
      setView("city");
      setFlying(false);
    });
  };

  const backToSpace = () => {
    setSelectedCell(null);
    setPlaying(false);
    setYear(null);
    setView("space");
    mapRef.current?.flyToSpace();
  };

  return (
    <main className="relative h-dvh w-dvw overflow-hidden">
      <WorldMap
        ref={mapRef}
        globalCells={globalCells}
        cells={cells}
        streetlights={streetlights}
        showCells={showCells}
        layer={layer}
        year={year}
        selectedId={selectedCell?.id ?? null}
        interactive={view === "city"}
        onSelectCell={setSelectedCell}
      />

      {/* Space chrome: wordmark + city picker */}
      {view === "space" && (
        <div className="absolute left-6 top-6 max-w-sm space-y-3 animate-in fade-in duration-500">
          <h1 className="text-3xl font-semibold">Starry Night</h1>
          <p className="text-sm text-muted-foreground">
            Where the night is disappearing, measured from orbit — and what
            fixing it saves.
          </p>
          <div className="flex items-center gap-3">
            <select
              value={cityId}
              onChange={(e) => setCityId(e.target.value)}
              className="glass rounded-lg px-3 py-2 text-sm"
            >
              {cities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={explore}
              disabled={!city || flying}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              {flying ? "Flying…" : "Explore"}
            </button>
          </div>
          {loadError && <p className="text-xs text-destructive">{loadError}</p>}
        </div>
      )}

      {/* City chrome: left rail */}
      {view === "city" && city && (
        <div className="absolute inset-y-0 left-0 z-10 flex w-72 flex-col gap-3 overflow-y-auto p-3 animate-in fade-in slide-in-from-left-4 duration-500">
          <div className="glass rounded-lg p-3">
            <div className="mb-3 flex items-baseline justify-between">
              <h1 className="text-lg font-semibold">{city.name}</h1>
              <button
                type="button"
                onClick={backToSpace}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                ← Globe
              </button>
            </div>
            <LayerToggle
              layer={layer}
              onLayerChange={setLayer}
              showCells={showCells}
              onShowCellsChange={setShowCells}
            />
            <div className="mt-3 space-y-1">
              <div className="num text-[10px] uppercase tracking-wide text-muted-foreground">
                {layer === "severity" ? "Severity (tier 1 = worst)" : "Growth %/yr"}
              </div>
              {layer === "severity" ? (
                <>
                  <div className="flex h-2 overflow-hidden rounded-lg">
                    {tierRange().map((tier) => (
                      <div
                        key={tier}
                        className="flex-1"
                        style={{ backgroundColor: TIER_COLORS[tier] }}
                      />
                    ))}
                  </div>
                  <div className="num flex justify-between text-[10px] text-muted-foreground">
                    <span>worst</span>
                    <span>least</span>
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
                  <div className="num flex justify-between text-[10px] text-muted-foreground">
                    <span>+{GROWTH_RAMP[0][0]}%/yr</span>
                    <span>+{GROWTH_RAMP[GROWTH_RAMP.length - 1][0]}%/yr</span>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="glass rounded-lg p-3">
            <YearScrubber
              year={year}
              playing={playing}
              onYearChange={setYear}
              onPlayingChange={setPlaying}
            />
          </div>

          <div className="glass rounded-lg p-3">
            <h2 className="mb-2 text-sm font-semibold">Top {topZones.length} zones</h2>
            <ol className="space-y-1">
              {topZones.map((zone) => (
                <li key={zone.id}>
                  <button
                    type="button"
                    onClick={() => {
                      const cell = cells?.features.find(
                        (f) => f.properties.id === zone.id,
                      );
                      if (cell) setSelectedCell(cell.properties);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-sm hover:bg-secondary/60 ${
                      selectedCell?.id === zone.id ? "bg-secondary/60" : ""
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="num w-5 text-muted-foreground">{zone.rank}</span>
                      {zone.name}
                    </span>
                    <span className="flex items-center gap-1">
                      <Badge
                        className="num"
                        style={{
                          backgroundColor: TIER_COLORS[zone.tier],
                          color: "var(--background)",
                        }}
                      >
                        T{zone.tier}
                      </Badge>
                      {zone.growth_pct_yr !== undefined && (
                        <span className="num text-xs text-muted-foreground">
                          {zone.growth_pct_yr > 0 ? "▲" : "▼"}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}

      {view === "city" && selectedCell && (
        <ZonePanel
          cityId={cityId}
          cell={selectedCell}
          topZones={topZones}
          onClose={() => setSelectedCell(null)}
        />
      )}
    </main>
  );
}

function tierRange(): number[] {
  return Array.from({ length: TIER_MAX - TIER_MIN + 1 }, (_, i) => TIER_MIN + i);
}
