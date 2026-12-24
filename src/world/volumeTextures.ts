// Noise baked on the graphics card at start-up: everything the clouds and the planet are carved from.
// Every channel is stretched to a mean of 0.5 and a spread of about 0.17, so that 8 bits carry smooth
// gradients and thresholds mean the same thing for all of them (tools/lab/noise.html prints the figures).

import { FULLSCREEN_VERT, createProgram, early } from '../core/gl';

export interface VolumeTextures {
  /** 128^3, repeating. R: billows, G: soft gradient noise, B: small billows, A: filaments. */
  shapeTex3D: WebGLTexture;
  /** 64^3, repeating. RGB: a divergence-free flow (0.5 = still), A: soft noise. */
  curlTex3D: WebGLTexture;
  /** 128^2: an even spread of values, for the jitter of marches and for dithering. */
  blueNoiseTex2D: WebGLTexture;
  dispose: () => void;
}

const NOISE_GLSL = `
uniform int uNought;   // always 0, which the compiler cannot know: loops stay loops, and it is done sooner
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}

vec3 cellHash(ivec3 c, int period, int seed) {
  c = ((c % period) + period) % period;
  return vec3(pcg3(uvec3(c + ivec3(seed * 131, seed * 57, seed * 211))) >> 8u) / 16777215.0;
}

// Gradient noise that repeats after "period" cells, about -1..1.
float gnoise(vec3 x, int period, int seed) {
  x *= float(period);
  ivec3 i = ivec3(floor(x));
  vec3 f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float v[8];
  for (int k = uNought; k < 8; k++) {
    ivec3 o = ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    vec3 g = cellHash(i + o, period, seed) * 2.0 - 1.0;
    v[k] = dot(g, f - vec3(o));
  }
  return 1.1 * mix(
    mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y),
    mix(mix(v[4], v[5], u.x), mix(v[6], v[7], u.x), u.y), u.z);
}

// Billows: one minus the distance to the nearest of the scattered points.
float billow(vec3 x, int period, int seed) {
  x *= float(period);
  ivec3 i = ivec3(floor(x));
  vec3 f = fract(x);
  float d = 9.0;
  for (int k = uNought; k < 27; k++) {
    ivec3 o = ivec3(k % 3, (k / 3) % 3, k / 9) - 1;
    vec3 r = vec3(o) + cellHash(i + o, period, seed) - f;
    d = min(d, dot(r, r));
  }
  return 1.0 - sqrt(d);
}

float soft(vec3 p, int period, int octaves, float gain, int seed) {
  float s = 0.0, a = 1.0, n = 0.0;
  for (int i = uNought; i < octaves; i++) {
    s += a * gnoise(p, period, seed + i);
    n += a * a;
    a *= gain;
    period *= 2;
  }
  return s / sqrt(n);
}
`;

const SHAPE_3D_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform float uSliceZ;
${NOISE_GLSL}

void main() {
  vec3 p = vec3(vUv, uSliceZ);
  // A little warping, so no lattice shows through.
  vec3 w = p + 0.035 * vec3(gnoise(p, 4, 41), gnoise(p, 4, 42), gnoise(p, 4, 43));

  float big = billow(w, 4, 1) * 0.62 + billow(w, 8, 2) * 0.27 + billow(w, 16, 3) * 0.11;
  float grad = soft(w, 4, 4, 0.5, 5);
  float body = big + 0.42 * grad;

  float smooth5 = soft(w, 4, 5, 0.56, 11);

  float small = billow(p, 8, 21) * 0.6 + billow(p, 16, 22) * 0.28 + billow(p, 32, 23) * 0.12;

  // Filaments: creases of noise that has itself been folded by a flow.
  vec3 q = p + 0.10 * vec3(gnoise(p, 4, 31), gnoise(p, 4, 32), gnoise(p, 4, 33));
  float thread = (1.0 - abs(gnoise(q, 4, 34)) * 2.4) * 0.55
               + (1.0 - abs(gnoise(q, 8, 35)) * 2.4) * 0.30
               + (1.0 - abs(gnoise(q, 16, 36)) * 2.4) * 0.15;

  fragColor = vec4(
    0.5 + (body - 0.4795) * 1.18,
    0.5 + smooth5 * 0.79,
    0.5 + (small - 0.4815) * 1.50,
    0.5 + (thread - 0.38) * 0.62
  );
}
`;

const CURL_3D_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform float uSliceZ;
${NOISE_GLSL}

vec3 potential(vec3 p) {
  return vec3(soft(p, 4, 2, 0.4, 51), soft(p, 4, 2, 0.4, 61), soft(p, 4, 2, 0.4, 71));
}

void main() {
  vec3 p = vec3(vUv, uSliceZ);
  const float e = 1.0 / 128.0;
  vec3 dx = potential(p + vec3(e, 0, 0)) - potential(p - vec3(e, 0, 0));
  vec3 dy = potential(p + vec3(0, e, 0)) - potential(p - vec3(0, e, 0));
  vec3 dz = potential(p + vec3(0, 0, e)) - potential(p - vec3(0, 0, e));
  vec3 curl = vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e);
  fragColor = vec4(0.5 + clamp(curl * 0.055, -0.5, 0.5), 0.5 + soft(p, 8, 3, 0.5, 81) * 0.62);
}
`;

function bake3DTexture(gl: WebGL2RenderingContext, size: number, fragSrc: string, label: string): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error(`Failed to create 3D texture: ${label}`);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, Math.log2(size) + 1, gl.RGBA8, size, size, size);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  gl.bindTexture(gl.TEXTURE_3D, null);

  const prog = createProgram(gl, FULLSCREEN_VERT, fragSrc, label);
  const fbo = gl.createFramebuffer();
  const uSliceZ = gl.getUniformLocation(prog, 'uSliceZ');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.viewport(0, 0, size, size);
  gl.useProgram(prog);
  for (let z = 0; z < size; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, z);
    gl.uniform1f(uSliceZ, (z + 0.5) / size);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  // Smaller copies, for clouds so far off that a pixel holds more than one of its grains.
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.generateMipmap(gl.TEXTURE_3D);
  gl.bindTexture(gl.TEXTURE_3D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteProgram(prog);
  return tex;
}

/**
 * Values 0..1 spread so that none has a like one near it, with no pattern to be seen: each next point is put
 * where the largest gap is (void and cluster). 64 x 64, repeating.
 */
function spreadValues(): Float32Array {
  const N = 64;
  const n = N * N;
  const crowd = new Float32Array(n); // how much is around a place
  const taken = new Uint8Array(n);
  const rank = new Float32Array(n);
  const kernel: number[][] = [];
  for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) kernel.push([x, y, Math.exp(-(x * x + y * y) / (2 * 1.9 * 1.9))]);
  const put = (i: number, sign: number) => {
    taken[i] = sign > 0 ? 1 : 0;
    const x0 = i % N;
    const y0 = (i / N) | 0;
    for (const [x, y, w] of kernel) crowd[((y0 + y) & 63) * N + ((x0 + x) & 63)] += w * sign;
  };
  const extreme = (of: number) => {
    let best = -1;
    for (let i = 0; i < n; i++) if (taken[i] === of && (best < 0 || (of ? crowd[i] > crowd[best] : crowd[i] < crowd[best]))) best = i;
    return best;
  };
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const first = Math.round(n * 0.1);
  for (let k = 0; k < first; ) {
    const i = Math.floor(rand() * n);
    if (taken[i]) continue;
    put(i, 1);
    k++;
  }
  // Even them out: from the thickest crowd to the widest gap, until nothing would move.
  for (let k = 0; k < 2000; k++) {
    const from = extreme(1);
    put(from, -1);
    const to = extreme(0);
    put(to, 1);
    if (to === from) break;
  }
  const start = taken.slice();
  const startCrowd = crowd.slice();
  for (let k = first - 1; k >= 0; k--) {
    const i = extreme(1);
    put(i, -1);
    rank[i] = k;
  }
  taken.set(start);
  crowd.set(startCrowd);
  for (let k = first; k < n; k++) {
    const i = extreme(0);
    put(i, 1);
    rank[i] = k;
  }
  return rank.map((r) => (r + 0.5) / n);
}

function createBlueNoiseTexture(gl: WebGL2RenderingContext, size = 128): WebGLTexture {
  const values = spreadValues();
  const data = new Uint8Array(size * size * 4);
  const offsets = [[0, 0], [23, 41], [47, 11], [13, 55]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (let c = 0; c < 4; c++) {
        data[(y * size + x) * 4 + c] = Math.floor(values[((y + offsets[c][1]) & 63) * 64 + ((x + offsets[c][0]) & 63)] * 256);
      }
    }
  }
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create the jitter texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

export function createVolumeTextures(gl: WebGL2RenderingContext): VolumeTextures {
  const shapeTex3D = bake3DTexture(gl, 128, SHAPE_3D_FRAG, 'bakeShape3D');
  const curlTex3D = bake3DTexture(gl, 64, CURL_3D_FRAG, 'bakeCurl3D');
  const blueNoiseTex2D = createBlueNoiseTexture(gl);
  return {
    shapeTex3D,
    curlTex3D,
    blueNoiseTex2D,
    dispose: () => {
      gl.deleteTexture(shapeTex3D);
      gl.deleteTexture(curlTex3D);
      gl.deleteTexture(blueNoiseTex2D);
    },
  };
}

early(FULLSCREEN_VERT, SHAPE_3D_FRAG);
early(FULLSCREEN_VERT, CURL_3D_FRAG);
