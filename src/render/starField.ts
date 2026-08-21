// starField.ts — turning catalog rows into something that looks like a sky.
//
// Two things carry the illusion, and neither is decorative:
//   * COLOUR comes from the catalog's B-V index via a real temperature fit, so
//     Betelgeuse is orange and Rigel is blue because they are, not because a
//     gradient was chosen.
//   * BRIGHTNESS is compressed. Raw flux spans ~1500x between Sirius and a
//     mag-6.5 star; drawn literally you get one blinding dot and 2000 invisible
//     ones. Planetariums compress, and so do we — but only the presentation.
//     The visibility decision itself stays on true magnitudes.

import * as THREE from 'three';
import type { SkyModel } from '../astro/catalog';
import { colorIndex, magnitude } from '../astro/catalog';

/**
 * B-V colour index -> effective temperature, Ballesteros (2012):
 *
 *   T = 4600 * ( 1/(0.92*BV + 1.7) + 1/(0.92*BV + 0.62) )
 *
 * Good to a few percent across the main sequence, which is far tighter than the
 * eye can judge on a phone at night.
 */
export function bvToKelvin(bv: number): number {
  const b = Math.max(-0.4, Math.min(2.0, bv));
  return 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
}

/**
 * Blackbody temperature -> linear RGB, using the standard piecewise fit to the
 * Planck locus. Returns values normalised so the brightest channel is 1, because
 * overall intensity is carried separately by the magnitude term.
 */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = Math.max(1000, Math.min(40000, kelvin)) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }

  if (t >= 66) b = 255;
  else if (t <= 19) b = 0;
  else b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;

  const clamp = (v: number) => Math.max(0, Math.min(255, v)) / 255;
  let rgb: [number, number, number] = [clamp(r), clamp(g), clamp(b)];

  // Real starlight at night is desaturated — the eye's colour response is weak
  // at low light. Pulling toward white keeps Betelgeuse recognisably warm
  // without the field looking like confetti.
  const DESATURATE = 0.45;
  rgb = rgb.map((c) => c + (1 - c) * DESATURATE) as [number, number, number];

  const peak = Math.max(...rgb);
  return peak > 0 ? (rgb.map((c) => c / peak) as [number, number, number]) : [1, 1, 1];
}

export type StarFieldOptions = {
  /** Stars fainter than this are not drawn at all. */
  limitingMagnitude: number;
  /** Screen height in px, used to keep point sizes stable across densities. */
  viewportHeight: number;
  /** Vertical field of view in degrees, matched to the physical camera. */
  fovDeg: number;
};

/**
 * Per-star point size in pixels.
 *
 * Rather than flux, we use a compressed response tied to how far above the
 * limit a star sits. A star exactly at the limit is a single faint pixel; each
 * magnitude brighter roughly doubles the disc. This is the relationship that
 * makes constellations readable — the pattern lives in the bright stars, and
 * literal flux would drown it.
 */
function pointSize(apparentMag: number, limit: number, pxPerDeg: number): number {
  const above = Math.max(0, limit - apparentMag);
  const base = 1.1 + 1.05 * Math.pow(above, 0.85);
  // Scale with angular resolution so the sky looks the same on every device.
  return base * (pxPerDeg / 26);
}

/** Opacity, so stars near the limit fade in rather than popping. */
function pointAlpha(apparentMag: number, limit: number): number {
  const above = limit - apparentMag;
  if (above <= 0) return 0;
  return Math.min(1, 0.25 + 0.75 * Math.min(1, above / 1.2));
}

export type StarField = {
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  /** Catalog index for each drawn vertex, for tap/bore-sight lookup. */
  drawnIndices: Uint32Array;
  /**
   * Re-fill the buffers for a new limiting magnitude or a rebuilt sky. Reuses
   * the allocated attributes so the toggle does not churn GPU memory mid-demo.
   */
  update: (sky: SkyModel, opts: StarFieldOptions) => number;
  dispose: () => void;
};

const VERTEX_SHADER = `
attribute float size;
attribute float alpha;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = color;
  vAlpha = alpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = size;
}
`;

// A radial falloff computed in the shader rather than sampled from a sprite:
// sharper at small sizes, no texture to ship, and no filtering artefacts when a
// star is barely more than a pixel across.
const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  // Tight core plus a soft halo — roughly how a real point source lands on a
  // lens, and what stops small stars looking like square pixels.
  float core = pow(1.0 - r, 2.2);
  float halo = pow(1.0 - r, 0.6) * 0.28;
  gl_FragColor = vec4(vColor, (core + halo) * vAlpha);
}
`;

export function createStarField(capacity: number): StarField {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(capacity * 3);
  const colors = new Float32Array(capacity * 3);
  const sizes = new Float32Array(capacity);
  const alphas = new Float32Array(capacity);
  const drawnIndices = new Uint32Array(capacity);

  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('size', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    vertexColors: true,
    transparent: true,
    // Additive is what makes light behave like light: overlapping stars in a
    // dense field sum instead of occluding, and the camera feed shows through.
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
  });

  const points = new THREE.Points(geometry, material);
  // The sky sphere is centred on the camera, so nothing should ever frustum-cull
  // it away when the phone swings past a pole.
  points.frustumCulled = false;

  // Colour per catalog index is fixed for the life of the app, so compute it
  // once rather than on every toggle.
  const cachedRgb = new Float32Array(colorIndex.length * 3);
  for (let i = 0; i < colorIndex.length; i++) {
    const [r, g, b] = kelvinToRgb(bvToKelvin(colorIndex[i]));
    cachedRgb[i * 3] = r;
    cachedRgb[i * 3 + 1] = g;
    cachedRgb[i * 3 + 2] = b;
  }

  function update(sky: SkyModel, opts: StarFieldOptions): number {
    const { limitingMagnitude: limit, viewportHeight, fovDeg } = opts;
    const pxPerDeg = viewportHeight / fovDeg;

    let n = 0;
    for (let i = 0; i < sky.size && n < capacity; i++) {
      // A small negative floor keeps stars from vanishing abruptly at the
      // horizon line, which reads as a rendering glitch rather than a horizon.
      if (sky.altitude[i] < -2) continue;
      const am = sky.apparentMag[i];
      if (am > limit) continue;

      positions[n * 3] = sky.positions[i * 3];
      positions[n * 3 + 1] = sky.positions[i * 3 + 1];
      positions[n * 3 + 2] = sky.positions[i * 3 + 2];

      colors[n * 3] = cachedRgb[i * 3];
      colors[n * 3 + 1] = cachedRgb[i * 3 + 1];
      colors[n * 3 + 2] = cachedRgb[i * 3 + 2];

      sizes[n] = pointSize(am, limit, pxPerDeg);
      alphas[n] = pointAlpha(am, limit);
      drawnIndices[n] = i;
      n++;
    }

    geometry.setDrawRange(0, n);
    (geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (geometry.getAttribute('size') as THREE.BufferAttribute).needsUpdate = true;
    (geometry.getAttribute('alpha') as THREE.BufferAttribute).needsUpdate = true;
    geometry.computeBoundingSphere();
    return n;
  }

  return {
    points,
    geometry,
    material,
    drawnIndices,
    update,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Exposed for the bloom animation: how many stars a given limit would draw. */
export function starsAtLimit(sky: SkyModel, limit: number): number {
  return sky.countVisible(limit, -2);
}

void magnitude;
