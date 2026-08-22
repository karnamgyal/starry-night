"use client";

// One continuous camera from space to the streetlight: a single MapLibre map
// in globe projection. In space the NASA night-lights texture drapes the
// globe with the worldwide hotspot cells; flying into a city the night layer
// fades into the light basemap and the 250 m city cells fade in. No view
// swap, no crossfade — just one flight.
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  BASEMAP_STYLE_URL,
  CELL_FILL_OPACITY,
  CELL_SELECTED_LINE_WIDTH,
  CITY_CELLS_FADE_ZOOM,
  CITY_ZOOM,
  COLORS,
  FLY_TO_CITY_MS,
  GLOBAL_CELLS_FADE_ZOOM,
  GLOBAL_CELL_OPACITY,
  GROWTH_RAMP,
  MAP_FLY_MS,
  MAX_DEVICE_PIXEL_RATIO,
  MERCATOR_MAX_LAT,
  NIGHT_FADE_ZOOM,
  NIGHT_TEXTURE_PATH,
  OBSERVED_YEAR_END,
  RADIANCE_RAMP,
  SPACE_ZOOM,
  SPIN_DEG_PER_SEC,
  TIER_COLORS,
  TIER_MAX,
  TIER_MIN,
  TOOLTIP_OFFSET_PX,
  ZONE_ZOOM,
} from "@/lib/constants";
import { radianceForYear } from "@/lib/radiance";
import type { CellProperties, CellsGeoJSON, City } from "@/lib/schemas";

export type MapLayer = "severity" | "growth";

export interface WorldMapHandle {
  flyToCity: (city: City, onArrive: () => void) => void;
  flyToSpace: () => void;
}

interface WorldMapProps {
  globalCells: CellsGeoJSON | null;
  cells: CellsGeoJSON | null; // current city's cells (may still be loading)
  layer: MapLayer;
  year: number | null;
  selectedId: string | null;
  interactive: boolean; // false while in space: clicks/hovers are city-only
  onSelectCell: (cell: CellProperties) => void;
}

const NIGHT_SOURCE = "night";
const NIGHT_LAYER = "night-lights";
const GLOBAL_SOURCE = "global-cells";
const GLOBAL_LAYER = "global-cells-fill";
const CELLS_SOURCE = "cells";
const FILL_LAYER = "cells-fill";
const OUTLINE_LAYER = "cells-selected-outline";
const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

type Expression = maplibregl.ExpressionSpecification;

function zoomFade(range: [number, number], from: number, to: number): Expression {
  return ["interpolate", ["linear"], ["zoom"], range[0], from, range[1], to,
  ] as unknown as Expression;
}

function rampExpression(input: Expression, stops: Array<[number, string]>): Expression {
  return ["interpolate", ["linear"], input, ...stops.flat()] as unknown as Expression;
}

function tierMatch(): Expression {
  const byTier: unknown[] = ["match", ["get", "tier"]];
  for (let tier = TIER_MIN; tier <= TIER_MAX; tier++) byTier.push(tier, TIER_COLORS[tier]);
  byTier.push(COLORS.panel); // fallback, never expected
  return byTier as unknown as Expression;
}

function fillColorExpression(layer: MapLayer, year: number | null): Expression {
  if (layer === "growth") {
    return rampExpression(["coalesce", ["get", "growth_pct_yr"], 0], GROWTH_RAMP);
  }
  if (year !== null) {
    const bucket = year <= OBSERVED_YEAR_END ? "years" : "proj";
    return rampExpression(
      ["coalesce", ["get", String(year), ["get", bucket]], 0], RADIANCE_RAMP);
  }
  // Default: local VIIRS radiance — dark = less upward light, light = more.
  return rampExpression(
    ["coalesce", ["get", "radiance"], ["get", "severity"], 0],
    RADIANCE_RAMP,
  );
}

const WorldMap = forwardRef<WorldMapHandle, WorldMapProps>(function WorldMap(
  { globalCells, cells, layer, year, selectedId, interactive, onSelectCell },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const spinRef = useRef<number | null>(null);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const onSelectCellRef = useRef(onSelectCell);
  onSelectCellRef.current = onSelectCell;
  const [mapReady, setMapReady] = useState(false);
  const [hovered, setHovered] = useState<{ cell: CellProperties; x: number; y: number } | null>(null);

  const stopSpin = () => {
    if (spinRef.current !== null) cancelAnimationFrame(spinRef.current);
    spinRef.current = null;
  };
  const startSpin = () => {
    const map = mapRef.current;
    if (!map || spinRef.current !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const center = map.getCenter();
      map.jumpTo({ center: [center.lng + SPIN_DEG_PER_SEC * dt, center.lat] });
      spinRef.current = requestAnimationFrame(tick);
    };
    spinRef.current = requestAnimationFrame(tick);
  };

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLE_URL,
      center: [0, 20],
      zoom: SPACE_ZOOM,
      pixelRatio: Math.min(window.devicePixelRatio, MAX_DEVICE_PIXEL_RATIO),
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    map.on("style.load", () => {
      map.setProjection({ type: "globe" });

      map.addSource(NIGHT_SOURCE, {
        type: "image",
        url: NIGHT_TEXTURE_PATH,
        coordinates: [
          [-180, MERCATOR_MAX_LAT], [180, MERCATOR_MAX_LAT],
          [180, -MERCATOR_MAX_LAT], [-180, -MERCATOR_MAX_LAT],
        ],
      });
      map.addLayer({
        id: NIGHT_LAYER,
        type: "raster",
        source: NIGHT_SOURCE,
        paint: {
          "raster-opacity": zoomFade(NIGHT_FADE_ZOOM, 1, 0),
          "raster-fade-duration": 0,
        },
      });

      map.addSource(GLOBAL_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: GLOBAL_LAYER,
        type: "fill",
        source: GLOBAL_SOURCE,
        paint: {
          "fill-color": tierMatch(),
          "fill-opacity": zoomFade(GLOBAL_CELLS_FADE_ZOOM, GLOBAL_CELL_OPACITY, 0),
        },
      });

      map.addSource(CELLS_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: CELLS_SOURCE,
        paint: {
          "fill-color": fillColorExpression("severity", null),
          "fill-opacity": zoomFade(CITY_CELLS_FADE_ZOOM, 0, CELL_FILL_OPACITY),
        },
      });
      map.addLayer({
        id: OUTLINE_LAYER,
        type: "line",
        source: CELLS_SOURCE,
        paint: {
          "line-color": COLORS.accent,
          "line-width": CELL_SELECTED_LINE_WIDTH,
        },
        filter: ["==", ["get", "id"], ""],
      });
      setMapReady(true);
      startSpin();
    });

    const cellFromEvent = (e: MapMouseEvent): CellProperties | null => {
      if (!interactiveRef.current || !map.getLayer(FILL_LAYER)) return null;
      const feature = map.queryRenderedFeatures(e.point, { layers: [FILL_LAYER] })[0];
      if (!feature) return null;
      const props = feature.properties as Record<string, unknown>;
      // MapLibre serializes nested objects to JSON strings in properties.
      const revive = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
      return {
        ...props,
        center: revive(props.center),
        years: revive(props.years),
        proj: revive(props.proj),
      } as CellProperties;
    };

    map.on("mousemove", (e: MapMouseEvent) => {
      const cell = cellFromEvent(e);
      map.getCanvas().style.cursor = cell ? "pointer" : "";
      setHovered(cell ? { cell, x: e.point.x, y: e.point.y } : null);
    });
    map.on("mouseout", () => setHovered(null));
    map.on("click", (e: MapMouseEvent) => {
      const cell = cellFromEvent(e);
      if (cell) onSelectCellRef.current(cell);
    });
    map.on("mousedown", stopSpin);
    map.on("touchstart", stopSpin);
    map.on("wheel", stopSpin);

    return () => {
      stopSpin();
      mapRef.current = null;
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- init once
  }, []);

  useImperativeHandle(ref, () => ({
    flyToCity: (city, onArrive) => {
      const map = mapRef.current;
      if (!map) return;
      stopSpin();
      map.once("moveend", onArrive);
      map.flyTo({ center: city.center, zoom: CITY_ZOOM, duration: FLY_TO_CITY_MS, essential: true });
    },
    flyToSpace: () => {
      const map = mapRef.current;
      if (!map) return;
      map.once("moveend", startSpin);
      map.flyTo({ zoom: SPACE_ZOOM, duration: FLY_TO_CITY_MS / 2, essential: true });
    },
  }));

  // Data updates: sources swap in place, the camera never resets.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !globalCells) return;
    (map.getSource(GLOBAL_SOURCE) as maplibregl.GeoJSONSource).setData(globalCells as GeoJSON.FeatureCollection);
  }, [mapReady, globalCells]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(CELLS_SOURCE) as maplibregl.GeoJSONSource).setData((cells as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
  }, [mapReady, cells]);

  // Layer toggle + year scrub: swap the paint expression in place.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setPaintProperty(FILL_LAYER, "fill-color", fillColorExpression(layer, year));
  }, [mapReady, layer, year]);

  // Selection: outline + zoom to the cell, back out to city view on deselect.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !interactive) return;
    map.setFilter(OUTLINE_LAYER, ["==", ["get", "id"], selectedId ?? ""]);
    if (selectedId && cells) {
      const cell = cells.features.find((f) => f.properties.id === selectedId);
      if (cell) {
        map.flyTo({ center: cell.properties.center, zoom: ZONE_ZOOM, duration: MAP_FLY_MS });
      }
    } else if (map.getZoom() > CITY_ZOOM) {
      map.flyTo({ zoom: CITY_ZOOM, duration: MAP_FLY_MS });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- camera reacts to selection only
  }, [mapReady, selectedId]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {hovered && (() => {
        const tip = radianceForYear(hovered.cell, year);
        return (
          <div
            className="glass pointer-events-none absolute z-10 rounded-lg px-3 py-2 text-popover-foreground"
            style={{ left: hovered.x + TOOLTIP_OFFSET_PX, top: hovered.y + TOOLTIP_OFFSET_PX }}
          >
            <div className="num text-xs text-muted-foreground">
              tier {hovered.cell.tier}
            </div>
            <div className="num text-sm">
              {tip.value.toFixed(1)} nW · {tip.label}
            </div>
          </div>
        );
      })()}
    </div>
  );
});

export default WorldMap;
