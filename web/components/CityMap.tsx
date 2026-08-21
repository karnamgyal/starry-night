"use client";

// State 2 (SPEC §8): MapLibre over the Carto dark-matter basemap with the
// cell grid as a data-driven fill layer. The severity/growth toggle and the
// year time-lapse are just paint-expression swaps — no data reloads.
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import {
  BASEMAP_STYLE_URL,
  CELL_FILL_OPACITY,
  CELL_SELECTED_LINE_WIDTH,
  CITY_ZOOM,
  COLORS,
  GROWTH_RAMP,
  MAP_FLY_MS,
  OBSERVED_YEAR_END,
  RADIANCE_RAMP,
  TIER_COLORS,
  TIER_MAX,
  TIER_MIN,
  TOOLTIP_OFFSET_PX,
  ZONE_ZOOM,
} from "@/lib/constants";
import type { CellProperties, CellsGeoJSON, City } from "@/lib/schemas";

export type MapLayer = "severity" | "growth";

interface CityMapProps {
  city: City;
  cells: CellsGeoJSON;
  layer: MapLayer;
  /** When set, cells are colored by that year's radiance (observed or projected). */
  year: number | null;
  selectedId: string | null;
  onSelectCell: (cell: CellProperties) => void;
}

const CELLS_SOURCE = "cells";
const FILL_LAYER = "cells-fill";
const OUTLINE_LAYER = "cells-selected-outline";

type Expression = maplibregl.ExpressionSpecification;

function rampExpression(
  input: Expression,
  stops: Array<[number, string]>,
): Expression {
  return [
    "interpolate",
    ["linear"],
    input,
    ...stops.flat(),
  ] as unknown as Expression;
}

function fillColorExpression(layer: MapLayer, year: number | null): Expression {
  if (layer === "growth") {
    return rampExpression(["coalesce", ["get", "growth_pct_yr"], 0], GROWTH_RAMP);
  }
  if (year !== null) {
    const bucket = year <= OBSERVED_YEAR_END ? "years" : "proj";
    return rampExpression(
      ["coalesce", ["get", String(year), ["get", bucket]], 0],
      RADIANCE_RAMP,
    );
  }
  const byTier: unknown[] = ["match", ["get", "tier"]];
  for (let tier = TIER_MIN; tier <= TIER_MAX; tier++) {
    byTier.push(tier, TIER_COLORS[tier]);
  }
  byTier.push(COLORS.panel); // fallback, never expected
  return byTier as unknown as Expression;
}

export default function CityMap({
  city,
  cells,
  layer,
  year,
  selectedId,
  onSelectCell,
}: CityMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [hovered, setHovered] = useState<{
    cell: CellProperties;
    x: number;
    y: number;
  } | null>(null);

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLE_URL,
      center: city.center,
      zoom: CITY_ZOOM,
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    map.on("load", () => {
      map.addSource(CELLS_SOURCE, { type: "geojson", data: cells });
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: CELLS_SOURCE,
        paint: {
          "fill-color": fillColorExpression("severity", null),
          "fill-opacity": CELL_FILL_OPACITY,
        },
      });
      map.addLayer({
        id: OUTLINE_LAYER,
        type: "line",
        source: CELLS_SOURCE,
        paint: {
          "line-color": COLORS.accent, // amber: the selected zone only
          "line-width": CELL_SELECTED_LINE_WIDTH,
        },
        filter: ["==", ["get", "id"], ""],
      });
      setMapReady(true);
    });

    const cellFromEvent = (e: MapMouseEvent): CellProperties | null => {
      if (!map.getLayer(FILL_LAYER)) return null; // style may still be loading
      const feature = map.queryRenderedFeatures(e.point, {
        layers: [FILL_LAYER],
      })[0];
      if (!feature) return null;
      const props = feature.properties as Record<string, unknown>;
      // MapLibre serializes nested objects to JSON strings in properties.
      const revive = (v: unknown) =>
        typeof v === "string" ? JSON.parse(v) : v;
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

    return () => {
      mapRef.current = null;
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- init once
  }, []);

  // Click handler re-binds so onSelectCell stays fresh.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const handleClick = (e: MapMouseEvent) => {
      if (!map.getLayer(FILL_LAYER)) return;
      const feature = map.queryRenderedFeatures(e.point, {
        layers: [FILL_LAYER],
      })[0];
      if (!feature) return;
      const props = feature.properties as Record<string, unknown>;
      const revive = (v: unknown) =>
        typeof v === "string" ? JSON.parse(v) : v;
      onSelectCell({
        ...props,
        center: revive(props.center),
        years: revive(props.years),
        proj: revive(props.proj),
      } as CellProperties);
    };
    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [mapReady, onSelectCell]);

  // Layer toggle + year scrub: swap the paint expression in place.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setPaintProperty(FILL_LAYER, "fill-color", fillColorExpression(layer, year));
  }, [mapReady, layer, year]);

  // Selection: amber outline + zoom to the cell, back out on deselect.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setFilter(OUTLINE_LAYER, ["==", ["get", "id"], selectedId ?? ""]);
    if (selectedId) {
      const cell = cells.features.find((f) => f.properties.id === selectedId);
      if (cell) {
        map.flyTo({
          center: cell.properties.center,
          zoom: ZONE_ZOOM,
          duration: MAP_FLY_MS,
        });
      }
    } else {
      map.flyTo({ center: city.center, zoom: CITY_ZOOM, duration: MAP_FLY_MS });
    }
  }, [mapReady, selectedId, cells, city]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />
      {hovered && (
        <div
          className="pointer-events-none absolute z-10 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-md"
          style={{
            left: hovered.x + TOOLTIP_OFFSET_PX,
            top: hovered.y + TOOLTIP_OFFSET_PX,
          }}
        >
          <div className="num text-xs text-muted-foreground">
            tier {hovered.cell.tier} · Bortle {hovered.cell.bortle}
          </div>
          <div className="num text-sm">
            {hovered.cell.stars_visible.toLocaleString()} stars visible
          </div>
        </div>
      )}
    </div>
  );
}
