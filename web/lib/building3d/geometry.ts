// Extruded wall + roof meshes for the custom "lit buildings" layer.
//
// Mapbox custom layers render in Mercator space, so every vertex this module
// emits is a raw Mercator coordinate ready to be multiplied by the map's
// projection matrix (see `layer.ts`). Metric quantities the shader needs —
// distance along a wall, distance up a wall — travel separately in `uvs`, so
// window bays stay a fixed number of metres wide no matter how long the wall
// is or what latitude the building sits at.
//
// Frames used below:
//   Mercator  x east, y SOUTH, z up. Emitted in `positions`/`normals`.
//   Local EN  x east metres, y NORTH metres, relative to the ring's first
//             vertex. Used for every geometric decision (winding, normals,
//             edge lengths, ear clipping) because doubles have ~1e-16 relative
//             precision and metre-scale numbers keep the epsilons meaningful.
//
// Winding: rings are normalised to counter-clockwise in the local EN frame,
// and every triangle is emitted counter-clockwise as seen from OUTSIDE the
// solid. Mapbox's projection matrix mirrors the south-facing Mercator y into
// screen-up, so these arrive on screen counter-clockwise too — front-facing
// under the WebGL default `frontFace(CCW)`. The layer may therefore enable
// back-face culling; leaving `CULL_FACE` disabled is also safe.
import { MercatorCoordinate } from "mapbox-gl";

export type BuildingMesh = {
  /** 3 floats/vertex: Mercator x, y and z (z = metres * meterInMercatorCoordinateUnits). */
  positions: Float32Array;
  /** 3 floats/vertex, unit length, in Mercator space. Roof vertices are (0, 0, 1). */
  normals: Float32Array;
  /** 2 floats/vertex: u = metres along the wall run, v = metres above the wall base. */
  uvs: Float32Array;
  /** 1 float/vertex: stable per-building pseudo-random seed in [0, 1). */
  seeds: Float32Array;
  vertexCount: number;
};

/** Used when a feature has no usable `height` (matches the old layer's `coalesce(height, 8)`). */
const DEFAULT_HEIGHT_M = 8;
/** Consecutive ring vertices closer than this (metres) are treated as one point. */
const MIN_EDGE_M = 1e-3;
/** Rings with less footprint area than this (m²) are dropped as slivers. */
const MIN_AREA_M2 = 1e-6;
/** Cross-product epsilon for ear clipping, in m². */
const AREA_EPS = 1e-9;
/** Seed quantisation grid: 1e-5 degrees is roughly 1.1 m. */
const SEED_GRID = 1e5;

/** Growable, untyped accumulator; copied into typed arrays once at the end. */
type MeshBuilder = {
  positions: number[];
  normals: number[];
  uvs: number[];
  seeds: number[];
};

/**
 * Build extruded wall + roof geometry for a batch of building polygons.
 *
 * Features are skipped when they have no geometry, are not a Polygon or
 * MultiPolygon, or resolve to a height <= 0. Interior rings (holes) are
 * skipped entirely: the roof is a flat cap over the outer ring, so a
 * courtyard's inner walls would be sealed inside a closed shell and never
 * visible — they would cost vertices and buy nothing.
 *
 * @param features Polygons carrying `properties.height` / `properties.min_height`
 *                 in metres, with coordinates in lng/lat.
 */
export function buildMesh(
  features: GeoJSON.Feature[],
  opts?: { defaultHeight?: number },
): BuildingMesh {
  const defaultHeight = opts?.defaultHeight ?? DEFAULT_HEIGHT_M;
  const builder: MeshBuilder = { positions: [], normals: [], uvs: [], seeds: [] };

  for (const feature of features) {
    const geometry = feature?.geometry;
    if (!geometry) continue;
    if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") continue;

    const props = feature.properties as Record<string, unknown> | null;
    const parsedHeight = toFiniteNumber(props?.height);
    // A missing height falls back to the default; an explicit non-positive one
    // means "do not extrude this", so the feature is dropped.
    const height = parsedHeight === null ? defaultHeight : parsedHeight;
    if (!(height > 0)) continue;

    const base = clamp(toFiniteNumber(props?.min_height) ?? 0, 0, height);
    if (height - base <= 0) continue; // zero-thickness slab

    const polygons: GeoJSON.Position[][][] =
      geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;

    // One seed per BUILDING: derived once, shared by every polygon and vertex.
    const firstOuter = polygons[0]?.[0];
    if (!firstOuter || firstOuter.length < 3) continue;
    const seed = seedFor(feature, firstOuter, height);

    for (const rings of polygons) {
      const outer = rings[0];
      if (!outer || outer.length < 3) continue;
      addExtrudedRing(builder, outer, base, height, seed);
    }
  }

  return {
    positions: new Float32Array(builder.positions),
    normals: new Float32Array(builder.normals),
    uvs: new Float32Array(builder.uvs),
    seeds: new Float32Array(builder.seeds),
    vertexCount: builder.positions.length / 3,
  };
}

/** Walls + flat roof cap for a single outer ring. */
function addExtrudedRing(
  builder: MeshBuilder,
  ring: GeoJSON.Position[],
  baseM: number,
  topM: number,
  seed: number,
): void {
  const first = ring[0];
  if (!first || !Number.isFinite(first[0]) || !Number.isFinite(first[1])) return;

  // Anchor the local frame at the ring's first vertex. `meterInMercatorCoordinateUnits`
  // is the metres -> Mercator scale at this latitude and applies to x, y and z
  // alike, because Mercator z is conformal (a 30 m cube renders as a cube).
  const anchor = MercatorCoordinate.fromLngLat([first[0], first[1]], 0);
  const metresToMercator = anchor.meterInMercatorCoordinateUnits();
  if (!Number.isFinite(metresToMercator) || metresToMercator <= 0) return;

  // Mercator (emitted) and local EN metres (used for all the maths), deduped.
  const mx: number[] = [];
  const my: number[] = [];
  const lx: number[] = [];
  const ly: number[] = [];

  for (const point of ring) {
    const lng = point[0];
    const lat = point[1];
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;

    const merc = MercatorCoordinate.fromLngLat([lng, lat], 0);
    const ex = (merc.x - anchor.x) / metresToMercator; // metres east
    const ny = -(merc.y - anchor.y) / metresToMercator; // metres north (Mercator y points south)

    const last = lx.length - 1;
    if (last >= 0 && distance(ex, ny, lx[last], ly[last]) < MIN_EDGE_M) continue;

    mx.push(merc.x);
    my.push(merc.y);
    lx.push(ex);
    ly.push(ny);
  }

  // Drop the repeated closing vertex GeoJSON rings carry.
  while (lx.length > 1 && distance(lx[lx.length - 1], ly[ly.length - 1], lx[0], ly[0]) < MIN_EDGE_M) {
    mx.pop();
    my.pop();
    lx.pop();
    ly.pop();
  }

  const count = lx.length;
  if (count < 3) return;

  // Normalise winding to counter-clockwise in the EN frame, so a single normal
  // formula and a single triangle order are correct for every ring, whatever
  // the source tile's winding happens to be.
  let doubleArea = 0;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    doubleArea += lx[j] * ly[i] - lx[i] * ly[j];
  }
  if (Math.abs(doubleArea) * 0.5 < MIN_AREA_M2) return; // degenerate sliver
  if (doubleArea < 0) {
    mx.reverse();
    my.reverse();
    lx.reverse();
    ly.reverse();
  }

  const zBase = baseM * metresToMercator;
  const zTop = topM * metresToMercator;
  const wallHeight = topM - baseM;

  // ── Walls ───────────────────────────────────────────────────────────────
  // `u` accumulates real metres continuously around the ring, so window bays
  // are metric, never stretched by a long wall, and flow around corners. The
  // ring start/end is the one seam where a partial bay can land.
  let u = 0;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const dx = lx[j] - lx[i];
    const dy = ly[j] - ly[i];
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < MIN_EDGE_M) continue;

    // Outward normal of a CCW ring is the edge rotated -90 degrees in EN,
    // which is (dy, dx) once y is flipped back into Mercator's south-up sense.
    const nx = dy / len;
    const ny = dx / len;

    const u0 = u;
    const u1 = u + len;
    u = u1;

    // Two triangles, counter-clockwise seen from outside:
    //   base(i) -> base(j) -> top(j),  base(i) -> top(j) -> top(i)
    pushVertex(builder, mx[i], my[i], zBase, nx, ny, 0, u0, 0, seed);
    pushVertex(builder, mx[j], my[j], zBase, nx, ny, 0, u1, 0, seed);
    pushVertex(builder, mx[j], my[j], zTop, nx, ny, 0, u1, wallHeight, seed);

    pushVertex(builder, mx[i], my[i], zBase, nx, ny, 0, u0, 0, seed);
    pushVertex(builder, mx[j], my[j], zTop, nx, ny, 0, u1, wallHeight, seed);
    pushVertex(builder, mx[i], my[i], zTop, nx, ny, 0, u0, wallHeight, seed);
  }

  // ── Roof ────────────────────────────────────────────────────────────────
  // Flat cap at `height`. uv is (0, 0) — the fragment shader tells roofs apart
  // by normal.z ~ 1.
  const triangles = earClip(lx, ly);
  for (const k of triangles) {
    pushVertex(builder, mx[k], my[k], zTop, 0, 0, 1, 0, 0, seed);
  }
}

function pushVertex(
  builder: MeshBuilder,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  u: number,
  v: number,
  seed: number,
): void {
  builder.positions.push(x, y, z);
  builder.normals.push(nx, ny, nz);
  builder.uvs.push(u, v);
  builder.seeds.push(seed);
}

/**
 * Ear-clipping triangulation of one simple polygon wound counter-clockwise.
 *
 * Returns index triples into the input vertices, each wound counter-clockwise.
 * O(n^2), which is nothing for footprints (almost always under 30 vertices).
 * A self-intersecting ring can leave no clippable ear; rather than spin, the
 * remainder is fanned — slightly wrong beats hanging the render thread.
 */
function earClip(lx: readonly number[], ly: readonly number[]): number[] {
  const n = lx.length;
  const out: number[] = [];
  if (n < 3) return out;

  const idx: number[] = new Array<number>(n);
  for (let i = 0; i < n; i++) idx[i] = i;

  let cursor = 0;
  let misses = 0;
  while (idx.length > 3) {
    const remaining = idx.length;
    if (misses > remaining) {
      for (let k = 1; k < remaining - 1; k++) out.push(idx[0], idx[k], idx[k + 1]);
      return out;
    }
    cursor %= remaining;

    const a = idx[(cursor + remaining - 1) % remaining];
    const b = idx[cursor];
    const c = idx[(cursor + 1) % remaining];

    if (isEar(lx, ly, idx, a, b, c)) {
      out.push(a, b, c);
      idx.splice(cursor, 1); // cursor now addresses the following vertex
      misses = 0;
    } else {
      cursor++;
      misses++;
    }
  }
  out.push(idx[0], idx[1], idx[2]);
  return out;
}

/** True when corner b is convex and its triangle holds no other ring vertex. */
function isEar(
  lx: readonly number[],
  ly: readonly number[],
  idx: readonly number[],
  a: number,
  b: number,
  c: number,
): boolean {
  const ax = lx[a];
  const ay = ly[a];
  const bx = lx[b];
  const by = ly[b];
  const cx = lx[c];
  const cy = ly[c];

  // In a CCW ring a convex corner has a positive cross product. This also
  // rejects collinear corners, whose zero-area triangle is worthless anyway.
  const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (cross <= AREA_EPS) return false;

  for (const p of idx) {
    if (p === a || p === b || p === c) continue;
    if (pointInTriangle(lx[p], ly[p], ax, ay, bx, by, cx, cy)) return false;
  }
  return true;
}

/** Inclusive point-in-triangle for a counter-clockwise triangle. */
function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const d2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const d3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return d1 >= 0 && d2 >= 0 && d3 >= 0;
}

/**
 * Stable pseudo-random value in [0, 1) for one building.
 *
 * Prefers the feature id, which Mapbox Streets carries from OSM and keeps
 * identical across tiles and zooms. Without one it falls back to the ring's
 * bounding-box minimum corner — invariant to winding and to which vertex the
 * tile happens to start the ring at — quantised to ~1 m so vector-tile
 * quantisation (0.3 m or finer at the zooms this layer draws) cannot move it.
 */
function seedFor(feature: GeoJSON.Feature, ring: GeoJSON.Position[], height: number): number {
  let h = 0x1a2b3c4d;
  const id = feature.id;

  if (typeof id === "number" && Number.isFinite(id)) {
    h = mixInt(h, id % 0x100000000);
    h = mixInt(h, Math.floor(id / 0x100000000));
  } else if (typeof id === "string" && id.length > 0) {
    for (let i = 0; i < id.length; i++) h = mixInt(h, id.charCodeAt(i));
  } else {
    let minLng = Infinity;
    let minLat = Infinity;
    for (const point of ring) {
      if (point[0] < minLng) minLng = point[0];
      if (point[1] < minLat) minLat = point[1];
    }
    if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return 0;
    h = mixInt(h, Math.round(minLng * SEED_GRID));
    h = mixInt(h, Math.round(minLat * SEED_GRID));
    h = mixInt(h, ring.length);
    h = mixInt(h, Math.round(height));
  }

  return mix32(h) / 0x100000000;
}

/** murmur3 32-bit finaliser. */
function mix32(h: number): number {
  let x = h | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}

function mixInt(acc: number, value: number): number {
  return mix32((acc ^ Math.imul(value | 0, 0x9e3779b1)) >>> 0);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function distance(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}
