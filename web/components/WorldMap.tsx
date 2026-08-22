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
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CELL_FADE_OUT_ZOOM,
  CELL_FILL_OPACITY,
  CELL_SELECTED_LINE_WIDTH,
  CELL_SLOT,
  COVERAGE_BOUNDS_PAD_DEG,
  STAR_DEFAULT_LIMIT_MAG,
  STAR_MIN_PITCH,
  COVERAGE_MASK_COLOR,
  COVERAGE_MASK_OPACITY,
  COVERAGE_OUTLINE_COLOR,
  COVERAGE_OUTLINE_OPACITY,
  COVERAGE_OUTLINE_WIDTH,
  CELL_STREET_OPACITY,
  CITY_BOUNDS_PADDING_DEG,
  CITY_CELLS_FADE_ZOOM,
  CITY_MIN_ZOOM,
  CITY_PITCH,
  CITY_ZOOM,
  DEFAULT_CITY_CENTER,
  COLORS,
  FLY_TO_CITY_MS,
  GLOBAL_CELLS_FADE_ZOOM,
  GLOBAL_CELL_OPACITY,
  GROWTH_RAMP,
  LIGHTS_FADE_ZOOM,
  LIGHTS_SLOT,
  OVERLAY_EMISSIVE_STRENGTH,
  STREETLIGHT_CORE_COLOR,
  STREETLIGHT_CORE_OPACITY,
  STREETLIGHT_CORE_RADIUS_PX,
  STREETLIGHT_FADE_ZOOM,
  STREETLIGHT_HALO_BLUR,
  STREETLIGHT_HALO_COLOR,
  STREETLIGHT_HALO_OPACITY,
  STREETLIGHT_HALO_RADIUS_PX,
  STREETLIGHT_INTENSITY_FLOOR,
  STREETLIGHT_HANDOFF_ZOOM,
  STREETLIGHT_MODEL_MIN_ZOOM,
  STREETLIGHT_SIZE_ZOOM,
  MAPBOX_BASEMAP_CONFIG,
  MAPBOX_STYLE_URL,
  MAPBOX_TOKEN,
  MAP_FLY_MS,
  MAX_PITCH,
  MERCATOR_MAX_LAT,
  NIGHT_FADE_ZOOM,
  NIGHT_TEXTURE_CONTRAST,
  NIGHT_TEXTURE_PATH,
  OBSERVED_YEAR_END,
  RADIANCE_RAMP,
  SPACE_FOG,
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
import {
  buildCellGridIndex,
  remapStreetlightIntensity,
} from "@/lib/lampIntensity";
import type {
  CellProperties,
  CellsGeoJSON,
  City,
  CoverageGeoJSON,
  StreetlightsGeoJSON,
} from "@/lib/schemas";
import { buildNightLut } from "@/lib/nightLut";
import { createStarfieldLayer, type StarfieldLayer } from "@/lib/starfield/layer";
import { loadStarCatalog } from "@/lib/data";
import {
  createStreetlightModelLayer,
  type StreetlightModelLayer,
} from "@/lib/streetlightLayer";

export type MapLayer = "vnl" | "growth";

export interface WorldMapHandle {
  flyToCity: (city: City, onArrive?: () => void) => void;
  /** Wide metro view → pitched city zoom — used entering from the landing page. */
  descendToCity: (city: City, onArrive?: () => void) => void;
  resetToCity: (city: City) => void;
}

interface WorldMapProps {
  city: City | null; // bbox + center for lamp→cell grid join
  globalCells: CellsGeoJSON | null;
  cells: CellsGeoJSON | null; // current city's cells (may still be loading)
  streetlights: StreetlightsGeoJSON | null; // OSM lamps, null until loaded
  coverage: CoverageGeoJSON | null; // outline of the analysed grid, null until loaded
  layer: MapLayer;
  year: number | null;
  selectedId: string | null;
  showCells: boolean; // the VNL/growth grid can be switched off entirely
  threeD: boolean; // lite fallback: 3D buildings + lamp models off
  interactive: boolean; // false while in space: clicks/hovers are city-only
  onSelectCell: (cell: CellProperties) => void;
}

const NIGHT_SOURCE = "night";
const NIGHT_LAYER = "night-lights";
const GLOBAL_SOURCE = "global-cells";
const GLOBAL_LAYER = "global-cells-fill";
const LIGHTS_SOURCE = "streetlights";
const LIGHTS_GLOW_LAYER = "streetlights-glow";
const LIGHTS_CORE_LAYER = "streetlights-core";
const STARFIELD_LAYER = "starfield";
const COVERAGE_SOURCE = "coverage";
const COVERAGE_MASK_LAYER = "coverage-mask";
const COVERAGE_OUTLINE_LAYER = "coverage-outline";
const CELLS_SOURCE = "cells";
const FILL_LAYER = "cells-fill";
const OUTLINE_LAYER = "cells-selected-outline";
const EMPTY_FC: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

type Expression = ExpressionSpecification;
type LngLatBoundsLike = [[number, number], [number, number]];

function cityBounds(city: City, pad = CITY_BOUNDS_PADDING_DEG): LngLatBoundsLike {
  const [west, south, east, north] = city.bbox;
  return [[west - pad, south - pad], [east + pad, north + pad]];
}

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

function rampExpression(input: Expression, stops: Array<[number, string]>): Expression {
  return ["interpolate", ["linear"], input, ...stops.flat()] as unknown as Expression;
}

function tierMatch(): Expression {
  const byTier: unknown[] = ["match", ["get", "tier"]];
  for (let tier = TIER_MIN; tier <= TIER_MAX; tier++) byTier.push(tier, TIER_COLORS[tier]);
  byTier.push(COLORS.panel); // fallback, never expected
  return byTier as unknown as Expression;
}

function zoomScale(range: [number, number], px: [number, number]): Expression {
  return ["interpolate", ["linear"], ["zoom"], range[0], px[0], range[1], px[1],
  ] as unknown as Expression;
}

/**
 * Lamp opacity: fades in over STREETLIGHT_FADE_ZOOM, scaled by the lamp's
 * measured intensity `i` with a high floor so dim fixtures stay clearly lit.
 * The ["zoom"] interpolation must be outermost, so the per-lamp term rides in
 * the stop value.
 */
function lampFadeOpacity(max: number, handOff = false): Expression {
  const scale = ["+", STREETLIGHT_INTENSITY_FLOOR,
    ["*", 1 - STREETLIGHT_INTENSITY_FLOOR, ["coalesce", ["get", "i"], 1]]];
  const full = ["*", max, scale];
  // One top-level zoom interpolation with the data-driven term in the stop
  // VALUES. A ["zoom"] expression is only legal as the outermost expression —
  // nesting it inside a multiply throws at addLayer.
  if (!handOff) {
    return ["interpolate", ["linear"], ["zoom"],
      STREETLIGHT_FADE_ZOOM[0], 0,
      STREETLIGHT_FADE_ZOOM[1], full,
    ] as unknown as Expression;
  }
  return ["interpolate", ["linear"], ["zoom"],
    STREETLIGHT_FADE_ZOOM[0], 0,
    STREETLIGHT_FADE_ZOOM[1], full,
    STREETLIGHT_HANDOFF_ZOOM[0], full,
    STREETLIGHT_HANDOFF_ZOOM[1], 0,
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
  // Default: EOG VNL radiance (stored as radiance or legacy severity field).
  return rampExpression(
    ["coalesce", ["get", "radiance"], ["get", "severity"], 0],
    RADIANCE_RAMP,
  );
}

const WorldMap = forwardRef<WorldMapHandle, WorldMapProps>(function WorldMap(
  {
    city, globalCells, cells, streetlights, coverage, layer, year, selectedId, showCells,
    threeD, interactive, onSelectCell,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapboxMap | null>(null);
  const modelLayerRef = useRef<StreetlightModelLayer | null>(null);
  const spinRef = useRef<number | null>(null);
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  const onSelectCellRef = useRef(onSelectCell);
  onSelectCellRef.current = onSelectCell;
  const [mapReady, setMapReady] = useState(false);
  const starfieldRef = useRef<StarfieldLayer | null>(null);
  // State, not just the ref: the layer is created inside an async catalog fetch
  // that resolves AFTER mapReady flips, and assigning a ref does not re-render.
  // Without this flag the effects below run once against a null ref and never
  // run again, so the sky stays empty with no error anywhere.
  const [starfieldReady, setStarfieldReady] = useState(false);
  const [hovered, setHovered] = useState<{ cell: CellProperties; x: number; y: number } | null>(null);

  // Glow tracks the same VNL (and scrubber year) as the cell fill.
  const cellGridIndex = useMemo(() => {
    if (!city || !cells) return null;
    return buildCellGridIndex(city, cells);
  }, [city, cells]);

  const litStreetlights = useMemo(() => {
    if (!streetlights || !cellGridIndex) return streetlights;
    return remapStreetlightIntensity(streetlights, cellGridIndex, year);
  }, [streetlights, cellGridIndex, year]);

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
      center: DEFAULT_CITY_CENTER,
      zoom: CITY_ZOOM,
      pitch: CITY_PITCH,
      minZoom: CITY_MIN_ZOOM,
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
          // Self-lit + contrast-punched: the basemap's dusk lighting otherwise
          // crushes the texture's city glows to near-black.
          "raster-emissive-strength": OVERLAY_EMISSIVE_STRENGTH,
          "raster-contrast": NIGHT_TEXTURE_CONTRAST,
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
          "fill-emissive-strength": OVERLAY_EMISSIVE_STRENGTH,
        },
      });

      map.addSource(CELLS_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: FILL_LAYER,
        type: "fill",
        source: CELLS_SOURCE,
        slot: CELL_SLOT,
        paint: {
          "fill-color": fillColorExpression("vnl", null),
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

      // Coverage mask. Sits ABOVE the cell grid but below the lamps, so the
      // dimmed area covers the basemap and any stray cells outside the traced
      // outline, while the lights still read on top.
      map.addSource(COVERAGE_SOURCE, { type: "geojson", data: EMPTY_FC });
      map.addLayer({
        id: COVERAGE_MASK_LAYER,
        type: "fill",
        source: COVERAGE_SOURCE,
        slot: CELL_SLOT,
        filter: ["==", ["get", "role"], "mask"],
        paint: {
          "fill-color": COVERAGE_MASK_COLOR,
          "fill-color-use-theme": "none",
          "fill-opacity": COVERAGE_MASK_OPACITY,
        },
      });
      map.addLayer({
        id: COVERAGE_OUTLINE_LAYER,
        type: "line",
        source: COVERAGE_SOURCE,
        slot: CELL_SLOT,
        filter: ["==", ["get", "role"], "outline"],
        paint: {
          "line-color": COVERAGE_OUTLINE_COLOR,
          "line-color-use-theme": "none",
          "line-width": COVERAGE_OUTLINE_WIDTH,
          "line-opacity": COVERAGE_OUTLINE_OPACITY,
        },
      });

      // Street lamps last so they sit above the cell grid: the grid is the
      // measurement, the lamps are what produced it.
      map.addSource(LIGHTS_SOURCE, { type: "geojson", data: EMPTY_FC });

      // Uniform bright amber halo + warm-white core per lamp (team-preferred
      // look): every fixture reads as a light at full strength. Emissive and
      // theme-exempt so neither the scene lighting nor the LUT can dim them.
      for (const lamp of [
        { id: LIGHTS_GLOW_LAYER, radius: STREETLIGHT_HALO_RADIUS_PX,
          color: STREETLIGHT_HALO_COLOR, blur: STREETLIGHT_HALO_BLUR,
          // Hands off to the 3D lamp posts like the core does. Left running,
          // this 2D halo draws through buildings at street zoom.
          opacity: STREETLIGHT_HALO_OPACITY,
          maxzoom: STREETLIGHT_MODEL_MIN_ZOOM, handOff: true },
        // Core dots hand off to the 3D lamp posts at street zoom.
        { id: LIGHTS_CORE_LAYER, radius: STREETLIGHT_CORE_RADIUS_PX,
          color: STREETLIGHT_CORE_COLOR, blur: 0,
          opacity: STREETLIGHT_CORE_OPACITY,
          maxzoom: STREETLIGHT_MODEL_MIN_ZOOM, handOff: true },
      ]) {
        map.addLayer({
          id: lamp.id,
          type: "circle",
          source: LIGHTS_SOURCE,
          slot: LIGHTS_SLOT,
          minzoom: STREETLIGHT_FADE_ZOOM[0],
          ...(lamp.maxzoom !== null ? { maxzoom: lamp.maxzoom } : {}),
          paint: {
            "circle-color": lamp.color,
            "circle-radius": zoomScale(STREETLIGHT_SIZE_ZOOM, lamp.radius),
            "circle-blur": lamp.blur,
            "circle-opacity": lampFadeOpacity(lamp.opacity, lamp.handOff),
            "circle-emissive-strength": OVERLAY_EMISSIVE_STRENGTH,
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

      // Past street zoom each lamp also gets an instanced 3D model — pole,
      // glowing head, downward light cone — brightness-matched to its `i`.
      const modelLayer = createStreetlightModelLayer("streetlights-3d");
      modelLayerRef.current = modelLayer;
      map.addLayer(modelLayer);

      // The real sky. Added last so it composites over the city, but it depth
      // TESTS against it, so buildings still occlude stars near the horizon.
      loadStarCatalog()
        .then((catalog) => {
          if (!mapRef.current) return;
          const layer = createStarfieldLayer(catalog, {
            id: STARFIELD_LAYER,
            limitingMag: 4,
          });
          starfieldRef.current = layer;
          map.addLayer(layer);
          setStarfieldReady(true);
          if (process.env.NODE_ENV === "development") {
            (window as unknown as { __starfield?: StarfieldLayer }).__starfield = layer;
          }
        })
        .catch((err) => console.warn("[starfield] catalog unavailable", err));

      setMapReady(true);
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
        onArrive?.();
        return;
      }
      stopSpin();
      if (onArrive) map.once("moveend", onArrive);
      map.flyTo({
        center: city.center,
        zoom: CITY_ZOOM,
        pitch: CITY_PITCH,
        bearing: 0,
        duration: FLY_TO_CITY_MS,
        essential: true,
      });
    },
    descendToCity: (city, onArrive) => {
      const map = mapRef.current;
      if (!map) {
        onArrive?.();
        return;
      }
      stopSpin();
      map.stop();
      map.jumpTo({
        center: city.center,
        zoom: CITY_MIN_ZOOM,
        pitch: 0,
        bearing: 0,
      });
      if (onArrive) map.once("moveend", onArrive);
      map.flyTo({
        center: city.center,
        zoom: CITY_ZOOM,
        pitch: CITY_PITCH,
        bearing: 0,
        duration: FLY_TO_CITY_MS,
        essential: true,
      });
    },
    resetToCity: (city) => {
      const map = mapRef.current;
      if (!map) return;
      stopSpin();
      map.flyTo({
        center: city.center,
        zoom: CITY_ZOOM,
        pitch: CITY_PITCH,
        bearing: 0,
        duration: MAP_FLY_MS,
        essential: true,
      });
    },
  }));

  // Clamp pan/zoom to the demo city so the globe never shows empty oceans.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !city) return;
    map.setMaxBounds(cityBounds(city));
    map.setMinZoom(CITY_MIN_ZOOM);
  }, [mapReady, city]);

  // Data updates: sources swap in place, the camera never resets.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !globalCells) return;
    (map.getSource(GLOBAL_SOURCE) as GeoJSONSource).setData(globalCells as GeoJSON.FeatureCollection);
  }, [mapReady, globalCells]);

  // Point the sky at this city, now. One rotation matrix for the whole
  // catalog, so this is cheap enough to redo as the night advances.
  useEffect(() => {
    const layer = starfieldRef.current;
    if (!mapReady || !starfieldReady || !layer || !city) return;
    const [lng, lat] = city.center;
    layer.setSite(lat, lng, new Date());
  }, [mapReady, starfieldReady, city]);

  // How many of those stars you can actually see is NOT a style choice — it is
  // `nelm_crumey`, the naked-eye limiting magnitude computed for this cell from
  // its measured VNL radiance. Selecting a zone shows that zone's real sky.
  useEffect(() => {
    const layer = starfieldRef.current;
    if (!mapReady || !starfieldReady || !layer) return;
    const selected = selectedId && cells
      ? cells.features.find((f) => f.properties.id === selectedId)
      : null;
    const nelm = selected?.properties?.nelm_crumey;
    layer.setLimitingMag(typeof nelm === "number" ? nelm : STAR_DEFAULT_LIMIT_MAG);
  }, [mapReady, starfieldReady, selectedId, cells]);

  // Coverage: feed the mask, and clamp the camera to the analysed area so the
  // user cannot pan off into places we have no measurement for.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(COVERAGE_SOURCE) as GeoJSONSource).setData(
      (coverage as unknown as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
    if (!coverage) {
      // The runtime clears the clamp on null, but the published typings only
      // admit LngLatBoundsLike, so the cast is the honest way to say "clear".
      (map.setMaxBounds as (b: unknown) => void)(null);
      return;
    }
    const [w, s, e, n] = coverage.coverage.bbox;
    const pad = COVERAGE_BOUNDS_PAD_DEG;
    map.setMaxBounds([[w - pad, s - pad], [e + pad, n + pad]]);
  }, [mapReady, coverage]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(CELLS_SOURCE) as GeoJSONSource).setData((cells as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
  }, [mapReady, cells]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    (map.getSource(LIGHTS_SOURCE) as GeoJSONSource).setData(
      (litStreetlights as unknown as GeoJSON.FeatureCollection | null) ?? EMPTY_FC);
    modelLayerRef.current?.setLights(
      (litStreetlights?.features ?? []).map((f) => [
        f.geometry.coordinates[0],
        f.geometry.coordinates[1],
        f.properties.i,
      ]),
    );
  }, [mapReady, litStreetlights]);

  // Lite fallback: drop the 3D buildings and the lamp models/particles when
  // the machine can't hold frame rate (e.g. while screen-recording).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const key of ["show3dObjects", "show3dBuildings", "show3dLandmarks", "show3dFacades"]) {
      map.setConfigProperty("basemap", key, threeD);
    }
    modelLayerRef.current?.setEnabled(threeD);
  }, [mapReady, threeD]);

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
            className="panel pointer-events-none absolute z-10 rounded-md px-3 py-2 text-popover-foreground"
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
