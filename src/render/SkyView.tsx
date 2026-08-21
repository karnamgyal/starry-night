// SkyView.tsx — the transparent star layer that sits over the camera feed.
//
// The render loop here is deliberately dull, and that is the point. Every frame
// it does exactly two things: copy the smoothed attitude onto the camera, and
// draw. It never moves a star, never integrates anything, never accumulates
// state. All the intelligence lives upstream in the sky model, which is rebuilt
// on a slow cadence.

import { useCallback, useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import * as THREE from 'three';
import { createRenderer, type SkyRenderer } from './glRenderer';
import { createStarField, type StarField } from './starField';
import type { SkyModel } from '../astro/catalog';

/**
 * Vertical field of view, degrees.
 *
 * This MUST match the physical camera or stars slide against the real world as
 * you pan — a slow, queasy drift that reads as broken tracking even though the
 * attitude maths is perfect. expo-camera does not expose the true FOV, so this
 * is a calibrated constant: point at a distant landmark, line a star up with it,
 * rotate the phone, and adjust until the pairing holds across the whole sweep.
 * Most phone rear cameras land between 55 and 62 degrees vertical.
 */
export const DEFAULT_FOV_DEG = 58;

export type SkyViewProps = {
  sky: SkyModel;
  /** Stars fainter than this are not drawn. Animating it produces the bloom. */
  limitingMagnitude: number;
  /** Smoothed camera orientation, updated outside React by useAttitude. */
  quaternion: React.MutableRefObject<THREE.Quaternion>;
  fovDeg?: number;
  /** Bumped by the caller whenever the sky model is rebuilt. */
  revision: number;
  onReady?: (info: { drawn: number }) => void;
};

export function SkyView({
  sky,
  limitingMagnitude,
  quaternion,
  fovDeg = DEFAULT_FOV_DEG,
  revision,
  onReady,
}: SkyViewProps) {
  const gpu = useRef<SkyRenderer | null>(null);
  const field = useRef<StarField | null>(null);
  const scene = useRef<THREE.Scene | null>(null);
  const camera = useRef<THREE.PerspectiveCamera | null>(null);
  const frame = useRef<number | null>(null);

  // Mirror the props the render loop needs into refs. The loop runs outside
  // React's lifecycle, so reading props directly would capture stale values from
  // whichever render created the closure.
  const limitRef = useRef(limitingMagnitude);
  const revisionRef = useRef(revision);
  const appliedRef = useRef({ limit: NaN, revision: -1 });
  limitRef.current = limitingMagnitude;
  revisionRef.current = revision;

  const onContextCreate = useCallback(
    (gl: ExpoWebGLRenderingContext) => {
      const g = createRenderer(gl);
      gpu.current = g;

      const s = new THREE.Scene();
      scene.current = s;

      const cam = new THREE.PerspectiveCamera(fovDeg, g.width / g.height, 0.1, 10);
      // The camera sits at the centre of the celestial sphere. Stars are unit
      // vectors around it, so translation is meaningless here — only rotation.
      cam.position.set(0, 0, 0);
      camera.current = cam;

      const f = createStarField(sky.size);
      field.current = f;
      s.add(f.points);

      const drawn = f.update(sky, {
        limitingMagnitude: limitRef.current,
        viewportHeight: g.height,
        fovDeg,
      });
      appliedRef.current = { limit: limitRef.current, revision: revisionRef.current };
      onReady?.({ drawn });

      const loop = () => {
        frame.current = requestAnimationFrame(loop);
        const gg = gpu.current;
        const ff = field.current;
        if (!gg || !ff || !scene.current || !camera.current) return;

        // Rebuild buffers only when something actually changed. The toggle
        // animates the limit continuously, so this fires during the bloom and
        // then goes quiet.
        const applied = appliedRef.current;
        if (applied.limit !== limitRef.current || applied.revision !== revisionRef.current) {
          ff.update(sky, {
            limitingMagnitude: limitRef.current,
            viewportHeight: gg.height,
            fovDeg,
          });
          appliedRef.current = { limit: limitRef.current, revision: revisionRef.current };
        }

        // The entire per-frame contribution of the phone: one quaternion copy.
        camera.current.quaternion.copy(quaternion.current);
        gg.present(scene.current, camera.current);
      };
      loop();
    },
    [sky, fovDeg, quaternion, onReady]
  );

  useEffect(() => {
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      field.current?.dispose();
      gpu.current?.dispose();
    };
  }, []);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <GLView style={StyleSheet.absoluteFill} onContextCreate={onContextCreate} />
    </View>
  );
}
