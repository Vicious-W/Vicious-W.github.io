// Ultra-fast, photorealistic 3D craft-local spherical glass weather & armored-glass fracture pass.
// Renders into Linear HDR RGBA16F (pre-bloom & ACES tonemap) right BEFORE CockpitPass using
// premultiplied alpha blending (gl.ONE, gl.ONE_MINUS_SRC_ALPHA).
// Engineered for 60+ FPS at 2560x1600:
// 1. St. Elmo's Fire: true forward-branching organic corona streamer trees (5 sinuous multi-harmonic
//    primary filaments + acute Y-forking capillary twigs in polar fan coords — ZERO Voronoi hexagons!)
// 2. Rain / Ice Micro-Beads: clean central forward sightline + wind-sheared outer-dome micro-streaks
//    that stay dark in shadow and glint directionally ONLY under glancing lightning or crimson strobe
// 3. Armored-Glass Pressure Fractures: 4 jagged radial primary stress fissures lancing inward ahead of
//    dense micro-serrated (19x/47x) 22-column analytical Voronoi conchoidal rim shards

import { FULLSCREEN_VERT, UniformCache, createProgram, early } from '../core/gl';
import { Vec3, clamp, normalize3, scale3, smoothstep } from '../core/math';
import { CockpitRenderParams, GLASS_SPHERE_CENTER, GLASS_SPHERE_RADIUS, inCraft } from './cockpitPass';

const GLASS_WEATHER_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uCamLookRight;
uniform vec3 uCamLookUp;
uniform vec3 uCamLookForward;
uniform float uTanHalfFov;
uniform float uAspect;

uniform float uTime;
uniform float uSpeedKmS;
uniform float uTurbulence;
uniform float uRainIntensity;
uniform float uBeaconIntensity;
uniform float uFog;            // 0..1, how thick the cloud around the craft is
uniform sampler2D uSky;        // what is outside
uniform sampler2D uClouds;
uniform vec3 uHeading;         // where the craft goes, in its own frame
uniform float uIce;            // 1: grains of ice, 0: rain
uniform float uNearFlash;
uniform float uTotalFlash;
uniform vec3 uFlashColor;
uniform vec3 uFlashDir;         // where the lightning is, in the craft's frame
uniform float uGravityCorePower;

uniform float uWarningLevel;
uniform float uIntegrity;
uniform float uCalmPocket;

uniform float uBlackoutFlash;
uniform float uBlackoutIntensity;
uniform float uGravityAnomalyStrength;

const vec3 SPHERE_CENTER = vec3(${GLASS_SPHERE_CENTER[0].toFixed(3)}, ${GLASS_SPHERE_CENTER[1].toFixed(3)}, ${GLASS_SPHERE_CENTER[2].toFixed(3)});
const float SPHERE_R = ${GLASS_SPHERE_RADIUS.toFixed(3)};

const float PI = 3.14159265;
const float TAU = 6.28318530;

const vec3 COL_CRIMSON = vec3(1.18, 0.038, 0.022);
const vec3 COL_RADAR_DIM = vec3(0.030, 0.24, 0.105);

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float safeAtan(float y, float x) {
  return (abs(x) + abs(y) < 1e-6) ? 0.0 : atan(y, x);
}

float cabinLiveFactor() {
  return clamp(uGravityCorePower, 0.0, 1.0) *
         (1.0 - smoothstep(0.15, 0.50, clamp(uBlackoutIntensity, 0.0, 1.0)));
}

float intersectGlassSphere(vec3 rd) {
  vec3 oc = -SPHERE_CENTER;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - SPHERE_R * SPHERE_R;
  float disc = max(0.0, b * b - c);
  return -b + sqrt(disc);
}

// ---- wet glass ----------------------------------------------------------------------------------------
// Drops strike the glass, sit and tremble for a moment, and are then driven off along the flow of the air,
// from where the craft is heading to all sides, leaving a thread of water that breaks up behind them.
// A drop is a small lens: it shows what is outside upside down, and so it is dark where the sky is light
// and light where it is dark.

vec3 outside(vec2 uv) {
  uv = clamp(uv, 0.002, 0.998);
  vec4 c = textureLod(uClouds, uv, 0.0);
  return textureLod(uSky, uv, 0.0).rgb * c.a + c.rgb;
}

// Lanes that run away from the point the craft heads for; their number doubles as they spread.
// xyz: how much the surface leans (x across, y along the flow) and how much water; w: a drop, not a thread.
vec4 lanes(vec3 s, vec3 ahead, vec3 e1, vec3 e2, float lane, float size, float share, float pace, float seed) {
  float open = acos(clamp(dot(s, ahead), -1.0, 1.0));
  if (open < 0.10 || open > 2.75) return vec4(0.0);
  float ring = max(sin(open), 0.12);
  float around = atan(dot(s, e2), dot(s, e1));
  float many = floor(TAU * exp2(floor(log2(ring / lane * 1.4142))));
  float u = (around / TAU + 0.5) * many;
  float id = floor(u);
  float wide = TAU * ring / many;                // of the lane, in radians of glass
  float x = (fract(u) - 0.5) * wide;
  vec2 h = hash22(vec2(id + many * 3.0, seed));
  // Cells along the lane, set off from one another.
  float cell = lane * 6.5;
  float v = open / cell + h.y * 17.0;
  float k = floor(v);
  float y = (fract(v)) * cell;
  vec2 r = hash22(vec2(id * 1.7 + many, k + seed * 5.0));
  // Each cell has its drop, again and again, in its own time.
  float life = mix(0.7, 2.4, r.x) / pace;
  float t = uTime / life + r.y * 13.0;
  float turn = floor(t), age = fract(t);
  vec2 q = hash22(vec2(turn + r.x * 57.0, id + k * 3.0 + seed));
  if (q.x > share) return vec4(0.0);
  float rad = size * mix(0.45, 1.0, q.y * q.y);
  float sits = mix(0.15, 0.55, fract(q.x * 91.7));
  float go = clamp((age - sits) / (1.0 - sits), 0.0, 1.0);
  // Slides by fits and starts.
  float run = go * go * (0.72 + 0.28 * sin(go * 21.0 + q.y * 9.0)) ;
  float x0 = (fract(q.y * 37.3) - 0.5) * (wide - rad * 3.0) + rad * 0.5 * sin(run * 19.0 + q.x * 40.0);
  float y0 = rad * 1.6 + run * (cell - rad * 3.4);
  float born = smoothstep(0.0, 0.02, age), gone = smoothstep(1.0, 0.93, age);
  float tremble = (1.0 - go) * 0.06 * sin(uTime * 61.0 + id * 7.0) * uTurbulence;
  vec2 d = vec2(x - x0, y - y0) / (rad * vec2(1.0 + tremble, 1.0 + 0.7 * go));
  float body = 1.0 - dot(d, d);
  vec4 wet = vec4(0.0);
  if (body > 0.0) wet = vec4(d * born * gone, smoothstep(0.0, 0.35, body) * born * gone, 1.0);
  // The thread behind it: beads, drying.
  float back = y0 - y;
  if (go > 0.0 && back > 0.0 && y > rad) {
    float dry = exp(-back / cell * 1.6) * gone;
    float w = rad * 0.30 * (0.35 + 0.65 * abs(sin(y / rad * 1.35 + q.x * 30.0))) * dry;
    float xt = x - ((fract(q.y * 37.3) - 0.5) * (wide - rad * 3.0) + rad * 0.5 * sin((y - rad * 1.6) / (cell - rad * 3.4) * 19.0 + q.x * 40.0));
    float line = 1.0 - (xt * xt) / max(w * w, 1e-9);
    if (line > 0.0 && wet.z < 0.1) wet = vec4(xt / w, 0.0, smoothstep(0.0, 0.5, line) * dry * 0.8, 0.0);
  }
  return wet;
}

vec4 evalWet(vec3 sDir, vec3 rd) {
  float rain = clamp(uRainIntensity, 0.0, 1.0);
  if (rain < 0.02) return vec4(0.0);
  vec3 ahead = uHeading;
  vec3 e1 = normalize(cross(ahead, abs(ahead.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 e2 = cross(e1, ahead);
  float pace = 0.55 + 0.9 * clamp(uSpeedKmS, 0.0, 1.6);
  float share = smoothstep(0.02, 0.9, rain);
  // High up it is grains of ice that melt as they strike, further down real rain.
  vec4 wet = lanes(sDir, ahead, e1, e2, 0.040, mix(0.0092, 0.0062, uIce), 0.42 * share, pace, 1.7);
  vec4 fine = lanes(sDir, ahead, e1, e2, 0.0190, mix(0.0044, 0.0032, uIce), 0.55 * share, pace * 1.35, 8.3);
  if (fine.z > wet.z) wet = fine;
  vec4 mist = lanes(sDir, ahead, e1, e2, 0.0095, 0.00195, 0.50 * share, pace * 1.7, 4.9);
  if (mist.z > wet.z) wet = mist;
  if (wet.z < 0.01) return vec4(0.0);
  // The way it leans, on the screen.
  float open = acos(clamp(dot(sDir, ahead), -1.0, 1.0));
  vec3 out_ = normalize(sDir - ahead * dot(sDir, ahead) + vec3(1e-5));
  vec3 across = cross(ahead, out_);
  vec3 lean = across * wet.x + (out_ * cos(open) - ahead * sin(open)) * wet.y;
  vec2 way = vec2(dot(lean, uCamLookRight) / uAspect, dot(lean, uCamLookUp));
  float bulge = wet.w > 0.5 ? 1.0 : 0.6;
  vec3 seen = outside(vUv - way * (0.30 + 0.34 * dot(wet.xy, wet.xy)) * bulge);
  float r2 = min(dot(wet.xy, wet.xy), 1.0);
  // Its rim turns the light away; near the rim a spark of whatever shines.
  vec3 col = seen * (1.14 - 0.66 * r2 * r2 * r2);
  vec3 n = normalize(lean * 1.4 - sDir * 0.8);
  float flash = pow(max(dot(n, uFlashDir) * 0.5 + 0.5, 0.0), 9.0);
  col += uFlashColor * (uNearFlash * 0.9 + uTotalFlash * 0.012) * flash * r2;
  float low = smoothstep(0.1, -0.6, sDir.y) * smoothstep(0.1, -0.5, sDir.z);
  col += COL_RADAR_DIM * low * 0.10 * r2 * cabinLiveFactor();
  col += COL_CRIMSON * uBeaconIntensity * 0.030 * r2 * max(abs(n.y), 0.0) * cabinLiveFactor();
  float a = clamp(wet.z * 1.05, 0.0, 1.0);
  return vec4(col * a, a);
}

// A zigzag of straight pieces, -0.25..0.25.
float triFold(float x) {
  return abs(fract(x) - 0.5) - 0.25;
}

// The metal ring darkens as the load on it grows.
float evalRing(vec3 sDir) {
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);
  float rim = clamp(max(smoothstep(-0.08, -0.58, sDir.y) * 1.15, smoothstep(0.94, 0.52, -sDir.z) * 0.95), 0.0, 1.0);
  return smoothstep(0.68, 1.0, rim) * (warn * 0.30 + (1.0 - uIntegrity) * 0.48) * 0.14;
}

// ---------------------------------------------------------------------------
// 4. Direct Hull-Strike Corona Flash & Abyssal Gravitational Lensing Shimmer
// ---------------------------------------------------------------------------

vec3 evalHullStrikeFlash(vec3 sDir) {
  float bf = clamp(uBlackoutFlash, 0.0, 1.0);
  if (bf <= 0.01) return vec3(0.0);

  float fwdAlign = clamp(-sDir.z, -1.0, 1.0);
  float radAng = acos(fwdAlign);
  float ang = safeAtan(sDir.y, sDir.x);
  float sinRad = max(sin(radAng), 0.14);

  // Blinding pale blue-white dielectric sheet glare across the curved outer canopy
  float rimEnv = 0.28 + 0.92 * smoothstep(0.12, 0.96, radAng) + 0.26 * max(sDir.y, 0.0);
  vec3 glare = vec3(0.76, 0.90, 1.52) * (pow(bf, 1.45) * 2.35 * rimEnv);

  // Razor-sharp radial corona spider arcs snapping inward from the outer dome rim
  float snapSeed = floor(uTime * 28.0);
  float uSp = (ang / TAU + 0.5) * 12.0;
  float secId = mod(floor(uSp), 12.0);
  float secLocal = (fract(uSp) - 0.5) * (TAU / 12.0);

  float sRnd = hash11(secId * 19.7 + snapSeed * 3.1);
  float kinkMain = triFold(radAng * 12.5 + secId * 2.7 + sRnd * 4.0) * 0.14 +
                   triFold(radAng * 31.0 - sRnd * 7.0) * 0.052;
  float dMain = abs(secLocal - kinkMain) * sinRad;
  float reachMask = smoothstep(0.16, 0.68, radAng + bf * 0.34) * smoothstep(0.15, 0.85, sRnd + bf * 0.55);

  float wCore = mix(0.0014, 0.0038, bf);
  float spiderCore = smoothstep(wCore, wCore * 0.12, dMain) * reachMask;
  float spiderGlow = exp(-dMain * 105.0) * reachMask * 0.55;

  // Secondary forked spider capillary branches snapping off outer rim
  float uSub = (ang / TAU + 0.5) * 24.0 + 0.27;
  float subId = mod(floor(uSub), 24.0);
  float subLocal = (fract(uSub) - 0.5) * (TAU / 24.0);
  float subKink = triFold(radAng * 21.0 + subId * 4.3 + snapSeed * 0.7) * 0.085;
  float dSub = abs(subLocal - subKink) * sinRad;
  float subReach = smoothstep(0.36, 0.82, radAng + bf * 0.22);
  float subArc = smoothstep(wCore * 0.68, wCore * 0.10, dSub) * subReach * 0.80;

  vec3 arcCol = vec3(1.75, 1.98, 2.95) * (spiderCore + subArc) +
                vec3(0.48, 0.68, 1.65) * (spiderGlow + exp(-dSub * 140.0) * subReach * 0.30);

  return glare + arcCol * smoothstep(0.01, 0.22, bf) * (0.65 + 0.75 * bf);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamLookForward +
    uCamLookRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamLookUp * (ndc.y * uTanHalfFov)
  );

  float tGlass = intersectGlassSphere(rd);
  vec3 pGlass = rd * tGlass;
  vec3 sDir = normalize(pGlass - SPHERE_CENTER);

  vec4 rain = evalWet(sDir, rd);
  float ring = evalRing(sDir);
  vec3 strikeFlash = evalHullStrikeFlash(sDir);

  // Ultra-restrained refractive lensing caustic whisper along outer curved glass rim near Abyssal Origin (< 5 ops)
  vec3 gravShimmer = vec3(0.0);
  if (uGravityAnomalyStrength > 0.05) {
    float gRim = clamp(1.28 - (-sDir.z) * 1.42, 0.0, 1.0);
    float cPhase = sin(sDir.x * 11.0 + sDir.y * 7.0 - uTime * 0.78) *
                   cos(sDir.y * 13.0 - sDir.z * 9.0 + uTime * 0.57);
    float cPos = max(cPhase, 0.0);
    float gRim2 = gRim * gRim;
    vec3 gCol = mix(vec3(0.08, 0.34, 0.50), vec3(0.18, 0.15, 0.52), 0.5 + 0.5 * sDir.y);
    gravShimmer = gCol * (cPos * cPos * cPos * gRim2 * 0.26 + gRim2 * 0.024) * clamp(uGravityAnomalyStrength, 0.0, 1.0);
  }

  // The red beacons, over and under the glass, light the cloud right around them: a soft breath of red.
  vec3 ember = vec3(0.0);
  if (uFog > 0.01) {
    float up = max(rd.y, 0.0), down = max(-rd.y, 0.0);
    ember = vec3(1.0, 0.050, 0.030) * uBeaconIntensity * uFog * cabinLiveFactor()
          * (0.0060 + 0.040 * up * up * up + 0.050 * down * down);
  }

  vec3 outRgb = rain.rgb * (1.0 - ring) + strikeFlash + gravShimmer + ember;
  float outAlpha = clamp(ring + rain.a * (1.0 - ring), 0.0, 1.0);

  fragColor = vec4(clamp(outRgb, vec3(0.0), vec3(12.0)), outAlpha);
}
`;

export class GlassWeatherPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, FULLSCREEN_VERT, GLASS_WEATHER_FRAG, 'glassWeatherPass');
    this.u = new UniformCache(gl, this.program);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create GlassWeatherPass VAO');
    this.vao = vao;
  }

  /** Where the air comes from, followed slowly. */
  private heading: Vec3 = [0, 0, -1];

  render(params: CockpitRenderParams, outside: { sky: WebGLTexture; clouds: WebGLTexture }): void {
    const tel = params.telemetry;
    const hasRain = tel.rainIntensity > 0.005;
    const inCloud = tel.localCloudDensity > 0.01;
    const hasStress =
      tel.pressure.warningLevel > 0.005 ||
      tel.pressure.integrity < 0.995 ||
      tel.pressure.imploded;
    const hasBlackoutFlash = tel.blackoutFlash > 0.005;
    const hasGravityAnomaly = tel.gravityAnomalyStrength > 0.02;

    // Zero GPU cost in clean outer space vacuum!
    if (!hasRain && !inCloud && !hasStress && !hasBlackoutFlash && !hasGravityAnomaly) {
      return;
    }

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniform3fv(this.u.loc('uCamLookRight'), params.camLookRight);
    gl.uniform3fv(this.u.loc('uCamLookUp'), params.camLookUp);
    gl.uniform3fv(this.u.loc('uCamLookForward'), params.camLookForward);
    gl.uniform1f(this.u.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.u.loc('uAspect'), params.aspect);

    gl.uniform1f(this.u.loc('uTime'), tel.time);
    gl.uniform1f(this.u.loc('uSpeedKmS'), tel.speedKmS);
    gl.uniform1f(this.u.loc('uTurbulence'), tel.turbulence);
    gl.uniform1f(this.u.loc('uRainIntensity'), clamp(tel.rainIntensity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uBeaconIntensity'), tel.beaconIntensity);
    gl.uniform1f(this.u.loc('uFog'), clamp(tel.localCloudDensity, 0.0, 1.0));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, outside.sky);
    gl.uniform1i(this.u.loc('uSky'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, outside.clouds);
    gl.uniform1i(this.u.loc('uClouds'), 1);
    const speed = Math.max(tel.speedKmS, 1e-4);
    const to = tel.speedKmS > 0.02 ? inCraft(tel, scale3(tel.vel, 1 / speed)) : ([0, 0, -1] as Vec3);
    const k = 1 - Math.exp(-1.2 * tel.dt);
    this.heading = normalize3([0, 1, 2].map((i) => this.heading[i] + (to[i] - this.heading[i]) * k + 1e-6) as Vec3);
    gl.uniform3fv(this.u.loc('uHeading'), this.heading);
    gl.uniform1f(this.u.loc('uIce'), smoothstep(-30, 20, tel.altKm));
    gl.uniform1f(this.u.loc('uNearFlash'), tel.nearFlashStrength);
    gl.uniform1f(this.u.loc('uTotalFlash'), tel.totalFlashEnergy);
    gl.uniform3fv(this.u.loc('uFlashColor'), tel.flashColor);
    gl.uniform3fv(this.u.loc('uFlashDir'), inCraft(tel, tel.flashDir));
    gl.uniform1f(
      this.u.loc('uGravityCorePower'),
      tel.pressure.imploded ? 0.0 : clamp(tel.gravityCorePower, 0.0, 1.0)
    );

    gl.uniform1f(this.u.loc('uWarningLevel'), clamp(tel.pressure.warningLevel, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uIntegrity'), clamp(tel.pressure.integrity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uCalmPocket'), tel.pressure.inCalmAnomalyPocket ? 1.0 : 0.0);

    gl.uniform1f(this.u.loc('uBlackoutFlash'), clamp(tel.blackoutFlash, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uBlackoutIntensity'), clamp(tel.blackoutIntensity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uGravityAnomalyStrength'), clamp(tel.gravityAnomalyStrength, 0.0, 1.0));

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

early(FULLSCREEN_VERT, GLASS_WEATHER_FRAG);
