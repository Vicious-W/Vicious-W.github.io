// Final HDR scene composite + Dual-Kawase optical bloom + ACES filmic tone mapping
// + triangular blue-noise dithering (completely eliminates 8-bit dark-sky color banding!).

import { FULLSCREEN_VERT, RenderTarget, UniformCache, createProgram, createRenderTarget, destroyRenderTarget, early } from '../core/gl';

// Step 1: Composite full-res sky + smooth upsampled volumetric clouds + full-res additive FX (bolts & mist)
const SCENE_COMPOSITE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSkyTex;
uniform sampler2D uCloudTex;
uniform sampler2D uFxTex;

// Smooth 4-tap tent-filtered upsample for ultra-silky volumetric clouds without blocky edges
vec4 sampleCloudSmooth(vec2 uv) {
  vec2 texel = 1.0 / vec2(textureSize(uCloudTex, 0));
  vec4 c0 = texture(uCloudTex, uv + vec2(-0.35, -0.35) * texel);
  vec4 c1 = texture(uCloudTex, uv + vec2( 0.35, -0.35) * texel);
  vec4 c2 = texture(uCloudTex, uv + vec2(-0.35,  0.35) * texel);
  vec4 c3 = texture(uCloudTex, uv + vec2( 0.35,  0.35) * texel);
  return (c0 + c1 + c2 + c3) * 0.25;
}

void main() {
  vec3 sky = texture(uSkyTex, vUv).rgb;
  vec4 cloud = sampleCloudSmooth(vUv);
  vec3 fx = texture(uFxTex, vUv).rgb;

  // Physically composite clouds over sky/stars/rings, then add full-res bolts & near mist
  vec3 hdr = sky * clamp(cloud.a, 0.0, 1.0) + cloud.rgb + fx;
  fragColor = vec4(hdr, 1.0);
}
`;

// Step 2: Bright-pass prefilter + Dual-Kawase downsample/upsample bloom
const BLOOM_PREFILTER_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;

void main() {
  vec2 tx = 1.0 / vec2(textureSize(uSrc, 0));
  vec3 c = (
    texture(uSrc, vUv + vec2(-tx.x, -tx.y)).rgb +
    texture(uSrc, vUv + vec2( tx.x, -tx.y)).rgb +
    texture(uSrc, vUv + vec2(-tx.x,  tx.y)).rgb +
    texture(uSrc, vUv + vec2( tx.x,  tx.y)).rgb
  ) * 0.25;

  float lum = max(c.r, max(c.g, c.b));
  float threshold = 0.85;
  float knee = 0.45;
  float soft = clamp(lum - threshold + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  float contrib = max(soft, lum - threshold) / max(lum, 1e-4);
  fragColor = vec4(c * contrib, 1.0);
}
`;

const KAWASE_DOWN_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;

void main() {
  vec2 hp = 0.5 / vec2(textureSize(uSrc, 0));
  vec3 sum = texture(uSrc, vUv).rgb * 4.0;
  sum += texture(uSrc, vUv - hp).rgb;
  sum += texture(uSrc, vUv + hp).rgb;
  sum += texture(uSrc, vUv + vec2(hp.x, -hp.y)).rgb;
  sum += texture(uSrc, vUv - vec2(hp.x, -hp.y)).rgb;
  fragColor = vec4(sum / 8.0, 1.0);
}
`;

const KAWASE_UP_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrc;
uniform sampler2D uAdd;
uniform float uWeight;

void main() {
  vec2 hp = 0.5 / vec2(textureSize(uSrc, 0));
  vec3 sum = vec3(0.0);
  sum += texture(uSrc, vUv + vec2(-hp.x * 2.0, 0.0)).rgb;
  sum += texture(uSrc, vUv + vec2( hp.x * 2.0, 0.0)).rgb;
  sum += texture(uSrc, vUv + vec2(0.0, -hp.y * 2.0)).rgb;
  sum += texture(uSrc, vUv + vec2(0.0,  hp.y * 2.0)).rgb;
  sum += texture(uSrc, vUv + vec2(-hp.x, -hp.y)).rgb * 2.0;
  sum += texture(uSrc, vUv + vec2( hp.x, -hp.y)).rgb * 2.0;
  sum += texture(uSrc, vUv + vec2(-hp.x,  hp.y)).rgb * 2.0;
  sum += texture(uSrc, vUv + vec2( hp.x,  hp.y)).rgb * 2.0;
  vec3 blurred = sum / 12.0;
  vec3 base = texture(uAdd, vUv).rgb;
  fragColor = vec4(base + blurred * uWeight, 1.0);
}
`;

// Looks once, for the whole picture, whether the sun is to be seen where it stands, and how much of it: clouds,
// rings, the planet and the cabin have been drawn over it by now.
const FINAL_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
flat out vec3 vSun;
uniform sampler2D uHdrTex;
uniform vec3 uSunAt;            // where on the picture; z: how much of its flux makes one
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
  vSun = vec3(0.0);
  if (uSunAt.z > 0.0) {
    vec2 px = 1.0 / vec2(textureSize(uHdrTex, 0));
    for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) vSun += max(textureLod(uHdrTex, uSunAt.xy + vec2(x, y) * px, 0.0).rgb - 1.5, 0.0);
    vSun = min(vSun * uSunAt.z, vec3(1.2));
  }
}
`;

// Step 3: Final ACES Filmic Tone Mapping + Subtle Optical Vignette + Blue-Noise Triangular Dither
const FINAL_TONEMAP_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
flat in vec3 vSun;
out vec4 fragColor;

uniform sampler2D uHdrTex;
uniform sampler2D uBloomTex;
uniform sampler2D uBlueNoiseTex;
uniform vec3 uSunAt;
uniform vec2 uView;             // how wide and how high the view is, as tangents
uniform int uFrame;
uniform float uNearFlash;
uniform float uExposure;
uniform float uBroken;          // seconds since the glass gave way; below zero: whole

vec4 dice(uint n) {
  uvec3 v = uvec3(n, n ^ 0x9e3779b9u, n * 7u + 13u) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec4(vec3(v >> 8u) / 16777215.0, float((v.x ^ v.z) & 65535u) / 65535.0);
}
// The glass comes in, in pieces, each showing what lay behind it from another side; between them, and then
// everywhere, the light of what was outside. It is over in a third of a second.
vec3 breaking(vec3 whole, float aspect) {
  vec2 p = (vUv * 2.0 - 1.0) * vec2(aspect, 1.0);
  // Broken as glass breaks: cut in two, and each part again, and again, straight across.
  uint id = 1u;
  vec2 c = vec2(0.0);
  float s = 1.25, edge = 9.0, glint = 0.0;
  for (int i = 0; i < 8; i++) {
    vec4 h = dice(id * 2654435761u + 5u);
    float a = h.x * 3.14159265 + float(i) * 0.9;
    vec2 n = vec2(cos(a), sin(a));
    float d = dot(p - c, n) - (h.y - 0.5) * 0.7 * s;
    if (abs(d) < edge) { edge = abs(d); glint = h.z; }
    float side = d < 0.0 ? -1.0 : 1.0;
    id = id * 2u + (d < 0.0 ? 0u : 1u);
    c += n * (side * 0.36 * s);
    s *= 0.76;
  }
  vec4 h = dice(id);
  // Every piece has its own moment and its own way in.
  float k = smoothstep(0.015 + 0.05 * h.w, 0.34, uBroken);
  float a = (h.x - 0.5) * 3.0 * k, near = 1.0 / (1.0 + k * (0.3 + 2.6 * h.y));
  vec2 q = p - c;
  q = vec2(cos(a) * q.x - sin(a) * q.y, sin(a) * q.x + cos(a) * q.y) * near + c + (h.zw - 0.5) * (0.035 * smoothstep(0.0, 0.03, uBroken) + 1.1 * k);
  vec3 seen = texture(uHdrTex, clamp(q / vec2(aspect, 1.0) * 0.5 + 0.5, 0.002, 0.998)).rgb;
  vec3 light = vec3(1.0, 0.88, 1.18);
  // What stands between two pieces; a hair at first, and only some of them shine.
  float gap = smoothstep(0.0025 + 0.22 * k * (0.3 + h.y), 0.0, edge);
  float flood = pow(smoothstep(0.05, 0.34, uBroken), 3.0);
  vec3 col = mix(whole, seen * (0.7 + 0.6 * h.z), smoothstep(0.0, 0.03, uBroken));
  col = mix(col, light * (0.10 + 14.0 * k + 0.9 * glint * glint), gap * (0.25 + 0.75 * max(glint, k)));
  col += light * (0.012 * k + 16.0 * flood);
  return col * smoothstep(0.37, 0.31, uBroken);
}

// Narkowicz ACES Filmic curve (clean highlight rolloff for intense electric lightning flashes)
vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec3 hdr = texture(uHdrTex, vUv).rgb;
  vec3 bloom = texture(uBloomTex, vUv).rgb;

  // Optical camera flare bloom strictly around electric lightning cores & bright backlit rims
  vec3 col = hdr + bloom * 0.28;
  if (vSun.r > 0.001) {
    // It dazzles: the eye scatters it over everything, less and less the farther from it, in fine rays close by.
    vec3 a = normalize(vec3((vUv * 2.0 - 1.0) * uView, 1.0)), b = normalize(vec3((uSunAt.xy * 2.0 - 1.0) * uView, 1.0));
    float d2 = 2.0 * (1.0 - min(dot(a, b), 1.0));
    vec2 to = (vUv - uSunAt.xy) * uView;
    float way = atan(to.y, to.x);
    float rays = 0.74 + 0.30 * sin(way * 17.0 + 1.3 * sin(way * 5.0)) * sin(way * 29.0 + 2.0)
      + (0.38 + 0.20 * sin(way * 2.0 + 1.0)) * pow(0.5 + 0.5 * cos(way * 6.0 + 0.7 + 0.25 * sin(way * 3.0)), 30.0);
    float near = exp(-d2 * 260.0);
    col += vSun * (0.00080 / (d2 + 0.00016)) * mix(1.0, rays, near);
  }
  if (uBroken >= 0.0) {
    vec2 size = vec2(textureSize(uHdrTex, 0));
    col = breaking(col, size.x / size.y);
  }

  // Exposure tuned for deep dark obsidian night with crisp electric highlights
  col *= uExposure;

  // Gentle optical lens vignette
  vec2 centered = vUv * 2.0 - 1.0;
  float vig = 1.0 - dot(centered, centered) * 0.18;
  col *= clamp(vig, 0.70, 1.0);

  // Subtle momentary retina flash glow when a close bolt erupts
  col += vec3(0.008, 0.016, 0.038) * clamp(uNearFlash * 0.18, 0.0, 0.22);

  // Filmic tone mapping + sRGB gamma encode
  vec3 mapped = acesFilm(col);
  mapped = pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2));

  // Triangular-PDF blue-noise dithering eliminates 8-bit dark-night banding completely!
  vec2 bnUv = gl_FragCoord.xy / 128.0;
  vec2 rnd = fract(texture(uBlueNoiseTex, bnUv).rg + float(uFrame % 64) * 0.61803398875);
  float tri = (rnd.x + rnd.y) - 1.0;
  mapped = clamp(mapped + tri * (0.95 / 255.0), 0.0, 1.0);

  fragColor = vec4(mapped, 1.0);
}
`;

export class CompositePass {
  private compProg: WebGLProgram;
  private prefilterProg: WebGLProgram;
  private downProg: WebGLProgram;
  private upProg: WebGLProgram;
  private finalProg: WebGLProgram;

  private uComp: UniformCache;
  private uPre: UniformCache;
  private uDown: UniformCache;
  private uUp: UniformCache;
  private uFinal: UniformCache;

  private hdrRT: RenderTarget | null = null;
  private bloomDown: (RenderTarget | null)[] = [null, null, null];
  private bloomUp: (RenderTarget | null)[] = [null, null];
  private emptyVao: WebGLVertexArrayObject;

  constructor(private gl: WebGL2RenderingContext) {
    this.emptyVao = gl.createVertexArray()!;
    this.compProg = createProgram(gl, FULLSCREEN_VERT, SCENE_COMPOSITE_FRAG, 'sceneComposite');
    this.prefilterProg = createProgram(gl, FULLSCREEN_VERT, BLOOM_PREFILTER_FRAG, 'bloomPrefilter');
    this.downProg = createProgram(gl, FULLSCREEN_VERT, KAWASE_DOWN_FRAG, 'kawaseDown');
    this.upProg = createProgram(gl, FULLSCREEN_VERT, KAWASE_UP_FRAG, 'kawaseUp');
    this.finalProg = createProgram(gl, FINAL_VERT, FINAL_TONEMAP_FRAG, 'finalTonemap');

    this.uComp = new UniformCache(gl, this.compProg);
    this.uPre = new UniformCache(gl, this.prefilterProg);
    this.uDown = new UniformCache(gl, this.downProg);
    this.uUp = new UniformCache(gl, this.upProg);
    this.uFinal = new UniformCache(gl, this.finalProg);
  }

  resize(width: number, height: number): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.hdrRT);
    for (const rt of this.bloomDown) destroyRenderTarget(gl, rt);
    for (const rt of this.bloomUp) destroyRenderTarget(gl, rt);

    const spec = [{ internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT }];
    this.hdrRT = createRenderTarget(gl, width, height, spec);

    const w1 = Math.max(2, width >> 1);
    const h1 = Math.max(2, height >> 1);
    const w2 = Math.max(2, width >> 2);
    const h2 = Math.max(2, height >> 2);
    const w3 = Math.max(2, width >> 3);
    const h3 = Math.max(2, height >> 3);

    this.bloomDown[0] = createRenderTarget(gl, w1, h1, spec);
    this.bloomDown[1] = createRenderTarget(gl, w2, h2, spec);
    this.bloomDown[2] = createRenderTarget(gl, w3, h3, spec);
    this.bloomUp[0] = createRenderTarget(gl, w2, h2, spec);
    this.bloomUp[1] = createRenderTarget(gl, w1, h1, spec);
  }

  render(params: {
    skyTex: WebGLTexture;
    cloudTex: WebGLTexture;
    fxTex: WebGLTexture;
    blueNoiseTex: WebGLTexture;
    width: number;
    height: number;
    frame: number;
    nearFlash: number;
    /** How wide the eye is open. */
    exposure: number;
    /** Seconds since the glass gave way, or below zero. */
    broken: number;
    /** Where the sun stands on the picture (0..1 each way), and what makes its light there one; 0: out of view. */
    sunAt: [number, number, number];
    /** How wide and high the view is, as tangents of half the angle. */
    view: [number, number];
    renderHdrOverlay?: () => void;
  }): void {
    if (!this.hdrRT || !this.bloomDown[0] || !this.bloomDown[1] || !this.bloomDown[2] || !this.bloomUp[0] || !this.bloomUp[1]) {
      return;
    }
    const gl = this.gl;

    // 1. Composite exterior HDR scene into hdrRT
    gl.bindVertexArray(this.emptyVao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrRT.fbo);
    gl.viewport(0, 0, this.hdrRT.width, this.hdrRT.height);
    gl.useProgram(this.compProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, params.skyTex);
    gl.uniform1i(this.uComp.loc('uSkyTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, params.cloudTex);
    gl.uniform1i(this.uComp.loc('uCloudTex'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, params.fxTex);
    gl.uniform1i(this.uComp.loc('uFxTex'), 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 1b. Render cockpit glass weather, spherical glass bubble, and 3D holographic globe into Linear HDR hdrRT
    if (params.renderHdrOverlay) {
      params.renderHdrOverlay();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hdrRT.fbo);
      gl.viewport(0, 0, this.hdrRT.width, this.hdrRT.height);
      gl.bindVertexArray(this.emptyVao);
    }

    // 2. Bloom prefilter -> bloomDown[0]
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomDown[0].fbo);
    gl.viewport(0, 0, this.bloomDown[0].width, this.bloomDown[0].height);
    gl.useProgram(this.prefilterProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrRT.textures[0]);
    gl.uniform1i(this.uPre.loc('uSrc'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Kawase downsample chain
    gl.useProgram(this.downProg);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomDown[1].fbo);
    gl.viewport(0, 0, this.bloomDown[1].width, this.bloomDown[1].height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomDown[0].textures[0]);
    gl.uniform1i(this.uDown.loc('uSrc'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomDown[2].fbo);
    gl.viewport(0, 0, this.bloomDown[2].width, this.bloomDown[2].height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomDown[1].textures[0]);
    gl.uniform1i(this.uDown.loc('uSrc'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 4. Kawase upsample pyramid
    gl.useProgram(this.upProg);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomUp[0].fbo);
    gl.viewport(0, 0, this.bloomUp[0].width, this.bloomUp[0].height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomDown[2].textures[0]);
    gl.uniform1i(this.uUp.loc('uSrc'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomDown[1].textures[0]);
    gl.uniform1i(this.uUp.loc('uAdd'), 1);
    gl.uniform1f(this.uUp.loc('uWeight'), 0.85);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomUp[1].fbo);
    gl.viewport(0, 0, this.bloomUp[1].width, this.bloomUp[1].height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomUp[0].textures[0]);
    gl.uniform1i(this.uUp.loc('uSrc'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomDown[0].textures[0]);
    gl.uniform1i(this.uUp.loc('uAdd'), 1);
    gl.uniform1f(this.uUp.loc('uWeight'), 0.72);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 5. Final ACES Tone Map + Blue-Noise Dither -> Screen (null FBO)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, params.width, params.height);
    gl.useProgram(this.finalProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.hdrRT.textures[0]);
    gl.uniform1i(this.uFinal.loc('uHdrTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomUp[1].textures[0]);
    gl.uniform1i(this.uFinal.loc('uBloomTex'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, params.blueNoiseTex);
    gl.uniform1i(this.uFinal.loc('uBlueNoiseTex'), 2);
    gl.uniform1i(this.uFinal.loc('uFrame'), params.frame);
    gl.uniform1f(this.uFinal.loc('uNearFlash'), params.nearFlash);
    gl.uniform1f(this.uFinal.loc('uExposure'), params.exposure);
    gl.uniform1f(this.uFinal.loc('uBroken'), params.broken);
    gl.uniform3f(this.uFinal.loc('uSunAt'), ...params.sunAt);
    gl.uniform2f(this.uFinal.loc('uView'), ...params.view);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.hdrRT);
    for (const rt of this.bloomDown) destroyRenderTarget(gl, rt);
    for (const rt of this.bloomUp) destroyRenderTarget(gl, rt);
    gl.deleteProgram(this.compProg);
    gl.deleteProgram(this.prefilterProg);
    gl.deleteProgram(this.downProg);
    gl.deleteProgram(this.upProg);
    gl.deleteProgram(this.finalProg);
    gl.deleteVertexArray(this.emptyVao);
  }
}

early(FULLSCREEN_VERT, SCENE_COMPOSITE_FRAG);
early(FULLSCREEN_VERT, BLOOM_PREFILTER_FRAG);
early(FULLSCREEN_VERT, KAWASE_DOWN_FRAG);
early(FULLSCREEN_VERT, KAWASE_UP_FRAG);
early(FINAL_VERT, FINAL_TONEMAP_FRAG);
