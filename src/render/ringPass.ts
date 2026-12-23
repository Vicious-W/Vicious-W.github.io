// The ice of the rings, close by: blocks from the size of a table to that of a house, a few dozen metres deep,
// each with its own shape, turning slowly. They are not kept anywhere: which blocks lie in a cell of the sheet
// follows from the cell's number, so the field is the same whenever one comes back to a place.
//
// Drawn into a picture of its own with depth, and laid over what is behind it. The drive's field pushes aside
// what would touch the glass; only the heavy ones stay where they are, and the craft runs into them (world/rings.ts).

import { FULLSCREEN_VERT, UniformCache, createProgram, early } from '../core/gl';
import { Vec3, clamp } from '../core/math';
import { PLANET_RING_NORMAL } from '../world/atmosphereConfig';
import { RING_CELL_KM, RING_E1, RING_E2, RING_EACH, RING_HEAVY_KM, RING_REACH_ICE_KM, RING_SUN, RING_THICK_KM, RingPlace } from '../world/rings';

const CELL = RING_CELL_KM;
const EACH = RING_EACH;
/** How far off blocks are drawn, km: beyond, the sheet itself takes over (skyPass.ts). */
export const RING_REACH_KM = RING_REACH_ICE_KM;

/**
 * Meshes of rising fineness: how far off each is used from (km), and how often its sides are cut in two. In
 * every cell the first block is the big one (over two metres, up to twelve): there are few of them, and they
 * are drawn by themselves with far finer meshes, or one would see their corners from afar.
 */
const LEVELS = [
  { big: false, from: 0.15, to: RING_REACH_KM, fine: 0 },
  { big: false, from: 0.045, to: 0.15, fine: 1 },
  { big: false, from: 0.013, to: 0.045, fine: 3 },
  { big: false, from: 0, to: 0.013, fine: 5 },
  { big: true, from: 0.42, to: RING_REACH_KM, fine: 1 },
  { big: true, from: 0.17, to: 0.42, fine: 3 },
  { big: true, from: 0.055, to: 0.17, fine: 4 },
  { big: true, from: 0, to: 0.055, fine: 5 },
];

/** A block's shape: how far out its surface is in a direction. */
const SHAPE_GLSL = `
float shapeOf(vec3 n, vec3 seed) {
  float a = (textureLod(uShapeTex, n * 0.17 + seed, 0.0).g - 0.5) * 1.45;
  float b = (textureLod(uShapeTex, n * 0.34 + seed * 1.7, 0.0).r - 0.5) * 0.75;
  float c = (textureLod(uShapeTex, n * 0.95 + seed * 2.3, 0.0).r - 0.5) * 0.20;
  return 1.0 + clamp(a + b, -0.5, 0.6) + c;
}
`;

const v3 = (v: readonly number[]) => `vec3(${v.map((x) => x.toFixed(6)).join(', ')})`;
const f = (x: number) => x.toFixed(5);

const VERT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
layout(location = 0) in vec3 aDir;      // on a unit sphere
uniform sampler3D uShapeTex;
uniform ivec2 uCell;                    // the cell the craft is in
uniform vec2 uFrac;                     // and where in it, 0..1
uniform float uHeight;                  // the craft over the middle of the sheet, km
uniform float uDensity, uTime;
uniform int uSide;                      // cells across
uniform vec2 uRange;                    // blocks from .. to this distance
uniform vec3 uRight, uUp, uForward;     // in the frame of the rings
uniform vec2 uLens;
uniform vec3 uWay;                      // the way the craft goes, in that frame
uniform bool uFine;                     // a mesh fine enough to carry the shape's own slope
uniform bool uBig;                      // the first block of every cell, or all the others
out vec3 vFace;                         // which way the surface looks, before it was turned (if so)
out vec3 vAt;                           // from the eye, in the frame of the rings, km
out vec3 vDir;                          // on the block, before it was turned
flat out mat3 vTurn;
flat out vec3 vSeed, vAxes;
flat out vec4 vOwn;                     // its size (km), two numbers of its own, how deep in the sheet it lies -1..1

uvec3 mixed(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
${SHAPE_GLSL}
// The same through a smooth curve, for the slope: along the straight lines the card draws between the texture's
// points the light on a big block would break into steps.
vec4 smoothTex(vec3 p) {
  vec3 x = p * 128.0 - 0.5, f = fract(x);
  x -= f;
  vec3 k = 1.0 - f, w0 = k * k * k / 6.0, w3 = f * f * f / 6.0, w1 = 0.6666667 - f * f * (1.0 - 0.5 * f);
  vec3 g0 = w0 + w1, g1 = 1.0 - g0;
  vec3 a = (x - 0.5 + w1 / g0) / 128.0, b = (x + 1.5 + w3 / g1) / 128.0;
  vec4 low = mix(mix(textureLod(uShapeTex, b, 0.0), textureLod(uShapeTex, vec3(a.x, b.yz), 0.0), g0.x),
                 mix(textureLod(uShapeTex, vec3(b.x, a.y, b.z), 0.0), textureLod(uShapeTex, vec3(a.xy, b.z), 0.0), g0.x), g0.y);
  vec4 high = mix(mix(textureLod(uShapeTex, vec3(b.xy, a.z), 0.0), textureLod(uShapeTex, vec3(a.x, b.y, a.z), 0.0), g0.x),
                  mix(textureLod(uShapeTex, vec3(b.x, a.yz), 0.0), textureLod(uShapeTex, a, 0.0), g0.x), g0.y);
  return mix(low, high, g0.z);
}
float smoothShape(vec3 n, vec3 seed) {
  return 1.0 + clamp((smoothTex(n * 0.17 + seed).g - 0.5) * 1.45 + (smoothTex(n * 0.34 + seed * 1.7).r - 0.5) * 0.75, -0.5, 0.6)
    + (textureLod(uShapeTex, n * 0.95 + seed * 2.3, 0.0).r - 0.5) * 0.20;
}
vec3 dice(ivec2 c, int n) { return vec3(mixed(uvec3(c + 4194304, n)) >> 8u) / 16777215.0; }

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  int cell = uBig ? gl_InstanceID : gl_InstanceID / ${EACH - 1}, k = uBig ? 0 : 1 + gl_InstanceID % ${EACH - 1};
  ivec2 ij = ivec2(cell % uSide, cell / uSide) - uSide / 2;
  ivec2 id = uCell + ij;
  vec3 a = dice(id, k * 4), b = dice(id, k * 4 + 1), c = dice(id, k * 4 + 2), d = dice(id, k * 4 + 3);
  if (d.x > uDensity) return;
  // Many small ones, few big.
  float share = (k == 0 ? b.x : 1.0 + ${(EACH - 1).toFixed(1)} * b.x) / ${EACH.toFixed(1)};
  float size = min(0.00072 * pow(max(share, 0.003), -0.52), 0.0115);
  float deep = (a.z + b.y + b.z) * 0.6667 - 1.0;
  vec3 at = vec3((vec2(ij) + a.xy - uFrac) * ${f(CELL)}, deep * ${f(RING_THICK_KM * 1.9)} - uHeight);
  // They bob and drift a little.
  at += 0.0011 * sin(uTime * (0.05 + 0.06 * c) + c * 40.0);
  float far = length(at);
  if (far < uRange.x || far >= uRange.y) return;
  size *= smoothstep(${f(RING_REACH_KM)}, ${f(RING_REACH_KM * 0.72)}, far);
  // What would touch the glass is pushed aside: it gives way before the craft gets there, goes round, and
  // comes back behind it.
  float clear = size * 1.8 + 0.0045, along = dot(at, uWay);
  if (abs(along) < clear * 2.4 && !(uBig && size > ${f(RING_HEAVY_KM)})) {
    vec3 beside = at - uWay * along;
    float off = length(beside), room = clear * pow(cos(1.5707963 * along / (clear * 2.4)), 2.0);
    if (off < room) at = uWay * along + (off > 1e-5 ? beside / off : normalize(cross(uWay, vec3(d.y, d.z, c.x) - 0.5))) * room;
  }

  // Out of view: before its shape is worked out, which is what costs.
  float reach = size * 2.3;
  vec3 eye = vec3(dot(at, uRight), dot(at, uUp), dot(at, uForward));
  vec2 rim = max(eye.z, 0.0) * uLens + reach * sqrt(1.0 + uLens * uLens);
  if (eye.z < -reach || abs(eye.x) > rim.x || abs(eye.y) > rim.y) return;

  // Its shape: long or flat, with great dents; then turned about.
  vec3 seed = c * 7.0 + d * 3.0;
  vec3 axes = 0.72 + 0.56 * vec3(d.y, d.z, c.x);
  vec3 n = aDir;
  float r = uFine ? smoothShape(n, seed) : shapeOf(n, seed);
  vec3 p = n * axes * r;
  vFace = vec3(0.0);
  if (uFine) {
    const float E = 0.035;
    vec3 g = (vec3(smoothShape(normalize(n + vec3(E, 0.0, 0.0)), seed), smoothShape(normalize(n + vec3(0.0, E, 0.0)), seed), smoothShape(normalize(n + vec3(0.0, 0.0, E)), seed)) - r) / E;
    g -= n * dot(g, n);
    vFace = normalize((n * r - g) / axes);
  }
  float w = uTime * (0.02 + 0.10 * c.y * c.y) + c.z * 6.2831853, s = sin(w), q = cos(w);
  vec3 ax = normalize(d * 2.0 - 1.0 + 1e-3);
  mat3 K = mat3(0.0, ax.z, -ax.y, -ax.z, 0.0, ax.x, ax.y, -ax.x, 0.0);
  mat3 turn = mat3(1.0) + s * K + (1.0 - q) * (K * K);
  vAt = at + turn * p * size;
  vDir = n;
  vTurn = turn;
  vSeed = seed;
  vAxes = axes;
  vOwn = vec4(size, seed.x, d.y, deep);
  vec3 e = vec3(dot(vAt, uRight), dot(vAt, uUp), dot(vAt, uForward));
  // Near one metre, far three kilometres.
  const float N = 0.0010, F = 3.0;
  gl_Position = vec4(e.xy / uLens, ((F + N) * e.z - 2.0 * F * N) / (F - N), e.z);
}
`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec3 vAt;
in vec3 vDir;
in vec3 vFace;
flat in mat3 vTurn;
flat in vec3 vSeed, vAxes;
flat in vec4 vOwn;
out vec4 fragColor;
uniform sampler3D uShapeTex;
uniform bool uFine;
uniform float uSun, uDensity, uFlash;
uniform vec3 uPlanetAt;                 // which way the planet is, and how much light it gives back
uniform vec3 uGlow;                     // light from inside the cabin, on what is next to it

const vec3 SUN = ${v3([dotIn(RING_SUN, RING_E1), dotIn(RING_SUN, RING_E2), dotIn(RING_SUN, PLANET_RING_NORMAL)])};
${SHAPE_GLSL}
// Rubble frozen together, at a size in metres: height of its lumps.
float lumps(vec3 m, float size) { return textureLod(uShapeTex, m / size + vSeed, 0.0).r; }
vec3 lean(vec3 m, float size, float here) {
  float e = size * 0.03;
  return vec3(lumps(m + vec3(e, 0.0, 0.0), size), lumps(m + vec3(0.0, e, 0.0), size), lumps(m + vec3(0.0, 0.0, e), size)) - here;
}

void main() {
  vec3 view = normalize(vAt);
  float far = length(vAt), pixel = far * 0.85;          // metres across a pixel
  // Which way its surface faces: from its shape, not from the mesh.
  vec3 d = normalize(vDir);
  float r = shapeOf(d, vSeed);
  vec3 n;
  if (uFine) n = normalize(vFace);
  else {
    const float E = 0.045;
    vec3 g = (vec3(shapeOf(normalize(d + vec3(E, 0.0, 0.0)), vSeed), shapeOf(normalize(d + vec3(0.0, E, 0.0)), vSeed), shapeOf(normalize(d + vec3(0.0, 0.0, E)), vSeed)) - r) / E;
    g -= d * dot(g, d);
    n = normalize((d * r - g) / vAxes);
  }
  // Its grain, in metres: boulders, stones, frost.
  vec3 m = d * r * vAxes * vOwn.x * 1000.0;
  float k1 = smoothstep(0.35, 0.10, pixel), k2 = smoothstep(0.075, 0.020, pixel), k3 = smoothstep(0.016, 0.004, pixel);
  float h1 = lumps(m, 7.5), h2 = 0.5, h3 = 0.5;
  vec3 rough = k1 * 3.4 * lean(m, 7.5, h1);
  if (k2 > 0.0) { h2 = lumps(m, 1.7); rough += k2 * 2.6 * lean(m, 1.7, h2); }
  if (k3 > 0.0) { h3 = lumps(m, 0.42); rough += k3 * 1.8 * lean(m, 0.42, h3); }
  n = normalize(n - (rough - n * dot(rough, n)) * 1.25);
  n = vTurn * n;
  if (dot(n, view) > 0.05) n = normalize(n - view * (dot(n, view) - 0.05));

  float pale = smoothstep(0.30, 0.68, 0.5 * h1 + 0.3 * h2 + 0.2 * h3 + 0.10 * (vOwn.z - 0.5));
  // Old snow, a little soiled: what one sees of its lumps is light and shade, not a pattern painted on it.
  vec3 ice = mix(vec3(0.53, 0.505, 0.48), vec3(0.735, 0.74, 0.755), pale);
  // Darker where the lumps meet.
  ice *= mix(1.0, smoothstep(0.14, 0.50, h1), 0.26 * k1) * mix(1.0, smoothstep(0.12, 0.50, h2), 0.22 * k2) * mix(1.0, smoothstep(0.08, 0.50, h3), 0.16 * k3);

  // The sun has to come through the ice on its side of the sheet; what is lit there lights the rest.
  float before = 0.5 - 0.5 * vOwn.w * sign(SUN.z);   // the share of the sheet between it and the sun
  float through = exp(-1.5 * uDensity * before);
  float mu = dot(n, SUN);
  vec3 sun = vec3(1.32, 1.24, 1.12) * uSun;
  // It is not quite solid: the light creeps a little way round into the shade.
  vec3 light = sun * through * (max(0.93 * mu + 0.07, 0.0) + 0.05 * smoothstep(-0.7, 0.4, mu));
  // Thin edges of ice let it through.
  light += sun * through * 0.16 * pow(max(dot(view, SUN), 0.0), 3.0) * pow(1.0 - abs(dot(n, view)), 2.0);
  float below = 0.5 + 0.5 * n.z * sign(SUN.z);
  light += sun * uDensity * mix(0.018, 0.110, below);
  float shine = max(dot(n, normalize(uPlanetAt)), 0.0);
  light += vec3(0.95, 0.82, 0.70) * length(uPlanetAt) * (0.25 + 0.75 * shine);
  light += vec3(0.010, 0.012, 0.016);
  // The cabin's own light, on what drifts past the glass.
  light += uGlow / (1.0 + pow(far / 0.0065, 2.0)) * max(dot(n, -view), 0.0);
  fragColor = vec4(ice * light, 1.0);
}
`;

const LAY_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uIce;
void main() {
  // Hard edges are softened by the pixels beside them.
  vec2 t = 0.5 / vec2(textureSize(uIce, 0));
  fragColor = 0.25 * (texture(uIce, vUv + vec2(t.x, t.y * 0.4)) + texture(uIce, vUv + vec2(-t.x * 0.4, t.y)) + texture(uIce, vUv + vec2(t.x * 0.4, -t.y)) + texture(uIce, vUv + vec2(-t.x, -t.y * 0.4)));
}
`;

function dotIn(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** A sphere of triangles: an icosahedron, each side cut in four so many times. */
function ball(fine: number): { points: Float32Array; index: Uint16Array } {
  const t = (1 + Math.sqrt(5)) / 2;
  const points: number[][] = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
  let sides = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let i = 0; i < fine; i++) {
    const mids = new Map<string, number>();
    const mid = (a: number, b: number): number => {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let m = mids.get(key);
      if (m === undefined) {
        m = points.length;
        points.push([0, 1, 2].map((k) => points[a][k] / Math.hypot(...points[a]) + points[b][k] / Math.hypot(...points[b])));
        mids.set(key, m);
      }
      return m;
    };
    sides = sides.flatMap(([a, b, c]) => {
      const [x, y, z] = [mid(a, b), mid(b, c), mid(c, a)];
      return [[a, x, z], [x, b, y], [z, y, c], [x, y, z]];
    });
  }
  return { points: new Float32Array(points.flatMap((p) => p.map((v) => v / Math.hypot(...p)))), index: new Uint16Array(sides.flat()) };
}

export class RingPass {
  private program: WebGLProgram;
  private lay: WebGLProgram;
  private u: UniformCache;
  private uLay: UniformCache;
  private meshes = new Map<number, { vao: WebGLVertexArrayObject; count: number; buffers: WebGLBuffer[] }>();
  private fbo: WebGLFramebuffer;
  private colour: WebGLTexture | null = null;
  private depth: WebGLRenderbuffer | null = null;
  private size: [number, number] = [0, 0];

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, 'ringIce');
    this.lay = createProgram(gl, FULLSCREEN_VERT, LAY_FRAG, 'ringLay');
    this.u = new UniformCache(gl, this.program);
    this.uLay = new UniformCache(gl, this.lay);
    this.fbo = gl.createFramebuffer()!;
    for (const fine of [0, 1, 3, 4, 5]) {
      const { points, index } = ball(fine);
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const buffers = [gl.createBuffer()!, gl.createBuffer()!];
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers[1]);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
      this.meshes.set(fine, { vao, count: index.length, buffers });
    }
    gl.bindVertexArray(null);
  }

  /** Whether any of the ice can be told apart from here. */
  static near(at: RingPlace): boolean {
    return at.density > 0.01 && Math.abs(at.h) < RING_REACH_KM;
  }

  private fit(w: number, h: number): void {
    if (this.size[0] === w && this.size[1] === h) return;
    const gl = this.gl;
    this.size = [w, h];
    if (this.colour) gl.deleteTexture(this.colour);
    if (this.depth) gl.deleteRenderbuffer(this.depth);
    this.colour = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.colour);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colour, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
  }

  /** Draws the ice into its own picture. Directions are in the planet's frame. */
  render(p: {
    at: RingPlace; right: Vec3; up: Vec3; forward: Vec3; tanHalfFov: number; aspect: number; width: number; height: number;
    time: number; shapeTex: WebGLTexture; way: Vec3; toPlanet: Vec3; shine: number; glow: Vec3;
  }, rehearsal = false): void {
    const gl = this.gl;
    this.fit(rehearsal ? 8 : p.width, rehearsal ? 8 : p.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.size[0], this.size[1]);
    gl.clearColor(0, 0, 0, 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, p.shapeTex);
    const u = this.u;
    gl.uniform1i(u.loc('uShapeTex'), 0);
    const inRing = (v: Vec3): Vec3 => [dotIn(v, RING_E1), dotIn(v, RING_E2), dotIn(v, PLANET_RING_NORMAL)];
    gl.uniform3fv(u.loc('uRight'), inRing(p.right));
    gl.uniform3fv(u.loc('uUp'), inRing(p.up));
    gl.uniform3fv(u.loc('uForward'), inRing(p.forward));
    gl.uniform2f(u.loc('uLens'), p.tanHalfFov * p.aspect, p.tanHalfFov);
    gl.uniform3fv(u.loc('uWay'), inRing(p.way));
    const cx = Math.floor(p.at.x / CELL);
    const cy = Math.floor(p.at.y / CELL);
    gl.uniform2i(u.loc('uCell'), cx, cy);
    gl.uniform2f(u.loc('uFrac'), p.at.x / CELL - cx, p.at.y / CELL - cy);
    gl.uniform1f(u.loc('uHeight'), p.at.h);
    gl.uniform1f(u.loc('uDensity'), clamp(p.at.density * 1.15, 0, 1));
    gl.uniform1f(u.loc('uTime'), p.time);
    gl.uniform1f(u.loc('uSun'), p.at.sun);
    gl.uniform3fv(u.loc('uPlanetAt'), inRing(p.toPlanet).map((v) => v * p.shine));
    gl.uniform3fv(u.loc('uGlow'), p.glow);
    for (const level of LEVELS) {
      if (level.to < Math.abs(p.at.h) - RING_THICK_KM * 2) continue;
      const mesh = this.meshes.get(level.fine)!;
      const side = 2 * Math.ceil(level.to / CELL) + 1;
      gl.uniform1i(u.loc('uSide'), side);
      gl.uniform2f(u.loc('uRange'), level.from, level.to);
      gl.uniform1i(u.loc('uFine'), level.fine >= 3 ? 1 : 0);
      gl.uniform1i(u.loc('uBig'), level.big ? 1 : 0);
      gl.bindVertexArray(mesh.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0, rehearsal ? 1 : side * side * (level.big ? 1 : EACH - 1));
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  /** Lays it over what is in the bound picture. */
  over(): void {
    const gl = this.gl;
    gl.useProgram(this.lay);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.colour);
    gl.uniform1i(this.uLay.loc('uIce'), 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }

  dispose(): void {
    const gl = this.gl;
    for (const m of this.meshes.values()) {
      gl.deleteVertexArray(m.vao);
      m.buffers.forEach((b) => gl.deleteBuffer(b));
    }
    gl.deleteFramebuffer(this.fbo);
    if (this.colour) gl.deleteTexture(this.colour);
    if (this.depth) gl.deleteRenderbuffer(this.depth);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.lay);
  }
}

early(VERT, FRAG);
early(FULLSCREEN_VERT, LAY_FRAG);
