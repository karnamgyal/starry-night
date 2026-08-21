// glRenderer.ts — bind three.js to an expo-gl context.
//
// This is the job expo-three would normally do. We do it by hand for one
// concrete reason: expo-three declares a peer dependency of three ^0.166 and
// would conflict with the version here, and it is not worth carrying an
// unmaintained package underneath the single most important layer in the app.
// The binding itself is about twenty lines.

import * as THREE from 'three';
import type { ExpoWebGLRenderingContext } from 'expo-gl';

/**
 * three.js insists on a canvas-shaped object even when it is handed an existing
 * context. React Native has no DOM, so we supply the minimum surface three
 * actually touches: dimensions, a getContext that returns what we already have,
 * and no-op event plumbing.
 */
function fakeCanvas(gl: ExpoWebGLRenderingContext) {
  return {
    width: gl.drawingBufferWidth,
    height: gl.drawingBufferHeight,
    clientWidth: gl.drawingBufferWidth,
    clientHeight: gl.drawingBufferHeight,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => gl,
    getBoundingClientRect: () => ({
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
      top: 0,
      left: 0,
      right: gl.drawingBufferWidth,
      bottom: gl.drawingBufferHeight,
    }),
  } as unknown as HTMLCanvasElement;
}

export type SkyRenderer = {
  renderer: THREE.WebGLRenderer;
  width: number;
  height: number;
  /** Draw one frame and hand the buffer to Expo. */
  present: (scene: THREE.Scene, camera: THREE.Camera) => void;
  dispose: () => void;
};

export function createRenderer(gl: ExpoWebGLRenderingContext): SkyRenderer {
  const width = gl.drawingBufferWidth;
  const height = gl.drawingBufferHeight;

  const renderer = new THREE.WebGLRenderer({
    canvas: fakeCanvas(gl),
    context: gl as unknown as WebGLRenderingContext,
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
  });

  renderer.setSize(width, height, false);
  // Fully transparent clear colour: the camera feed lives underneath this view,
  // and any non-zero alpha here would fog the real world.
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = true;

  return {
    renderer,
    width,
    height,
    present(scene, camera) {
      renderer.render(scene, camera);
      // Without endFrameEXP the GL work is queued but never composited, and the
      // view stays stubbornly black.
      gl.endFrameEXP();
    },
    dispose() {
      renderer.dispose();
    },
  };
}
