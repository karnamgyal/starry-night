"use client";

// State 1 (SPEC §8): full-bleed night-lights globe. Auto-rotates until
// interaction; flyTo() eases to a city, then onArrive fires so the page can
// cross-fade to the CityMap.
import dynamic from "next/dynamic";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { GlobeMethods } from "react-globe.gl";
import {
  GLOBE_ATMOSPHERE_ALTITUDE,
  GLOBE_AUTO_ROTATE_SPEED,
  GLOBE_BACKGROUND,
  GLOBE_CITY_ALTITUDE,
  GLOBE_FLY_MS,
  GLOBE_INITIAL_ALTITUDE,
  GLOBE_TEXTURE_PATH,
  MAX_DEVICE_PIXEL_RATIO,
} from "@/lib/constants";
import type { City } from "@/lib/schemas";

const GlobeGL = dynamic(() => import("react-globe.gl"), { ssr: false });

export interface GlobeHandle {
  flyTo: (city: City, onArrive: () => void) => void;
}

const Globe = forwardRef<GlobeHandle>(function Globe(_props, ref) {
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });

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
      onGlobeReady={handleGlobeReady}
    />
  );
});

export default Globe;
