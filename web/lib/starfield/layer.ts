// layer.ts — the real night sky over the real city, as a Mapbox custom layer.
//
// Draws HYG catalog stars at their true alt/az for the map centre's coordinates
// and the current time, culled by the naked-eye limiting magnitude this project
// measures per cell. Pitch up over Toronto and you see the sky that is actually
// above it — and the toggle between "tonight" and "with the light pollution
// removed" is a change in ONE number (the limiting magnitude), not a different
// picture.
//
// TWO THINGS THAT MAKE THIS WORK
//
// 1. Stars are at infinity, so they must not parallax. Positions are therefore
//    computed in the vertex shader as `camera + direction * radius`, with the
//    camera fed in as a uniform each frame. Baking absolute positions into the
//    buffer instead would make the sky slide as you pan — the exact failure that
//    separates "a sky" from "dots on a dome".
// 2. They still have to be OCCLUDED by the city. The radius puts them far beyond
//    any building, so the ordinary depth test does the work: a star behind a
//    tower is hidden by the tower, which is what sells it as sky rather than
//    an overlay.

import mapboxgl from "mapbox-gl";
import type { CustomLayerInterface, Map as MapboxMap } from "mapbox-gl";
import {
  STAR_HORIZON_FADE_DEG,
  STAR_MAX_POINT_PX,
  STAR_MIN_POINT_PX,
  STAR_RADIUS_M,
  STAR_TWINKLE_SPEED,
} from "@/lib/constants";
import { projectSky, type SkyPoint, type StarCatalog } from "./sky";

const VERT = /* glsl */ `#version 300 es
precision highp float;

in vec3 a_dir;      // unit direction: x East, y Up, z South
in vec3 a_color;    // linear RGB from the star's B-V index
in float a_mag;     // apparent magnitude, after atmospheric extinction
in float a_alt;     // degrees above the horizon

uniform mat4 u_matrix;
uniform vec3 u_camera;      // camera position, Mercator units
uniform float u_radius;     // sphere radius, Mercator units
uniform float u_limitMag;   // faintest magnitude visible here
uniform float u_pxScale;    // device pixel ratio
uniform float u_time;

out vec3 v_color;
out float v_alpha;

void main() {
  // Mercator axes: x East, y SOUTH, z Up. The catalog frame is East/Up/South,
  // so y and z swap. Getting this backwards mirrors the sky north-for-south,
  // which looks plausible and is completely wrong.
  vec3 offset = vec3(a_dir.x, a_dir.z, a_dir.y) * u_radius;
  vec4 world = vec4(u_camera + offset, 1.0);
  gl_Position = u_matrix * world;

  // How far above the limit this star sits. Below it, the city has taken it.
  float above = u_limitMag - a_mag;

  // Size is a compressed response, not raw flux. Flux spans ~1500x between
  // Sirius and a mag-6.5 star; drawn literally you get one blinding dot and
  // two thousand invisible ones, and the constellations disappear.
  float size = mix(${STAR_MIN_POINT_PX.toFixed(2)}, ${STAR_MAX_POINT_PX.toFixed(2)},
                   clamp(pow(max(above, 0.0) / 6.0, 0.65), 0.0, 1.0));
  gl_PointSize = size * u_pxScale;

  // Fade in over roughly a magnitude so stars appear as the limit rises
  // instead of popping into existence.
  float visible = clamp(above / 1.0, 0.0, 1.0);

  // And fade out at the horizon, where extinction is extreme and the geometry
  // is least trustworthy anyway.
  float horizon = smoothstep(0.0, ${STAR_HORIZON_FADE_DEG.toFixed(1)}, a_alt);

  // Scintillation. Small, and larger for low stars, because that is how the
  // atmosphere actually behaves.
  float tw = 0.88 + 0.12 * sin(u_time * ${STAR_TWINKLE_SPEED.toFixed(2)} + a_mag * 31.7 + a_alt);
  float lowSky = mix(1.6, 1.0, horizon);

  v_color = a_color;
  v_alpha = visible * horizon * mix(1.0, tw, lowSky * 0.5);
}
`;

const FRAG = `#version 300 es
precision highp float;
in vec3 v_color;
in float v_alpha;
out vec4 fragColor;

void main() {
  // Round point with a soft edge, computed rather than sampled: sharper at the
  // 1-2 px sizes most stars occupy, and no texture to ship.
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float core = pow(1.0 - r, 2.0);
  float halo = pow(1.0 - r, 0.5) * 0.25;
  float a = (core + halo) * v_alpha;
  if (a <= 0.002) discard;
  fragColor = vec4(v_color * a, a);
}
`;

export type StarfieldOptions = {
  id: string;
  slot?: string;
  /** Naked-eye limiting magnitude. Per-cell `nelm_crumey` drives this. */
  limitingMag: number;
};

export type StarfieldLayer = CustomLayerInterface & {
  /** Swap the sky for a new location/time. Cheap: one rotation matrix. */
  setSite: (latitude: number, longitude: number, date: Date) => void;
  /** The toggle. Animate this and stars bloom in; nothing else changes. */
  setLimitingMag: (mag: number) => void;
  /** Stars currently above the horizon and brighter than the limit. */
  visibleCount: () => number;
};

function compile(gl: WebGL2RenderingContext, src: string, type: number) {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`starfield shader: ${log}`);
  }
  return sh;
}

export function createStarfieldLayer(
  catalog: StarCatalog,
  options: StarfieldOptions,
): StarfieldLayer {
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  const buffers: WebGLBuffer[] = [];
  let uniforms: Record<string, WebGLUniformLocation | null> = {};
  let count = 0;
  let limitingMag = options.limitingMag;
  let sky: SkyPoint[] = [];
  let pending: SkyPoint[] | null = null;
  let mapRef: MapboxMap | null = null;
  const start = performance.now();

  const upload = (context: WebGL2RenderingContext, points: SkyPoint[]) => {
    const n = points.length;
    const dir = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const mag = new Float32Array(n);
    const alt = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = points[i];
      dir[i * 3] = p.east;
      dir[i * 3 + 1] = p.up;
      dir[i * 3 + 2] = p.south;
      col[i * 3] = p.rgb[0];
      col[i * 3 + 1] = p.rgb[1];
      col[i * 3 + 2] = p.rgb[2];
      mag[i] = p.apparentMag;
      alt[i] = p.altitude;
    }
    const data = [dir, col, mag, alt];
    const sizes = [3, 3, 1, 1];
    context.bindVertexArray(vao);
    for (let i = 0; i < data.length; i++) {
      context.bindBuffer(context.ARRAY_BUFFER, buffers[i]);
      context.bufferData(context.ARRAY_BUFFER, data[i], context.STATIC_DRAW);
      context.enableVertexAttribArray(i);
      context.vertexAttribPointer(i, sizes[i], context.FLOAT, false, 0, 0);
    }
    context.bindVertexArray(null);
    count = n;
  };

  return {
    id: options.id,
    type: "custom",
    renderingMode: "3d",
    slot: options.slot,

    onAdd(map: MapboxMap, context: WebGL2RenderingContext) {
      mapRef = map;
      gl = context;
      const vs = compile(context, VERT, context.VERTEX_SHADER);
      const fs = compile(context, FRAG, context.FRAGMENT_SHADER);
      program = context.createProgram()!;
      context.attachShader(program, vs);
      context.attachShader(program, fs);
      // Locations bound explicitly so the upload above can use plain indices
      // rather than querying names it would have to keep in sync.
      context.bindAttribLocation(program, 0, "a_dir");
      context.bindAttribLocation(program, 1, "a_color");
      context.bindAttribLocation(program, 2, "a_mag");
      context.bindAttribLocation(program, 3, "a_alt");
      context.linkProgram(program);
      context.deleteShader(vs);
      context.deleteShader(fs);
      if (!context.getProgramParameter(program, context.LINK_STATUS)) {
        throw new Error(`starfield link: ${context.getProgramInfoLog(program)}`);
      }
      for (const name of ["u_matrix", "u_camera", "u_radius", "u_limitMag",
        "u_pxScale", "u_time"]) {
        uniforms[name] = context.getUniformLocation(program, name);
      }
      vao = context.createVertexArray();
      for (let i = 0; i < 4; i++) buffers.push(context.createBuffer()!);
      if (pending) {
        upload(context, pending);
        pending = null;
      }
    },

    render(context: WebGL2RenderingContext, matrix: number[]) {
      if (!program || !vao || !mapRef) return;
      if (pending) {
        upload(context, pending);
        pending = null;
      }
      if (!count) return;

      // Anchor to the camera so the sky never parallaxes.
      const cam = mapRef.getFreeCameraOptions().position;
      if (!cam) return;
      const metre = mapboxgl.MercatorCoordinate
        .fromLngLat(mapRef.getCenter(), 0)
        .meterInMercatorCoordinateUnits();

      context.useProgram(program);
      context.uniformMatrix4fv(uniforms.u_matrix, false, matrix);
      context.uniform3f(uniforms.u_camera, cam.x, cam.y, cam.z);
      context.uniform1f(uniforms.u_radius, STAR_RADIUS_M * metre);
      context.uniform1f(uniforms.u_limitMag, limitingMag);
      context.uniform1f(uniforms.u_pxScale, window.devicePixelRatio || 1);
      context.uniform1f(uniforms.u_time, (performance.now() - start) / 1000);

      // Additive: overlapping stars in a dense field sum the way light does,
      // and the sky behind shows through. Depth is TESTED but not WRITTEN —
      // buildings must occlude stars, stars must never occlude each other.
      context.enable(context.BLEND);
      context.blendFunc(context.ONE, context.ONE);
      context.enable(context.DEPTH_TEST);
      context.depthMask(false);
      context.disable(context.CULL_FACE);

      context.bindVertexArray(vao);
      context.drawArrays(context.POINTS, 0, count);
      context.bindVertexArray(null);

      context.depthMask(true);
      context.disable(context.BLEND);
    },

    onRemove(_map: MapboxMap, context: WebGL2RenderingContext) {
      for (const b of buffers) context.deleteBuffer(b);
      buffers.length = 0;
      if (vao) context.deleteVertexArray(vao);
      if (program) context.deleteProgram(program);
      vao = null;
      program = null;
      uniforms = {};
      gl = null;
      mapRef = null;
    },

    setSite(latitude: number, longitude: number, date: Date) {
      sky = projectSky(catalog, latitude, longitude, date);
      if (gl && vao) upload(gl, sky);
      else pending = sky;
      mapRef?.triggerRepaint();
    },

    setLimitingMag(mag: number) {
      limitingMag = mag;
      mapRef?.triggerRepaint();
    },

    visibleCount() {
      let n = 0;
      for (const s of sky) if (s.altitude >= 0 && s.apparentMag <= limitingMag) n++;
      return n;
    },
  };
}
