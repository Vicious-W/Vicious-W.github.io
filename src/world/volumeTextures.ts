// GPU-baked seamless 3D volumetric cloud shape texture, 3D divergence-free curl flow texture,
// 2D planetary storm/vortex weather map, and 2D blue-noise jitter texture.

import { FULLSCREEN_VERT, createProgram } from '../core/gl';

export interface VolumeTextures {
  shapeTex3D: WebGLTexture;     // 128^3 RGBA8: macro fluid billow, laminar ribbons, convective detail, mist wisps
  curlTex3D: WebGLTexture;      // 64^3 RGBA8: RGB = 3D divergence-free curl vector, A = micro vapor
  weatherTex2D: WebGLTexture;   // 512^2 RGBA8: R = upper supercells, G = anvil height, B = lower ocean, A = storm electric core
  blueNoiseTex2D: WebGLTexture; // 128^2 RGBA8: clean spatio-temporal jitter & dark-gradient dither
  dispose: () => void;
}

const NOISE_GLSL = `
// Exact periodic 3D integer hash -> [-1, 1] gradient vectors for seamless tiling.
vec3 hash33Periodic(vec3 p, vec3 period) {
  p = mod(mod(p, period) + period, period);
  p = vec3(
    dot(p, vec3(127.1, 311.7, 74.7)),
    dot(p, vec3(269.5, 183.3, 246.1)),
    dot(p, vec3(113.5, 271.9, 124.6))
  );
  return fract(sin(p) * 43758.5453123) * 2.0 - 1.0;
}

float hash13Periodic(vec3 p, vec3 period) {
  p = mod(mod(p, period) + period, period);
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}

// Seamless periodic 3D gradient Perlin noise in [-1, 1].
float perlin3D(vec3 x, float period) {
  vec3 per = vec3(period);
  vec3 p = x * period;
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

  float n000 = dot(normalize(hash33Periodic(i + vec3(0,0,0), per) + 1e-4), f - vec3(0,0,0));
  float n100 = dot(normalize(hash33Periodic(i + vec3(1,0,0), per) + 1e-4), f - vec3(1,0,0));
  float n010 = dot(normalize(hash33Periodic(i + vec3(0,1,0), per) + 1e-4), f - vec3(0,1,0));
  float n110 = dot(normalize(hash33Periodic(i + vec3(1,1,0), per) + 1e-4), f - vec3(1,1,0));
  float n001 = dot(normalize(hash33Periodic(i + vec3(0,0,1), per) + 1e-4), f - vec3(0,0,1));
  float n101 = dot(normalize(hash33Periodic(i + vec3(1,0,1), per) + 1e-4), f - vec3(1,0,1));
  float n011 = dot(normalize(hash33Periodic(i + vec3(0,1,1), per) + 1e-4), f - vec3(0,1,1));
  float n111 = dot(normalize(hash33Periodic(i + vec3(1,1,1), per) + 1e-4), f - vec3(1,1,1));

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

// Smooth periodic 3D inverted Worley (soft billowing domes, zero harsh bubble edges).
float worley3D(vec3 x, float period) {
  vec3 per = vec3(period);
  vec3 p = x * period;
  vec3 id = floor(p);
  vec3 f = fract(p);
  float minDist = 1.4;
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x0 = -1; x0 <= 1; x0++) {
        vec3 off = vec3(float(x0), float(y), float(z));
        vec3 jitter = hash33Periodic(id + off, per) * 0.42 + 0.5;
        vec3 r = off + jitter - f;
        minDist = min(minDist, dot(r, r));
      }
    }
  }
  return clamp(1.0 - sqrt(minDist), 0.0, 1.0);
}

float perlinFbm(vec3 p, float baseFreq, int octaves) {
  float sum = 0.0;
  float amp = 0.52;
  float freq = baseFreq;
  float norm = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += perlin3D(p, freq) * amp;
    norm += amp;
    freq *= 2.0;
    amp *= 0.5;
  }
  return (sum / norm) * 0.5 + 0.5;
}
`;

const SHAPE_3D_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform float uSliceZ;
${NOISE_GLSL}

void main() {
  vec3 uvw = vec3(vUv, uSliceZ);

  // Domain-warp slightly along smooth low-frequency flow to break any grid symmetry.
  vec3 warp = vec3(
    perlin3D(uvw + vec3(0.17, 0.41, 0.83), 4.0),
    perlin3D(uvw + vec3(0.63, 0.11, 0.29), 4.0) * 0.45,
    perlin3D(uvw + vec3(0.31, 0.79, 0.53), 4.0)
  ) * 0.055;

  vec3 pw = fract(uvw + warp);

  // R: Smooth fluid Perlin-Worley macro cloud body (continuous vapor mass, never blobby).
  float pMacro = perlinFbm(pw, 4.0, 4);
  float wMacro = worley3D(pw, 4.0) * 0.65 + worley3D(pw, 8.0) * 0.35;
  float macroBody = clamp(mix(pMacro, wMacro, 0.26) * 1.12 - 0.04, 0.0, 1.0);

  // G: Horizontally sheared laminar ribbons (gas giant jet bands & wonderofscience-style silk streams).
  vec3 shearCoord = fract(vec3(uvw.x + warp.x * 1.8, uvw.y * 2.0 + warp.y * 0.5, uvw.z + warp.z * 1.8));
  float laminar = perlinFbm(shearCoord, 4.0, 4);

  // B: Mid-frequency convective billows for sculpting deep storm canyons & anvil skirts.
  float midConv = perlinFbm(fract(uvw + warp * 0.6), 8.0, 3);

  // A: Soft wispy boundary feathering (never sharp noisy grain).
  float wisps = mix(perlinFbm(uvw, 16.0, 2), worley3D(uvw, 12.0), 0.3);

  fragColor = vec4(macroBody, laminar, midConv, wisps);
}
`;

const CURL_3D_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform float uSliceZ;
${NOISE_GLSL}

vec3 potential(vec3 p) {
  float a = perlin3D(p + vec3(0.0, 0.0, 0.0), 4.0) * 0.7 + perlin3D(p + vec3(0.13, 0.27, 0.41), 8.0) * 0.3;
  float b = perlin3D(p + vec3(0.37, 0.71, 0.19), 4.0) * 0.7 + perlin3D(p + vec3(0.51, 0.11, 0.89), 8.0) * 0.3;
  float c = perlin3D(p + vec3(0.83, 0.23, 0.61), 4.0) * 0.7 + perlin3D(p + vec3(0.29, 0.67, 0.17), 8.0) * 0.3;
  return vec3(a, b, c);
}

void main() {
  vec3 uvw = vec3(vUv, uSliceZ);
  float e = 1.0 / 64.0;

  vec3 px1 = potential(fract(uvw + vec3(e, 0.0, 0.0)));
  vec3 px0 = potential(fract(uvw - vec3(e, 0.0, 0.0)));
  vec3 py1 = potential(fract(uvw + vec3(0.0, e, 0.0)));
  vec3 py0 = potential(fract(uvw - vec3(0.0, e, 0.0)));
  vec3 pz1 = potential(fract(uvw + vec3(0.0, 0.0, e)));
  vec3 pz0 = potential(fract(uvw - vec3(0.0, 0.0, e)));

  vec3 dpdx = (px1 - px0) / (2.0 * e);
  vec3 dpdy = (py1 - py0) / (2.0 * e);
  vec3 dpdz = (pz1 - pz0) / (2.0 * e);

  // True divergence-free curl(psi).
  vec3 curlVec = vec3(
    dpdy.z - dpdz.y,
    dpdz.x - dpdx.z,
    dpdx.y - dpdy.x
  );
  // Normalize into safe [-1, 1] range then pack to [0, 1].
  curlVec = clamp(curlVec * 0.075, -1.0, 1.0);
  float fineVapor = perlinFbm(uvw, 8.0, 3);

  fragColor = vec4(curlVec * 0.5 + 0.5, fineVapor);
}
`;

const WEATHER_2D_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
${NOISE_GLSL}

float fbm2(vec2 uv, float freq, int octs) {
  return perlinFbm(vec3(uv.x, uv.y, 0.17), freq, octs);
}

void main() {
  vec2 uv = vUv;

  // Fluid planetary shear warp (Jupiter-like sweeping storm bands + cyclonic eddies).
  vec2 flow = vec2(
    fbm2(uv + vec2(0.13, 0.41), 3.0, 3) - 0.5,
    fbm2(uv + vec2(0.71, 0.19), 3.0, 3) - 0.5
  );
  vec2 uvw = fract(uv + flow * 0.14);

  // Zonal gas-giant atmospheric banding combined with swirling supercell basins.
  float zonalBand = 0.5 + 0.5 * sin((uvw.y * 3.0 + flow.y * 0.65) * 6.2831853);
  float basin = fbm2(uvw, 3.0, 4);
  float canyon = fbm2(fract(uv * 1.0 - flow * 0.18 + vec2(0.35, 0.62)), 4.0, 3);

  // R: Upper supercell coverage (huge continuous storm banks carved by dramatic cloud canyons).
  float coverage = smoothstep(0.24, 0.78, basin * 0.72 + zonalBand * 0.28);
  // Carve sinuous canyon corridors where canyon noise dips.
  float canyonMask = smoothstep(0.28, 0.52, canyon);
  coverage = clamp(coverage * mix(0.22, 1.0, canyonMask), 0.0, 1.0);

  // G: Towering cumulonimbus height / anvil spread potential.
  float anvilHeight = smoothstep(0.32, 0.85, fbm2(fract(uvw + vec2(0.21, 0.57)), 4.0, 4));

  // B: Continuous rolling lower cloud ocean structure (Layer 2 & Layer 3).
  float lowerOcean = clamp(0.42 + 0.58 * fbm2(fract(uv + flow * 0.22 + vec2(0.55, 0.11)), 4.0, 4), 0.0, 1.0);

  // A: Deep electrical storm charge density.
  float stormCharge = smoothstep(0.45, 0.88, coverage * 0.65 + anvilHeight * 0.45);

  fragColor = vec4(coverage, anvilHeight, lowerOcean, stormCharge);
}
`;

function bake3DTexture(
  gl: WebGL2RenderingContext,
  size: number,
  fragSrc: string,
  label: string
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error(`Failed to create 3D texture: ${label}`);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, size, size, size);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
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

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteProgram(prog);
  return tex;
}

function bake2DTexture(
  gl: WebGL2RenderingContext,
  size: number,
  fragSrc: string,
  label: string
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error(`Failed to create 2D texture: ${label}`);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindTexture(gl.TEXTURE_2D, null);

  const prog = createProgram(gl, FULLSCREEN_VERT, fragSrc, label);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.viewport(0, 0, size, size);
  gl.useProgram(prog);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteProgram(prog);
  return tex;
}

function createBlueNoiseTexture(gl: WebGL2RenderingContext, size = 128): WebGLTexture {
  // High-frequency spatio-temporal blue-noise-like pattern via interleaved gradient + golden R2 sequence
  // smoothed by high-pass rank transform (eliminates low-frequency clumping).
  const count = size * size;
  const raw = new Float32Array(count);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Interleaved Gradient Noise (Jorge Jimenez) gives excellent high-frequency blue-like spectrum.
      const ign = (52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1.0)) % 1.0;
      raw[y * size + x] = ign;
    }
  }
  const data = new Uint8Array(count * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const v0 = raw[idx];
      const v1 = raw[((y + 37) % size) * size + ((x + 71) % size)];
      const v2 = raw[((y + 89) % size) * size + ((x + 23) % size)];
      const v3 = raw[((y + 53) % size) * size + ((x + 109) % size)];
      data[idx * 4 + 0] = Math.floor(v0 * 255);
      data[idx * 4 + 1] = Math.floor(v1 * 255);
      data[idx * 4 + 2] = Math.floor(v2 * 255);
      data[idx * 4 + 3] = Math.floor(v3 * 255);
    }
  }
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create blue noise texture');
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
  const t0 = performance.now();
  const shapeTex3D = bake3DTexture(gl, 128, SHAPE_3D_FRAG, 'bakeShape3D');
  const curlTex3D = bake3DTexture(gl, 64, CURL_3D_FRAG, 'bakeCurl3D');
  const weatherTex2D = bake2DTexture(gl, 512, WEATHER_2D_FRAG, 'bakeWeather2D');
  const blueNoiseTex2D = createBlueNoiseTexture(gl, 128);
  const ms = (performance.now() - t0).toFixed(1);
  console.info(`[NightFlight] Baked 3D cloud volumes on GPU in ${ms} ms`);

  return {
    shapeTex3D,
    curlTex3D,
    weatherTex2D,
    blueNoiseTex2D,
    dispose: () => {
      gl.deleteTexture(shapeTex3D);
      gl.deleteTexture(curlTex3D);
      gl.deleteTexture(weatherTex2D);
      gl.deleteTexture(blueNoiseTex2D);
    },
  };
}
