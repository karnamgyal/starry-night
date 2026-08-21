// useSky.ts — location, time, and the sky model that follows from them.
//
// Owns the SLOW half of the app. The fast half (attitude, rendering) runs at
// 60 Hz and never touches React; this runs on a 30-second cadence and is
// allowed to re-render, because nothing here changes fast enough to see.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Location from 'expo-location';
import { SkyModel } from './catalog';
import { pristineConditions, skyConditions, type SkyConditions } from './lightPollution';
import { manualReading, radianceAt, type RadianceReading } from './radianceSource';

/**
 * Fallback observer. Used when location permission is refused so the app still
 * demonstrates something real rather than showing an empty sky — but the UI says
 * so, because a sky for the wrong place is worse than no sky if the user thinks
 * it is theirs.
 */
const FALLBACK_SITE = { latitude: 45.4215, longitude: -75.6972, label: 'Ottawa (default)' };

export type SkyState = {
  sky: SkyModel;
  /** Increments whenever the model is rebuilt, so the renderer knows to re-fill. */
  revision: number;
  latitude: number;
  longitude: number;
  locationLabel: string;
  usingRealLocation: boolean;
  reading: RadianceReading;
  conditions: SkyConditions;
  pristine: SkyConditions;
  ready: boolean;
  setPreset: (radiance: number, label: string) => void;
};

export function useSky(): SkyState {
  const model = useRef(new SkyModel());
  const [revision, setRevision] = useState(0);
  const [ready, setReady] = useState(false);
  const [site, setSite] = useState({ ...FALLBACK_SITE, real: false });
  const [reading, setReading] = useState<RadianceReading>({
    radiance: 25,
    source: 'estimate',
    label: 'Estimating…',
  });

  // --- Location, once. -------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;
        if (status === 'granted') {
          const pos = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });
          if (cancelled) return;
          setSite({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            label: `${pos.coords.latitude.toFixed(2)}, ${pos.coords.longitude.toFixed(2)}`,
            real: true,
          });
        }
      } catch {
        // Keep the fallback site; the UI already flags it as a default.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // --- Radiance for wherever we ended up. -----------------------------------
  useEffect(() => {
    let cancelled = false;
    radianceAt(site.latitude, site.longitude).then((r) => {
      if (!cancelled) setReading(r);
    });
    return () => {
      cancelled = true;
    };
  }, [site.latitude, site.longitude]);

  // --- Rebuild the sphere: on location change, then every 30 s. -------------
  //
  // 30 s of Earth rotation is ~0.125 degrees, a couple of pixels at phone FOV
  // and well inside the noise we already smooth away. Rebuilding faster costs
  // battery and buys nothing; rebuilding slower would eventually show.
  useEffect(() => {
    const rebuild = () => {
      const s = { latitude: site.latitude, longitude: site.longitude, date: new Date() };
      if (model.current.isStale(s)) {
        model.current.rebuild(s);
        setRevision((r) => r + 1);
        setReady(true);
      }
    };
    rebuild();
    const id = setInterval(rebuild, 30_000);
    return () => clearInterval(id);
  }, [site.latitude, site.longitude]);

  const setPreset = useCallback((radiance: number, label: string) => {
    setReading(manualReading(radiance, label));
  }, []);

  const conditions = useMemo(() => skyConditions(reading.radiance), [reading.radiance]);
  const pristine = useMemo(() => pristineConditions(), []);

  return {
    sky: model.current,
    revision,
    latitude: site.latitude,
    longitude: site.longitude,
    locationLabel: site.label,
    usingRealLocation: site.real,
    reading,
    conditions,
    pristine,
    ready,
    setPreset,
  };
}
