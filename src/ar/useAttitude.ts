// useAttitude.ts — subscribe to fused device attitude and expose it to the
// render loop.
//
// Deliberately ref-based, not state-based. Orientation updates ~60x a second;
// routing that through React state would re-render the tree sixty times a second
// and stutter the very animation it is driving. The GL loop reads the ref
// directly, and React only hears about slow things (permission, availability).

import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { DeviceMotion } from 'expo-sensors';
import * as THREE from 'three';
import {
  AttitudeFilter,
  boresightAltAz,
  boresightVector,
  resolveConvention,
  type AttitudeConvention,
  type ConventionProbeSample,
  type ConventionVerdict,
  type DeviceRotation,
  type EulerOrder,
} from './attitude';

/**
 * expo-sensors does not normalise attitude across platforms — iOS forwards raw
 * CoreMotion (NWU frame), Android adapts to W3C (ENU frame). Pick here, once.
 * See the long note in attitude.ts.
 */
const CONVENTION: AttitudeConvention =
  Platform.OS === 'ios' ? 'ios-coremotion-nwu' : 'w3c-enu';

export type AttitudeStatus = 'idle' | 'unavailable' | 'denied' | 'active';

export type AttitudeHandle = {
  status: AttitudeStatus;
  /** Smoothed camera orientation. Read every frame; never triggers a render. */
  quaternion: React.MutableRefObject<THREE.Quaternion>;
  /** Latest raw reading, for the debug HUD. */
  raw: React.MutableRefObject<DeviceRotation>;
  /** Bore-sight direction in world space. */
  boresight: React.MutableRefObject<THREE.Vector3>;
  /** Manual heading correction in radians; the drag fallback writes here. */
  yawTrim: React.MutableRefObject<number>;
  /** Nudge the heading, e.g. from a drag gesture. */
  adjustYaw: (deltaRadians: number) => void;
  /** Current bore-sight altitude/azimuth, sampled on demand (not per frame). */
  readAltAz: () => { altitude: number; azimuth: number };
  /** Result of the gravity-based Euler-order probe; null until it has run. */
  verdict: ConventionVerdict | null;
};

export function useAttitude(smoothing = 0.15): AttitudeHandle {
  const [status, setStatus] = useState<AttitudeStatus>('idle');

  const filter = useRef(new AttitudeFilter(smoothing));
  const quaternion = useRef(new THREE.Quaternion());
  const boresight = useRef(new THREE.Vector3(0, 0, -1));
  const raw = useRef<DeviceRotation>({ alpha: 0, beta: 0, gamma: 0 });
  const yawTrim = useRef(0);

  // Euler-order probe. Apple never documented CoreMotion's composition order, so
  // we measure it against gravity instead of trusting a default. Samples are
  // collected only while the phone is meaningfully tilted — a flat phone cannot
  // tell the orders apart, and feeding it flat samples would produce a confident
  // wrong answer.
  const probeSamples = useRef<ConventionProbeSample[]>([]);
  const resolvedOrder = useRef<EulerOrder | undefined>(undefined);
  const [verdict, setVerdict] = useState<ConventionVerdict | null>(null);

  useEffect(() => {
    let sub: { remove: () => void } | null = null;
    let cancelled = false;

    (async () => {
      const available = await DeviceMotion.isAvailableAsync();
      if (cancelled) return;
      if (!available) {
        setStatus('unavailable');
        return;
      }

      const perm = await DeviceMotion.requestPermissionsAsync();
      if (cancelled) return;
      if (!perm.granted) {
        setStatus('denied');
        return;
      }

      // 60 Hz. The OS fusion runs at its own rate regardless; this is how often
      // we sample it. Faster buys nothing at 60 fps and costs battery.
      DeviceMotion.setUpdateInterval(16);

      sub = DeviceMotion.addListener((data) => {
        if (!data.rotation) return;
        raw.current = data.rotation as DeviceRotation;

        const g = data.accelerationIncludingGravity;
        if (g && resolvedOrder.current === undefined) {
          // Require real tilt: |g_z| well below 1g means the phone is not flat.
          const mag = Math.hypot(g.x, g.y, g.z);
          const tilted = mag > 1 && Math.abs(g.z) / mag < 0.9;
          if (tilted) {
            probeSamples.current.push({ rotation: raw.current, gravity: g });
            if (probeSamples.current.length >= 24) {
              const v = resolveConvention(probeSamples.current, CONVENTION);
              setVerdict(v);
              if (v.confident) {
                resolvedOrder.current = v.order;
              } else {
                // Inconclusive window — drop it and gather a fresh one rather
                // than locking in a coin flip.
                probeSamples.current = [];
              }
            }
          }
        }

        const q = filter.current.update(raw.current, {
          yawTrim: yawTrim.current,
          convention: CONVENTION,
          eulerOrder: resolvedOrder.current,
        });
        quaternion.current.copy(q);
        boresightVector(q, boresight.current);
      });

      setStatus('active');
    })();

    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, []);

  const adjustYaw = useCallback((delta: number) => {
    yawTrim.current += delta;
  }, []);

  const readAltAz = useCallback(() => boresightAltAz(quaternion.current), []);

  return { status, quaternion, raw, boresight, yawTrim, adjustYaw, readAltAz, verdict };
}
