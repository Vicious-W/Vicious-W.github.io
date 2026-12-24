// Everything beyond the clouds: stars, the rings, the outpost's planet, the giant seen from outside. (The
// fluid that fills it below its clouds is abyssPass.ts.)
//
// The giant is a sphere of 70,000 km painted with a flow (world/planetPaint.ts) at three scales at once,
// each folded into the one above it, so there is something new to see from 230,000 km down to a hundred.
// Distances to spheres come from constants worked out in double precision, so nothing trembles.

import { FULLSCREEN_VERT, UniformCache, createProgram, early } from '../core/gl';
import { Vec3 } from '../core/math';
import { PLANET_CLOUD_TOP_R, PLANET_RADIUS_KM, PLANET_RING_NORMAL } from '../world/atmosphereConfig';
import { bakePlanetPaint } from '../world/planetPaint';
import { HOME_WORLD } from '../world/chart';
import { RING_E1, RING_E2, ringDetail } from '../world/rings';
import { DROWNED_GLSL } from './atmospherePass';

const v3 = (v: readonly number[]) => `vec3(${v.map((x) => x.toFixed(5)).join(', ')})`;

const SKY_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPaint;
uniform sampler3D uShapeTex;
uniform int uNought;           // always 0, which the compiler cannot know: loops stay loops, and it is done sooner
uniform sampler2D uInner;      // the fluid below the clouds, when the craft is near or in it
uniform vec3 uCamRelCenter;   // camera from the planet's centre, exact
uniform float uCloudTop;      // (d - r)(d + r) for the painted sphere, exact
uniform float uAlt;           // km
uniform vec3 uCamRight, uCamUp, uCamForward;
uniform float uTanHalfFov, uAspect, uPixel;   // uPixel: the angle one pixel covers
uniform float uTime;
uniform float uFlash;         // lightning going on around the craft
uniform float uStars;         // their light (more, where they will be seen made small)
uniform vec4 uRingAt;         // the craft over the sheet of the rings (km), its distance from the axis, that modulo 512; how far off ice is drawn as such
uniform vec2 uRingRadial;     // outwards, in the sheet
uniform vec4 uWake;           // along the streaks and across them, in the sheet
uniform vec2 uWakeAt;         // where the craft is among them

const float R = ${PLANET_RADIUS_KM.toFixed(1)};
const float TOP_R = ${PLANET_CLOUD_TOP_R.toFixed(1)};
const vec3 AXIS = ${v3(PLANET_RING_NORMAL)};
const vec3 E1 = ${v3(RING_E1)}, E2 = ${v3(RING_E2)};    // in the sheet of the rings
// Behind and below the dive: the craft goes down on the night side, a crescent of day at its edge.
const vec3 SUN = normalize(vec3(-0.74, -0.34, -0.58));
const vec3 RING_LIGHT = vec3(-0.3511, 0.8716, -0.3423);
const float PI = 3.14159265;
const float TAU = 6.2831853;

vec3 hash33(vec3 p) {
  uvec3 v = uvec3(ivec3(p) + 8192);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777215.0;
}

vec2 sphere(vec3 oc, vec3 rd, float c) {
  float b = dot(oc, rd);
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// ---- far away -----------------------------------------------------------------------------------------

// One star at most to a cell of the sky; every star the size of the eye's own blur, whatever its light.
vec3 stars(vec3 d, float scale, float share, float gain) {
  vec3 id = floor(d * scale);
  vec3 h = hash33(id + scale);
  if (h.x > share) return vec3(0.0);
  vec3 k = hash33(id - scale);
  vec3 at = normalize((id + 0.22 + 0.56 * k) / scale);
  float blur = max(uPixel * 0.72, 0.00040);
  float off = dot(d - at, d - at) / (blur * blur);
  if (off > 9.0) return vec3(0.0);
  // Few are bright: ten times fainter, ten times as many.
  float mag = 0.045 * pow(max(1.0 - h.y, 0.004), -0.86);
  float t = fract(h.z * 7.13 + k.x);
  vec3 tint = t < 0.14 ? vec3(1.0, 0.72, 0.50) : t < 0.42 ? vec3(1.0, 0.93, 0.84) : t < 0.8 ? vec3(0.90, 0.94, 1.0) : vec3(0.68, 0.80, 1.0);
  return tint * (exp(-off) * min(mag, 2.6) * gain * (0.00055 * 0.00055) / (blur * blur));
}

float cloudy(vec3 p) { return textureLod(uShapeTex, p, 0.0).g; }

vec3 deepSky(vec3 rd) {
  vec3 col = vec3(0.0011, 0.0014, 0.0021);
  // The galaxy, seen from inside: a band of stars too many to tell apart, wider and warmer towards its middle, with
  // dark lanes of dust drawn out along it. It is made of grains, or it looks like a cloud.
  vec3 pole = normalize(vec3(0.46, 0.55, -0.70));
  float b = dot(rd, pole);
  if (abs(b) < 0.62) {
    vec3 middle = normalize(cross(pole, vec3(0.30, 1.0, 0.15)));
    float core = exp(-1.9 * dot(rd - middle, rd - middle));
    float band = exp(-b * b * mix(30.0, 15.0, core));
    vec3 u = rd + pole * (b * 2.2);                         // what there is in it lies along it
    float n1 = cloudy(u * 0.86 + 0.71), n2 = cloudy(u * 2.3 + 0.13), n3 = cloudy(u * 6.1 + 0.4);
    float lanes = smoothstep(0.075, 0.0, abs(n1 * 0.60 + n2 * 0.28 + n3 * 0.12 - 0.50 + 0.55 * b));
    float dust = clamp(0.85 * lanes + 0.9 * smoothstep(0.51, 0.60, n1 * 0.5 + n2 * 0.35 + n3 * 0.15), 0.0, 1.0) * exp(-b * b * 80.0);
    float light = band * (0.40 + 0.60 * core) * (0.72 + 0.56 * (cloudy(u * 1.6 + 0.33) - 0.5) + 0.5 * (n3 - 0.5)) * (1.0 - 0.90 * dust);
    float shown = min(uStars, 1.0);
    col += mix(vec3(0.0195, 0.0215, 0.0270), vec3(0.0340, 0.0290, 0.0235), core) * max(light, 0.0) * shown;
    float grains = band * (0.35 + 0.65 * core) * (1.0 - 0.94 * dust);
    col += stars(rd, 263.0, 0.62 * grains, 0.40 * shown) + stars(rd, 397.0, 0.75 * grains, 0.24 * shown);
  }
  float many = 0.35 + 0.65 * exp(-b * b * 14.0);
  col += stars(rd, 46.0, 0.10, 1.25 * uStars);
  col += stars(rd, 91.0, 0.15 * many, 0.70 * uStars);
  col += stars(rd, 167.0, 0.20 * many, 0.42 * uStars);

  // The world the team has settled on, a small disc far behind.
  vec3 home = ${v3(HOME_WORLD)};
  float c = dot(rd, home);
  if (c > 0.996) {
    vec3 e = normalize(cross(home, vec3(0.0, 1.0, 0.0)));
    vec3 n = cross(e, home);
    vec2 l = vec2(dot(rd, e), dot(rd, n)) / 0.0125;
    float r2 = dot(l, l);
    float disc = smoothstep(1.0, 1.0 - 2.0 * uPixel / 0.0125, sqrt(r2));
    vec3 s = normalize(e * l.x + n * l.y - home * sqrt(max(0.0, 1.0 - r2)));
    float lit = smoothstep(-0.05, 0.6, dot(s, SUN));
    // Seas, land and weather no finer than a few dozen pixels can show: finer, they broke up into crumbs.
    float land = cloudy(s * 0.17 + 0.3) * 0.72 + cloudy(s * 0.40) * 0.28;
    vec3 ground = mix(vec3(0.05, 0.10, 0.17), vec3(0.30, 0.27, 0.22), smoothstep(0.46, 0.60, land));
    ground = mix(ground, vec3(0.62), 0.9 * smoothstep(0.48, 0.72, cloudy(s * vec3(0.20, 0.44, 0.20) + 0.6)));
    col = mix(col, ground * lit * 0.85, disc);
    col += vec3(0.16, 0.26, 0.42) * exp(-abs(sqrt(r2) - 1.0) * 7.0) * smoothstep(-0.3, 0.5, dot(s, SUN)) * 0.35 * step(r2, 6.0);
  }
  return col;
}

// The star of this system: small out here, and brighter than anything can be shown. Never less than a pixel or
// so across, and then the paler for it, so that what it gives is always the same. What dazzles about it is
// added at the very end (compositePass.ts).
vec3 star(vec3 rd) {
  float r = max(0.00115, 1.15 * uPixel);
  float d2 = 2.0 * (1.0 - min(dot(rd, SUN), 1.0)) / (r * r);
  if (d2 > 9.0) return vec3(0.0);
  return vec3(1.0, 0.955, 0.89) * 420.0 * (0.00115 * 0.00115) / (r * r) * smoothstep(1.9, 0.25, d2);
}

// Dust and ice in a plane, in a thousand ringlets. rgb is light, a what it hides.
// Blocks of ice strewn over a sheet: in cells of "size" km, anywhere in them, a few large and many small. "foot"
// is what a pixel covers. On the whole neither brighter nor darker than an even sheet. They are as high as they are
// wide: looked at aslant ("flatly", along "ahead" in the sheet) they do not lie there like scraps of paper.
float gravel(vec2 g, float size, float foot, vec2 ahead, float flatly) {
  g /= size;
  vec2 id = floor(g - 0.5);
  float soft = max(foot / size, 0.02), there = 0.0, lit = 1.0;
  for (int i = uNought; i < 4; i++) {
    vec2 c = id + vec2(i & 1, i >> 1);
    vec3 h = hash33(vec3(c, size * 1000.0));
    if (h.z < 0.30) continue;
    vec2 off = g - c - h.xy;
    off -= ahead * dot(off, ahead) * (1.0 - flatly);
    float d = length(off), r = 0.05 + 0.33 * pow((h.z - 0.30) / 0.70, 3.2);
    if (d > r * 1.35 + soft) continue;
    // A lump, knocked about: longer one way, dented, its face broken into slopes that the sun strikes or misses.
    vec2 l = off / r, axis = vec2(cos(h.x * 40.0), sin(h.x * 40.0));
    l += axis * dot(l, axis) * 0.55 * h.y;
    vec3 rough = textureLod(uShapeTex, vec3(l * 0.085 + h.xy * 7.0, h.z * 5.0), 1.0).rgb - 0.5;
    float rim = 0.92 + 1.5 * rough.r;
    float q = length(l) / max(rim, 0.3), k = smoothstep(soft, -soft, (q - 1.0) * r * rim);
    vec3 n = normalize(vec3(l / rim + 2.6 * rough.gb, sqrt(max(1.0 - q * q, 0.0)) + 0.15));
    if (k > there) { there = k; lit = (0.72 + 0.50 * h.x) * (0.30 + 1.25 * max(dot(n, vec3(0.62, 0.46, 0.635)), 0.0)); }
  }
  return mix(0.66, 2.2 * lit, there);
}

// Ringlets: bands of every width with an edge to each, no two of the same density. "id": which band this is, whole and
// fraction, for a middle width of one; "foot": how much of that a pixel covers. -0.5..0.5.
float ringlets(float whole, float f, float foot, float seed) {
  float shown = smoothstep(0.55, 0.12, foot);
  if (shown <= 0.0) return 0.0;
  whole += floor(f); f = fract(f);
  // The edge that lies within this stretch; some have none, so some bands are far wider than others.
  vec3 own = hash33(vec3(whole, seed, 5.0)), last = hash33(vec3(whole - 1.0, seed, 5.0));
  if (last.z < 0.38) last.y = hash33(vec3(whole - 2.0, seed, 5.0)).y;
  float level = own.z < 0.38 ? last.y : own.y;
  float edge = 0.08 + 0.84 * own.x, soft = max(foot * 0.8, 0.015 + 0.16 * own.z * own.z);
  return (mix(last.y, level, smoothstep(edge - soft, edge + soft, f)) - 0.5) * shown;
}

vec4 rings(vec3 oc, vec3 rd, out float t) {
  t = -1.0;
  float d = dot(rd, AXIS), h = abs(uRingAt.x);
  float down = uRingAt.x > 0.0 ? -d : d;         // towards the sheet, or away from it
  float cover = step(1e-5, down);
  if (uRingAt.y < 2.26 * R) {
    // From over it, its far edge is a horizon, and the last pixel before it holds thousands of kilometres.
    vec2 e = normalize(vec2(dot(rd, E1), dot(rd, E2)) + 1e-9);
    float b = uRingAt.y * dot(e, uRingRadial);
    float out_ = sqrt(max(b * b + (2.26 * R - uRingAt.y) * (2.26 * R + uRingAt.y), 0.0)) - b + 1.0;
    float edge = h / length(vec2(h, out_));      // as a sine, like "down": from high over the sheet it is steep
    cover = clamp((down - edge) / uPixel + 0.5, 0.0, 1.0);
    down = max(down, max(edge * 1.004, 0.6 * uPixel));
  }
  float at = cover > 0.0 ? h / down : -1.0;
  // Among the ice itself, or just over it, the sheet is seen edge on, a band around the horizon.
  float band = uRingAt.w > 0.0 ? exp(-pow((uRingAt.x + d * uRingAt.w * 1.6) / 0.026, 2.0)) * smoothstep(0.075, 0.030, abs(uRingAt.x)) : 0.0;
  bool beside = at <= 0.0;
  if (beside && band < 0.004) return vec4(0.0);
  if (beside || at > 60.0 && band > 0.0) at = mix(60.0, uRingAt.w * 1.6, band);
  vec3 p = oc + rd * at;
  float r = length(p) / R;
  if (r < 1.28 || r > 2.26) return vec4(0.0);
  t = at;
  float u = (r - 1.28) / 0.98;
  // Ringlets, blurred where a pixel covers several.
  float wide = uPixel * at / (R * 0.98) / max(abs(d), 0.05);
  float n0 = textureLod(uShapeTex, vec3(u * 1.7, 0.13, 0.31), 0.0).g;
  float n1 = textureLod(uShapeTex, vec3(u * 9.0, 0.43, 0.61), 0.0).g;
  n1 = mix(n1, 0.5, smoothstep(0.004, 0.02, wide));
  // Here they crowd, there the sheet is smooth for a thousand kilometres.
  float km = r * R, blur = wide * R * 0.98;
  float busy = smoothstep(0.34, 0.66, textureLod(uShapeTex, vec3(u * 5.3, 0.27, 0.77), 1.0).g);
  float n2 = 0.5 + 0.62 * ringlets(0.0, km / 730.0, blur / 730.0, 1.0) + (0.25 + 0.75 * busy) * (0.72 * ringlets(0.0, km / 230.0, blur / 230.0, 2.0) + 0.60 * ringlets(0.0, km / 74.0, blur / 74.0, 3.0));
  float c = smoothstep(0.0, 0.17, u) * smoothstep(0.32, 0.17, u) * 0.24;
  float b = smoothstep(0.15, 0.28, u) * smoothstep(0.61, 0.53, u) * (0.45 + 0.72 * n0);
  float a = smoothstep(0.60, 0.66, u) * smoothstep(1.0, 0.84, u) * (0.34 + 0.52 * n0);
  float gaps = (1.0 - 0.95 * exp(-pow((u - 0.585) / 0.025, 2.0))) * (1.0 - 0.8 * exp(-pow((u - 0.86) / 0.008, 2.0)));
  float dense = (c + b + a) * gaps * (0.40 + 0.74 * n1 + 0.46 * (n2 - 0.5));
  // Nearer: ringlets within the ringlets, and the ice drawn together by its own weight into slanting streaks.
  float foot = uPixel * at / max(abs(d), 0.02), uneven = 1.0;
  vec2 to = vec2(dot(rd, E1), dot(rd, E2)) * at;
  if (foot < 90.0) {
    float out_ = dot(to, uRingRadial), side = dot(to, to) - out_ * out_;
    float w = uRingAt.z + out_ + side / (2.0 * uRingAt.y);
    float k2 = smoothstep(80.0, 14.0, foot), k3 = smoothstep(9.0, 1.5, foot), k4 = smoothstep(1.2, 0.2, foot);
    float n3 = textureLod(uShapeTex, vec3(w / 128.0, 0.37, 0.11), 1.0).g, n4 = textureLod(uShapeTex, vec3(w / 16.0, 0.71, 0.53), 1.0).g;
    float n2b = textureLod(uShapeTex, vec3(w / 512.0, 0.19, 0.83), 1.0).g;
    // Bands counted from the planet: the whole part of it exactly, however near the craft is.
    float whole = floor((uRingAt.y - uRingAt.z) / 512.0 + 0.5);
    float some = 0.30 + 0.70 * smoothstep(0.38, 0.62, n2b);
    float fine = 1.0 + k2 * 1.1 * (n2b - 0.5) + k3 * 0.9 * (n3 - 0.5) + k4 * 0.8 * (n4 - 0.5)
               + some * (0.85 * ringlets(whole * 20.0, w / 25.6, foot / 25.6, 4.0) + 0.80 * ringlets(whole * 64.0, w / 8.0, foot / 8.0, 5.0))
               + (0.30 + 0.55 * some) * ringlets(whole * 200.0, w / 2.56, foot / 2.56, 6.0)
               + 0.42 * some * ringlets(whole * 640.0, w / 0.8, foot / 0.8, 7.0) + 0.34 * ringlets(whole * 2048.0, w / 0.25, foot / 0.25, 8.0);
    if (foot < 2.6) {
      // Each size of them as far off as it can be told, so they fade into one another.
      vec2 s = uWakeAt + vec2(dot(to, uWake.xy), dot(to, uWake.zw));
      float j6 = smoothstep(2.6, 0.45, foot), j5 = smoothstep(0.50, 0.09, foot), j4 = smoothstep(0.14, 0.03, foot);
      // (Outwards another slice of the noise comes up, or one would see it repeat.)
      // Clouds of ice a few kilometres long, faint; and in them what its own weight makes of it: short ridges a
      // hundred metres apart, aslant, that part and join again. From farther off one sees nothing of those.
      float j3 = smoothstep(0.050, 0.012, foot);
      vec4 slow = textureLod(uShapeTex, vec3(s.x / 30.0, s.y / 19.0, w / 32.0), 1.5);
      vec4 g5 = textureLod(uShapeTex, vec3(s.x / 7.0, s.y / 3.4 + 0.3 * slow.g, w / 8.0 + 0.27), 1.0);
      vec4 g4 = textureLod(uShapeTex, vec3(s.x / 2.0 + 0.3 * g5.r, s.y / 0.80 + 0.12 * g5.g, w / 2.0 + 0.61), 0.7);
      vec4 g3 = textureLod(uShapeTex, vec3(s.x / 0.70 + 0.3 * g4.r, s.y / 0.27, w / 0.5 + 0.13), 0.7);
      float torn = 0.45 + 0.80 * smoothstep(0.36, 0.64, slow.b);
      float v = 0.50 * j6 * (slow.r - 0.5) + 0.75 * j5 * torn * (g5.r - 0.5)
              + 1.30 * j4 * torn * (0.6 * g4.r + 0.4 * g4.g - 0.5) + 1.10 * j3 * (0.6 * g3.r + 0.4 * g3.g - 0.5);
      fine *= clamp(1.0 + v, 0.10, 2.2);
    }
    uneven = clamp(fine, 0.08, 2.4);
    dense *= uneven;
  }
  // The planet's shadow lies across them.
  float along = dot(p, SUN);
  float off = length(p - SUN * along);
  float sun = along < 0.0 ? smoothstep(TOP_R * 0.985, TOP_R * 1.03, off) : 1.0;
  vec3 ice = mix(vec3(0.30, 0.285, 0.29), vec3(0.58, 0.52, 0.47), clamp(n1 * 0.6 + n0 * 0.5, 0.0, 1.0));
  // Close by one looks through more and more of it the flatter one looks; and where the ice is drawn block by
  // block the sheet is left out.
  float flat_ = smoothstep(3000.0, 60.0, abs(uRingAt.x));
  float through = exp(-dense * 1.7 * mix(1.0, clamp(0.42 / max(abs(d), 0.02), 0.7, 14.0), flat_));
  // Lit through or lit from the front, by which side the sun is on.
  float back = pow(max(0.0, dot(rd, SUN)), 6.0);
  vec3 col = ice * dense * mix(0.010, 0.40 + 0.7 * back, sun);
  // Flat along it, no brighter than its own ice.
  float lit = uRingAt.x * dot(SUN, AXIS) > 0.0 ? 0.52 : 0.27;       // the side the sun is on
  float close = smoothstep(14.0, 2.0, at) * step(0.001, uRingAt.w);
  // From some kilometres off the largest blocks begin to tell, then smaller ones between them.
  float grit = 1.0;
  if (foot < 0.011) {
    vec2 g = uWakeAt + vec2(dot(to, uWake.xy), dot(to, uWake.zw));
    vec2 g2 = vec2(0.6 * g.x + 0.8 * g.y, 0.6 * g.y - 0.8 * g.x);
    vec2 a1 = normalize(vec2(dot(to, uWake.xy), dot(to, uWake.zw)) + 1e-6), a2 = vec2(0.6 * a1.x + 0.8 * a1.y, 0.6 * a1.y - 0.8 * a1.x);
    float flatly = clamp(abs(d), 0.45, 1.0);
    grit = mix(1.0, gravel(g2, 0.034, foot, a2, flatly), smoothstep(0.011, 0.0035, foot));
    if (foot < 0.0045) grit *= mix(1.0, gravel(g, 0.013, foot, a1, flatly), smoothstep(0.0045, 0.0014, foot));
    if (foot < 0.0018) grit *= mix(1.0, gravel(g2.yx, 0.0057, foot, a2.yx, flatly), smoothstep(0.0018, 0.0006, foot));
    float edge_ = textureLod(uShapeTex, rd * 37.0, 0.0).b;
    grit = mix(grit, 0.45 + 1.1 * edge_, band * close);
  }
  col = mix(col, ice * (1.0 - through) * mix(0.008, mix(0.27, lit, close) + 0.5 * back, sun) * mix(1.0, uneven, 0.55) * grit, flat_);
  float ends = uRingAt.w > 0.0 ? smoothstep(uRingAt.w * 0.55, uRingAt.w * 0.98, at) : 1.0;
  return vec4(col, 1.0 - through) * (beside ? band : max(ends * cover, band));
}

// ---- the giant's face ---------------------------------------------------------------------------------

// Around a storm, what is there is wound into a spiral. Gives how much this place belongs to it.
float storm(inout vec3 n, vec3 c, vec2 size, float wind) {
  float k = dot(n, c);
  if (k < 0.93) return 0.0;
  vec3 e = normalize(cross(AXIS, c));
  vec3 m = cross(c, e);
  vec2 l = vec2(dot(n, e), dot(n, m)) / size;
  float r2 = dot(l, l);
  if (r2 > 6.0) return 0.0;
  float turn = wind * exp(-r2 * 1.1);
  float s = sin(turn), q = cos(turn);
  l = vec2(q * l.x - s * l.y, s * l.x + q * l.y) * size;
  n = normalize(c * sqrt(max(0.0, 1.0 - dot(l, l))) + e * l.x + m * l.y);
  return exp(-r2 * r2 * 0.42);
}

vec4 paint(vec2 uv, vec2 dx, vec2 dy) { return textureGrad(uPaint, uv, dx, dy); }
// The card's own filter goes in straight lines from one of the paint's pixels to the next, and where they are
// large one sees it: folds and panes with straight edges. This lays a smooth curve through them.
vec4 smoothly(vec2 uv, float level) {
  float side = exp2(11.0 - level);
  vec2 x = uv * side - 0.5, f = fract(x);
  x -= f;
  vec2 k = 1.0 - f;
  vec2 w0 = k * k * k / 6.0, w3 = f * f * f / 6.0, w1 = 0.6666667 - f * f * (1.0 - 0.5 * f);
  vec2 g0 = w0 + w1, g1 = 1.0 - g0;
  vec2 a = (x - 0.5 + w1 / g0) / side, b = (x + 1.5 + w3 / g1) / side;
  return mix(mix(textureLod(uPaint, b, level), textureLod(uPaint, vec2(a.x, b.y), level), g0.x),
             mix(textureLod(uPaint, vec2(b.x, a.y), level), textureLod(uPaint, a, level), g0.x), g0.y);
}
vec4 paintNear(vec2 uv, vec2 dx, vec2 dy) {
  float size = max(length(dx), length(dy)) * 2048.0;       // of a pixel, in those of the paint
  if (size > 1.3) return paint(uv, dx, dy);
  vec4 soft = smoothly(uv, 0.0);
  return size < 0.7 ? soft : mix(soft, paint(uv, dx, dy), smoothstep(0.7, 1.3, size));
}
// The paint with its thinnest threads left out, down to pieces of 2^level of its pixels.
vec4 paintSoft(vec2 uv, vec2 dx, vec2 dy, float level) {
  float size = max(length(dx), length(dy)) * 2048.0 / exp2(level);
  if (size > 1.3) return paint(uv, dx, dy);
  vec4 soft = smoothly(uv, level);
  return size < 0.7 ? soft : mix(soft, paint(uv, dx, dy), smoothstep(0.7, 1.3, size));
}
// How a finer scale is folded by the one above it, going by a blurred look at that. It has to be smooth and
// gentle: where it ran back as fast as the paint runs on, the paint would be drawn out into panes.
vec2 folded(vec2 uv) { return (smoothly(uv, 6.0).bg - 0.5) * 0.45; }

// The storms anyone would name from afar: red, dark, pearls, barge, polar pair.
struct Storms { float red, dark, pearl, barge, polar; };

vec3 winding(vec3 n, out Storms s) {
  s.red = storm(n, normalize(vec3(-0.34, 0.80, 0.49)), vec2(0.150, 0.092), 5.2);
  s.dark = storm(n, normalize(vec3(0.02, 0.985, 0.14)), vec2(0.115, 0.100), -4.6);
  float a = storm(n, normalize(vec3(0.24, 0.86, 0.45)), vec2(0.052, 0.040), 4.2);
  float b = storm(n, normalize(vec3(0.45, 0.77, 0.44)), vec2(0.046, 0.036), 4.4);
  float c = storm(n, normalize(vec3(-0.06, 0.86, 0.50)), vec2(0.043, 0.034), 4.0);
  s.barge = storm(n, normalize(vec3(-0.46, 0.68, 0.56)), vec2(0.120, 0.044), -4.8);
  float d = storm(n, normalize(vec3(0.38, 0.84, -0.38)), vec2(0.082, 0.070), 4.9);
  float e = storm(n, normalize(vec3(0.16, 0.90, -0.40)), vec2(0.060, 0.054), -4.4);
  s.pearl = max(a, max(b, c));
  s.polar = max(d, e);
  // At either pole one storm sits in the middle and others stand around it, eight here and five there.
  float up = dot(n, AXIS);
  if (abs(up) > 0.955) {
    vec3 e1 = normalize(cross(vec3(0.0, 1.0, 0.0), AXIS)), e2 = cross(e1, AXIS);
    float side = sign(up), many = side > 0.0 ? 8.0 : 5.0;
    float ring = side > 0.0 ? 0.150 : 0.128;
    vec2 at = vec2(dot(n, e1), dot(n, e2));
    float size = side > 0.0 ? 0.044 : 0.058;
    // The two nearest of the ring and the one in the middle, each as if it were alone, and what they do added
    // up: so there is no line where the reach of one ends.
    float where_ = (atan(at.y, at.x) / 6.2831853 + 0.5) * many, k = floor(where_) + 0.5;
    vec3 moved = vec3(0.0);
    for (int i = 0; i < 3; i++) {
      float j = i == 0 ? k : k + (where_ > k ? 1.0 : -1.0);
      j -= many * floor(j / many);
      float angle = (j / many - 0.5) * 6.2831853 + 0.10 * sin(j * 5.0);
      vec3 c = i == 2 ? e1 * 0.012 : (e1 * cos(angle) + e2 * sin(angle)) * ring * (1.0 + 0.07 * sin(j * 3.7));
      vec3 own = n;
      s.polar = max(s.polar, storm(own, normalize(AXIS * side + c), vec2(size), 4.7 * side));
      moved += own - n;
    }
    n = normalize(n + moved);
  }
  return n;
}

const float TILES = 12.0;                    // of paint around the equator
const float GROUND = TILES / TAU;            // tiles per radian on the ground

// Where a place lies on the paint: across and along the bands, and seen from above the pole.
vec4 onPaint(vec3 n, mat3 globe) {
  vec3 q = n * globe;
  return vec4(atan(q.z, q.x) * GROUND, asin(clamp(q.y, -1.0, 1.0)) * GROUND, q.xz * GROUND * 1.4 + 0.3);
}
// Three patches of the paint that meet at a place, each turned and moved its own way: how it is in the
// regions about the poles, where nothing runs straight. xy: which patch, z: how much of it is there.
void patches(vec2 p, out vec3 one, out vec3 two, out vec3 three) {
  vec2 g = vec2(p.x + 0.57735 * p.y, 1.1547 * p.y);
  vec2 id = floor(g), f = fract(g);
  float t = 1.0 - f.x - f.y, s = step(0.0, -t), s2 = 2.0 * s - 1.0;
  one = vec3(id + s, -t * s2);
  two = vec3(id + vec2(s, 1.0 - s), s - f.y * s2);
  three = vec3(id + vec2(1.0 - s, s), s - f.x * s2);
}
vec4 step4(vec4 d) { d.x -= TILES * floor(d.x / TILES + 0.5); return d; }

vec3 face(vec3 n0, vec3 rd, float dist, vec3 dX, vec3 dY) {
  vec3 ax = normalize(cross(vec3(0.0, 1.0, 0.0), AXIS));
  mat3 globe = mat3(ax, AXIS, cross(ax, AXIS));
  Storms s, storms;
  // The paint is wound up near the storms; what that does to its size under a pixel has to be known,
  // or it would swarm with grain.
  vec4 spot[3];
  for (int i = uNought; i < 3; i++) {
    spot[i] = onPaint(winding(i == 0 ? n0 : normalize(n0 + (i == 1 ? dX : dY)), storms), globe);
    if (i == 0) s = storms;
  }
  vec4 at = spot[0], px = step4(spot[1] - at), py = step4(spot[2] - at);
  // The second scale is drawn out by them only a third as far, for its eddies live less long: wound up as far as
  // the first, all of it ran in fine even grooves round every storm, like a record's.
  vec4 at2 = onPaint(n0, globe);
  vec4 px2 = mix(step4(onPaint(normalize(n0 + dX), globe) - at2), px, 0.34), py2 = mix(step4(onPaint(normalize(n0 + dY), globe) - at2), py, 0.34);
  at2 += 0.34 * step4(at - at2);

  float lat = at.y / GROUND;
  float sinLat = sin(lat);
  float jet = 0.21 * sin(lat * 9.0 + 0.6) + 0.09 * sin(lat * 23.0)
            + uTime * 0.00035 * (sin(lat * 15.0 + 0.4) + 0.5 * sin(lat * 29.0));

  float ndl = dot(n0, SUN);
  vec3 from = normalize(mix(RING_LIGHT, SUN, smoothstep(-0.10, 0.10, ndl)));
  vec3 q = n0 * globe, qx = dX * globe, qy = dY * globe, lq = from * globe;
  vec3 east = normalize(vec3(-q.z, 0.0, q.x) + 1e-5);
  const float BLUR = 6.0;                         // broad relief only: heights are looked up blurred
  float bump = 0.0;

  // A scale comes in as its tiles grow large on the screen, so what is seen is always soft and broad,
  // never a crowd of hairlines.
  float pixel = max(length(dX), length(dY)) * GROUND + 1e-9;     // in tiles of the first scale
  float wb = smoothstep(0.0, 1.0, log2(1.0 / (pixel * 8.0) / 70.0) / 2.6);
  float mid = smoothstep(0.0, 1.0, log2(1.0 / (pixel * 27.0) / 150.0) / 2.6);
  float near = smoothstep(0.0, 1.0, log2(1.0 / (pixel * 131.0) / 42.0) / 2.6);

  // The two broad scales run around the planet in lanes; about the poles they are seen from above. Where the
  // two meet is a front like any other between two masses of air.
  float front = abs(sinLat) + 0.13 * (cloudy(n0 * 2.3 + 0.4) - 0.5) + 0.07 * (cloudy(n0 * 7.9) - 0.5) + 0.03 * (cloudy(n0 * 27.0) - 0.5);
  float polar = smoothstep(0.815, 0.835, front);
  vec4 a = vec4(0.0), b = vec4(0.0);
  vec3 patch_[3];
  patches(at.zw * 1.9, patch_[0], patch_[1], patch_[2]);
  for (int k = uNought; k < 4; k++) {
    float w = k == 0 ? 1.0 - polar : polar * pow(patch_[k - 1].z, 5.0);
    if (k > 0) w /= pow(patch_[0].z, 5.0) + pow(patch_[1].z, 5.0) + pow(patch_[2].z, 5.0);
    if (w <= 0.002) continue;
    vec2 uv = at.xy + vec2(jet, 0.0), dx = px.xy, dy = py.xy, slope = vec2(dot(lq, east), dot(lq, cross(q, east)));
    vec2 uv2 = at2.xy + vec2(jet, 0.0), dx2 = px2.xy, dy2 = py2.xy;
    if (k > 0) {
      vec3 h = hash33(vec3(patch_[k - 1].xy, 7.0));
      float si = sin(h.x * TAU), co = cos(h.x * TAU);
      mat2 turn = mat2(co, si, -si, co);
      uv = turn * at.zw + h.yz * 7.0;
      dx = turn * px.zw; dy = turn * py.zw; slope = turn * lq.xz;
      uv2 = turn * at2.zw + h.yz * 7.0; dx2 = turn * px2.zw; dy2 = turn * py2.zw;
    }
    // Each finer scale is folded by the one above it, so no tile of it looks like its neighbour.
    vec2 fold = folded(uv);
    a += w * paintNear(uv, dx, dy);
    // Threads thinner than a few leagues wind up into knots, like those in wood: they are left to the clouds.
    b += w * mix(vec4(0.5), paintSoft(uv2 * 8.0 + fold, dx2 * 8.0, dy2 * 8.0, 3.0), wb);
    if (wb > 0.0) {
      slope *= 0.008 / max(length(slope), 0.25);
      vec2 bx = dx2 * 8.0 * BLUR, by = dy2 * 8.0 * BLUR;
      bump += w * wb * (1.0 - 0.6 * mid) * 2.6 * (paint(uv2 * 8.0 + fold - slope, bx, by).b - paint(uv2 * 8.0 + fold + slope, bx, by).b);
    }
  }

  // The finer clouds are not drawn out by the great storms: their own turmoil is quicker than that. They are
  // heaped up, as clouds are that rise; only between them something of the streaks remains. (All of it was
  // paint once, drawn out finer and finer: from half way down it looked like agate, or the grain of wood.)
  vec4 m = vec4(0.5), c = vec4(0.5);
  if (mid > 0.0) {
    vec3 at_ = q * (GROUND * TAU / 6.2831853) * vec3(1.0, 1.35, 1.0);
    vec3 fold3 = vec3(b.b, b.g, a.b) - 0.5;
    vec3 way = lq - q * dot(lq, q);
    way /= max(length(way), 0.25);
    float lod = log2(pixel * 27.0 * 128.0) + 0.35;
    vec3 pm = at_ * 27.0 + fold3 * 0.30;
    vec4 h = textureLod(uShapeTex, pm, lod);
    m = mix(vec4(0.5), vec4(mix(h.r, h.a, 0.30), h.g, h.r, h.b), mid);
    bump += mid * (1.0 - 0.5 * near) * 1.5 * (textureLod(uShapeTex, pm - way * 0.030, lod + 0.5).r - textureLod(uShapeTex, pm + way * 0.030, lod + 0.5).r);
    if (near > 0.0) {
      lod += log2(131.0 / 27.0);
      vec3 pc = at_ * 131.0 + (h.rgb - 0.5) * 0.45;
      h = textureLod(uShapeTex, pc, lod);
      c = mix(vec4(0.5), vec4(mix(h.r, h.b, 0.35), h.g, h.r, h.b), near);
      bump += near * 1.7 * (textureLod(uShapeTex, pc - way * 0.030, lod + 0.5).r - textureLod(uShapeTex, pc + way * 0.030, lod + 0.5).r);
    }
  }

  float pale = a.r * 0.60 + 0.20 + (b.r - 0.5) * mix(0.40, 0.15, mid) + (m.r - 0.5) * mix(0.46, 0.32, near) + (c.r - 0.5) * 0.42;
  float hue = a.g * 0.7 + b.g * 0.3;

  // The planet's own order of colours: rust and cream about the middle, slate towards the poles.
  float wavy = lat + (a.b - 0.5) * 0.085 + (b.b - 0.5) * 0.012;
  float belt = sin(wavy * 16.0 + 1.0) * 0.5 + 0.5;
  float line = sin(wavy * 41.0 + 0.9) * 0.5 + 0.5;
  vec3 low = mix(vec3(0.072, 0.052, 0.050), vec3(0.250, 0.118, 0.078), smoothstep(0.25, 0.75, belt * 0.65 + hue * 0.45));
  vec3 high = mix(vec3(0.340, 0.262, 0.200), vec3(0.560, 0.500, 0.430), smoothstep(0.3, 0.8, pale));
  vec3 col = mix(low, high, smoothstep(0.32, 0.74, pale * 0.74 + belt * 0.22 + line * 0.10));
  float cold = smoothstep(0.50, 0.92, abs(sinLat) + (a.r - 0.5) * 0.25);
  vec3 slate = mix(vec3(0.038, 0.066, 0.110), vec3(0.250, 0.330, 0.420), smoothstep(0.30, 0.80, pale));
  col = mix(col, slate, cold * 0.86);

  col = mix(col, mix(vec3(0.20, 0.050, 0.030), vec3(0.52, 0.185, 0.100), pale), s.red * 0.88);
  col = mix(col, mix(vec3(0.022, 0.032, 0.056), vec3(0.150, 0.200, 0.290), pale), s.dark * 0.80);
  col = mix(col, mix(vec3(0.26, 0.24, 0.22), vec3(0.66, 0.62, 0.57), pale), s.pearl * 0.85);
  col = mix(col, mix(vec3(0.13, 0.075, 0.036), vec3(0.42, 0.270, 0.130), pale), s.barge * 0.78);
  col = mix(col, mix(vec3(0.030, 0.070, 0.120), vec3(0.190, 0.310, 0.400), pale), s.polar * 0.78);
  // From close by, single clouds: white ammonia over the stained depths.
  float cloud = smoothstep(0.24, 0.80, pale + (c.b - 0.5) * 0.2);
  // They keep something of the colour the place has from afar.
  vec3 own = clamp(col / max(dot(col, vec3(0.32, 0.58, 0.10)), 1e-3), 0.3, 2.4) / vec3(1.09, 0.97, 0.97);
  // By the sun the depths are brown and the white is cream; by the light of the rings one sees next to no colour.
  float sunny = smoothstep(-0.05, 0.25, ndl);
  vec3 depths = mix(vec3(0.120, 0.116, 0.126), vec3(0.205, 0.150, 0.108), sunny), white = mix(vec3(0.50, 0.52, 0.56), vec3(0.560, 0.530, 0.470), sunny);
  col = mix(col, mix(depths, white, cloud) * mix(vec3(1.0), own, 0.8), 0.80 * smoothstep(3200.0, 500.0, dist));

  // Relief of the cloud tops: they catch the light on the side it comes from.
  float height = a.b * 0.45 + b.b * 0.25 + m.b * 0.17 + c.b * 0.13;
  // The rings are a wide lamp: by their light the cloud tops show next to no relief.
  float relief = clamp(1.0 + bump * mix(0.30, 1.1, smoothstep(-0.12, 0.10, ndl)), 0.24, 2.3);

  float day = smoothstep(-0.10, 0.60, ndl);
  float dusk = exp(-pow((ndl - 0.03) / 0.10, 2.0));
  vec3 light = vec3(1.42, 1.38, 1.30) * day * mix(1.0, relief, 0.75) + vec3(0.42, 0.21, 0.10) * dusk * relief;
  // At night the rings light it.
  light += vec3(0.180, 0.194, 0.235) * (0.45 + 0.75 * height) * relief;
  col *= light;

  // Storms in the night: whole provinces of cloud lit from within.
  float night = smoothstep(0.18, -0.06, ndl);
  if (night > 0.01) {
    float busy = max(max(s.dark, s.red * 0.7), max(s.pearl * 0.6, s.polar * 0.8));
    vec3 glow = vec3(0.0);
    for (int k = 0; k < 3; k++) {
      float size = k == 0 ? 26.0 : k == 1 ? 150.0 : 540.0;
      if (k == 1 && dist > 34000.0 || k == 2 && dist > 1700.0) break;
      // Half a cell up: over the first dive the ground then runs through the middle of its cells.
      vec3 g = n0 * size + vec3(0.0, 0.5, 0.0);
      vec3 id = floor(g);
      vec3 h = hash33(id + float(k) * 57.0);
      if (h.x > (k == 0 ? 0.17 : k == 1 ? 0.15 : 0.12) + 0.30 * busy) continue;
      float period = mix(2.2, 9.0, h.y);
      float beat = floor((uTime + h.z * 40.0) / period);
      float phase = mod(uTime + h.z * 40.0, period);
      vec3 j = hash33(id + beat * 13.0 + 5.0);
      if (j.z > 0.72) continue;
      float pulse = 0.0;
      for (int s = 0; s < 6; s++) {
        float at = float(s) * (0.09 + 0.13 * h.y) * (0.6 + 0.8 * fract(j.x * 7.0 + float(s) * 0.37));
        float since = phase - at;
        if (since > 0.0) pulse = max(pulse, exp(-since * 7.0) * (0.45 + 0.55 * fract(j.y * 11.0 + float(s) * 0.61)));
      }
      if (pulse < 0.01) continue;
      // The light finds its way along the cloud, not in a circle.
      vec3 off = fract(g) - (0.35 + 0.30 * j) + (k == 0 ? vec3(b.b, b.g, a.b) : vec3(m.b, m.g, b.b) * 0.6 + vec3(c.b, c.g, m.r) * 0.4) * 0.62 - 0.31;
      float d2 = dot(off, off);
      // Many are small and dim, a few light up a whole province; or they would look like a string of lamps.
      float big = pow(fract(h.x * 91.7 + j.y), 3.0);
      d2 *= mix(4.5, 0.85, big);
      // The stroke itself, the cloud it stands in, and all the cloud around, faintly.
      float body = exp(-d2 * 260.0) * 0.42 + exp(-d2 * 52.0) * 0.62 + exp(-d2 * 16.0) * 0.44;
      float seen = smoothstep(0.21, 0.09, d2);
      vec3 blue = j.x < 0.6 ? vec3(0.46, 0.66, 1.0) : vec3(0.62, 0.66, 1.0);
      glow += blue * (mix(0.30, 1.35, big) * body * seen * pulse * (0.10 + 1.9 * pow(clamp(mix(b.r, m.r * 0.5 + c.r * 0.5, near) + 0.12, 0.0, 1.0), 2.0)));
    }
    col += glow * night * 1.15;
  }

  // The rings' shadow on the day.
  float sr = dot(SUN, AXIS);
  float ts = -dot(n0, AXIS) / sr;
  if (ts > 0.0 && ndl > -0.05) {
    float u = (length(n0 + SUN * ts) - 1.28) / 0.98;
    float shade = smoothstep(0.0, 0.17, u) * smoothstep(1.0, 0.85, u) * (1.0 - 0.9 * exp(-pow((u - 0.585) / 0.028, 2.0)));
    col *= 1.0 - 0.62 * shade * day;
  }
  return col;
}

// ---- the air over the clouds --------------------------------------------------------------------------

// What the sun makes the air shine with: red where it is low. Where it is high, the haze over the clouds is
// the colour of cream, and the thin clear air above that is blue. "mu": the sun's height there, "thin": how much of
// it is clear air. (All of it was blue once, and the day looked like one on Earth.)
vec3 sunlit(float mu, float thin) {
  vec3 high = mix(vec3(0.66, 0.575, 0.45), vec3(0.24, 0.46, 0.98), thin);
  return mix(vec3(0.62, 0.30, 0.15), high, smoothstep(-0.10, 0.22, mu)) * smoothstep(-0.16, 0.24, mu) * 0.95;
}

// Light scattered by the haze above the cloud tops between two distances along a ray, and what it hides.
vec4 air(vec3 oc, vec3 rd, float t0, float t1) {
  vec3 sum = vec3(0.0);
  float through = 1.0;
  float span = t1 - t0;
  // Samples crowd where the ray is lowest.
  float low = clamp(-dot(oc, rd), t0, t1);
  for (int i = 0; i < 12; i++) {
    float x = (float(i) + 0.5) / 12.0 * 2.0 - 1.0;
    float side = x < 0.0 ? low - t0 : t1 - low;
    float t = low + sign(x) * x * x * side;
    float dt = 2.0 * abs(x) * side * (2.0 / 12.0);
    vec3 p = oc + rd * t;
    float r = length(p);
    float h = max(r - TOP_R, 0.0);
    float haze = exp(-h / 36.0) * 0.0034, clear = exp(-h / 150.0) * 0.000120, dense = haze + clear, thin = clear / dense;
    vec3 lit = sunlit(dot(p / r, SUN), thin) + (vec3(0.026, 0.034, 0.048) + vec3(0.03, 0.05, 0.10) * uFlash) * (1.0 - 0.75 * thin);
    float k = exp(-dense * dt);
    sum += through * (1.0 - k) * lit;
    through *= k;
  }
  return vec4(sum, through);
}

// ---- inside -------------------------------------------------------------------------------------------

// What a ray meets that leaves the clouds without meeting any: more haze, lit as the clouds around are.
${DROWNED_GLSL}
vec3 backdrop(float up) {
  // By day as bright as the far clouds it ends behind, or their horizon would be cut out with a knife.
  vec3 above = vec3(0.017, 0.022, 0.031) + sunlit(dot(uCamRelCenter, SUN) / length(uCamRelCenter), 0.12);
  vec3 hollow = mix(vec3(0.022, 0.040, 0.047), vec3(0.010, 0.017, 0.022), smoothstep(-0.2, 0.3, up));
  vec3 water = mix(vec3(0.050, 0.062, 0.098), vec3(0.018, 0.028, 0.040), smoothstep(-0.5, 0.4, up));
  vec3 c = mix(hollow, above, smoothstep(26.0, 60.0, uAlt));
  c = mix(water, c, smoothstep(-70.0, -10.0, uAlt));
  // What lies under the water storms is dark already, seen from among them.
  c *= DROWNED(mix(uAlt, min(uAlt, -112.0), smoothstep(-0.02, -0.35, up) * smoothstep(-14.0, -34.0, uAlt)));
  return c * (1.0 + 1.5 * uFlash);
}

// The fluid below the clouds, from its own coarser picture (abyssPass.ts), smoothed.
vec3 interior() {
  vec2 size = vec2(textureSize(uInner, 0));
  vec2 p = vUv * size - 0.5, f = fract(p);
  p -= f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 h0 = (p - 0.5 + w1 / g0) / size, h1 = (p + 1.5 + w3 / g1) / size;
  return (texture(uInner, h0).rgb * g0.x + texture(uInner, vec2(h1.x, h0.y)).rgb * g1.x) * g0.y
       + (texture(uInner, vec2(h0.x, h1.y)).rgb * g0.x + texture(uInner, h1).rgb * g1.x) * g1.y;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
  vec3 oc = uCamRelCenter;
  float d0 = length(oc);
  float up = dot(oc, rd) / d0;

  // Deep down there is no sky left.
  float clouds = smoothstep(-190.0, -135.0, uAlt);
  vec3 inner = clouds < 1.0 ? interior() : vec3(0.0);
  if (clouds <= 0.0) { fragColor = vec4(inner, 1.0); return; }

  vec2 ball = sphere(oc, rd, uCloudTop);
  bool hits = uCloudTop > 0.0 && ball.x > 0.0;
  vec3 col, bright = vec3(0.0);
  float tRing;
  vec4 ring = rings(oc, rd, tRing);
  float shell = TOP_R + 700.0;
  vec2 cap = sphere(oc, rd, (d0 - shell) * (d0 + shell));
  // The rings lie wholly before the planet and its air, or wholly behind.
  bool before = tRing > 0.0 && tRing < (hits ? ball.x : cap.y > 0.0 ? cap.x : 0.0);
  if (hits) {
    vec3 n = normalize(oc + rd * ball.x);
    // How the ground moves under neighbouring pixels: for the paint's own filter.
    vec3 px = uCamRight * (2.0 * uAspect * uTanHalfFov), py = uCamUp * (2.0 * uTanHalfFov);
    float w = dot(rd, uCamForward);
    vec3 dirX = (px - rd * dot(px, rd)) * w * vec3(1.0);
    vec3 dirY = (py - rd * dot(py, rd)) * w;
    float inv = -1.0 / min(dot(n, rd), -0.012);
    vec3 dX = ball.x * (dirX + rd * dot(dirX, n) * inv) / TOP_R;
    vec3 dY = ball.x * (dirY + rd * dot(dirY, n) * inv) / TOP_R;
    vec2 texel = vec2(uPixel / (2.0 * uTanHalfFov)) * vec2(1.0 / uAspect, 1.0);
    col = face(n, rd, ball.x, dX * texel.x, dY * texel.y);
  } else {
    col = deepSky(rd);
    if (tRing > 0.0 && !before) col = col * (1.0 - ring.a) + ring.rgb;
    bright = star(rd) * (tRing > 0.0 ? 1.0 - ring.a : 1.0);
  }

  // The haze over the cloud tops, thin as a hair from afar, a glowing horizon from close by.
  if (cap.y > 0.0) {
    float t0 = max(cap.x, 0.0);
    float t1 = hits ? ball.x : cap.y;
    if (t1 > t0) {
      vec4 haze = air(oc, rd, t0, t1);
      // Down among the clouds the march draws the near air itself.
      float mine = smoothstep(70.0, 130.0, uAlt);
      float grazing = smoothstep(0.35, 0.0, up);
      haze = mix(vec4(0.0, 0.0, 0.0, 1.0), haze, max(mine, grazing));
      col = col * haze.a + haze.rgb;
      // Through much air it turns red before it goes.
      bright *= pow(vec3(max(haze.a, 1e-4)), vec3(0.45, 1.25, 2.6));
    }
  }
  if (before) col = col * (1.0 - ring.a) + ring.rgb;

  // Among the clouds: sky above the horizon, haze below it.
  float among = smoothstep(150.0, 96.0, uAlt);
  if (among > 0.0) {
    vec3 b = backdrop(up);
    float open = smoothstep(-0.05, 0.10, up) * smoothstep(-60.0, 20.0, uAlt);
    col = mix(col, mix(b, col, open), among);
  }
  // Among the clouds there is a horizon to it.
  col += bright * mix(1.0, smoothstep(-0.05, 0.02, up), among);
  fragColor = vec4(mix(inner, col, clouds), 1.0);
}
`;

export class SkyPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private paint: WebGLTexture;

  constructor(private gl: WebGL2RenderingContext) {
    this.paint = bakePlanetPaint(gl);
    this.program = createProgram(gl, FULLSCREEN_VERT, SKY_FRAG, 'sky');
    this.u = new UniformCache(gl, this.program);
  }

  render(p: {
    shapeTex3D: WebGLTexture;
    innerTex: WebGLTexture | null;
    camRelCenter: Vec3;
    cCloudTop: number;
    camAltKm: number;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    tanHalfFov: number;
    aspect: number;
    height: number;
    time: number;
    globalFlash: number;
    stars?: number;
    /** Where the craft is in the rings, and how far off their ice is drawn as such (km, 0: not at all). */
    ring?: { at: ReturnType<typeof ringDetail>; ice: number };
  }): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.paint);
    gl.uniform1i(this.u.loc('uPaint'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, p.shapeTex3D);
    gl.uniform1i(this.u.loc('uShapeTex'), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, p.innerTex);
    gl.uniform1i(this.u.loc('uInner'), 2);
    gl.uniform3fv(this.u.loc('uCamRelCenter'), p.camRelCenter);
    gl.uniform1f(this.u.loc('uCloudTop'), p.cCloudTop);
    gl.uniform1f(this.u.loc('uAlt'), p.camAltKm);
    gl.uniform3fv(this.u.loc('uCamRight'), p.right);
    gl.uniform3fv(this.u.loc('uCamUp'), p.up);
    gl.uniform3fv(this.u.loc('uCamForward'), p.forward);
    gl.uniform1f(this.u.loc('uTanHalfFov'), p.tanHalfFov);
    gl.uniform1f(this.u.loc('uAspect'), p.aspect);
    gl.uniform1f(this.u.loc('uPixel'), (2 * p.tanHalfFov) / p.height);
    gl.uniform1f(this.u.loc('uTime'), p.time);
    gl.uniform1f(this.u.loc('uFlash'), Math.min(0.4, p.globalFlash * 0.05));
    gl.uniform1f(this.u.loc('uStars'), p.stars ?? 1);
    const r = p.ring?.at;
    const o = p.camRelCenter;
    gl.uniform4f(this.u.loc('uRingAt'), r ? r.height : PLANET_RING_NORMAL[0] * o[0] + PLANET_RING_NORMAL[1] * o[1] + PLANET_RING_NORMAL[2] * o[2], r?.radius ?? 1e9, r?.across ?? 0, p.ring?.ice ?? 0);
    gl.uniform2f(this.u.loc('uRingRadial'), r?.radial[0] ?? 1, r?.radial[1] ?? 0);
    gl.uniform4f(this.u.loc('uWake'), r?.wake[0] ?? 1, r?.wake[1] ?? 0, r?.wake[2] ?? 0, r?.wake[3] ?? 1);
    gl.uniform2f(this.u.loc('uWakeAt'), r?.wakeAt[0] ?? 0, r?.wakeAt[1] ?? 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteTexture(this.paint);
  }
}

early(FULLSCREEN_VERT, SKY_FRAG);
