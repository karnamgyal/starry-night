// layer.ts — generic buildings drawn as a Mapbox `CustomLayerInterface`, so the
// fragment shader is ours and each window can be lit individually.
//
// WHY a custom layer at all. Nothing in the style spec can light individual
// windows on generic OSM footprints: `fill-extrusion-pattern` texels never
// reach an emissive term (fillExtrusionPatternFrag has no emissive code path at
// all, so a window pattern comes out as flat albedo), and `building-facade`
// only resolves against Mapbox's own 3D-buildings tileset, not
// mapbox-streets-v8. Owning the fragment shader is the only route, and a custom
// layer is the only way to own it.
//
// The price is that WE build the geometry on the CPU from vector-tile features.
// That is why most of this file is a cache rather than GL code. At street zoom
// the viewport holds several thousand buildings; `querySourceFeatures` alone
// allocates a Feature object per building, and `buildMesh` walks every ring of
// every polygon. Doing that per frame — or even per `sourcedata` event, which
// fires many times a second while tiles stream in — costs orders of magnitude
// more than the single draw call it feeds. So the trigger is debounced, and
// then the result is hashed: a rebuild happens only when the hash actually
// moves. Panning within already-loaded tiles, rotating, pitching and zooming
// inside one tile set all cost nothing.

import type {
  CustomLayerInterface,
  FilterSpecification,
  GeoJSONFeature,
  Map as MapboxMap,
} from "mapbox-gl";

import { buildMesh, type BuildingMesh } from "./geometry";
import {
  ATTRIBUTE_NAMES,
  FRAGMENT_SRC,
  UNIFORM_NAMES,
  VERTEX_SRC,
} from "./shader";

export type LitBuildingsOptions = {
  id: string;
  slot?: string;
  minzoom?: number;
  sourceId: string;
  sourceLayer: string;
  /** Linear RGB, 0..1. */
  wallColor: [number, number, number];
  windowColor: [number, number, number];
  roofColor: [number, number, number];
  litChance: number; // 0..1 fraction of windows lit
  floorHeight: number; // metres per storey, ~3.2
  windowWidth: number; // metres per window bay, ~3.1
  emissive: number; // window emissive multiplier, can exceed 1
};

/**
 * What `createLitBuildingsLayer` actually returns. The declared return type is
 * the plain `CustomLayerInterface` the contract asks for — this alias exists so
 * a caller holding the reference can reach the runtime tuning hooks without an
 * untyped cast. Prefer the `setLitBuildingsOptions` helper below.
 */
export type LitBuildingsLayer = CustomLayerInterface & {
  setOptions: (patch: Partial<LitBuildingsOptions>) => void;
  /** Force the next tick to rebuild even if the feature hash is unchanged. */
  refresh: () => void;
};

/**
 * Which footprints this layer is allowed to extrude.
 *
 * `extrude: "true"` (a string, not a boolean) is how mapbox-streets-v8 marks
 * footprints meant to be extruded at all.
 *
 * Excluding `building:part` is the load-bearing half. That is the OSM
 * convention for sub-components of a complex structure, and it is exactly the
 * geometry Mapbox Standard renders as detailed landmark models. Extruding it
 * here stacks a crude windowed box on top of the real CN Tower and Rogers
 * Centre — downtown it matched 1,551 of 2,737 features. Standard keeps drawing
 * the landmark; we simply stop competing with it.
 */
export const GENERIC_BUILDING_FILTER: FilterSpecification = [
  "all",
  ["==", ["get", "extrude"], "true"],
  ["!=", ["get", "type"], "building:part"],
] as unknown as FilterSpecification;

/**
 * Quiet period after the last map event before we re-query the source. Long
 * enough to swallow the burst of `sourcedata` events a pan produces, short
 * enough that buildings appear without the user noticing a beat.
 */
const REBUILD_DEBOUNCE_MS = 180;

/**
 * Ceiling on that debounce. While tiles stream continuously the quiet period
 * never arrives, so a pure trailing debounce would starve — the map would sit
 * empty for as long as the network kept talking. This forces a rebuild through
 * at least this often.
 */
const REBUILD_MAX_WAIT_MS = 700;

const ATTRIB_COMPONENTS: Record<string, number> = {
  a_pos: 3,
  a_normal: 3,
  a_uv: 2,
  a_seed: 1,
};

type AttribName = (typeof ATTRIBUTE_NAMES)[number];
type UniformName = (typeof UNIFORM_NAMES)[number];

type Gpu = {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject | null;
  buffers: Record<AttribName, WebGLBuffer>;
  attribs: Record<AttribName, number>;
  uniforms: Record<UniformName, WebGLUniformLocation | null>;
};

/** MapLibre hands render() an options object; Mapbox hands it a raw matrix. */
type RenderArgs = {
  defaultProjectionData?: { mainMatrix?: ArrayLike<number> | null } | null;
};

const warned = new Set<string>();

/** One line per distinct problem, ever. A per-frame console is its own bug. */
function warnOnce(key: string, ...detail: unknown[]): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[lit-buildings] ${key}`, ...detail);
}

/**
 * The shaders are `#version 300 es`, which is WebGL2-only. Mapbox GL v3 asks
 * for a WebGL2 context and its own typings claim one, but a browser that only
 * granted WebGL1 would otherwise blow up inside compileShader — so duck-type
 * the context and let the layer degrade to a no-op instead of taking the map
 * down with it.
 */
function isWebGL2(gl: unknown): gl is WebGL2RenderingContext {
  if (typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext) {
    return true;
  }
  const candidate = gl as Partial<WebGL2RenderingContext> | null;
  return (
    !!candidate &&
    typeof candidate.createVertexArray === "function" &&
    typeof candidate.bindVertexArray === "function"
  );
}

function compile(
  gl: WebGL2RenderingContext,
  type: number,
  src: string,
  label: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) {
    warnOnce(`could not create ${label} shader`);
    return null;
  }
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    warnOnce(`${label} shader failed to compile`, gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const vert = compile(gl, gl.VERTEX_SHADER, VERTEX_SRC, "vertex");
  const frag = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SRC, "fragment");
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    warnOnce("could not create program");
    return null;
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  // Shaders are reference-counted by the program; detaching and deleting here
  // frees the sources without touching the linked binary.
  gl.detachShader(program, vert);
  gl.detachShader(program, frag);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    warnOnce("program failed to link", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

/**
 * A stable identity for "what the source is currently showing".
 *
 * Feature count alone is not enough: pan far enough and a different set of
 * tiles can hold the same number of buildings. Tile coords alone are not enough
 * either: a tile that is still parsing yields fewer features than the same tile
 * once loaded, and we must rebuild when it finishes. Together they are cheap
 * (one Set of a few dozen short strings) and miss nothing that changes the
 * mesh. Camera angle is deliberately absent — the mesh is in world space, so
 * rotating and pitching must NOT invalidate it.
 */
function featureKey(features: GeoJSONFeature[]): string {
  const tiles = new Set<string>();
  for (const feature of features) {
    const tile = (feature as { tile?: { z: number; x: number; y: number } }).tile;
    if (tile) tiles.add(`${tile.z}/${tile.x}/${tile.y}`);
  }
  return `${features.length}@${Array.from(tiles).sort().join(",")}`;
}

/**
 * Mapbox calls `render(gl, matrix, ...)` with a Float64Array from
 * `transform.customLayerMatrix()`. MapLibre calls `render(gl, options)` with
 * the matrix nested at `options.defaultProjectionData.mainMatrix`. This repo
 * has both libraries installed, so accept either shape rather than betting on
 * one — and, per the brief, prefer the projection-data matrix when it is there.
 */
function resolveMatrix(args: unknown): ArrayLike<number> | null {
  if (!args) return null;
  const nested = (args as RenderArgs).defaultProjectionData?.mainMatrix;
  if (nested && nested.length >= 16) return nested;
  if (Array.isArray(args) || ArrayBuffer.isView(args)) {
    const flat = args as ArrayLike<number>;
    if (flat.length >= 16) return flat;
  }
  return null;
}

export function createLitBuildingsLayer(opts: LitBuildingsOptions): CustomLayerInterface {
  const options: LitBuildingsOptions = { ...opts };

  let map: MapboxMap | null = null;
  let gpu: Gpu | null = null;
  let unsupported = false;
  let vertexCount = 0;

  // Built by the debounce, uploaded by the next render(). See `ensureGpu` for
  // why no GL call in this file may happen outside render().
  let pendingMesh: BuildingMesh | null = null;

  // The cache. `lastKey` null means "nothing valid on the GPU yet".
  let lastKey: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingSince = 0;

  // uniformMatrix4fv wants a Float32Array; Mapbox hands us a Float64Array.
  // Reuse one scratch buffer so the hot path allocates nothing.
  const matrix = new Float32Array(16);

  function minzoom(): number {
    return options.minzoom ?? 0;
  }

  function bindAttributes(state: Gpu): void {
    const { gl, buffers, attribs } = state;
    for (const name of ATTRIBUTE_NAMES) {
      const location = attribs[name];
      if (location < 0) continue; // compiler dropped an unused attribute
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(
        location,
        ATTRIB_COMPONENTS[name] ?? 1,
        gl.FLOAT,
        false,
        0,
        0,
      );
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /**
   * Create the program, buffers and VAO. Deliberately lazy — this runs on the
   * first render(), NOT in onAdd().
   *
   * Mapbox's `Context` caches every GL binding it owns (`bindVertexBuffer`,
   * `bindVertexArrayOES`, ...) and skips the real call whenever the cached value
   * already matches what is being asked for. onAdd() runs BETWEEN frames, so a
   * `bindBuffer` there desyncs that cache from the driver: mapbox goes on
   * believing buffer B is bound while ARRAY_BUFFER is really 0, and the next
   * `VertexArrayObject.freshBind()` then records the wrong buffer into one of
   * ITS vertex arrays — permanently corrupt basemap geometry, from code that
   * reads as completely innocent.
   *
   * The same calls are safe inside render(), because `drawCustom` runs
   * `context.setDirty()` the instant we return, which marks every cached binding
   * stale and forces it to be re-issued. So every GL call in this file is made
   * from render() and nowhere else.
   */
  function ensureGpu(gl: WebGL2RenderingContext): Gpu | null {
    if (gpu || unsupported) return gpu;

    if (!isWebGL2(gl)) {
      unsupported = true;
      warnOnce("WebGL2 unavailable — lit windows need '#version 300 es'; layer disabled");
      return null;
    }

    const program = link(gl);
    if (!program) {
      unsupported = true; // link() already logged the info log
      return null;
    }

    const attribs = {} as Record<AttribName, number>;
    for (const name of ATTRIBUTE_NAMES) {
      attribs[name] = gl.getAttribLocation(program, name);
    }
    const uniforms = {} as Record<UniformName, WebGLUniformLocation | null>;
    for (const name of UNIFORM_NAMES) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }

    const buffers = {} as Record<AttribName, WebGLBuffer>;
    for (const name of ATTRIBUTE_NAMES) {
      const buffer = gl.createBuffer();
      if (!buffer) {
        unsupported = true;
        warnOnce("could not create vertex buffer");
        for (const created of ATTRIBUTE_NAMES) {
          if (buffers[created]) gl.deleteBuffer(buffers[created]);
        }
        gl.deleteProgram(program);
        return null;
      }
      buffers[name] = buffer;
    }

    // Attribute layout is fixed for the life of the layer — locations come from
    // one program and the buffer objects are reused across rebuilds (only their
    // contents change) — so the VAO is configured once here and costs one bind
    // per frame from then on.
    const vao = gl.createVertexArray();
    const state: Gpu = { gl, program, vao, buffers, attribs, uniforms };
    if (vao) {
      gl.bindVertexArray(vao);
      bindAttributes(state);
      gl.bindVertexArray(null);
    }
    gpu = state;
    return state;
  }

  function upload(state: Gpu, mesh: BuildingMesh): void {
    const { gl, buffers } = state;
    const data: Record<AttribName, Float32Array> = {
      a_pos: mesh.positions,
      a_normal: mesh.normals,
      a_uv: mesh.uvs,
      a_seed: mesh.seeds,
    };
    for (const name of ATTRIBUTE_NAMES) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[name]);
      // STATIC_DRAW is right despite the reuse: between rebuilds these buffers
      // are read thousands of times and written zero.
      gl.bufferData(gl.ARRAY_BUFFER, data[name], gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    vertexCount = mesh.vertexCount;
  }

  /** The expensive path. Guarded by the debounce above and the hash below. */
  function rebuild(): void {
    if (!map || unsupported) return;
    // Below the layer's own min zoom nothing is drawn, so nothing is worth
    // querying either. The mesh already on the GPU is left alone: zoom back in
    // on the same view and the key still matches, so it is reused as-is.
    if (map.getZoom() < minzoom()) return;

    let features: GeoJSONFeature[];
    try {
      features = map.querySourceFeatures(options.sourceId, {
        sourceLayer: options.sourceLayer,
        filter: GENERIC_BUILDING_FILTER,
      });
    } catch (error) {
      // Typically "there is no source with ID x" during a style swap. Harmless
      // and self-correcting on the next sourcedata event.
      warnOnce("querySourceFeatures failed", error);
      return;
    }

    const key = featureKey(features);
    if (key === lastKey) return; // the whole point of this file
    lastKey = key;

    // Built here, uploaded in render(). This function runs on a timer, i.e.
    // between frames, where a bindBuffer would poison Mapbox's state cache.
    pendingMesh = buildMesh(features);
    map.triggerRepaint();
  }

  function flush(): void {
    timer = null;
    pendingSince = 0;
    rebuild();
  }

  /**
   * Trailing debounce with a max wait. Every map event resets the quiet period,
   * but once REBUILD_MAX_WAIT_MS has passed since the first event of a burst
   * the rebuild goes through regardless.
   */
  function schedule(): void {
    if (unsupported) return;
    const now = Date.now();
    if (timer !== null) {
      if (now - pendingSince >= REBUILD_MAX_WAIT_MS) {
        clearTimeout(timer);
        flush();
        return;
      }
      clearTimeout(timer);
    } else {
      pendingSince = now;
    }
    timer = setTimeout(flush, REBUILD_DEBOUNCE_MS);
  }

  function onSourceData(event: { sourceId?: string }): void {
    // Fires for every source and every tile; anything but our own source is a
    // hard no, because this handler runs many times per second.
    if (event.sourceId !== options.sourceId) return;
    schedule();
  }

  const onMoveEnd = (): void => schedule();

  /** Drop everything that is not a GL object. Safe to call twice. */
  function teardown(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingSince = 0;
    pendingMesh = null;
    map = null;
    vertexCount = 0;
    lastKey = null;
  }

  /**
   * `map.remove()` does NOT call a custom layer's onRemove — Style._remove()
   * only unhooks evented parents, and `layer.onRemove(this.map)` is reached
   * exclusively through `map.removeLayer(id)`. Without this listener the
   * debounce timer outlives the map: it fires up to REBUILD_MAX_WAIT_MS after
   * teardown, keeps the map (and its GL context) reachable until then, and its
   * querySourceFeatures call lands on a style that no longer exists. The GL
   * objects die with the context here, so they are dropped, not deleted.
   */
  const onMapRemove = (): void => {
    gpu = null;
    teardown();
  };

  const layer: LitBuildingsLayer = {
    id: options.id,
    type: "custom",
    renderingMode: "3d",
    // `slot` places us inside Standard's layer stack (below labels, above the
    // basemap) instead of on top of everything.
    ...(options.slot ? { slot: options.slot } : {}),

    // No GL work here on purpose — see ensureGpu(). onAdd runs between frames,
    // where touching a binding desyncs Mapbox's own state cache.
    onAdd(mapInstance: MapboxMap) {
      map = mapInstance;
      mapInstance.on("sourcedata", onSourceData);
      mapInstance.on("moveend", onMoveEnd);
      mapInstance.on("remove", onMapRemove);
      // The source may already be loaded when we are added mid-session, in
      // which case no further sourcedata event is coming for it.
      schedule();
    },

    render(gl: WebGL2RenderingContext, args: unknown) {
      if (unsupported || !map) return;
      const state = ensureGpu(gl);
      if (!state) return;

      // The one safe moment to touch GL buffers: drawCustom() calls
      // context.setDirty() as soon as we return.
      if (pendingMesh) {
        upload(state, pendingMesh);
        pendingMesh = null;
      }

      if (vertexCount === 0) return;
      if (map.getZoom() < minzoom()) return;

      const source = resolveMatrix(args);
      if (!source) {
        warnOnce("no projection matrix in render args");
        return;
      }
      matrix.set(source, 0);

      const { program, vao, uniforms } = state;
      gl.useProgram(program);

      // Positions are raw mercator, so the map's own custom-layer matrix is the
      // complete transform — no model matrix of our own.
      if (uniforms.u_matrix) gl.uniformMatrix4fv(uniforms.u_matrix, false, matrix);
      if (uniforms.u_wallColor) gl.uniform3fv(uniforms.u_wallColor, options.wallColor);
      if (uniforms.u_windowColor) {
        gl.uniform3fv(uniforms.u_windowColor, options.windowColor);
      }
      if (uniforms.u_roofColor) gl.uniform3fv(uniforms.u_roofColor, options.roofColor);
      if (uniforms.u_litChance) gl.uniform1f(uniforms.u_litChance, options.litChance);
      if (uniforms.u_floorHeight) {
        gl.uniform1f(uniforms.u_floorHeight, options.floorHeight);
      }
      if (uniforms.u_windowWidth) {
        gl.uniform1f(uniforms.u_windowWidth, options.windowWidth);
      }
      if (uniforms.u_emissive) gl.uniform1f(uniforms.u_emissive, options.emissive);

      // Mapbox makes no promise about incoming GL state and calls
      // context.setDirty() after us, so set everything we depend on and do not
      // bother restoring it. depthRange is the exception: the painter has
      // already narrowed it to this layer's slice of the depth buffer, and
      // overwriting it would break interleaving with Standard's own 3D.
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND); // opaque; also sidesteps Standard's dual-source blend
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      // Assumes buildMesh emits counter-clockwise triangles as seen from
      // outside. If buildings ever vanish entirely while the mesh is non-empty,
      // this line is the first thing to flip.
      gl.frontFace(gl.CCW);

      if (vao) {
        gl.bindVertexArray(vao);
      } else {
        bindAttributes(state);
      }
      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
      if (vao) gl.bindVertexArray(null);
    },

    onRemove(mapInstance: MapboxMap, gl: WebGL2RenderingContext) {
      mapInstance.off("sourcedata", onSourceData);
      mapInstance.off("moveend", onMoveEnd);
      mapInstance.off("remove", onMapRemove);
      // Reached only via map.removeLayer(), where the context is still alive —
      // map.remove() lands on onMapRemove instead.
      if (gpu) {
        if (gpu.vao) gl.deleteVertexArray(gpu.vao);
        for (const name of ATTRIBUTE_NAMES) gl.deleteBuffer(gpu.buffers[name]);
        gl.deleteProgram(gpu.program);
        gpu = null;
      }
      teardown();
    },

    setOptions(patch: Partial<LitBuildingsOptions>) {
      Object.assign(options, patch);
      // Colours and window params are pure uniforms — a repaint is all they
      // need. Only source/zoom changes invalidate the mesh.
      if (
        patch.sourceId !== undefined ||
        patch.sourceLayer !== undefined ||
        patch.minzoom !== undefined
      ) {
        lastKey = null;
        schedule();
      }
      map?.triggerRepaint();
    },

    refresh() {
      lastKey = null;
      schedule();
    },
  };

  return layer;
}

/**
 * Tune a live layer without removing and re-adding it — the re-add would drop
 * the mesh and pay for a full rebuild just to change a colour. Returns false if
 * the layer is not one of ours (or is gone), so callers can no-op safely.
 */
export function setLitBuildingsOptions(
  layer: CustomLayerInterface | null | undefined,
  patch: Partial<LitBuildingsOptions>,
): boolean {
  const target = layer as LitBuildingsLayer | null | undefined;
  if (!target || typeof target.setOptions !== "function") return false;
  target.setOptions(patch);
  return true;
}
