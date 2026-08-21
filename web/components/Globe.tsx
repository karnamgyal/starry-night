"use client";

// State 1 (SPEC §8): full-bleed night-lights globe with the worldwide
// hotspot cells drawn as flat tier-colored polygons. Auto-rotates until
// interaction; flyTo() eases to a city, then onArrive fires so the page can
// cross-fade to the CityMap.
import dynamic from "next/dynamic";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { GlobeMethods } from "react-globe.gl";
import {
  GLOBE_ATMOSPHERE_ALTITUDE,
  GLOBE_AUTO_ROTATE_SPEED,
  GLOBE_BACKGROUND,
  GLOBE_CELL_ALTITUDE,
  GLOBE_CELL_OPACITY,
  GLOBE_CITY_ALTITUDE,
  GLOBE_FLY_MS,
  GLOBE_INITIAL_ALTITUDE,
  GLOBE_MAX_CELLS,
  GLOBE_TEXTURE_PATH,
  MAX_DEVICE_PIXEL_RATIO,
  TIER_COLORS,
} from "@/lib/constants";
import type { Cell, CellsGeoJSON, City } from "@/lib/schemas";

const GlobeGL = dynamic(() => import("react-globe.gl"), { ssr: false });

export interface GlobeHandle {
  flyTo: (city: City, onArrive: () => void) => void;
}

interface GlobeProps {
  /** Coarse worldwide cells (global/cells.geojson); null until loaded/absent. */
  globalCells: CellsGeoJSON | null;
}

const TRANSPARENT = "rgba(0,0,0,0)";

function tierColor(cell: object): string {
  const { tier } = (cell as Cell).properties;
  const hex = TIER_COLORS[tier];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${GLOBE_CELL_OPACITY})`;
}

const Globe = forwardRef<GlobeHandle, GlobeProps>(function Globe(
  { globalCells },
  ref,
) {
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // Display cap: worst cells first so a large real-world file stays smooth.
  const polygons = useMemo(() => {
    if (!globalCells) return [];
    return [...globalCells.features]
      .sort((a, b) => a.properties.rank - b.properties.rank)
      .slice(0, GLOBE_MAX_CELLS);
  }, [globalCells]);

  useEffect(() => {
    const measure = () =>
      setSize({ width: window.innerWidth, height: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const handleGlobeReady = useCallback(() => {
    const globe = globeRef.current;
    if (!globe) return;
    globe.renderer().setPixelRatio(
      Math.min(window.devicePixelRatio, MAX_DEVICE_PIXEL_RATIO),
    );
    const controls = globe.controls();
    controls.autoRotate = true;
    controls.autoRotateSpeed = GLOBE_AUTO_ROTATE_SPEED;
    globe.pointOfView({ altitude: GLOBE_INITIAL_ALTITUDE });
  }, []);

  useImperativeHandle(ref, () => ({
    flyTo: (city, onArrive) => {
      const globe = globeRef.current;
      if (!globe) return;
      globe.controls().autoRotate = false;
      globe.pointOfView(
        { lat: city.center[1], lng: city.center[0], altitude: GLOBE_CITY_ALTITUDE },
        GLOBE_FLY_MS,
      );
      window.setTimeout(onArrive, GLOBE_FLY_MS);
    },
  }));

  if (size.width === 0) return null;

  return (
    <GlobeGL
      ref={globeRef}
      width={size.width}
      height={size.height}
      globeImageUrl={GLOBE_TEXTURE_PATH}
      backgroundColor={GLOBE_BACKGROUND}
      atmosphereAltitude={GLOBE_ATMOSPHERE_ALTITUDE}
      polygonsData={polygons}
      // Spherical winding: three-globe treats a ring's complement as inside
      // for RFC-7946 (counterclockwise) rings, so reverse to clockwise here.
      // (Typed `as never` because react-globe.gl types coordinates loosely.)
      polygonGeoJsonGeometry={((cell: object) => {
        const { coordinates } = (cell as Cell).geometry;
        return {
          type: "Polygon",
          coordinates: coordinates.map((ring) => [...ring].reverse()),
        };
      }) as never}
      polygonCapColor={tierColor}
      polygonSideColor={() => TRANSPARENT}
      polygonStrokeColor={() => TRANSPARENT}
      polygonAltitude={GLOBE_CELL_ALTITUDE}
      polygonsTransitionDuration={0}
      onGlobeReady={handleGlobeReady}
    />
  );
});

export default Globe;
