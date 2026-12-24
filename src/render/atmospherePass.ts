// The giant's clouds, drawn from three volumes that follow the craft and one march through them:
//
//  1. field  256x256x128, 3 x 3 x 2 km: the signed distance into cloud (world/cloudField.ts). A few
//     layers are evaluated anew every frame, so it follows the craft and turns with the storms.
//  2. light  128x128x64: how much of the rings' light from above, and of the glow from below, reaches
//     each place through the cloud around it.
//  3. flash  128x128x64: for each of four lightnings, how much of its light gets there. It is worked
//     out once, when the lightning strikes, so its light comes from inside the clouds, stops at their
//     walls and streams through their gaps.
//  4. march  half resolution: strides through clear air by the distance field, short steps in cloud.
//  5. resolve  full resolution: every frame looks through a slightly different point of each pixel, and
//     the history of them is gathered into a picture twice as fine as the march.

import { FULLSCREEN_VERT, RenderTarget, UniformCache, createProgram, createRenderTarget, destroyRenderTarget, early } from '../core/gl';
import { KeyLight, Turn, chart, turnPlace } from '../world/chart';
import { Vec3, smoothstep, sub3 } from '../core/math';
import { LANDMARKS } from '../world/atmosphereConfig';
import { CLOUD_FIELD_GLSL, FIELD, FIELD_REACH, FIELD_SAMPLE_GLSL } from '../world/cloudField';
import { FAR_FLICKERS, LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';
import { VolumeTextures } from '../world/volumeTextures';
import { CLOUD_TOPS_GLSL, CloudTops, TOPS_REACH } from './cloudTops';

const LIGHT = Object.freeze({ side: 128, layers: 64 });
/** Layers made anew each frame, of the field and of the light: the whole of both in 32 frames. */
const FIELD_LAYERS_PER_FRAME = 4;
const LIGHT_LAYERS_PER_FRAME = 2;

const n1 = (v: number) => v.toFixed(1);

/** The direction the rings' light comes from (they stand almost overhead at the dive). */
/** How much of the storms' light is left at a height: all of it above -50 km, next to none at -130. */
export const DROWNED_GLSL = `float DROWNED(float h) { return exp(-pow(max(-50.0 - h, 0.0) / 26.0, 1.35)); }`;
/** What falls on the clouds from above: the rings by night, the sun by day. */
export const KEY_LIGHT_GLSL = 'uniform vec3 uKeyDir;     // towards it\nuniform vec3 uKeyLight;   // its colour';

// Where a layer's pixel lies in the world: the repeat of its cell that is nearest to the craft.
const LAYER_GLSL = `
uniform vec2 uCenter;
uniform float uLayer;
vec3 layerPoint(float side, float layers) {
  vec2 cell = gl_FragCoord.xy * (${n1(FIELD.width)} / side);
  vec2 at = cell + ${n1(FIELD.width)} * floor((uCenter - cell) / ${n1(FIELD.width)} + 0.5);
  return vec3(at.x, ${n1(FIELD.bottom)} + (uLayer + 0.5) * (${n1(FIELD.height)} / layers), at.y);
}
`;

const FIELD_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
out vec4 fragColor;
uniform sampler3D uShapeTex;
uniform float uTime;
${LAYER_GLSL}
${CLOUD_FIELD_GLSL}
void main() { fragColor = cloudField(layerPoint(${n1(FIELD.side)}, ${n1(FIELD.layers)})); }
`;

// What a light on its way through the clouds loses per km, from the field alone.
const HAZY_GLSL = `
float thickness(vec3 q) {
  vec4 f = fieldAt(q);
  return 0.30 * smoothstep(-2.0, 5.0, f.x) + 0.012 * f.w;
}
`;

const LIGHT_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 fragColor;
${FIELD_SAMPLE_GLSL}
${LAYER_GLSL}
${HAZY_GLSL}
${KEY_LIGHT_GLSL}
float along(vec3 q, vec3 dir) {
  float tau = 0.0, s = 1.5, ds = 3.4;
  for (int i = 0; i < 9; i++) {
    tau += thickness(q + dir * s) * ds;
    s += ds * 1.15;
    ds *= 1.36;
  }
  return tau;
}
void main() {
  vec3 q = layerPoint(${n1(LIGHT.side)}, ${n1(LIGHT.layers)});
  // Light goes round corners in cloud: it is lost far more slowly than a straight ray would lose it.
  float rings = exp(-along(q, uKeyDir) * 0.30);
  float dome = 0.0, floor_ = 0.0, round = 0.0;
  for (int i = 0; i < 4; i++) {
    float a = 0.4 + float(i) * 1.5708;
    vec3 side = vec3(cos(a), 0.0, sin(a));
    dome += exp(-along(q, normalize(side * 0.9 + vec3(0.0, 0.8, 0.0))) * 0.34);
    floor_ += exp(-along(q, normalize(side * 0.85 - vec3(0.0, 0.9, 0.0))) * 0.30);
    round += thickness(q + side * 10.0) + thickness(q - side.zyx * 5.0 + vec3(0.0, float(i & 1) * 8.0 - 4.0, 0.0));
  }
  float under = exp(-along(q, vec3(0.0, -1.0, 0.0)) * 0.26);
  fragColor = vec4(0.62 * rings + 0.095 * dome, 0.45 * under + 0.1375 * floor_, exp(-round * 0.55), 1.0);
}
`;

const FLASH_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 fragColor;
${FIELD_SAMPLE_GLSL}
${LAYER_GLSL}
${HAZY_GLSL}
uniform vec3 uFrom;   // the channel's two ends, (x, altitude, z)
uniform vec3 uTo;
void main() {
  vec3 q = layerPoint(${n1(LIGHT.side)}, ${n1(LIGHT.layers)});
  vec3 ab = uTo - uFrom;
  float k = clamp(dot(q - uFrom, ab) / max(dot(ab, ab), 1e-3), 0.0, 1.0);
  vec3 way = uFrom + ab * k - q;
  float len = length(way);
  float tau = 0.0;
  for (int i = 0; i < 12; i++) tau += thickness(q + way * ((float(i) + 0.5) / 12.0));
  tau *= len / 12.0;
  // The fourth root: eight bits then hold both the lit side and the last light deep in shadow.
  fragColor = vec4(exp(-0.25 * tau));
}
`;

/** Everything a pass needs to know how much light crosses the clouds between two points. */
export const CLOUD_DETAIL_GLSL = `
uniform sampler3D uShapeTex;
uniform sampler3D uCurlTex;
uniform float uTime;
uniform vec2 uShift;

const vec2 EYE = vec2(${LANDMARKS.vortexCenter[0].toFixed(2)}, ${LANDMARKS.vortexCenter[2].toFixed(2)});

// The cloud's finer relief, added to the field's distance (km). Smooth swells far off; close by,
// billows and drawn-out wisps. "foot": the size of a pixel there; what is finer than that has to be left
// out, or from high up the clouds are strewn with foam.
float relief(vec3 q, float t, float ribbon, float base, float foot) {
  vec3 p = q + vec3(0.10, 0.015, 0.04) * uTime;
  p += (textureLod(uCurlTex, p / 67.0, 0.0).rgb - 0.5) * 8.0;
  vec4 a = textureLod(uShapeTex, p / vec3(34.0, 25.0, 34.0), log2(foot * 3.8 + 1e-3));
  float d = (mix(a.r, 0.6 * a.g + 0.4 * a.a, ribbon) - 0.5) * 9.5;
  // Where those become too small to be seen, heaps of twenty kilometres take over: bare, the tops looked like a
  // plain of snow with footprints in it.
  float afar = smoothstep(0.45, 1.30, foot);
  if (afar > 0.0) {
    vec4 h = textureLod(uShapeTex, p / vec3(79.0, 52.0, 79.0) + 0.53, log2(foot * 1.62 + 1e-3));
    d += afar * (mix(h.r, 0.6 * h.g + 0.4 * h.a, ribbon) - 0.5) * 17.0;
  }
  if (ribbon > 0.6) {
    // The great cyclone's wall is combed into threads that climb as they go round.
    vec2 m = q.xz + uShift - EYE;
    float r = length(m);
    if (r < 118.0) {
      float turn = atan(m.y, m.x) / 6.2831853 - 0.020 / 6.2831853 * uTime;
      vec3 w = vec3(turn * 5.0, q.y / 21.0 - turn * 3.0, r / 46.0);
      vec4 g = textureLod(uShapeTex, w, 0.0);
      d += ((g.g - 0.5) * 11.0 + (g.a - 0.5) * 5.0) * smoothstep(0.6, 0.9, ribbon) * smoothstep(118.0, 96.0, r);
    }
  }
  // The finer billows only matter about the cloud's face.
  float near = smoothstep(110.0, 26.0, t);
  if (near > 0.0 && abs(base + d - 1.5) < 6.5) {
    vec4 b = textureLod(uShapeTex, p / vec3(8.3, 6.9, 8.3) + 0.37, 0.0);
    d += (mix(0.65 * b.b + 0.35 * b.g, b.a, 0.25 + 0.55 * ribbon) - 0.5) * 3.0 * near;
    float close = smoothstep(16.0, 4.0, t);
    if (close > 0.0) {
      vec4 e = textureLod(uShapeTex, p / 2.1 + 0.11, 0.0);
      d += (mix(e.b, 0.5 * e.g + 0.5 * e.a, 0.35 + 0.5 * ribbon) - 0.5) * 1.5 * close;
      float closer = smoothstep(6.0, 1.5, t);
      if (closer > 0.0) {
        vec4 g = textureLod(uShapeTex, p / 0.53 + 0.29 + 0.10 * (e.rgb - 0.5), 0.0);
        d += (0.6 * g.b + 0.4 * g.a - 0.5) * 0.50 * closer;
      }
    }
  }
  return d;
}

// How far a place inside is from the nearest hollow, km.
float hollows(vec3 q) {
  vec3 p = q + vec3(0.10, 0.015, 0.04) * uTime;
  p += (textureLod(uCurlTex, p / 41.0, 0.0).rgb - 0.5) * 5.0;
  vec4 a = textureLod(uShapeTex, p / vec3(27.0, 14.0, 27.0) + 0.23, 0.0);
  vec4 b = textureLod(uShapeTex, p / vec3(6.1, 3.9, 6.1) + 0.61, 0.0);
  return (0.655 - (0.55 * a.g + 0.45 * a.a)) * 32.0 + (0.5 * b.g + 0.5 * b.a - 0.5) * 5.0;
}

const float THICK = 0.46;   // the most a cloud takes from a ray, per km
// Far off a cloud has a soft hem some kilometres deep: long strides find it. Close by it has a face: were the
// hem as soft there, one would see nothing of its relief, only a blur like modelling clay. "t": how far off.
float hemAt(float t) { return smoothstep(2.0, 30.0, t); }
float cloudBody(float d, float hem) {
  float b = smoothstep(mix(2.3, 0.0, hem), mix(3.7, 6.0, hem), d);
  return mix(1.05, THICK, hem) * b * (0.35 + 0.65 * b);
}
`;

const MARCH_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;

in vec2 vUv;
layout(location = 0) out vec4 outCloud;   // rgb: light, a: what gets through
layout(location = 1) out vec4 outDepth;   // r: distance (km) of what is seen

uniform sampler3D uLight;
uniform sampler3D uFlashVol;
uniform sampler2D uJitterTex;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform vec3 uCamRelCenter;
uniform float uCeiling;        // (distance to the centre)^2 - (radius of the clouds' top)^2, exact
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec2 uRes;
uniform vec2 uJitter;
uniform int uFrame;
uniform float uFade;           // 0 far out in space .. 1 near and inside the clouds
uniform float uDeep;           // 0..1 how much the glow from below has woken
uniform int uFlashOn;
uniform vec4 uFlashPos[${MAX_VOLUMETRIC_FLASHES}];   // xyz: (x, altitude, z), w: reach (km)
uniform vec4 uFlashEnd[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashCol[${MAX_VOLUMETRIC_FLASHES}];   // rgb, w: power now
uniform vec4 uFarPos[${FAR_FLICKERS}];
uniform vec4 uFarCol[${FAR_FLICKERS}];

${FIELD_SAMPLE_GLSL}
${CLOUD_DETAIL_GLSL}
${KEY_LIGHT_GLSL}
${CLOUD_TOPS_GLSL}
uniform vec3 uStain;           // the clouds' own colour here, as seen from orbit
uniform float uReach;          // how far sideways clouds are drawn, km
uniform float uByTops;         // 0: near the craft the volumes hold; 1: the map of the tops alone does
uniform sampler2D uBehind;     // the planet's painted face
uniform float uByPaint;        // from above, the far clouds take its colours
uniform vec4 uHaze;            // what the air far off shines with; w: how far this holds (over the clouds)

// Close by the clouds are what the volumes say; farther off, and from orbit, what the map of their tops says.
float byTops(vec3 q) { return uReach < 400.0 ? 0.0 : max(uByTops, smoothstep(285.0, 350.0, length(q.xz - uCamPos.xz))); }
vec4 shapeAt(vec3 q, float far, float foot) {
  if (far <= 0.0) return fieldAt(q);
  vec4 g = fieldFromTops(q, foot);
  return far >= 1.0 ? g : mix(fieldAt(q), g, far);
}

// ---- something alive ---------------------------------------------------------------------------------
// A body like an arch, a hundred and thirty kilometres from end to end, and under it the threads it
// trails. It has no light: it is only what the light does not come through. It lies in an upright plane.
uniform vec4 uBeing;           // xyz its middle (x, altitude, z), w how much of it is here, 0..1
uniform vec4 uBeingAxis;       // xz along its body, y its size, w its own time

vec3 beingHash(float n, float k) {
  uvec3 v = uvec3(uint(int(n) + 4096), uint(int(k) + 17), 911u) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777215.0;
}

// How much it hides at a place on its plane (km along, km up), seen with an eye "blur" km wide.
float being(vec2 p, float blur) {
  p /= uBeingAxis.y;
  blur = max(blur / uBeingAxis.y, 0.02);
  float T = uBeingAxis.w;
  float u = p.x;
  float e = 1.0 - (u * u) / (66.0 * 66.0);
  if (e <= 0.0 || p.y > 26.0 || p.y < -58.0) return 0.0;
  // It breathes: the great dome draws together and spreads again, and a wave runs along it.
  float breath = sin(T * 0.52 + 0.5 * sin(T * 0.13));
  float spine = (15.0 + 2.6 * breath) * e - 8.0 + 2.8 * sin(u * 0.074 - T * 0.45) + 1.1 * sin(u * 0.19 + T * 0.31 + 1.3);
  float girth = (0.25 + 3.2 * (1.0 - 0.13 * breath) * pow(e, 1.6)) * (1.0 + 0.10 * (0.5 + 0.5 * sin(u * 0.31 + 2.0)) * cos(u * 1.18 + 1.4 * sin(u * 0.11)) + 0.12 * sin(u * 0.27 - T * 0.09));
  float v = p.y - spine;
  float a = smoothstep(blur, -blur * 0.5, abs(v) - girth * (v > 0.0 ? 0.62 : 1.0));
  float below = -v - girth * 0.55;
  if (below > 0.0) {
    // A skin that thins out downwards, and the threads.
    a = max(a, 0.55 * exp(-below / (1.2 + 3.0 * e)) * smoothstep(0.0, 0.25, e));
    for (int k = 0; k < 2; k++) {
      float cell = k == 0 ? 1.45 : 5.2;
      float sway = 0.0032 * below * below * sin(T * 0.26 - below * 0.05 + u * 0.045 + float(k) * 2.0)
                 + 0.40 * smoothstep(0.0, 9.0, below) * sin(below * 0.21 - T * 0.80 + u * 0.31);
      float x = (u + sway) / cell;
      vec3 h = beingHash(floor(x), float(k));
      float len = mix(4.0, k == 0 ? 25.0 : 47.0, h.x * h.x) * (0.18 + 0.82 * e);
      if (below > len) continue;
      float w = mix(0.07, k == 0 ? 0.19 : 0.42, h.y) * (1.0 - 0.85 * below / len);
      float dx = (fract(x) - 0.5 - (h.z - 0.5) * 0.5) * cell;
      float s = max(w, blur * 0.7);
      a = 1.0 - (1.0 - a) * (1.0 - 0.96 * (w / s) * exp(-dx * dx / (s * s)));
    }
  }
  return a;
}

const float TOP = 108.0;
${DROWNED_GLSL}

// Random numbers from frame to frame. The picture is shaken in rounds of sixteen (scatter() below), and any one
// spot of the finished picture mostly gets those frames of a round that fall near it: among these the numbers have
// to be spread evenly. By plain steps of the golden ratio they came out nearly the same round after round, and the grain
// of thin clouds never averaged out.
const vec4 TURN[16] = vec4[16](
  vec4(5, 5, 14, 1) / 16.0, vec4(14, 4, 9, 8) / 16.0, vec4(11, 15, 2, 11) / 16.0, vec4(0, 10, 7, 6) / 16.0,
  vec4(3, 7, 10, 3) / 16.0, vec4(8, 2, 15, 14) / 16.0, vec4(13, 13, 4, 9) / 16.0, vec4(6, 0, 13, 0) / 16.0,
  vec4(1, 11, 8, 5) / 16.0, vec4(12, 6, 3, 10) / 16.0, vec4(9, 3, 0, 13) / 16.0, vec4(4, 14, 11, 2) / 16.0,
  vec4(15, 9, 6, 7) / 16.0, vec4(10, 8, 1, 12) / 16.0, vec4(7, 1, 12, 15) / 16.0, vec4(2, 12, 5, 4) / 16.0);

float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5);   // 1 for an even spread
}

vec3 lightAt(vec3 q, float far, float foot) {
  vec3 l = far < 1.0 ? textureLod(uLight, vec3(q.x, q.z, q.y - ${n1(FIELD.bottom)}) * FIELD_INV, 0.0).rgb : vec3(0.0);
  return far > 0.0 ? mix(l, lightFromTops(q, foot), far) : l;
}

// What glows below: never-ending lightning in the water storms, seen through all of the cloud there is.
// Under them it goes out.
vec3 deepGlow(float h) {
  vec3 c = mix(vec3(0.098, 0.176, 0.206), vec3(0.185, 0.245, 0.415), smoothstep(20.0, -100.0, h));
  return c * uDeep * (0.30 + 0.70 * smoothstep(66.0, 0.0, h)) * DROWNED(h);
}

// The light of the four lightnings at a point of cloud or haze. "towards" is the way to the strongest. For
// a stride through haze, "stride" is where it begins and ends along the ray, seen from the point.
vec3 flashLight(vec3 q, vec3 rd, vec2 stride, out vec3 towards) {
  vec4 through = textureLod(uFlashVol, vec3(q.x, q.z, q.y - ${n1(FIELD.bottom)}) * FIELD_INV, 0.0);
  vec3 sum = vec3(0.0);
  float most = 0.0;
  towards = vec3(0.0, 1.0, 0.0);
  for (int k = 0; k < ${MAX_VOLUMETRIC_FLASHES}; k++) {
    float power = uFlashCol[k].w;
    if (power <= 0.004) continue;
    vec3 ab = uFlashEnd[k].xyz - uFlashPos[k].xyz;
    vec3 to = uFlashPos[k].xyz + ab * clamp(dot(q - uFlashPos[k].xyz, ab) / max(dot(ab, ab), 1e-3), 0.0, 1.0) - q;
    float d2 = dot(to, to);
    float reach = uFlashPos[k].w;
    float window = max(0.0, 1.0 - d2 / (reach * reach * 16.0));
    if (window <= 0.0) continue;
    float s = through[k];
    float s2 = s * s;
    float mu = dot(rd, to) / sqrt(d2 + 1e-4);
    // Straight through, scattered a few times, scattered many times.
    float got = s2 * s2 * (0.45 + 0.55 * hg(mu, 0.55)) + 0.42 * s2 * (0.7 + 0.3 * hg(mu, 0.25)) + 0.16 * s;
    float c2 = reach * reach * 0.10, near = c2 / (c2 + d2), span = stride.y - stride.x;
    if (span > 0.5) {
      // What the whole stride gets on the average: worked out, not guessed from one point.
      float over = dot(to, rd), h = sqrt(c2 + max(d2 - over * over, 0.0));
      near = c2 / (h * span) * (atan((stride.y - over) / h) - atan((stride.x - over) / h));
    }
    got *= power * window * window * near;
    if (uBeing.w > 0.0) {
      // Its shadow, and the light that comes through between the threads.
      vec3 n = vec3(-uBeingAxis.z, 0.0, uBeingAxis.x);
      float along = dot(uBeing.xyz - q, n) / (abs(dot(to, n)) < 1e-3 ? 1e-3 : dot(to, n));
      if (along > 0.0 && along < 1.0) {
        vec3 c = q + to * along - uBeing.xyz;
        got *= 1.0 - uBeing.w * being(vec2(dot(c.xz, uBeingAxis.xz), c.y), 0.45 + 0.5 * along);
      }
    }
    sum += uFlashCol[k].rgb * got;
    if (got > most) { most = got; towards = to / sqrt(d2 + 1e-4); }
  }
  return sum;
}

vec3 farLight(vec3 q) {
  vec3 sum = vec3(0.0);
  for (int k = 0; k < ${FAR_FLICKERS}; k++) {
    if (uFarCol[k].w <= 0.004) continue;
    vec3 d = q - uFarPos[k].xyz;
    d.y *= 1.5;
    float r = uFarPos[k].w;
    sum += uFarCol[k].rgb * uFarCol[k].w * exp(-dot(d, d) / (r * r));
  }
  return sum;
}

void main() {
  outCloud = vec4(0.0, 0.0, 0.0, 1.0);
  outDepth = vec4(uReach);
  if (uFade <= 0.002) return;

  vec2 ndc = (gl_FragCoord.xy + uJitter) / uRes * 2.0 - 1.0;
  vec3 rd = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
  ivec2 px = ivec2(gl_FragCoord.xy) & 127;
  vec4 rnd = fract(texelFetch(uJitterTex, px, 0) + TURN[uFrame & 15] + float((uFrame >> 4) & 63) * vec4(0.61803399, 0.75487767, 0.56984029, 0.41421356));

  float t = 0.0;
  float b = dot(uCamRelCenter, rd);
  float disc = b * b - uCeiling;
  if (uCeiling > 0.0) {
    // Above the clouds: from where the ray goes in.
    if (disc < 0.0 || b > 0.0) return;
    t = uCeiling / (-b + sqrt(disc));
  }
  float sideways = length(rd.xz);
  float end = uReach / max(sideways, 0.25);
  if (t > end) return;

  // Where the ray meets the plane of the body, and how much of it is hidden behind.
  float beingAt = 1e9, beingHides = 0.0;
  if (uBeing.w > 0.0) {
    vec3 n = vec3(-uBeingAxis.z, 0.0, uBeingAxis.x);
    float face = dot(rd, n);
    if (abs(face) > 0.02) {
      vec3 eye = toLocal(uCamPos);
      float at = dot(uBeing.xyz - eye, n) / face;
      if (at > 0.0 && at < uReach) {
        vec3 c = eye + rd * at - uBeing.xyz;
        beingAt = at;
        beingHides = uBeing.w * being(vec2(dot(c.xz, uBeingAxis.xz), c.y), at * uTanHalfFov * 2.0 / uRes.y * 0.75);
      }
    }
  }
  // The steady light shows it barely; it is lightning that gives it away.
  float seen = 1.0, seenFlash = 1.0;

  vec3 light = vec3(0.0);
  float through = 1.0;
  float depthSum = 0.0, depthWeight = 0.0;
  t += (0.12 + t * 0.008) * rnd.x;

  // The light where the last sample was looked at closely: it changes slowly along a ray, so not
  // every step has to ask for it again.
  vec3 sky = vec3(0.0), deep = vec3(0.0), flash = vec3(0.0), beyond = vec3(0.0), albedo = vec3(1.0), air = vec3(0.0);
  float g0 = 0.5, g1 = 0.5, open = 1.0;
  vec3 painted = uByPaint > 0.0 ? textureLod(uBehind, (gl_FragCoord.xy + uJitter) / uRes, 0.0).rgb : vec3(0.0);
  int inside = 0;
  float asked = -1e3;           // how far along that was
  float longest = mix(40.0, 8.0, smoothstep(0.12, 0.40, uKeyLight.g));
  float sunny = smoothstep(0.12, 0.40, uKeyLight.g);

  // Every stride is weighed by what is found at both its ends: by one end alone a thin cloud was there in one
  // pixel and not in the next, and from high up the rims of every hole looked strewn with sand.
  float strode = 0.0, before = 0.0;
  for (int i = 0; i < 84; i++) {
    if (t - strode > end || through < 0.015) break;
    if (t > beingAt) { seen = 1.0 - 0.26 * beingHides; seenFlash = 1.0 - beingHides; }
    vec3 q = toLocal(uCamPos + rd * t);
    if (q.y > TOP + 1.0 && rd.y > 0.0) break;
    if (q.y < ${n1(FIELD.bottom)}) break;
    float far = byTops(q), foot = t * uTanHalfFov * 2.0 / uRes.y;
    vec4 f = shapeAt(q, far, foot);

    // (From high up, where nothing else is in the way, shorter ones: or by day the rims of every hole look strewn with sand.)
    float fine = 0.16 + t * (0.0100 - 0.0042 * uByPaint);
    float d = f.x, base = f.x, inner = 0.0;
    float ds;
    float body = 0.0;
    if (d < -7.0) {
      // Clear air: as far as the nearest cloud allows, landing at a different place every frame. From far off
      // a cloud is nearer than the field makes it out: a long stride now and then steps across its rim. By
      // night nobody sees it, by day the shade would look as if strewn with sand.
      ds = max(fine, min((-d - 5.5) * (0.62 + 0.22 * rnd.y), longest + 4.0 * rnd.y) * (1.0 + 0.7 * far));
    } else if (f.x > 15.0 && t > 18.0) {
      // Deep inside, and not near, there is nothing but thick cloud.
      d = f.x;
      body = THICK;
      ds = max(fine * 1.6, 0.62);
    } else {
      if (f.x < 15.0) d += relief(q, t, f.y, f.x, foot);
      inner = smoothstep(3.0, 10.0, d) * smoothstep(18.0, 9.0, t);
      if (inner > 0.0) {
        // Close by it is no even grey: thinner places go past, and here and there a hollow.
        d = mix(d, min(d, hollows(q)), inner);
        base = mix(base, d * 2.4 - 3.8, inner);     // what light there is comes in along them
      }
      float hem = hemAt(t), outer = mix(2.3, 0.0, hem);
      if (d <= outer) {
        ds = max(fine * 1.7, (outer - d) * (0.55 + 0.30 * rnd.y));
      } else {
        body = cloudBody(d, hem);
        // Short steps where the cloud is getting thick and still in plain view; longer in its thin
        // hem, deep inside, and behind what already hides it.
        ds = fine * (mix(2.3, 1.0, smoothstep(0.0, 0.10, body)) + 1.1 * smoothstep(0.6, 0.1, through));
        ds = max(ds, 0.60 * smoothstep(3.5, 9.0, d));
      }
    }
    ds = max(min(ds, end - t + 0.01), 0.01);

    float edge = mix(smoothstep(end, end * 0.72, t), 1.0, uByPaint);
    body *= edge;
    // Thin air: haze that thickens downwards, and the veil.
    float haze = 0.0024 * exp(-max(q.y - 70.0, 0.0) / 36.0) + 0.0075 * smoothstep(-78.0, -126.0, q.y);
    float byPaint = uByPaint * smoothstep(180.0, 700.0, t);
    haze *= 1.0 - 0.85 * byPaint;               // which has its haze already
    float sigma = 0.5 * (body + before) + haze + f.w * 0.018 * edge;

    bool cloud = body + before > 0.0;
    before = body;
    if (cloud) inside++; else inside = 0;
    if (cloud ? (inside < 3 || (i & 1) == 0) : t - asked > (uFlashOn == 1 ? 1.8 : 4.5)) {
      asked = t;
      // A long stride through clear air is lit as some place along it is, another one every time: asked
      // where it sets out, every change in the number of strides would show as a line across the sky.
      float some = cloud ? 0.0 : -strode * fract(rnd.z + float(i) * 0.61803399);
      vec3 p = cloud ? q : toLocal(uCamPos + rd * (t + some));
      vec3 L = lightAt(p, far, foot);
      vec3 towards = vec3(0.0, 1.0, 0.0);
      flash = uFlashOn == 1 ? flashLight(p, rd, cloud ? vec2(0.0) : vec2(-strode - some, -some), towards) : vec3(0.0);
      beyond = farLight(p);
      // By day light finds its way everywhere, from one cloud to the next.
      sky = uKeyLight * mix(L.r, 1.0, 0.24 * sunny * uByPaint);
      deep = deepGlow(p.y) * L.g;
      open = L.b;
      if (cloud) {
        albedo = mix(vec3(0.94, 0.98, 1.04), vec3(1.12, 0.88, 0.70), f.z) * mix(1.0, 0.80, smoothstep(-20.0, -60.0, q.y));
        albedo *= mix(vec3(1.0), uStain, smoothstep(-40.0, 30.0, q.y));
        if (byPaint > 0.0) albedo = mix(albedo, painted / (uKeyLight * 0.5 + 0.002) * mix(vec3(1.0), albedo, 0.35), byPaint);
        // What one sees by day through the holes is the brown deck below: with a black floor, the clouds from above
        // were frost on granite.
        albedo *= mix(vec3(1.0), vec3(1.02, 0.78, 0.58), sunny * smoothstep(64.0, 34.0, q.y));
        // Relief: a face is lit if stepping towards the light leads out of the cloud.
        g0 = 0.5 + (f.x - shapeAt(q + uKeyDir * 7.0, far, foot).x) / 11.0;
        g1 = uFlashOn == 1 ? 0.5 + (f.x - shapeAt(q + towards * 5.0, far, foot).x) / 8.0 : 0.5;
      }
      // Haze scatters less of a lamp's light back, more of what lies behind it.
      air = sky * 0.55 + deep * 0.9 + vec3(0.0030, 0.0040, 0.0060) * DROWNED(p.y) + beyond * 0.5;
      air = mix(air, uHaze.rgb, uHaze.w * smoothstep(120.0, 700.0, t));
    }
    vec3 lit = air * seen + flash * (0.55 * seenFlash);
    if (cloud) {
      float fineness = d - base;
      float carved = mix(0.38, 0.045, smoothstep(1.0, 42.0, t));     // close by its lumps throw more shade
      float r0 = clamp(g0 + fineness * carved, 0.0, 1.0);
      float r1 = clamp(g1 + fineness * (carved + 0.015), 0.0, 1.0);
      float within = exp(-max(d, 0.0) * 0.16);
      lit = sky * (0.30 + 0.95 * r0) * (0.45 + 0.55 * within)
          + deep * mix(1.35 - 0.85 * r0, 0.45 + 1.1 * r0, inner) * (0.5 + 0.5 * within)
          + vec3(0.0042, 0.0056, 0.0082) * (0.4 + 0.6 * open) * DROWNED(q.y) * mix(1.0, 0.20 + 2.2 * r0 * within, inner)
          + beyond * (0.35 + 0.65 * within);
      lit = (lit * seen + flash * ((0.50 + 0.80 * r1) * seenFlash)) * albedo;
      // Their light and shade drown in the haze, far off; what is left is the painted face.
      lit = mix(painted, lit, mix(1.0, exp(-max(t - 350.0, 0.0) / 1500.0), byPaint));
    }

    float keep = exp(-sigma * strode);
    float got = through * (1.0 - keep);
    light += lit * got;
    float w = got * (cloud ? 1.0 : 0.15);
    depthSum += (t - 0.5 * strode) * w;
    depthWeight += w;
    through *= keep;
    t += ds;
    strode = ds;
  }

  if (beingAt < end) through *= 1.0 - 0.26 * beingHides;
  outCloud = vec4(light, through);
  if (depthWeight > 0.002) {
    outDepth = vec4(depthSum / depthWeight);
    // Seen from above they give way to the painted face, far off, as a whole: thinned out, one would look
    // through them into the deep.
    outCloud = mix(outCloud, vec4(0.0, 0.0, 0.0, 1.0), uByPaint * smoothstep(end * 0.45, end * 0.92, outDepth.r));
  }
  outCloud = mix(vec4(0.0, 0.0, 0.0, 1.0), outCloud, uFade);
}
`;

const RESOLVE_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uNow;
uniform sampler2D uNowDepth;
uniform sampler2D uHistory;
uniform sampler2D uLastRaw;   // the march's last picture
uniform vec2 uLastJitter;
uniform vec2 uRes;            // of the march
uniform vec2 uFull;           // of the history
uniform vec2 uJitter;
uniform vec3 uCamRight, uCamUp, uCamForward;
uniform vec3 uPrevRight, uPrevUp, uPrevForward;
uniform vec3 uMoved;          // the craft's way since the last frame (km)
uniform float uTanHalfFov, uAspect;
uniform float uRestless;      // 0..1: lightning is coming or going
uniform int uFresh;

// A sharp look-up of the history (Catmull-Rom in five taps), so repeated resampling does not blur it.
vec4 sharp(sampler2D tex, vec2 uv, vec2 size) {
  vec2 p = uv * size;
  vec2 c = floor(p - 0.5) + 0.5;
  vec2 f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (c - 1.0) / size, t3 = (c + 2.0) / size, t12 = (c + w2 / w12) / size;
  vec4 s = texture(tex, vec2(t12.x, t0.y)) * (w12.x * w0.y)
         + texture(tex, vec2(t0.x, t12.y)) * (w0.x * w12.y)
         + texture(tex, t12) * (w12.x * w12.y)
         + texture(tex, vec2(t3.x, t12.y)) * (w3.x * w12.y)
         + texture(tex, vec2(t12.x, t3.y)) * (w12.x * w3.y);
  float w = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(s / w, vec4(0.0));
}

void main() {
  vec2 at = vUv * uRes - uJitter;
  ivec2 c = ivec2(floor(at));
  ivec2 last = ivec2(uRes) - 1;
  vec4 sum = vec4(0.0), m1 = vec4(0.0), m2 = vec4(0.0);
  float weight = 0.0, best = 0.0, depth = 1e6;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 p = clamp(c + ivec2(x, y), ivec2(0), last);
    vec4 s = texelFetch(uNow, p, 0);
    vec2 d = vec2(p) + 0.5 - at;
    float w = exp(-2.6 * dot(d, d));
    sum += s * w;
    weight += w;
    best = max(best, w);
    m1 += s;
    m2 += s * s;
    depth = min(depth, texelFetch(uNowDepth, p, 0).r);
  }
  vec4 now = sum / weight;
  if (uFresh == 1) { fragColor = now; return; }

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
  vec3 v = rd * depth + uMoved;
  float z = dot(v, uPrevForward);
  vec2 uv = vec2(dot(v, uPrevRight) / (uAspect * uTanHalfFov), dot(v, uPrevUp) / uTanHalfFov) / z * 0.5 + 0.5;
  if (z <= 0.0 || uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { fragColor = now; return; }

  vec4 past = sharp(uHistory, uv, uFull);
  if (uRestless > 0.0) {
    // The light changes all at once, the clouds do not: the past keeps their shapes, and is given the
    // change alone, without grain, as the mean of the pixels around.
    vec2 o = 1.1 / uRes, u0 = at / uRes, u1 = uv - uLastJitter / uRes;
    vec4 change = texture(uNow, u0 + o) + texture(uNow, u0 - o) + texture(uNow, u0 + vec2(o.x, -o.y)) + texture(uNow, u0 + vec2(-o.x, o.y))
                - texture(uLastRaw, u1 + o) - texture(uLastRaw, u1 - o) - texture(uLastRaw, u1 + vec2(o.x, -o.y)) - texture(uLastRaw, u1 + vec2(-o.x, o.y));
    past = max(past + change * 0.25 * uRestless, vec4(0.0));
  }
  // What may be here goes by the pixels around, in this look and, while the picture hardly moves, in the last one
  // too: thin cloud is there in one and not in the other, and by one look alone most of what was gathered is lost.
  float moving = length((uv - vUv) * uFull), calm = smoothstep(4.0, 0.4, moving) * (1.0 - uRestless), many = 9.0;
  if (calm > 0.0) {
    ivec2 b = ivec2(floor(uv * uRes - uLastJitter));
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 s = texelFetch(uLastRaw, clamp(b + ivec2(x, y), ivec2(0), last), 0);
      m1 += s * calm;
      m2 += s * s * calm;
    }
    many += 9.0 * calm;
  }
  m1 /= many;
  vec4 room = sqrt(max(m2 / many - m1 * m1, vec4(0.0))) * 1.35 + 0.0012;
  room += 0.45 * abs(past - m1) * calm;
  past = clamp(past, m1 - room, m1 + room);
  float take = mix(0.035, 0.13, best) * (1.0 - 0.62 * calm) + 0.10 * smoothstep(6.0, 60.0, moving) + 0.06 * uRestless;
  fragColor = mix(past, now, clamp(take, 0.0, 0.6));
}
`;

// What the clouds are like at a few chosen places, read back for the simulation (rain, sound, where
// lightning may start). One pixel each.
const PROBE_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
out vec4 fragColor;
uniform vec3 uProbes[${32}];
${FIELD_SAMPLE_GLSL}
${CLOUD_DETAIL_GLSL}
void main() {
  vec3 q = toLocal(uProbes[int(gl_FragCoord.x)]);
  vec4 f = fieldAt(q);
  float d = f.x + relief(q, 2.0, f.y, f.x, 0.0);
  float in_ = step(${n1(FIELD.bottom)}, q.y) * step(q.y, 110.0);
  fragColor = vec4(f.x, d, cloudBody(d, 1.0) / THICK * in_, f.w * in_);
}
`;
export const PROBES = 32;

/** One answer of the probes. */
export interface Probe {
  /** Signed distance into cloud, km: the lie of the land, and with its finer relief. */
  far: number;
  near: number;
  /** 0 in clear air .. 1 in the thick of it. */
  body: number;
  /** 0..1, thin rain, ice or vapour. */
  veil: number;
}

export interface AtmosphereParams {
  tops: CloudTops;
  /** The sky and the planet's face, drawn already. */
  behind: WebGLTexture;
  volumes: VolumeTextures;
  lightning: LightningSystem;
  camPos: Vec3;
  camRelCenter: Vec3;
  /** Exact (|c| - r)(|c| + r) for the top of the clouds; negative inside. */
  ceiling: number;
  altKm: number;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  tanHalfFov: number;
  aspect: number;
  time: number;
  /** The living thing in the hollow, if it is about. */
  being: Being | null;
  /** What falls on the clouds from above, and their own colour here (1, 1, 1 at the first dive). */
  key: KeyLight;
  stain: Vec3;
  /** 0..1: how much of them is to be seen at all. */
  shown: number;
}

/** Something vast and alive, drawn as what hides the light (world/explorationDirector.ts moves it). */
export interface Being {
  /** Its middle: (x, altitude, z), km. */
  at: Vec3;
  /** The way its body lies, a unit vector on the ground plane (x, z). */
  along: [number, number];
  /** 1: a hundred and thirty kilometres from end to end. */
  size: number;
  presence: number;
  time: number;
}

function volume(gl: WebGL2RenderingContext, side: number, layers: number, format: number): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, 1, format, side, side, layers);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_3D, null);
  return tex;
}

/** The n-th point of an even scattering over a unit square, centred on zero. */
function scatter(n: number): [number, number] {
  const halton = (i: number, base: number) => {
    let f = 1;
    let r = 0;
    for (; i > 0; i = Math.floor(i / base)) {
      f /= base;
      r += f * (i % base);
    }
    return r;
  };
  return [halton((n % 16) + 1, 2) - 0.5, halton((n % 16) + 1, 3) - 0.5];
}

export class AtmospherePass {
  private field: WebGLTexture;
  private light: WebGLTexture;
  private flash: WebGLTexture;
  private layerFbo: WebGLFramebuffer;
  private fieldProg: WebGLProgram;
  private lightProg: WebGLProgram;
  private flashProg: WebGLProgram;
  private marchProg: WebGLProgram;
  private resolveProg: WebGLProgram;
  private probeProg: WebGLProgram;
  private uField: UniformCache;
  private uLight: UniformCache;
  private uFlash: UniformCache;
  private uMarch: UniformCache;
  private uResolve: UniformCache;
  private uProbe: UniformCache;

  /** How many layers have been filled on the way down. */
  private readied = 0;
  /** The march's picture, and the one before it. */
  private raws: (RenderTarget | null)[] = [null, null];
  private lastJitter: [number, number] = [0, 0];
  private history: [RenderTarget | null, RenderTarget | null] = [null, null];
  private write = 0;
  private frame = 0;
  private stale = true;
  /** Whether the targets already say "no clouds at all". */
  private blank = false;
  private center: [number, number] | null = null;
  private prev: { pos: Vec3; right: Vec3; up: Vec3; forward: Vec3 } | null = null;

  private probeTarget: RenderTarget;
  /** Taken in turn: one that has just been read is not written again at once. */
  private probeBuffers: WebGLBuffer[] = [];
  private probeSync: WebGLSync | null = null;
  private probeData = new Float32Array(PROBES * 4);
  private probePoints = new Float32Array(PROBES * 3);
  private probeWaiting: Vec3[] = [];
  private answers: { at: Vec3; probe: Probe }[] | null = null;

  width = 0;
  height = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.field = volume(gl, FIELD.side, FIELD.layers, gl.RGBA16F);
    this.light = volume(gl, LIGHT.side, LIGHT.layers, gl.RGBA8);
    this.flash = volume(gl, LIGHT.side, LIGHT.layers, gl.RGBA8);
    this.layerFbo = gl.createFramebuffer()!;
    this.fieldProg = createProgram(gl, FULLSCREEN_VERT, FIELD_FRAG, 'cloudField');
    this.lightProg = createProgram(gl, FULLSCREEN_VERT, LIGHT_FRAG, 'cloudLight');
    this.flashProg = createProgram(gl, FULLSCREEN_VERT, FLASH_FRAG, 'cloudFlash');
    this.marchProg = createProgram(gl, FULLSCREEN_VERT, MARCH_FRAG, 'cloudMarch');
    this.resolveProg = createProgram(gl, FULLSCREEN_VERT, RESOLVE_FRAG, 'cloudResolve');
    this.probeProg = createProgram(gl, FULLSCREEN_VERT, PROBE_FRAG, 'cloudProbe');
    this.uField = new UniformCache(gl, this.fieldProg);
    this.uLight = new UniformCache(gl, this.lightProg);
    this.uFlash = new UniformCache(gl, this.flashProg);
    this.uMarch = new UniformCache(gl, this.marchProg);
    this.uResolve = new UniformCache(gl, this.resolveProg);
    this.uProbe = new UniformCache(gl, this.probeProg);
    this.probeTarget = createRenderTarget(gl, PROBES, 1, [
      { internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, filter: gl.NEAREST },
    ]);
    for (let i = 0; i < 4; i++) {
      this.probeBuffers.push(gl.createBuffer()!);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.probeBuffers[i]);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, PROBES * 16, gl.STREAM_READ);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  resize(fullWidth: number, fullHeight: number): void {
    const gl = this.gl;
    for (const t of [...this.raws, ...this.history]) destroyRenderTarget(gl, t);
    this.width = Math.ceil(fullWidth / 2);
    this.height = Math.ceil(fullHeight / 2);
    const colour = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    const depth = { internalFormat: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, filter: gl.NEAREST };
    this.raws = [0, 1].map(() => createRenderTarget(gl, this.width, this.height, [colour, depth]));
    this.history = [
      createRenderTarget(gl, fullWidth, fullHeight, [colour]),
      createRenderTarget(gl, fullWidth, fullHeight, [colour]),
    ];
    this.prev = null;
    this.blank = false;
  }

  /** Another map under the craft: the volumes have to be made anew, but the picture so far still holds. */
  turnMap(turn: Turn): void {
    const p = this.prev;
    if (p) this.prev = { pos: turnPlace(turn, p.pos), right: turn(p.right), up: turn(p.up), forward: turn(p.forward) };
    this.stale = true;
  }

  /** After a jump: forget the picture so far, and make every layer anew. */
  invalidate(): void {
    this.prev = null;
    this.stale = true;
  }

  get fieldTexture(): WebGLTexture {
    return this.field;
  }
  get lightTexture(): WebGLTexture {
    return this.light;
  }
  get flashTexture(): WebGLTexture {
    return this.flash;
  }
  /** The finished clouds: full resolution, rgb light, a what gets through. */
  get colour(): WebGLTexture {
    return this.history[1 - this.write]!.textures[0];
  }
  /** Distance (km) of what is seen, at the march's resolution. */
  get depth(): WebGLTexture {
    return this.raws[0]!.textures[1];
  }

  private bind(unit: number, target: number, tex: WebGLTexture): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(target, tex);
  }

  private layer(tex: WebGLTexture, index: number): void {
    const gl = this.gl;
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, index);
  }

  /** Keeps the volumes up with the craft, the storms and the lightning. */
  /** "gently": only the share of one frame, even if nothing in them is any good yet. */
  private updateVolumes(p: AtmosphereParams, gently: boolean): void {
    const gl = this.gl;
    const jumped = !this.center || Math.hypot(this.center[0] - p.camPos[0], this.center[1] - p.camPos[2]) > 40;
    const all = !gently && (this.stale || jumped);
    this.stale = false;
    this.center = [p.camPos[0], p.camPos[2]];

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.layerFbo);

    gl.useProgram(this.fieldProg);
    gl.viewport(0, 0, FIELD.side, FIELD.side);
    this.bind(0, gl.TEXTURE_3D, p.volumes.shapeTex3D);
    gl.uniform1i(this.uField.loc('uShapeTex'), 0);
    gl.uniform1f(this.uField.loc('uTime'), p.time);
    gl.uniform2f(this.uField.loc('uCenter'), this.center[0], this.center[1]);
    gl.uniform2f(this.uField.loc('uShift'), chart.shift[0], chart.shift[1]);
    gl.uniform2f(this.uField.loc('uWeather'), chart.weather[0], chart.weather[1]);
    const fieldCount = all ? FIELD.layers : FIELD_LAYERS_PER_FRAME;
    for (let i = 0; i < fieldCount; i++) {
      // Neighbouring layers in the same frame, so no seam shows between old and new for long.
      const layer = (this.frame * FIELD_LAYERS_PER_FRAME + i) % FIELD.layers;
      this.layer(this.field, layer);
      gl.uniform1f(this.uField.loc('uLayer'), layer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.useProgram(this.lightProg);
    gl.viewport(0, 0, LIGHT.side, LIGHT.side);
    this.bind(0, gl.TEXTURE_3D, this.field);
    gl.uniform1i(this.uLight.loc('uField'), 0);
    gl.uniform2f(this.uLight.loc('uCenter'), this.center[0], this.center[1]);
    gl.uniform3fv(this.uLight.loc('uKeyDir'), p.key.dir);
    const lightCount = all ? LIGHT.layers : LIGHT_LAYERS_PER_FRAME;
    for (let i = 0; i < lightCount; i++) {
      const layer = (this.frame * LIGHT_LAYERS_PER_FRAME + i) % LIGHT.layers;
      this.layer(this.light, layer);
      gl.uniform1f(this.uLight.loc('uLayer'), layer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // A lightning that has just struck: where its light can go.
    gl.useProgram(this.flashProg);
    gl.uniform1i(this.uFlash.loc('uField'), 0);
    gl.uniform2f(this.uFlash.loc('uCenter'), this.center[0], this.center[1]);
    for (let k = 0; k < MAX_VOLUMETRIC_FLASHES; k++) {
      const f = p.lightning.flashes[k];
      if (!f.active || (f.lit && !all)) continue;
      f.lit = true;
      gl.colorMask(k === 0, k === 1, k === 2, k === 3);
      gl.uniform3fv(this.uFlash.loc('uFrom'), f.pos);
      gl.uniform3fv(this.uFlash.loc('uTo'), f.endPos);
      for (let layer = 0; layer < LIGHT.layers; layer++) {
        this.layer(this.flash, layer);
        gl.uniform1f(this.uFlash.loc('uLayer'), layer);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    gl.colorMask(true, true, true, true);
  }

  render(p: AtmosphereParams): void {
    if (!this.raws[0] || !this.raws[1] || !this.history[0] || !this.history[1]) return;
    const gl = this.gl;
    // Nothing of it shows from farther out; nor below, where there are no more clouds.
    const fade = p.shown * (p.tops.ready ? smoothstep(3300, 1500, p.altKm) : clamp01((300 - p.altKm) / 130)) * clamp01((p.altKm + 175) / 35);
    if (fade <= 0.002) {
      if (!this.blank) {
        this.blank = true;
        for (const h of this.history) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, h!.fbo);
          gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 1]);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.raws[0].fbo);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 1]);
        gl.clearBufferfv(gl.COLOR, 1, [FIELD_REACH, 0, 0, 1]);
      }
      this.prev = null;
      // Coming down from orbit, the volumes are filled a little with every frame, before any of it shows.
      if (p.altKm > 200 && p.altKm < 1100) {
        this.updateVolumes(p, true);
        this.readied += FIELD_LAYERS_PER_FRAME;
        this.frame++;
        this.stale = this.readied < FIELD.layers * 1.1;
      } else {
        this.readied = 0;
        this.stale = true;
      }
      return;
    }

    this.blank = false;
    // From orbit the map of the tops is all it takes; on the way down the volumes are filled a little with
    // every frame, before they are needed.
    if (p.altKm < 1100) {
      this.updateVolumes(p, p.altKm > 460);
      this.readied += FIELD_LAYERS_PER_FRAME;
      if (p.altKm > 460) this.stale = this.readied < FIELD.layers * 1.1;
    } else {
      this.readied = 0;
      this.stale = true;
    }
    this.march(p, fade);
    this.frame++;
  }

  /** Everything once, on a single pixel: a program's first use takes long, and nobody should have to see that. */
  rehearse(p: AtmosphereParams): void {
    const gl = this.gl;
    if (!this.raws[0] || !this.history[0]) return;
    this.updateVolumes(p, true);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, 1, 1);
    this.march(p, 0);
    gl.disable(gl.SCISSOR_TEST);
    this.invalidate();
    this.blank = false;
  }

  private march(p: AtmosphereParams, fade: number): void {
    const gl = this.gl;
    const [jx, jy] = scatter(this.frame);
    const lightning = p.lightning;

    this.raws.reverse();
    const raw = this.raws[0]!;
    const rawBefore = this.raws[1]!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, raw.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.marchProg);
    const m = this.uMarch;
    this.bind(0, gl.TEXTURE_3D, this.field);
    this.bind(1, gl.TEXTURE_3D, p.volumes.shapeTex3D);
    this.bind(2, gl.TEXTURE_3D, p.volumes.curlTex3D);
    this.bind(3, gl.TEXTURE_3D, this.light);
    this.bind(4, gl.TEXTURE_3D, this.flash);
    this.bind(5, gl.TEXTURE_2D, p.volumes.blueNoiseTex2D);
    gl.uniform1i(m.loc('uField'), 0);
    gl.uniform1i(m.loc('uShapeTex'), 1);
    gl.uniform1i(m.loc('uCurlTex'), 2);
    gl.uniform1i(m.loc('uLight'), 3);
    gl.uniform1i(m.loc('uFlashVol'), 4);
    gl.uniform1i(m.loc('uJitterTex'), 5);
    p.tops.bind(m, 6);
    this.bind(8, gl.TEXTURE_2D, p.behind);
    gl.uniform1i(m.loc('uBehind'), 8);
    gl.uniform4f(m.loc('uHaze'), p.key.haze[0], p.key.haze[1], p.key.haze[2], smoothstep(82, 98, p.altKm));
    gl.uniform1f(m.loc('uByPaint'), smoothstep(130, 240, p.altKm));
    gl.uniform1f(m.loc('uReach'), p.tops.ready ? TOPS_REACH : FIELD_REACH);
    gl.uniform1f(m.loc('uByTops'), p.tops.ready ? smoothstep(330, 440, p.altKm) : 0);
    gl.uniform3fv(m.loc('uCamPos'), p.camPos);
    gl.uniform3fv(m.loc('uCamRight'), p.right);
    gl.uniform3fv(m.loc('uCamUp'), p.up);
    gl.uniform3fv(m.loc('uCamForward'), p.forward);
    gl.uniform3fv(m.loc('uCamRelCenter'), p.camRelCenter);
    gl.uniform1f(m.loc('uCeiling'), p.ceiling);
    gl.uniform1f(m.loc('uTanHalfFov'), p.tanHalfFov);
    gl.uniform1f(m.loc('uAspect'), p.aspect);
    gl.uniform2f(m.loc('uRes'), this.width, this.height);
    gl.uniform2f(m.loc('uJitter'), jx, jy);
    gl.uniform1i(m.loc('uFrame'), this.frame);
    gl.uniform1f(m.loc('uFade'), fade);
    gl.uniform3fv(m.loc('uKeyDir'), p.key.dir);
    gl.uniform3fv(m.loc('uKeyLight'), p.key.colour);
    gl.uniform3fv(m.loc('uStain'), p.stain);
    gl.uniform1f(m.loc('uDeep'), 0.85 + 0.15 * Math.sin(p.time * 0.31) * Math.sin(p.time * 0.083 + 1.0));
    gl.uniform1f(m.loc('uTime'), p.time);
    gl.uniform2f(m.loc('uShift'), chart.shift[0], chart.shift[1]);
    gl.uniform1i(m.loc('uFlashOn'), lightning.totalEnergy > 0.004 ? 1 : 0);
    gl.uniform4fv(m.loc('uFlashPos'), lightning.localPosData);
    gl.uniform4fv(m.loc('uFlashEnd'), lightning.localEndData);
    gl.uniform4fv(m.loc('uFlashCol'), lightning.colorPowerData);
    const b = p.being;
    gl.uniform4f(m.loc('uBeing'), b?.at[0] ?? 0, b?.at[1] ?? 0, b?.at[2] ?? 0, b?.presence ?? 0);
    gl.uniform4f(m.loc('uBeingAxis'), b?.along[0] ?? 1, b?.size ?? 1, b?.along[1] ?? 0, b?.time ?? 0);
    gl.uniform4fv(m.loc('uFarPos'), lightning.farPosData);
    gl.uniform4fv(m.loc('uFarCol'), lightning.farColorData);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const target = this.history[this.write]!;
    const past = this.history[1 - this.write]!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.width, target.height);
    gl.useProgram(this.resolveProg);
    const r = this.uResolve;
    this.bind(0, gl.TEXTURE_2D, raw.textures[0]);
    this.bind(1, gl.TEXTURE_2D, raw.textures[1]);
    this.bind(3, gl.TEXTURE_2D, rawBefore.textures[0]);
    gl.uniform1i(r.loc('uLastRaw'), 3);
    gl.uniform2f(r.loc('uLastJitter'), this.lastJitter[0], this.lastJitter[1]);
    this.lastJitter = [jx, jy];
    this.bind(2, gl.TEXTURE_2D, past.textures[0]);
    gl.uniform1i(r.loc('uNow'), 0);
    gl.uniform1i(r.loc('uNowDepth'), 1);
    gl.uniform1i(r.loc('uHistory'), 2);
    gl.uniform2f(r.loc('uRes'), this.width, this.height);
    gl.uniform2f(r.loc('uFull'), target.width, target.height);
    gl.uniform2f(r.loc('uJitter'), jx, jy);
    gl.uniform3fv(r.loc('uCamRight'), p.right);
    gl.uniform3fv(r.loc('uCamUp'), p.up);
    gl.uniform3fv(r.loc('uCamForward'), p.forward);
    const prev = this.prev ?? { pos: p.camPos, right: p.right, up: p.up, forward: p.forward };
    gl.uniform3fv(r.loc('uPrevRight'), prev.right);
    gl.uniform3fv(r.loc('uPrevUp'), prev.up);
    gl.uniform3fv(r.loc('uPrevForward'), prev.forward);
    gl.uniform3fv(r.loc('uMoved'), sub3(p.camPos, prev.pos));
    gl.uniform1f(r.loc('uTanHalfFov'), p.tanHalfFov);
    gl.uniform1f(r.loc('uAspect'), p.aspect);
    gl.uniform1f(r.loc('uRestless'), Math.min(1, lightning.flashDelta * 6));
    gl.uniform1i(r.loc('uFresh'), this.prev ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.write = 1 - this.write;
    this.prev = { pos: [...p.camPos], right: [...p.right], up: [...p.up], forward: [...p.forward] };
  }

  /** The answers to the last probes, in the order they were asked; null until new ones have come. */
  takeAnswers(): { at: Vec3; probe: Probe }[] | null {
    const a = this.answers;
    this.answers = null;
    return a;
  }

  /**
   * Asks what the clouds are like at up to 32 places (world km). The answers come a frame or two
   * later, without making the graphics card wait.
   */
  probe(points: Vec3[], volumes: VolumeTextures, time: number): void {
    const gl = this.gl;
    if (this.probeSync) {
      const status = gl.clientWaitSync(this.probeSync, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.probeSync);
      this.probeSync = null;
      if (status !== gl.WAIT_FAILED) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.probeBuffers[0]);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.probeData);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const d = this.probeData;
        this.answers = this.probeWaiting.map((at, i) => ({
          at,
          probe: { far: d[i * 4], near: d[i * 4 + 1], body: d[i * 4 + 2], veil: d[i * 4 + 3] },
        }));
      }
    }
    if (!this.prev || points.length === 0) return;
    this.probeWaiting = points.slice(0, PROBES).map((p) => [...p] as Vec3);
    this.probeWaiting.forEach((p, i) => this.probePoints.set(p, i * 3));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.probeTarget.fbo);
    gl.viewport(0, 0, PROBES, 1);
    gl.useProgram(this.probeProg);
    this.bind(0, gl.TEXTURE_3D, this.field);
    this.bind(1, gl.TEXTURE_3D, volumes.shapeTex3D);
    this.bind(2, gl.TEXTURE_3D, volumes.curlTex3D);
    gl.uniform1i(this.uProbe.loc('uField'), 0);
    gl.uniform1i(this.uProbe.loc('uShapeTex'), 1);
    gl.uniform1i(this.uProbe.loc('uCurlTex'), 2);
    gl.uniform1f(this.uProbe.loc('uTime'), time);
    gl.uniform2f(this.uProbe.loc('uShift'), chart.shift[0], chart.shift[1]);
    gl.uniform3fv(this.uProbe.loc('uProbes'), this.probePoints);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.probeBuffers.push(this.probeBuffers.shift()!);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.probeBuffers[0]);
    gl.readPixels(0, 0, PROBES, 1, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.probeSync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of [this.field, this.light, this.flash]) gl.deleteTexture(t);
    for (const p of [this.fieldProg, this.lightProg, this.flashProg, this.marchProg, this.resolveProg, this.probeProg]) gl.deleteProgram(p);
    for (const t of this.raws) destroyRenderTarget(gl, t);
    destroyRenderTarget(gl, this.probeTarget);
    for (const h of this.history) destroyRenderTarget(gl, h);
    gl.deleteFramebuffer(this.layerFbo);
    for (const b of this.probeBuffers) gl.deleteBuffer(b);
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

early(FULLSCREEN_VERT, FIELD_FRAG);
early(FULLSCREEN_VERT, LIGHT_FRAG);
early(FULLSCREEN_VERT, FLASH_FRAG);
early(FULLSCREEN_VERT, MARCH_FRAG);
early(FULLSCREEN_VERT, RESOLVE_FRAG);
early(FULLSCREEN_VERT, PROBE_FRAG);
