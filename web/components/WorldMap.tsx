"use client";

// One continuous camera from space to the streetlight: a single Mapbox GL map
// in globe projection. In space the NASA night-lights texture drapes the globe
// with the worldwide hotspot cells; flying into a city the night layer fades
// into the Standard basemap under its `night` light preset, the 250 m city
// cells fade in, and at zone zoom the camera tilts into real 3D buildings.
// No view swap, no crossfade — just one flight.
//
// Mapbox rather than MapLibre (supersedes SPEC §5) for two things MapLibre +
// Carto could not give us: physically-lit night rendering and 3D buildings.
import mapboxgl, {
  type ExpressionSpecification,
  type FogSpecification,
  type GeoJSONSource,
  type Map as MapboxMap,
  type MapMouseEvent,
} from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  BUILDING_FLOOR_HEIGHT_M,
  BUILDING_LIT_CHANCE,
  BUILDING_MIN_ZOOM,
  BUILDING_ROOF_COLOR,
  BUILDING_SOURCE_LAYER,
  BUILDING_SOURCE_URL,
  BUILDING_WALL_COLOR,
  BUILDING_WINDOW_COLOR,
  BUILDING_WINDOW_EMISSIVE,
  BUILDING_WINDOW_WIDTH_M,
  CELL_FADE_OUT_ZOOM,
  CELL_FILL_OPACITY,
  CELL_SELECTED_LINE_WIDTH,
  CELL_SLOT,
  CELL_STREET_OPACITY,
  CITY_CELLS_FADE_ZOOM,
  CITY_PITCH,
  CITY_ZOOM,
  COLORS,
  FLY_TO_CITY_MS,
  GLOBAL_CELLS_FADE_ZOOM,
  GLOBAL_CELL_OPACITY,
  GROWTH_RAMP,
  LIGHTS_FADE_ZOOM,
  LIGHTS_SLOT,
  LIGHT_BLOOM_BLUR,
  LIGHT_BLOOM_OPACITY,
  LIGHT_BLOOM_RADIUS,
  LIGHT_COLOR_RAMP,
  LIGHT_CORE_OPACITY,
  LIGHT_CORE_RADIUS,
  LIGHT_GLOW_BLUR,
  LIGHT_GLOW_OPACITY,
  LIGHT_GLOW_RADIUS,
  LIGHT_MIN_SCALE,
  MAPBOX_BASEMAP_CONFIG,
  MAPBOX_STYLE_URL,
  MAPBOX_TOKEN,
  MAP_FLY_MS,
  MAX_PITCH,
  MERCATOR_MAX_LAT,
  NIGHT_FADE_ZOOM,
  NIGHT_TEXTURE_PATH,
  OBSERVED_YEAR_END,
  RADIANCE_RAMP,
  SPACE_FOG,
  SPACE_PITCH,
  SPACE_ZOOM,
  SPIN_DEG_PER_SEC,
  TIER_COLORS,
  TIER_MAX,
  TIER_MIN,
  TOOLTIP_OFFSET_PX,
  ZONE_BEARING,
  ZONE_PITCH,
  ZONE_ZOOM,
} from "@/lib/constants";
import { radianceForYear } from "@/lib/radiance";
import type {
  CellProperties,
  CellsGeoJSON,
  City,
  StreetlightsGeoJSON,
} from "@/lib/schemas";
import { buildNightLut } from "@/lib/nightLut";
import { createLitBuildingsLayer } from "@/lib/building3d/layer";

export type MapLayer = "severity" | "growth";

export interface WorldMapHandle {
  flyToCity: (city: City, onArrive: () => void) => void;
  flyToSpace: () => void;
}

interface WorldMapProps {
  globalCells: CellsGeoJSON | null;
  cells: CellsGeoJSON | null; // current city's cells (may still be loading)
  streetlights: StreetlightsGeoJSON | null; // OSM lamps, null until loaded
  layer: MapLayer;
  year: number | null;
  selectedId: string | null;
  showCells: boolean; // the severity/growth grid can be switched off entirely
  interactive: boolean; // false while in space: clicks/hovers are city-only
  onSelectCell: (cell: CellProperties) => void;
}

const NIGHT_SOURCE = "night";
const NIGHT_LAYER = "night-lights";
const GLOBAL_SOURCE = "global-cells";
const GLOBAL_LAYER = "global-cells-fill";
const BUILDINGS_SOURCE = "generic-buildings";
const BUILDINGS_LAYER = "generic-buildings";
const BUILDINGS_KEEPER_LAYER = "generic-buildings-keepalive";
const LIGHTS_SOURCE = "streetlights";
const LIGHTS_BLOOM_LAYER = "streetlights-bloom";
const LIGHTS_GLOW_LAYER = "streetlights-glow";
const LIGHTS_CORE_LAYER = "streetlights-core";
const CELLS_SOURCE = "cells";
const FILL_LAYER = "cells-fill";
const OUTLINE_LAYER = "cells-selected-outline";
const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

type Expression = ExpressionSpecification;

function zoomFade(range: [number, number], from: number, to: number): Expression {
  return ["interpolate", ["linear"], ["zoom"], range[0], from, range[1], to,
  ] as unknown as Expression;
}

/** Fade the grid in over the city, then back down again at street level. */
function cellOpacity(): Expression {
  return ["interpolate", ["linear"], ["zoom"],
    CITY_CELLS_FADE_ZOOM[0], 0,
    CITY_CELLS_FADE_ZOOM[1], CELL_FILL_OPACITY,
    CELL_FADE_OUT_ZOOM[0], CELL_FILL_OPACITY,
    CELL_FADE_OUT_ZOOM[1], CELL_STREET_OPACITY,
  ] as unknown as Expression;
}

/**
 * `#rrggbb` -> the [r, g, b] triple a GLSL `uniform3fv` wants.
 *
 * Deliberately NOT an sRGB->linear conversion. The custom buildings layer writes
 * straight into the map's 8-bit drawing buffer with no tone-mapping in front of
 * it, so the byte we hand the GPU is the byte the display shows; linearising
 * here would darken every colour by roughly half for nothing.
 */
function rgb01(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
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

/**
 * Per-lamp size multiplier from its intensity, floored so the dimmest lamps
 * still read as lamps. Multiplying a zoom interpolation by a data-driven scale
 * is the only way to get "bigger as you descend AND bigger where it is brighter"
 * out of one paint property.
 */
function intensityScale(): Expression {
  return ["+", LIGHT_MIN_SCALE,
    ["*", 1 - LIGHT_MIN_SCALE, ["coalesce", ["get", "i"], 0]],
  ] as unknown as Expression;
}

function lampRadius([near, far]: [number, number]): Expression {
  const scale = intensityScale();
  return ["interpolate", ["linear"], ["zoom"],
    LIGHTS_FADE_ZOOM[0], ["*", near, scale],
    18, ["*", far, scale],
  ] as unknown as Expression;
}

/**
 * A ["zoom"] expression is only legal as the OUTERMOST expression in a paint
 * property — nesting it inside a multiply throws at addLayer, and because that
 * happens inside the style.load handler it aborts the whole handler: no lights,
 * no mapReady, and therefore no data in any source. A blank map from one bad
 * paint value.
 *
 * So the zoom interpolation stays on the outside and the per-lamp term rides in
 * the stop values instead. Same result, legal shape. lampRadius() above already
 * had this shape, which is why it did not trip.
 */
function lampOpacity(max: number): Expression {
  return ["interpolate", ["linear"], ["zoom"],
    LIGHTS_FADE_ZOOM[0], 0,
    LIGHTS_FADE_ZOOM[1], ["*", max, intensityScale()],
  ] as unknown as Expression;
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
  {
    globalCells, cells, streetlights, layer, year, selectedId, showCells,
    interactive, onSelectCell,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapboxMap | null>(null);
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
    if (!containerRef.current || mapRef.current || !MAPBOX_TOKEN) return;
    mapboxgl.accessToken = MAPBOX_TOKEN;
    const nightLut = buildNightLut();

    const map = new mapboxgl.Map({
      container: containerRef.current,
      style: MAPBOX_STYLE_URL,
      // Applied at construction so the basemap never flashes daylight before
      // switching to the night preset.
      // Fall back to the built-in monochrome theme if the LUT cannot be built
      // (no canvas), rather than shipping theme:"custom" with no data.
      config: {
        basemap: nightLut
          ? { ...MAPBOX_BASEMAP_CONFIG, "theme-data": nightLut }
          : { ...MAPBOX_BASEMAP_CONFIG, theme: "monochrome" },
      },
      projection: "globe",
      center: [0, 20],
      zoom: SPACE_ZOOM,
      pitch: SPACE_PITCH,
      maxPitch: MAX_PITCH,
      // Mapbox takes a boolean here (MapLibre took an options object), so the
      // compact form is added as a control instead.
      attributionControl: false,
    });
    map.addControl(new mapboxgl.AttributionControl({ compact: true }));
    mapRef.current = map;
    // Dev-only handle so the map can be inspected from the console.
    if (process.env.NODE_ENV === "development") {
      (window as unknown as { __map?: MapboxMap }).__map = map;
    }

    // Without this a bad layer spec fails silently: the exception aborts
    // style.load, mapReady stays false, and every source sits empty.
    map.on("error", (e: { error?: Error }) => {
      console.error("[map]", e.error?.message ?? e);
    });

    map.on("style.load", () => {
      map.setFog(SPACE_FOG as unknown as FogSpecification);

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
        slot: CELL_SLOT,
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
        slot: CELL_SLOT,
        paint: {
          "fill-color": tierMatch(),
          "fill-color-use-theme": "none",
          "fill-opacity": zoomFade(GLOBAL_CELLS_FADE_ZOOM, GLOBAL_CELL_OPACITY, 0),
        },
      });

      map.addSource(CELLS_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: CELLS_SOURCE,
        slot: CELL_SLOT,
        paint: {
          "fill-color": fillColorExpression("severity", null),
          "fill-color-use-theme": "none",
          "fill-opacity": cellOpacity(),
        },
      });
      map.addLayer({
        id: OUTLINE_LAYER,
        type: "line",
        source: CELLS_SOURCE,
        slot: CELL_SLOT,
        paint: {
          "line-color": COLORS.accent,
          "line-color-use-theme": "none",
          "line-width": CELL_SELECTED_LINE_WIDTH,
        },
        filter: ["==", ["get", "id"], ""],
      });
      // Generic buildings. Standard leaves these as blank unlit boxes once
      // show3dBuildings is off, so we draw them ourselves — through a
      // CustomLayerInterface whose fragment shader we own, because no style-spec
      // layer type can light windows one at a time (lib/constants.ts explains
      // which three were tried and how each failed).
      map.addSource(BUILDINGS_SOURCE, { type: "vector", url: BUILDING_SOURCE_URL });

      // THIS EMPTY LAYER IS LOAD-BEARING. DO NOT DELETE IT.
      //
      // Mapbox only fetches tiles for sources a STYLE layer points at.
      // Style.update() clears `sourceCache.used` on every single frame and
      // re-sets it only while walking the style layer order — and a
      // CustomLayerInterface is declared `source?: never`, so it can never mark
      // its own source used. With `used === false`, SourceCache.update() takes
      // the `idealTileIDs = []` branch: no tile is ever requested and
      // querySourceFeatures() returns [] forever. The symptom is a completely
      // correct custom layer that draws absolutely nothing, with no error
      // anywhere. (Read out of the shipped mapbox-gl 3.29 source, not assumed.)
      //
      // So a style layer rides along purely to keep the source alive. Its filter
      // can never match — `extrude` is the string "true" or absent, never this —
      // so no bucket is built and nothing is tessellated or drawn; the tile
      // itself still downloads and parses, which is all the custom layer needs.
      // minzoom matters too: `used` is false while a layer is hidden, so this
      // also gates the fetch to the zooms the custom layer actually draws at.
      map.addLayer({
        id: BUILDINGS_KEEPER_LAYER,
        type: "fill",
        source: BUILDINGS_SOURCE,
        "source-layer": BUILDING_SOURCE_LAYER,
        slot: CELL_SLOT,
        minzoom: BUILDING_MIN_ZOOM,
        // Matches NOTHING on purpose. This layer exists only so Mapbox loads
        // the vector tiles that querySourceFeatures() reads in layer.ts —
        // tile loading is driven by a visible layer REFERENCING the source
        // layer, not by that layer drawing anything. Letting it actually draw
        // put an opacity-0 fill over every building footprint, and a fill still
        // writes depth: it clipped the bottom of every wall and read as a black
        // band around each foundation. Setting visibility:"none" instead stops
        // tile loading entirely and the buildings vanish — verified both ways.
        filter: ["==", ["get", "extrude"], "__never__"],
        paint: { "fill-opacity": 0 },
      });

      // Same source, slot and minzoom as the layer this replaces. Colours are
      // 0..1 GPU uniforms rather than style-spec colour strings, hence rgb01().
      map.addLayer(createLitBuildingsLayer({
        id: BUILDINGS_LAYER,
        slot: CELL_SLOT,
        minzoom: BUILDING_MIN_ZOOM,
        sourceId: BUILDINGS_SOURCE,
        sourceLayer: BUILDING_SOURCE_LAYER,
        wallColor: rgb01(BUILDING_WALL_COLOR),
        windowColor: rgb01(BUILDING_WINDOW_COLOR),
        roofColor: rgb01(BUILDING_ROOF_COLOR),
        litChance: BUILDING_LIT_CHANCE,
        floorHeight: BUILDING_FLOOR_HEIGHT_M,
        windowWidth: BUILDING_WINDOW_WIDTH_M,
        emissive: BUILDING_WINDOW_EMISSIVE,
      }));

      // Street lamps last so they sit above the cell grid: the grid is the
      // measurement, the lamps are what produced it.
      map.addSource(LIGHTS_SOURCE, { type: "geojson", data: EMPTY_FC });

      const lampColor = rampExpression(
        ["coalesce", ["get", "i"], 0] as unknown as Expression, LIGHT_COLOR_RAMP);

      // Bloom -> glow -> core, drawn in that order so the bright core lands on
      // top. Additive stacking of three translucent discs is what turns a dot
      // into something that reads as emitting light.
      for (const lamp of [
        { id: LIGHTS_BLOOM_LAYER, radius: LIGHT_BLOOM_RADIUS,
          blur: LIGHT_BLOOM_BLUR, opacity: LIGHT_BLOOM_OPACITY },
        { id: LIGHTS_GLOW_LAYER, radius: LIGHT_GLOW_RADIUS,
          blur: LIGHT_GLOW_BLUR, opacity: LIGHT_GLOW_OPACITY },
        { id: LIGHTS_CORE_LAYER, radius: LIGHT_CORE_RADIUS,
          blur: 0, opacity: LIGHT_CORE_OPACITY },
      ]) {
        map.addLayer({
          id: lamp.id,
          type: "circle",
          source: LIGHTS_SOURCE,
          slot: LIGHTS_SLOT,
          paint: {
            "circle-color": lampColor,
            "circle-radius": lampRadius(lamp.radius),
            "circle-blur": lamp.blur,
            "circle-opacity": lampOpacity(lamp.opacity),
            // Glow lies on the ground rather than billboarding, so it stays
            // anchored to the street when the camera tilts.
            "circle-pitch-alignment": "map",
            // Opt OUT of the basemap's monochrome colour theme. The theme LUT
            // otherwise desaturates custom layers too, which would grey the
            // lamps into invisibility — and the whole point of a monochrome
            // city is that emitted light is the only colour left.
            "circle-color-use-theme": "none",
          },
        });
      }

      setMapReady(true);
      startSpin();
    });

    const cellFromEvent = (e: MapMouseEvent): CellProperties | null => {
      if (!interactiveRef.current || !map.getLayer(FILL_LAYER)) return null;
      if (map.getLayoutProperty(FILL_LAYER, "visibility") === "none") return null;
      const feature = map.queryRenderedFeatures(e.point, { layers: [FILL_LAYER] })[0];
      if (!feature) return null;
      const props = feature.properties as Record<string, unknown>;
      // Vector tiles serialize nested objects to JSON strings in properties.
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
      if (!map) {
        onArrive(); // no map (missing token): don't strand the UI in the globe state
        return;
      }
      stopSpin();
      map.once("moveend", onArrive);
      map.flyTo({
        center: city.center,
        zoom: CITY_ZOOM,
        pitch: CITY_PITCH,
        bearing: 0,
        duration: FLY_TO_CITY_MS,
        essential: true,
      });
    },
    flyToSpace: () => {
      const map = mapRef.current;
      if (!map) return;
      map.once("moveend", startSpin);
      map.flyTo({
        zoom: SPACE_ZOOM,
        pitch: SPACE_PITCH,
        bearing: 0,
        duration: FLY_TO_CITY_MS / 2,
        essential: true,
      });
    },
  }));

  // Data updates: sources swap in place, the camera never resets.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !globalCells) return;
    (map.getSource(GLOBAL_SOURCE) as GeoJSONSource).setData(globalCells as GeoJSON.FeatureCollection);
  }, [mapReady, globalCells]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(CELLS_SOURCE) as GeoJSONSource).setData((cells as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
  }, [mapReady, cells]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(LIGHTS_SOURCE) as GeoJSONSource).setData(
      (streetlights as unknown as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
  }, [mapReady, streetlights]);

  // Grid visibility. Hiding it also disables its hover/click targets below, so
  // a hidden grid cannot be selected by accident.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const visibility = showCells ? "visible" : "none";
    for (const id of [FILL_LAYER, OUTLINE_LAYER, GLOBAL_LAYER]) {
      map.setLayoutProperty(id, "visibility", visibility);
    }
  }, [mapReady, showCells]);

  // Layer toggle + year scrub: swap the paint expression in place.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setPaintProperty(FILL_LAYER, "fill-color", fillColorExpression(layer, year));
  }, [mapReady, layer, year]);

  // Selection: outline + tilt into the cell, back out to city view on deselect.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !interactive) return;
    map.setFilter(OUTLINE_LAYER, ["==", ["get", "id"], selectedId ?? ""]);
    if (selectedId && cells) {
      const cell = cells.features.find((f) => f.properties.id === selectedId);
      if (cell) {
        // The oblique is the point of switching to Mapbox: at this pitch and
        // zoom the 3D buildings around the zone are actually visible.
        map.flyTo({
          center: cell.properties.center,
          zoom: ZONE_ZOOM,
          pitch: ZONE_PITCH,
          bearing: ZONE_BEARING,
          duration: MAP_FLY_MS,
        });
      }
    } else if (map.getZoom() > CITY_ZOOM) {
      map.flyTo({ zoom: CITY_ZOOM, pitch: CITY_PITCH, bearing: 0, duration: MAP_FLY_MS });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- camera reacts to selection only
  }, [mapReady, selectedId]);

  // Without a token there is no map to render. Say so plainly rather than
  // leaving a blank rectangle that reads as a broken build.
  if (!MAPBOX_TOKEN) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-muted p-8">
        <div className="max-w-md space-y-2 text-center">
          <p className="text-sm font-medium">Map needs a Mapbox token</p>
          <p className="text-sm text-muted-foreground">
            Add <code className="num">NEXT_PUBLIC_MAPBOX_TOKEN</code> to{" "}
            <code className="num">web/.env.local</code> and restart the dev server.
            See <code className="num">web/.env.example</code>. Everything else on the
            site runs from committed data.
          </p>
        </div>
      </div>
    );
  }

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
