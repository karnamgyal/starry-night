// Instanced three.js lamp posts rendered as a Mapbox custom layer: past
// STREETLIGHT_MODEL_MIN_ZOOM each rendered lamp becomes a small 3D
// streetlight (pole + glowing head) casting a translucent downward light
// cone. Head and cone brightness scale with the lamp's measured intensity
// `i` — the same per-lamp value that drives the circle glow color — so a
// dim residential fixture visibly emits less than a downtown one. Only the
// lamps inside the current viewport are instanced, via a coarse lng/lat
// bucket index.
import mapboxgl from "mapbox-gl";
import type { CustomLayerInterface, Map as MapboxMap } from "mapbox-gl";
import * as THREE from "three";
import {
  LAMP_CONE_COLOR,
  LAMP_CONE_OPACITY,
  LAMP_CONE_RADIUS_M,
  LAMP_HEAD_COLOR,
  LAMP_HEAD_RADIUS_M,
  LAMP_HEIGHT_M,
  LAMP_MODEL_INTENSITY_FLOOR,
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
}

// Coarse spatial index cell size in degrees (~500 m E–W in Toronto). Purely an
// implementation detail of viewport queries, not a visual constant.
const BUCKET_DEG = 0.005;

const bucketKey = (lng: number, lat: number) =>
  `${Math.floor(lng / BUCKET_DEG)},${Math.floor(lat / BUCKET_DEG)}`;

export function createStreetlightModelLayer(id: string): StreetlightModelLayer {
  let map: MapboxMap | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();

  let lamps: LampPoint[] = [];
  const buckets = new Map<string, number[]>();
  let origin: mapboxgl.MercatorCoordinate | null = null;
  let meterScale = 1;
  let lastViewKey = "";

  let poleMesh: THREE.InstancedMesh | null = null;
  let headMesh: THREE.InstancedMesh | null = null;
  let coneMesh: THREE.InstancedMesh | null = null;
  const headBase = new THREE.Color(LAMP_HEAD_COLOR);
  const coneBase = new THREE.Color(LAMP_CONE_COLOR);

  const buildMeshes = () => {
    const max = STREETLIGHT_MODEL_MAX_INSTANCES;
    const pole = new THREE.CylinderGeometry(
      LAMP_POLE_RADIUS_M * 0.7, LAMP_POLE_RADIUS_M, LAMP_HEIGHT_M, 6);
    pole.translate(0, LAMP_HEIGHT_M / 2, 0); // base on the ground
    const head = new THREE.SphereGeometry(LAMP_HEAD_RADIUS_M, 10, 8);
    head.translate(0, LAMP_HEIGHT_M, 0);
    const cone = new THREE.ConeGeometry(LAMP_CONE_RADIUS_M, LAMP_HEIGHT_M, 24, 1, true);
    cone.translate(0, LAMP_HEIGHT_M / 2, 0); // apex at the head, base on the ground

    poleMesh = new THREE.InstancedMesh(
      pole, new THREE.MeshBasicMaterial({ color: LAMP_POLE_COLOR }), max);
    // Head/cone materials stay white; per-instance colors carry the actual
    // hue scaled by intensity (instance color multiplies material color).
    headMesh = new THREE.InstancedMesh(
      head, new THREE.MeshBasicMaterial({ color: 0xffffff }), max);
    coneMesh = new THREE.InstancedMesh(
      cone,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: LAMP_CONE_OPACITY,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      max,
    );
    for (const mesh of [poleMesh, headMesh, coneMesh]) {
      mesh!.count = 0;
      mesh!.frustumCulled = false;
      scene.add(mesh!);
    }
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
    if (!map || !poleMesh || !headMesh || !coneMesh || lamps.length === 0) return;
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
      matrix.makeTranslation(
        (merc.x - origin.x) / meterScale, 0, (merc.y - origin.y) / meterScale);
      poleMesh.setMatrixAt(n, matrix);
      headMesh.setMatrixAt(n, matrix);
      coneMesh.setMatrixAt(n, matrix);
      // Floored brightness: additive-blended cone dims with its lamp.
      const brightness =
        LAMP_MODEL_INTENSITY_FLOOR + (1 - LAMP_MODEL_INTENSITY_FLOOR) * intensity;
      headMesh.setColorAt(n, color.copy(headBase).multiplyScalar(brightness));
      coneMesh.setColorAt(n, color.copy(coneBase).multiplyScalar(brightness));
      n++;
    }
    for (const mesh of [poleMesh, headMesh, coneMesh]) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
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
      if (!map || !renderer) return;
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
    },
  };
}
