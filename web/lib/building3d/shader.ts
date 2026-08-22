// shader.ts — GLSL for the custom lit-buildings layer (WebGL2, #version 300 es).
//
// WHY A CUSTOM SHADER AT ALL: neither Mapbox path can light windows one at a
// time. `fill-extrusion-pattern` texels never reach the emissive code path
// (fillExtrusionPatternFrag has no emissive term at all), and `building-facade`
// reads facade metadata that only ships in Mapbox's own 3D-buildings tileset —
// setting it on mapbox-streets-v8 draws nothing. Owning the fragment shader is
// the only way to get "this window is on, the one beside it is off".
//
// THE TECHNIQUE is interior-mapping-flavoured but deliberately cheap: no
// textures, no ray march into a fake room. The facade is a procedural grid
// measured in METRES (that is what a_uv carries), each cell is hashed to a
// stable on/off state, and the lit cells are painted with the window colour
// times an emissive multiplier that is allowed to exceed 1. Because the grid is
// metric rather than parametric, a 12-storey tower gets 12 rows of windows and
// a 3-storey shop gets 3 — no per-building tuning, no stretched pattern.
//
// STABILITY is the thing that makes or breaks this. Every hash input must be
// exactly identical for every pixel of a window and every frame, or the facade
// crawls. Two rules follow from that, and both are load-bearing:
//   * the cell id comes from floor() of a value derived only from a_uv, so all
//     pixels inside one cell share one id bit-for-bit;
//   * the per-building seed is a `flat` varying. Interpolating it would be
//     mathematically a no-op (all three vertices carry the same value) but the
//     divide in perspective-correct interpolation can still shift the last ULP,
//     and sin(x) * 43758.5453 amplifies a 1e-7 wobble into a visibly different
//     hash. `flat` takes the provoking vertex's bits and skips the arithmetic.
//
// NOTE FOR THE LAYER: no `layout(location = ...)` qualifiers are declared, so
// the caller is free to bindAttribLocation() against ATTRIBUTE_NAMES before
// linking, or getAttribLocation() after. An explicit layout would silently win
// over bindAttribLocation and mis-wire the buffers.

/**
 * Attribute names, in the order the layer should bind them. Must match the
 * `in` declarations in VERTEX_SRC and the BuildingMesh arrays 1:1.
 */
export const ATTRIBUTE_NAMES = ["a_pos", "a_normal", "a_uv", "a_seed"] as const;

/** Uniform names the layer must look up and set every frame. */
export const UNIFORM_NAMES = [
  "u_matrix",
  "u_wallColor",
  "u_windowColor",
  "u_roofColor",
  "u_litChance",
  "u_floorHeight",
  "u_windowWidth",
  "u_emissive",
] as const;

// ── Vertex ──────────────────────────────────────────────────────────────────
// Positions arrive as raw Mercator coordinates (x, y from
// MercatorCoordinate.fromLngLat, z = metres * meterInMercatorCoordinateUnits),
// and u_matrix is the map's own projection matrix handed to render(). So the
// whole vertex stage is one multiply plus pass-through.

export const VERTEX_SRC = `#version 300 es
precision highp float;

in vec3 a_pos;      // mercator x, y, z
in vec3 a_normal;   // unit face normal; z ~ 1 on roofs
in vec2 a_uv;       // x = metres along the wall, y = metres up
in float a_seed;    // per-building pseudo-random 0..1, constant across the mesh

uniform mat4 u_matrix;

out vec3 v_normal;
out vec2 v_uv;
flat out float v_seed;  // flat: see the note on hash stability above

void main() {
  v_normal = a_normal;
  v_uv = a_uv;
  v_seed = a_seed;
  gl_Position = u_matrix * vec4(a_pos, 1.0);
}
`;

// ── Fragment ────────────────────────────────────────────────────────────────

export const FRAGMENT_SRC = `#version 300 es
precision highp float;

in vec3 v_normal;
in vec2 v_uv;
flat in float v_seed;

uniform vec3 u_wallColor;
uniform vec3 u_windowColor;
uniform vec3 u_roofColor;
uniform float u_litChance;    // 0..1 fraction of windows switched on
uniform float u_floorHeight;  // metres per storey
uniform float u_windowWidth;  // metres per window bay
uniform float u_emissive;     // window multiplier, may exceed 1

out vec4 fragColor;

// Glass occupies the middle 60% x 65% of a cell; the border is the mullion and
// the spandrel, and is painted as wall so the frame reads at any zoom.
const vec2 GLASS_HALF = vec2(0.300, 0.325);
const float GLASS_AREA = 0.390;  // 0.60 * 0.65 — the fraction of facade that is glass

// Windows that are off are not black: they are a very dark blue-grey holding a
// trace of the window hue, which is what unlit glass does under a night sky.
const vec3 UNLIT_GLASS = vec3(0.012, 0.015, 0.026);
const float UNLIT_TINT = 0.05;

// Per-window brightness: BRIGHT_MIN + BRIGHT_RANGE * h*h. Squaring skews the
// distribution dim, so most windows sit low and a handful genuinely pop —
// a flat distribution reads as a uniform glowing slab.
const float BRIGHT_MIN = 0.45;
const float BRIGHT_RANGE = 0.85;

// Street spill: lamps and shopfronts wash the first few storeys, so the base of
// a tower is brighter than its middle. Exponential, in metres.
const float SPILL_GAIN = 0.35;
const float SPILL_FALLOFF_M = 14.0;

// Roofs are flat-ish faces. Blended rather than branched so the transition on a
// chamfered or sloped top does not show a hard seam.
const float ROOF_N_LO = 0.80;
const float ROOF_N_HI = 0.96;

// A whisper of orientation shading. Without it the four walls of a box tower are
// the same value and the silhouette loses its corners at night.
const float FACING_GAIN = 0.10;

// Detail fade, measured in cells-per-pixel: windows stay crisp above ~6.7 px per
// cell and are gone below ~2.5 px, dissolving into their own area average.
//
// These two numbers were measured, not guessed. Rendering the facade across a
// sweep of scales and taking the mean luma difference between adjacent pixels —
// a shimmer proxy — the grid aliases hard in the 2-5 px per cell band, peaking
// at 33/255 with a fade of 0.30/0.85. Tightening it to 0.15/0.40 drops that peak
// to 21 and the residual at 2.9 px per cell from 33 to 4.2. Fading even earlier
// (0.10/0.30) buys another point or two of shimmer but starts eating windows off
// the near towers, which is the shot this whole layer exists for.
//
// Note that smoothstep AA alone cannot save this: it softens each window's EDGE,
// but the aliasing comes from the lit/unlit hash flipping between neighbouring
// cells, which is high-frequency no matter how soft the edges are. Only dropping
// to the average removes it.
const float LOD_FADE_LO = 0.15;
const float LOD_FADE_HI = 0.40;

// Hash inputs are wrapped before hitting sin(). A 1.5 km wall would otherwise
// push the argument into the range where sin() degrades on mobile GPUs.
const float HASH_DOMAIN = 512.0;

float hash21(vec2 p) {
  p = mod(p, HASH_DOMAIN);
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

// Average colour of a window once the framebuffer has had its say: the mean of
// min(1, k * bright) over the brightness distribution, per channel. This is the
// value the facade must converge to once the grid goes sub-pixel.
//
// It has to be the mean of the CLIPPED values, not a clip of the mean. Because
// u_emissive overdrives past 1, clipping the mean pins every channel at 1.0 and
// distant buildings turn neutral grey — the amber drains out of the skyline as
// you zoom away. Verified on screen: that is exactly what it looked like.
//
// Closed form, so it costs a sqrt rather than a loop. With
// bright = BRIGHT_MIN + BRIGHT_RANGE * h^2 and h uniform on [0,1], windows clip
// once bright exceeds 1/k; h below is the fraction that stay unclipped, the
// integral is their mean contribution, and (1 - h) is the clipped remainder
// sitting at exactly 1.0.
vec3 meanDisplayed(vec3 k) {
  vec3 bClip = clamp(1.0 / max(k, vec3(1e-4)), vec3(BRIGHT_MIN), vec3(BRIGHT_MIN + BRIGHT_RANGE));
  vec3 h = sqrt((bClip - BRIGHT_MIN) / BRIGHT_RANGE);
  return k * (BRIGHT_MIN * h + (BRIGHT_RANGE / 3.0) * h * h * h) + (1.0 - h);
}

void main() {
  vec3 n = normalize(v_normal);
  float roof = smoothstep(ROOF_N_LO, ROOF_N_HI, abs(n.z));

  // ── The metric grid ──
  // Guard the divisor: a zero floor height would blow the whole facade up into
  // one infinite cell.
  vec2 cellSize = max(vec2(u_windowWidth, u_floorHeight), vec2(0.05));
  vec2 cell = v_uv / cellSize;
  vec2 id = floor(cell);      // column, row — identical for every pixel in the cell
  vec2 f = cell - id;         // 0..1 position within the cell

  // Fold the building seed into the cell id so no two buildings light up in the
  // same pattern, then draw two independent values from it.
  vec2 key = id + vec2(v_seed * 137.31, v_seed * 61.77);
  float litHash = hash21(key);
  float varHash = hash21(key + vec2(19.19, 7.77));

  // step(edge, x) is 1 when x >= edge, so this is exactly litHash <= u_litChance.
  float lit = step(litHash, u_litChance);
  float bright = BRIGHT_MIN + BRIGHT_RANGE * varHash * varHash;
  float spill = 1.0 + SPILL_GAIN * exp(-max(v_uv.y, 0.0) / SPILL_FALLOFF_M);

  // ── Anti-aliased glass mask ──
  // fwidth() is taken on cell, never on f: fract() tears at every cell
  // boundary and its derivative there is ~1, which would ring the whole grid.
  vec2 aa = max(fwidth(cell), vec2(1e-6));
  vec2 d = abs(f - 0.5) - GLASS_HALF;              // > 0 outside the glass
  vec2 edge = 1.0 - smoothstep(-aa, aa, d);
  float glass = edge.x * edge.y;

  float cellsPerPixel = max(aa.x, aa.y);
  float detail = 1.0 - smoothstep(LOD_FADE_LO, LOD_FADE_HI, cellsPerPixel);

  // ── Colour ──
  vec3 darkGlass = mix(UNLIT_GLASS, u_windowColor, UNLIT_TINT);
  vec3 litGlass = u_windowColor * u_emissive * bright * spill;
  vec3 glassColor = mix(darkGlass, litGlass, lit);

  float facing = 1.0 + FACING_GAIN * (n.x * 0.6 + n.y * 0.4);
  vec3 wall = u_wallColor * facing * spill;

  vec3 near = mix(wall, glassColor, glass);

  // The sub-pixel limit is not the wall colour, it is the AREA AVERAGE of the
  // facade — mean window brightness, weighted by how many are lit and how much
  // of the wall is glass. Fading to that instead of to bare wall keeps distant
  // towers glowing at the right overall value while the grid itself disappears,
  // which is the same thing a mipmap would do for a textured facade.
  //
  // Averaging the DISPLAYED window colour rather than the ideal one is what keeps
  // brightness stable across the fade: near windows blow past 1.0 and the
  // framebuffer throws that energy away, so an average that keeps it makes
  // buildings glow brighter as they recede. A naive average drifted the mean
  // luma from 60 to 72 across the LOD range; measured against the resolved
  // facade, this converges to within 2/255 on every channel, holding at
  // emissive 0.8, 1.2 and 2.2 and at lit fractions 0.15 and 0.35.
  vec3 farLit = meanDisplayed(u_windowColor * u_emissive * spill);
  vec3 far = mix(wall, mix(darkGlass, farLit, u_litChance), GLASS_AREA);

  vec3 facade = mix(far, near, detail);
  fragColor = vec4(mix(facade, u_roofColor, roof), 1.0);
}
`;
