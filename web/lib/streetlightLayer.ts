// Instanced three.js lamp posts rendered as a Mapbox custom layer: past
// STREETLIGHT_MODEL_MIN_ZOOM each rendered lamp becomes a small 3D
// streetlight (pole + glowing head) whose beam is drawn as GPU particles —
// light motes that spawn at the head and drift to the ground, spreading to
// the beam radius. Head and particle brightness scale with the lamp's
// measured intensity `i` (the same per-lamp value that drives the circle
// glow), floored so dim fixtures stay visibly lit. Only the lamps inside
// the current viewport are instanced, via a coarse lng/lat bucket index.
//
// Particle motion is seeded with a deterministic coordinate hash — purely
// visual, reproducible between runs, never presented as data.
import mapboxgl from "mapbox-gl";
import type { CustomLayerInterface, Map as MapboxMap } from "mapbox-gl";
import * as THREE from "three";
import {
  LAMP_CONE_RADIUS_M,
  LAMP_HEAD_COLOR,
  LAMP_HEAD_RADIUS_M,
  LAMP_HEIGHT_M,
  LAMP_MODEL_INTENSITY_FLOOR,
  LAMP_PARTICLE_COLOR,
  LAMP_PARTICLE_EDGE_MIN,
  LAMP_PARTICLE_FALL_SPEED,
  LAMP_PARTICLE_HOT_COLOR,
  LAMP_PARTICLE_OPACITY,
  LAMP_PARTICLE_TWINKLE,
  LAMP_PARTICLE_SIZE_PX,
  LAMP_PARTICLES_PER_LAMP,
  LAMP_POLE_COLOR,
  LAMP_POLE_RADIUS_M,
  LIGHTS_SLOT,
  STREETLIGHT_MODEL_MAX_INSTANCES,
  STREETLIGHT_MODEL_MIN_ZOOM,
} from "./constants";

/** [lng, lat, intensity 0..1] */
export type LampPoint = [number, number, number];

export interface StreetlightModelLayer extends CustomLayerInterface {
  setLights: (lamps: LampPoint[]) => void;
  /** Lite mode: skip the 3D models + particles (and their repaint loop). */
  setEnabled: (on: boolean) => void;
}

// Coarse spatial index cell size in degrees (~500 m E–W in Toronto). Purely an
// implementation detail of viewport queries, not a visual constant.
const BUCKET_DEG = 0.005;

const bucketKey = (lng: number, lat: number) =>
  `${Math.floor(lng / BUCKET_DEG)},${Math.floor(lat / BUCKET_DEG)}`;

/** Deterministic 0..1 hash (same trick 15_streetlights.py uses for thinning). */
function hash01(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return h - Math.floor(h);
}

const PARTICLE_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uHeight;
  uniform float uRadius;
  uniform float uSizePx;
  uniform float uSpeed;
  uniform float uTwinkle;
  attribute vec3 aLampPos;
  attribute vec3 aSeed;      // x: angle 0..2pi, y: radial 0..1, z: phase 0..1
  attribute float aBright;   // floored intensity 0..1
  varying float vAlpha;
  varying float vHeat;       // 1 at the head -> 0 at the ground
  void main() {
    // t: 0 at the lamp head, 1 at the ground — loops with time.
    float t = fract(aSeed.z + uTime * uSpeed);
    float r = uRadius * t * aSeed.y;
    vec3 pos = aLampPos + vec3(cos(aSeed.x) * r, uHeight * (1.0 - t), sin(aSeed.x) * r);
    gl_Position = projectionMatrix * vec4(pos, 1.0);
    // Bigger near the head, and a size spread between particles.
    gl_PointSize = uSizePx * (0.6 + 0.4 * aBright) * (1.3 - 0.5 * t) * (0.7 + 0.6 * aSeed.y);
    // Per-particle twinkle at staggered rates.
    float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * (3.0 + 5.0 * aSeed.y) + aSeed.x * 40.0));
    // Fade in leaving the head, fade out into the ground pool.
    vAlpha = aBright * tw * smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.88, 1.0, t));
    vHeat = 1.0 - t;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  precision mediump float;
  uniform vec3 uColor;
  uniform vec3 uHotColor;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vHeat;
  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    float disc = smoothstep(0.5, 0.05, d);
    // Near-white as it leaves the head, cooling to amber on the way down.
    vec3 color = mix(uColor, uHotColor, vHeat * vHeat);
    gl_FragColor = vec4(color, 1.0) * (disc * vAlpha * uOpacity);
  }
`;

export function createStreetlightModelLayer(id: string): StreetlightModelLayer {
  let map: MapboxMap | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();

  let lamps: LampPoint[] = [];
  let enabled = true;
  const buckets = new Map<string, number[]>();
  let origin: mapboxgl.MercatorCoordinate | null = null;
  let meterScale = 1;
  let lastViewKey = "";

  let poleMesh: THREE.InstancedMesh | null = null;
  let headMesh: THREE.InstancedMesh | null = null;
  let points: THREE.Points | null = null;
  let particleMat: THREE.ShaderMaterial | null = null;
  let lampPosAttr: THREE.BufferAttribute | null = null;
  let seedAttr: THREE.BufferAttribute | null = null;
  let brightAttr: THREE.BufferAttribute | null = null;
  const headBase = new THREE.Color(LAMP_HEAD_COLOR);

  const buildMeshes = () => {
    const max = STREETLIGHT_MODEL_MAX_INSTANCES;
    const pole = new THREE.CylinderGeometry(
      LAMP_POLE_RADIUS_M * 0.7, LAMP_POLE_RADIUS_M, LAMP_HEIGHT_M, 6);
    pole.translate(0, LAMP_HEIGHT_M / 2, 0); // base on the ground
    const head = new THREE.SphereGeometry(LAMP_HEAD_RADIUS_M, 10, 8);
    head.translate(0, LAMP_HEIGHT_M, 0);

    poleMesh = new THREE.InstancedMesh(
      pole, new THREE.MeshBasicMaterial({ color: LAMP_POLE_COLOR }), max);
    // Head material stays white; per-instance colors carry the hue scaled by
    // measured intensity (instance color multiplies material color).
    headMesh = new THREE.InstancedMesh(
      head, new THREE.MeshBasicMaterial({ color: 0xffffff }), max);
    for (const mesh of [poleMesh, headMesh]) {
      mesh!.count = 0;
      mesh!.frustumCulled = false;
      scene.add(mesh!);
    }

    const maxParticles = max * LAMP_PARTICLES_PER_LAMP;
    const geo = new THREE.BufferGeometry();
    lampPosAttr = new THREE.BufferAttribute(new Float32Array(maxParticles * 3), 3);
    seedAttr = new THREE.BufferAttribute(new Float32Array(maxParticles * 3), 3);
    brightAttr = new THREE.BufferAttribute(new Float32Array(maxParticles), 1);
    // Positions live in aLampPos + shader math; the base attribute is unused
    // but three.js requires a `position` attribute to draw at all.
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(maxParticles * 3), 3));
    geo.setAttribute("aLampPos", lampPosAttr);
    geo.setAttribute("aSeed", seedAttr);
    geo.setAttribute("aBright", brightAttr);
    geo.setDrawRange(0, 0);

    particleMat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uHeight: { value: LAMP_HEIGHT_M },
        uRadius: { value: LAMP_CONE_RADIUS_M },
        uSizePx: { value: LAMP_PARTICLE_SIZE_PX * Math.min(window.devicePixelRatio, 2) },
        uSpeed: { value: LAMP_PARTICLE_FALL_SPEED },
        uColor: { value: new THREE.Color(LAMP_PARTICLE_COLOR) },
        uHotColor: { value: new THREE.Color(LAMP_PARTICLE_HOT_COLOR) },
        uOpacity: { value: LAMP_PARTICLE_OPACITY },
        uTwinkle: { value: LAMP_PARTICLE_TWINKLE },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    points = new THREE.Points(geo, particleMat);
    points.frustumCulled = false;
    scene.add(points);
  };

  const rebuildIndex = () => {
    buckets.clear();
    lamps.forEach(([lng, lat], i) => {
      const key = bucketKey(lng, lat);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(i);
      else buckets.set(key, [i]);
    });
  };

  /** Re-instance the lamps inside the current viewport (called on view change). */
  const rebuildInstances = () => {
    if (!map || !poleMesh || !headMesh || !points || lamps.length === 0) return;
    if (!origin) {
      const center = map.getCenter();
      origin = mapboxgl.MercatorCoordinate.fromLngLat(center, 0);
      meterScale = origin.meterInMercatorCoordinateUnits();
    }
    const bounds = map.getBounds();
    if (!bounds) return;
    const west = bounds.getWest(), east = bounds.getEast();
    const south = bounds.getSouth(), north = bounds.getNorth();

    const visible: number[] = [];
    for (let bx = Math.floor(west / BUCKET_DEG); bx <= Math.floor(east / BUCKET_DEG); bx++) {
      for (let by = Math.floor(south / BUCKET_DEG); by <= Math.floor(north / BUCKET_DEG); by++) {
        const bucket = buckets.get(`${bx},${by}`);
        if (bucket) visible.push(...bucket);
      }
    }
    // Deterministic thinning when over the instance cap: every k-th lamp.
    const step = Math.max(1, Math.ceil(visible.length / STREETLIGHT_MODEL_MAX_INSTANCES));
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    let n = 0;
    for (let i = 0; i < visible.length && n < STREETLIGHT_MODEL_MAX_INSTANCES; i += step) {
      const [lng, lat, intensity] = lamps[visible[i]];
      const merc = mapboxgl.MercatorCoordinate.fromLngLat([lng, lat], 0);
      // Scene space: metres relative to origin — x east, z south, y up.
      const x = (merc.x - origin.x) / meterScale;
      const z = (merc.y - origin.y) / meterScale;
      matrix.makeTranslation(x, 0, z);
      poleMesh.setMatrixAt(n, matrix);
      headMesh.setMatrixAt(n, matrix);
      const bright =
        LAMP_MODEL_INTENSITY_FLOOR + (1 - LAMP_MODEL_INTENSITY_FLOOR) * intensity;
      headMesh.setColorAt(n, color.copy(headBase).multiplyScalar(bright));

      for (let p = 0; p < LAMP_PARTICLES_PER_LAMP; p++) {
        const j = n * LAMP_PARTICLES_PER_LAMP + p;
        lampPosAttr!.setXYZ(j, x, 0, z);
        // sqrt on the radial seed spreads particles evenly by area, not radius.
        seedAttr!.setXYZ(
          j,
          hash01(visible[i], p) * Math.PI * 2,
          // Radial factor banded near 1: motes trace the cone's surface, so
          // each one flows straight down a generator line head -> rim.
          LAMP_PARTICLE_EDGE_MIN +
            (1 - LAMP_PARTICLE_EDGE_MIN) * Math.sqrt(hash01(visible[i] + 1, p * 3 + 1)),
          hash01(p, visible[i]),
        );
        brightAttr!.setX(j, bright);
      }
      n++;
    }
    for (const mesh of [poleMesh, headMesh]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    for (const attr of [lampPosAttr!, seedAttr!, brightAttr!]) attr.needsUpdate = true;
    (points.geometry as THREE.BufferGeometry).setDrawRange(0, n * LAMP_PARTICLES_PER_LAMP);
  };

  return {
    id,
    type: "custom",
    renderingMode: "3d",
    slot: LIGHTS_SLOT,

    setLights(next) {
      lamps = next;
      rebuildIndex();
      lastViewKey = "";
      map?.triggerRepaint();
    },

    setEnabled(on) {
      enabled = on;
      map?.triggerRepaint();
    },

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({
        canvas: m.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
      buildMeshes();
    },

    onRemove() {
      renderer?.dispose();
      renderer = null;
      map = null;
    },

    render(_gl, projectionMatrix) {
      if (!map || !renderer || !enabled) return;
      if (map.getZoom() < STREETLIGHT_MODEL_MIN_ZOOM) return;

      const b = map.getBounds();
      const viewKey = b
        ? `${b.getWest().toFixed(4)},${b.getSouth().toFixed(4)},${b.getEast().toFixed(4)},${b.getNorth().toFixed(4)}`
        : "";
      if (viewKey !== lastViewKey) {
        lastViewKey = viewKey;
        rebuildInstances();
      }
      if (!origin || !poleMesh || poleMesh.count === 0) return;

      if (particleMat) particleMat.uniforms.uTime.value = performance.now() / 1000;

      // Mercator -> scene-metres transform anchored at the origin coordinate.
      const anchor = new THREE.Matrix4()
        .makeTranslation(origin.x, origin.y, 0)
        .scale(new THREE.Vector3(meterScale, -meterScale, meterScale))
        .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      camera.projectionMatrix = new THREE.Matrix4()
        .fromArray(projectionMatrix as unknown as number[])
        .multiply(anchor);

      renderer.resetState();
      renderer.render(scene, camera);
      // Particles animate: keep repainting while the lamp layer is on screen.
      map.triggerRepaint();
    },
  };
}
