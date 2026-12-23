// What is out there: Li Jun's two leavings, and what no one left. Each is a small shape met by a ray, in
// linear light, before the glass and the cabin are drawn over it.
//
// They stand in the same air as the clouds: how much of them comes through it, and how much of its glow
// lies in front, is measured in the clouds' own volume. What shines on them, or what a dark hull gives
// back, is looked up there too.

import { FULLSCREEN_VERT, UniformCache, createProgram, early } from '../core/gl';
import { Vec3, clamp, dot3, normalize3 } from '../core/math';
import { getSphericalAltKm } from '../world/atmosphereConfig';
import { FIELD, FIELD_SAMPLE_GLSL } from '../world/cloudField';
import { KeyLight } from '../world/chart';
import { Mouth, turnThrough } from '../world/gate';
import { LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';
import { WorldEntityKind, WorldEntityRenderItem } from '../world/shipState';
import { DROWNED_GLSL, KEY_LIGHT_GLSL } from './atmospherePass';
import { CABIN_FORM_GLSL, GLASS_SPHERE_RADIUS, SHAPES_GLSL } from './cockpitPass';

const KINDS: WorldEntityKind[] = ['uap_orb', 'beacon_lijun', 'cigar', 'triangle', 'empty_pod', 'abyss_origin', 'lantern'];

/** The sphere each is drawn in, in units of its radius (the scissor box comes from it). */
const REACH: Record<string, number> = {
  uap_orb: 30.0,
  beacon_lijun: 1.06,
  cigar: 1.02,
  triangle: 1.6,
  empty_pod: 1.02,
  abyss_origin: 4.7,
  lantern: 1.0,
};

export interface EntityRenderParams {
  camPos: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  tanHalfFov: number;
  aspect: number;
  time: number;
  /** 0..1: how thick the cloud right here is. */
  fogHere: number;
  fieldTex: WebGLTexture;
  lightTex: WebGLTexture;
  shapeTex: WebGLTexture;
  cloudTex: WebGLTexture;
  lightning: LightningSystem;
  entities: WorldEntityRenderItem[];
  /** What falls on things from above. */
  key: KeyLight;
  /** What stands behind everything: the picture of the sky. */
  backTex: WebGLTexture;
  /** The sky at the source's other end, whether it is painted, and which end is on this side. */
  gate: { sky: WebGLTexture; ready: boolean; mouth: Mouth };
  /** The craft's lamp: its direction in the world, and its strength. */
  lamp: { dir: Vec3; level: number };
}

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler3D uLight;
uniform sampler3D uShapeTex;
uniform sampler2D uClouds;     // the finished clouds: light, and what gets through all of them
uniform vec3 uCamPos;
uniform vec3 uCamRight, uCamUp, uCamForward;
uniform float uTanHalfFov, uAspect, uPixel;
uniform float uTime, uAlt, uFogHere;
uniform vec4 uAt;              // from the camera (km), radius
uniform vec4 uAhead;           // the thing's own forward, how much of it is here
uniform vec4 uOver;            // its own up, its clock
uniform float uAccent;
uniform vec4 uLamp;            // xyz where the craft's lamp points, w its strength
uniform vec4 uFlashPos[${MAX_VOLUMETRIC_FLASHES}];   // from the camera, reach
uniform vec4 uFlashCol[${MAX_VOLUMETRIC_FLASHES}];

${FIELD_SAMPLE_GLSL}
${KEY_LIGHT_GLSL}
${DROWNED_GLSL}
${SHAPES_GLSL}

vec3 rayDir() {
  vec2 ndc = vUv * 2.0 - 1.0;
  return normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
}

mat3 ownAxes() {
  vec3 f = normalize(uAhead.xyz);
  vec3 r = normalize(cross(f, uOver.xyz));
  return mat3(r, cross(r, f), f);
}

float thick(vec3 q) {
  vec4 f = fieldAt(q);
  float b = smoothstep(0.0, 6.0, f.x);
  return 0.46 * b * (0.35 + 0.65 * b) + f.w * 0.018 + 0.0024 * exp(-max(q.y - 70.0, 0.0) / 36.0);
}

// What of a thing "d" km away comes through the air, and the air's own light in front of it.
vec4 airTo(vec3 rd, float d) {
  if (uAlt < -150.0) return vec4(0.0, 0.0, 0.0, 1.0);
  float tau = 0.0;
  if (d < 1.5) tau = uFogHere * 0.46 * d;
  else for (int i = 0; i < 14; i++) tau += thick(toLocal(uCamPos + rd * (d * (float(i) + 0.5) / 14.0))) * d / 14.0;
  float through = exp(-tau);
  vec4 all = texture(uClouds, vUv);
  // The march knows the light of the whole ray; the near part of it is in front.
  return vec4(all.rgb * clamp((1.0 - through) / max(1.0 - all.a, 0.02), 0.0, 1.0), through);
}

vec4 stand(vec3 col, float cover, vec3 rd, float d) {
  vec4 a = airTo(rd, d);
  return vec4((col * a.w + a.rgb) * cover, cover);
}

// The steady light at a place: rings and sky above, the glow below. "n" is where the face looks.
vec3 ambient(vec3 q, vec3 n) {
  vec3 L = textureLod(uLight, vec3(q.x, q.z, q.y - ${FIELD.bottom.toFixed(1)}) * FIELD_INV, 0.0).rgb;
  vec3 sky = uKeyLight * L.r * (0.35 + 0.65 * max(dot(n, uKeyDir), 0.0) + 0.35 * max(n.y, 0.0));
  vec3 deep = mix(vec3(0.098, 0.176, 0.206), vec3(0.185, 0.245, 0.415), smoothstep(20.0, -100.0, q.y))
            * L.g * (0.30 + 0.70 * smoothstep(66.0, 0.0, q.y)) * DROWNED(q.y) * (0.5 - 0.5 * n.y);
  return sky + deep + vec3(0.0035, 0.0045, 0.0062);
}

// On a small thing: that, and what the clouds a few kilometres off that way give back.
vec3 daylight(vec3 q, vec3 n) {
  vec3 o = q + n * 7.0;
  float cloud = smoothstep(-3.0, 4.0, fieldAt(o).x);
  return ambient(q, n) + ambient(o, vec3(0.0, 0.35, 0.0)) * (0.35 + 0.65 * cloud);
}

// Lightning on a face: as a matte surface takes it, and as a smooth one gives it back.
void lightning(vec3 p, vec3 n, vec3 v, float gloss, out vec3 matte, out vec3 glint) {
  matte = vec3(0.0);
  glint = vec3(0.0);
  for (int k = 0; k < ${MAX_VOLUMETRIC_FLASHES}; k++) {
    if (uFlashCol[k].w <= 0.01) continue;
    vec3 to = uFlashPos[k].xyz - p;
    float d2 = dot(to, to);
    vec3 l = to / sqrt(max(d2, 1e-6));
    float r = uFlashPos[k].w;
    vec3 e = uFlashCol[k].rgb * uFlashCol[k].w / (1.0 + d2 / (r * r * 0.10));
    matte += e * (max(dot(n, l), 0.0) + 0.12);
    glint += e * pow(max(dot(n, normalize(l + v)), 0.0), gloss);
  }
}

// What a mirror at a place would show: the clouds around, marched coarsely, and the sky over them.
vec3 mirrored(vec3 p, vec3 dir) {
  vec3 light = vec3(0.0);
  float through = 1.0, t = 1.0;
  for (int i = 0; i < 16; i++) {
    float ds = 1.6 + t * 0.32;
    vec3 q = toLocal(p + dir * (t + ds * 0.5));
    if (q.y > 104.0 || q.y < ${FIELD.bottom.toFixed(1)}) break;
    float k = exp(-thick(q) * ds);
    vec3 n = normalize(-dir + vec3(0.0, 0.6, 0.0));
    vec3 lit = ambient(q, n) * 0.9;
    for (int f = 0; f < ${MAX_VOLUMETRIC_FLASHES}; f++) {
      if (uFlashCol[f].w <= 0.01) continue;
      vec3 to = uCamPos + uFlashPos[f].xyz - (p + dir * t);
      float r = uFlashPos[f].w;
      lit += uFlashCol[f].rgb * uFlashCol[f].w * 0.55 / (1.0 + dot(to, to) / (r * r * 0.08));
    }
    light += lit * through * (1.0 - k);
    through *= k;
    t += ds;
  }
  return light + vec3(0.004, 0.005, 0.008) * through;
}

vec3 hash33(vec3 p) {
  uvec3 v = uvec3(ivec3(p) + 8192);
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3(v >> 8u) / 16777215.0;
}
float noise3(vec3 p) { return textureLod(uShapeTex, p * 0.031, 0.0).g * 0.6 + textureLod(uShapeTex, p * 0.13, 0.0).g * 0.4; }

float sdRoundBox(vec3 p, vec3 b, float r) { return sdBox(p, b) - r; }

// The craft's own lamp on something close by.
vec3 lampOn(vec3 p, vec3 n) {
  if (uLamp.w <= 0.0) return vec3(0.0);
  float d = length(p);
  vec3 l = p / max(d, 1e-6);
  float cone = smoothstep(0.80, 0.975, dot(l, uLamp.xyz));
  return vec3(1.0, 0.96, 0.88) * uLamp.w * cone * max(dot(n, -l), 0.0) * 0.010 / (d * d + 0.0009);
}
`;

// ---- a light that keeps beside the glass --------------------------------------------------------------
// Rain does not wet it. Mist takes some of its light.
const ORB = `${HEAD}
void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  if (along <= 0.0) discard;
  vec3 off = uAt.xyz - rd * along;
  float b = length(off) / R;
  float px = along * uPixel / R;
  float here = uAhead.w * uAccent;
  vec4 a = airTo(rd, along);
  vec3 tint = vec3(1.0, 0.975, 0.930);

  // A light among lights: whatever flares up around it, it is the brighter. (Or lightning would show a ball.)
  float around = 0.0;
  for (int k = 0; k < ${MAX_VOLUMETRIC_FLASHES}; k++) {
    vec3 to = uFlashPos[k].xyz;
    float reach = uFlashPos[k].w;
    around += uFlashCol[k].w / (1.0 + dot(to, to) / (reach * reach * 0.10));
  }
  float outshine = 1.0 + 1.5 * around;

  // It has no skin: the light is thickest within, more than an eye can take in, and thins out to where it ends;
  // there the light it throws into the air takes over, without a border. (Even and grey-white, with a border,
  // it was a frosted lamp.)
  float disc = smoothstep(1.0 + px, 1.0 - px, b);
  vec3 col = vec3(0.0);
  float body = 0.0;
  if (disc > 0.0) {
    float mu = sqrt(max(0.0, 1.0 - b * b));
    vec3 n = normalize(rd * along - rd * mu * R - uAt.xyz);
    float stir = noise3(n * 5.0 + vec3(0.0, uOver.w * 0.22, 0.0)) - 0.5;
    body = disc * 0.95 * pow(mu, 1.2);
    col = tint * (0.10 + 2.7 * pow(mu, 1.6) * (1.0 + 0.40 * stir));
  }
  // Its light in the mist, and in the eye.
  float r = max(b, 1.0);
  float glow = (0.030 + 0.42 * uFogHere) * 0.30 / r + 0.16 * exp(-(r - 1.0) * 2.6) + 0.045 * exp(-(r - 1.0) * 0.55);
  glow *= smoothstep(30.0, 12.0, b) * mix(1.0, disc > 0.0 ? b * b : 1.0, 0.6);
  float cover = body * uAhead.w;
  fragColor = vec4(a.rgb * cover + (col * disc + tint * glow) * outshine * here * a.w, cover);
}
`;

// ---- Li Jun's relay -----------------------------------------------------------------------------------
const RELAY = `${HEAD}
const vec3 STROBE_LOCAL = vec3(0.196, 0.305, 0.055);
const vec3 STROBE_OTHER = vec3(-0.196, -0.330, -0.040);   // its twin on the other side

float stroke(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a, ap = p - a;
  return length(ap - ab * clamp(dot(ap, ab) / dot(ab, ab), 0.0, 1.0));
}
// The number it was given at the works, as a stencil leaves it. One unit high.
float number02(vec2 p) {
  vec2 o = p - vec2(-0.36, 0.0);
  float zero = abs(length(max(abs(o) - vec2(0.05, 0.27), 0.0)) - 0.19);
  zero = max(zero, 0.062 - abs(o.x));                                         // the bridges of the stencil
  vec2 q = p - vec2(0.36, 0.0);
  float two = min(min(stroke(q, vec2(-0.24, 0.25), vec2(-0.13, 0.43)), stroke(q, vec2(-0.05, 0.46), vec2(0.13, 0.42))),
              min(stroke(q, vec2(0.23, 0.27), vec2(0.17, 0.05)), min(stroke(q, vec2(0.17, 0.05), vec2(-0.22, -0.46)), stroke(q, vec2(-0.12, -0.46), vec2(0.25, -0.46)))));
  return min(zero, two) - 0.058;
}
// What the metal looks like at a place: colour, and in w how bright it is worn.
vec4 plate(vec3 q, float px) {
  float r = length(q.xz), a = atan(q.z, q.x);
  float wear = noise3(q * 34.0), broad = noise3(q * 7.0 + 3.1);
  vec3 c = mix(vec3(0.120, 0.117, 0.112), vec3(0.060, 0.058, 0.058), clamp(0.9 * wear + 0.5 * broad - 0.35, 0.0, 1.0));
  float bright = 0.0;
  bool rim = r > 0.232;
  if (!rim && abs(q.y) < 0.44) {
    // Between the ribs: old white paint, gone at the edges, and the number on two sides.
    float lane = abs(abs(q.y) - 0.12);
    float paint = smoothstep(0.082, 0.070, lane) * smoothstep(0.34, 0.52, 0.55 * wear + 0.45 * broad + 0.10);
    c = mix(c, vec3(0.44, 0.43, 0.40) * (0.80 + 0.3 * wear), 0.82 * paint);
    bool upper = q.y > 0.0;
    float turn = a - (upper ? 2.45 : -1.45);                       // where neither the ice nor the boxes sit
    turn -= 6.2831853 * floor(turn / 6.2831853 + 0.5);
    float ink = smoothstep(px / 0.105, -px / 0.105, number02(vec2(-turn * 0.196, q.y - (upper ? 0.12 : -0.12)) / 0.105));
    c = mix(c, vec3(0.040, 0.038, 0.040), ink * paint * 0.94);
    // Panels, and a painted ring of warning.
    float seams = min(abs(fract(a * 6.0 / 6.2831853 + 0.21) - 0.5) * 6.2831853 / 6.0 * 0.196, abs(abs(q.y) - 0.395));
    c *= mix(0.35, 1.0, smoothstep(0.0, 0.0028 + px, seams));
    float ring = smoothstep(0.016, 0.013, abs(q.y + 0.355));
    c = mix(c, mix(vec3(0.33, 0.17, 0.035), vec3(0.03), step(0.5, fract(a * 11.0 / 6.2831853 + q.y * 14.0))), ring * smoothstep(0.30, 0.5, wear + 0.15));
  }
  // Bolts around the ribs.
  float nearest = min(abs(q.y - 0.24), min(abs(q.y), abs(q.y + 0.24)));
  if (rim || nearest < 0.045) {
    vec2 bolt = vec2((fract(a * 24.0 / 6.2831853) - 0.5) * 6.2831853 / 24.0 * r, min(abs(nearest - 0.018), abs(r - 0.250)));
    float head = smoothstep(0.0075 + px, 0.0065, length(bolt));
    c = mix(c, vec3(0.19, 0.185, 0.175), head * 0.8);
    c *= mix(1.0, 0.45, smoothstep(0.012, 0.0085, length(bolt)) * (1.0 - head));
    bright = max(bright, 0.5 * head);
  }
  // Scratched to the bare metal, mostly along the way it flew.
  float scratch = smoothstep(0.90, 0.97, noise3(vec3(a * 26.0, q.y * 3.0, r * 9.0))) + smoothstep(0.93, 0.985, noise3(vec3(q.x * 90.0 + q.y * 30.0, q.z * 14.0, 4.0)));
  c = mix(c, vec3(0.27, 0.262, 0.25), 0.55 * clamp(scratch, 0.0, 1.0));
  return vec4(c, max(bright, 0.6 * clamp(scratch, 0.0, 1.0)));
}

vec2 mapBeacon(vec3 q) {
  float body = sdCylinderY(q, 0.185, 0.43) - 0.012;
  float capTop = sdCylinderY(q - vec3(0.0, 0.44, 0.0), 0.135, 0.055) - 0.010;
  float capBot = sdCylinderY(q - vec3(0.0, -0.44, 0.0), 0.145, 0.050) - 0.010;
  float metal = min(body, min(capTop, capBot));

  float r1 = sdOctagonY(q - vec3(0.0,  0.24, 0.0), 0.275, 0.032) - 0.006;
  float r2 = sdOctagonY(q - vec3(0.0,  0.00, 0.0), 0.285, 0.036) - 0.006;
  float r3 = sdOctagonY(q - vec3(0.0, -0.24, 0.0), 0.275, 0.032) - 0.006;
  metal = min(metal, min(r1, min(r2, r3)));

  float podA = sdRoundBox(q - vec3(0.21, 0.10, 0.0), vec3(0.045, 0.11, 0.075), 0.008);
  float podB = sdRoundBox(q - vec3(-0.21, -0.10, 0.0), vec3(0.045, 0.11, 0.075), 0.008);
  metal = min(metal, min(podA, podB));

  float antBase = sdCylinderY(q - vec3(0.04, 0.51, 0.02), 0.026, 0.045);
  float ant1 = sdCapsule(q, vec3(0.04, 0.52, 0.02), vec3(0.11, 0.76, -0.04), 0.011);
  float ant2 = sdCapsule(q, vec3(0.11, 0.76, -0.04), vec3(0.28, 0.94, -0.14), 0.0075);
  metal = min(metal, min(antBase, min(ant1, ant2)));

  float d = metal;
  float matId = 1.0;

  // Frosted ammonia-ice crystalline crust on windward upper shoulder & ribs
  if (q.x > -0.12 && q.z > -0.12 && q.y > -0.34 && q.y < 0.52) {
    float fn = noise3(q * 9.5 + vec3(2.3, 1.1, 4.7)) * 0.65 + noise3(q * 21.0) * 0.35;
    float frostHull = sdCapsule(q, vec3(0.10, -0.20, 0.10), vec3(0.08, 0.38, 0.12), 0.145) - (fn - 0.45) * 0.085;
    float frostRib = sdCylinderY(q - vec3(0.07, 0.24, 0.07), 0.245 + (fn - 0.5) * 0.07, 0.048);
    float frost = min(frostHull, frostRib);
    if (frost < d) {
      d = frost;
      matId = 2.0;
    }
  }

  // ONE small, rugged recessed warm-amber navigation strobe LED on side bulkhead
  float led = min(length(q - STROBE_LOCAL), length(q - STROBE_OTHER)) - 0.024;
  if (led < d) {
    d = led;
    matId = 3.0;
  }

  return vec2(d, matId);
}


void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  if (along <= 0.0) discard;
  float dist = length(uAt.xyz);
  float here = uAhead.w;
  mat3 axes = ownAxes();
  // Of its two lamps the one that is towards us.
  vec3 lampA = axes * (STROBE_LOCAL * R), lampB = axes * (STROBE_OTHER * R);
  vec3 lampAt = uAt.xyz + (dot(lampA, uAt.xyz) < dot(lampB, uAt.xyz) ? lampA : lampB);
  vec3 amber = vec3(1.0, 0.44, 0.10);

  // From far off, a spark that blinks twice.
  vec3 spark = vec3(0.0);
  float la = dot(lampAt, rd);
  float miss = length(lampAt - rd * la) / max(la, 1e-5);
  float eye = max(uPixel * 1.1, 0.0009);
  if (la > 0.0 && miss < 0.02) {
    float size = 1.0 / (1.0 + pow(dist / 0.4, 1.2));
    spark = amber * (exp(-miss * miss / (eye * eye)) * 2.6 + exp(-miss / 0.0032) * 0.20) * (0.05 + uAccent)
          * mix(1.0, 0.9, size) * smoothstep(110.0, 20.0, dist);
  }
  vec4 far = airTo(rd, dist);

  vec3 col = vec3(0.0);
  float cover = 0.0;
  float bound = R * 1.06;
  vec3 off = uAt.xyz - rd * along;
  float h2 = bound * bound - dot(off, off);
  if (h2 > 0.0) {
    float t = max(0.0, along - sqrt(h2)), end = along + sqrt(h2);
    vec2 hit = vec2(1.0, 0.0);
    vec3 q = vec3(0.0);
    for (int i = 0; i < 48; i++) {
      q = (rd * t - uAt.xyz) * axes / R;
      hit = mapBeacon(q);
      if (hit.x < 0.0016 || t > end) break;
      t += max(hit.x, 0.004) * R;
    }
    if (t <= end && hit.x < 0.004) {
      const vec2 e = vec2(0.0025, -0.0025);
      vec3 n = axes * normalize(e.xyy * mapBeacon(q + e.xyy).x + e.yyx * mapBeacon(q + e.yyx).x + e.yxy * mapBeacon(q + e.yxy).x + e.xxx * mapBeacon(q + e.xxx).x);
      vec3 p = rd * t;
      vec3 w = toLocal(uCamPos + uAt.xyz);
      vec3 matte, glint;
      bool ice = hit.y > 1.5 && hit.y < 2.5;
      lightning(p, n, -rd, ice ? 24.0 : 60.0, matte, glint);
      vec3 light = daylight(w, n) * 1.3 + matte * 0.8 + lampOn(p, n);
      // Its own strobe on its own side.
      vec3 toLamp = lampAt - p;
      float dl = length(toLamp) / R;
      light += amber * uAccent * 0.10 * (0.25 + 0.75 * max(dot(n, normalize(toLamp)), 0.0)) / (0.02 + dl * dl * 3.0);
      if (hit.y > 2.5) col = amber * (0.10 + 3.2 * uAccent);
      else if (ice) {
        float grain = noise3(q * 60.0);
        col = vec3(0.62, 0.66, 0.70) * (0.72 + 0.5 * grain) * light + glint * 0.10;
      } else {
        vec4 metal = plate(q, uPixel * t / R);
        // Bare metal gives the lamp back where it faces it, and hardly at all beside.
        col = metal.rgb * (light - 0.30 * lampOn(p, n)) + glint * (0.14 + 0.5 * metal.w) + lampOn(p, n) * (0.05 + 0.30 * metal.w) * pow(max(dot(n, -rd), 0.0), 9.0);
      }
      cover = here;
    }
  }
  vec4 body = stand(col, cover, rd, dist);
  fragColor = vec4(body.rgb + spark * here * far.w * (1.0 - cover * 0.7), body.a);
}
`;

// ---- a hull with nothing on it, where the storm turns ---------------------------------------------------
const CIGAR = `${HEAD}
float hull(vec3 q) {
  // Longer than any ship, thinnest at its ends.
  float x = abs(q.z);
  float r = 0.118 * sqrt(max(0.0, 1.0 - pow(x / 0.90, 3.4)));
  return (length(q.xy) - r) * 0.72 + max(0.0, x - 0.90);
}
void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  vec3 off = uAt.xyz - rd * along;
  float h2 = R * R * 1.04 - dot(off, off);
  if (h2 <= 0.0 || along + sqrt(h2) <= 0.0) discard;
  mat3 axes = ownAxes();
  float t = max(0.0, along - sqrt(h2)), end = along + sqrt(h2);
  vec3 q = vec3(0.0);
  float d = 1.0, closest = 1e9;
  for (int i = 0; i < 64; i++) {
    q = (rd * t - uAt.xyz) * axes / R;
    d = hull(q);
    closest = min(closest, d * R / max(t * uPixel, 1e-6));
    if (d < 0.0006 || t > end) break;
    t += max(d, 0.002) * R;
  }
  float cover = d < 0.002 ? 1.0 : smoothstep(1.0, 0.0, closest);
  if (cover <= 0.0) discard;
  const vec2 e = vec2(0.002, -0.002);
  vec3 n = axes * normalize(e.xyy * hull(q + e.xyy) + e.yyx * hull(q + e.yyx) + e.yxy * hull(q + e.yxy) + e.xxx * hull(q + e.xxx));
  vec3 p = rd * min(t, end);
  // Black, and smooth as water: what little it shows is the storm around it. The lamp finds nothing.
  float facing = clamp(dot(n, -rd), 0.0, 1.0);
  float fresnel = 0.030 + 0.97 * pow(1.0 - facing, 5.0);
  vec3 col = mirrored(uCamPos + p, reflect(rd, n)) * fresnel * 0.85 + ambient(toLocal(uCamPos + p), n) * 0.006;
  fragColor = stand(col, cover * uAhead.w, rd, length(p));
}
`;

// ---- three lights that keep their distance ------------------------------------------------------------
const TRIANGLE = `${HEAD}
const vec2 A = vec2(0.0, 0.86), B = vec2(-0.745, -0.43), C = vec2(0.745, -0.43);
float edges(vec2 p) {
  // Signed distance to a triangle with its corners cut a little round.
  float d = -1e9;
  d = max(d, dot(p - A, normalize(vec2(0.866, 0.5))));
  d = max(d, dot(p - A, normalize(vec2(-0.866, 0.5))));
  d = max(d, dot(p - B, vec2(0.0, -1.0)));
  return max(d, length(p) - 0.80);
}
void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  if (along <= 0.0) discard;
  mat3 axes = ownAxes();
  vec3 o = -uAt.xyz * axes / R, d = rd * axes;
  float dist = length(uAt.xyz);
  float px = dist * uPixel / R;
  float cover = 0.0;
  float th = 1e9;
  vec3 n = vec3(0.0);
  // A slab: the face towards us, and the edge.
  const float H = 0.055;
  float face = d.y > 0.0 ? -H : H;
  if (abs(d.y) > 1e-4) {
    float t = (face - o.y) / d.y;
    if (t > 0.0) {
      vec2 p = o.xz + d.xz * t;
      float s = edges(p);
      cover = smoothstep(px, -px, s);
      th = t;
      n = vec3(0.0, sign(face), 0.0);
    }
  }
  for (int i = 0; i < 14; i++) {
    // The rim, by looking for the ray inside the slab.
    float t = mix((-H - o.y) / d.y, (H - o.y) / d.y, (float(i) + 0.5) / 14.0);
    vec2 p = o.xz + d.xz * t;
    float s = edges(p);
    if (t > 0.0 && s < 0.0) { cover = 1.0; if (t < th) { th = t; n = normalize(vec3(p.x, 0.0, p.y)); } }
  }
  vec3 w = toLocal(uCamPos + uAt.xyz);
  vec3 nw = axes * n;
  vec3 matte, glint;
  lightning(uAt.xyz, nw, -rd, 40.0, matte, glint);
  vec3 col = 0.010 * (ambient(w, nw) + matte) + glint * 0.004;

  // The lights: dim, warm, set into the underside.
  vec3 lights = vec3(0.0);
  vec3 lens = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    vec2 c = (k == 0 ? A : k == 1 ? B : C) * 0.74;
    vec3 at = uAt.xyz + axes * vec3(c.x, -H, c.y) * R;
    float a = dot(at, rd);
    float miss = length(at - rd * a) / a;
    float size = max(0.060 * R / dist, uPixel * 0.9);
    float below = smoothstep(-0.02, 0.10, d.y);
    lens += (exp(-miss * miss / (size * size)) * 1.5 + exp(-miss / (size * 3.2)) * 0.16) * (0.25 + 0.75 * below);
  }
  lights = vec3(1.0, 0.80, 0.56) * lens * (0.55 + 1.6 * uAccent);
  vec4 body = stand(col, cover * uAhead.w, rd, dist);
  vec4 a = airTo(rd, dist);
  fragColor = vec4(body.rgb + lights * uAhead.w * a.w, body.a);
}
`;

// ---- the empty pod ------------------------------------------------------------------------------------
// The same craft as one's own (the same form, from cockpitPass.ts), seen from outside, with its seat.
const POD = `${HEAD}
const float uThrottle = 0.30;
const float uBook = 1.0;
${CABIN_FORM_GLSL}
uniform float uOwn;            // whose lights: 0 amber, 1 the green of one's own

vec2 inside(vec3 p) {
  vec2 res = mapInterior(p);
  float pan = sdRoundBox(p - vec3(0.0, -0.705, 0.10), vec3(0.200, 0.018, 0.200), 0.024);
  float post = sdCylinderY(p - vec3(0.0, -0.785, 0.12), 0.050, 0.075);
  // Its back leans a little.
  vec3 b = p - vec3(0.0, -0.385, 0.335);
  b = vec3(b.x, b.y * 0.978 + b.z * 0.208, b.z * 0.978 - b.y * 0.208);
  float back = sdRoundBox(vec3(b.x * (1.0 + 0.30 * smoothstep(-0.10, 0.30, b.y)), b.yz), vec3(0.182, 0.275, 0.016), 0.022) * 0.85;
  back = max(back, -(length(b * vec3(1.0, 0.62, 1.0) - vec3(0.0, 0.02, -0.30)) - 0.292));
  float head = sdRoundBox(b - vec3(0.0, 0.392, -0.008), vec3(0.082, 0.040, 0.014), 0.026);
  head = min(head, sdBox(vec3(abs(b.x) - 0.040, b.y - 0.32, b.z), vec3(0.006, 0.05, 0.006)));
  // The straps hang where they were let go.
  float s = abs(p.x) - 0.085;
  vec3 st = vec3(s - 0.030 * sin(p.y * 7.0), b.y - 0.03, b.z + 0.046 + 0.012 * sin(p.y * 9.0));
  float strap = sdBox(st, vec3(0.019, 0.235, 0.0025)) * 0.8;
  float seat = min(min(pan, post), min(min(back, head), strap));
  if (seat < res.x) res = vec2(seat, 9.0);
  return res;
}

void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  if (along <= -R) discard;
  float dist = length(uAt.xyz);
  float here = uAhead.w;
  mat3 axes = ownAxes();
  vec3 lit = mix(vec3(1.0, 0.40, 0.085), vec3(0.10, 0.92, 0.40) * 0.8, uOwn);
  float alive = 0.40 + 0.60 * uAccent;

  vec3 spark = vec3(0.0);
  float miss = length(uAt.xyz - rd * along) / max(along, 1e-5);
  if (along > 0.0 && dist > 0.06 && miss < 0.02) {
    float eye = max(uPixel * 1.1, 0.0009);
    spark = lit * (exp(-miss * miss / (eye * eye)) * 0.9 + exp(-miss / 0.0030) * 0.08) * alive * smoothstep(0.06, 0.6, dist) * smoothstep(90.0, 20.0, dist);
  }

  vec3 off = uAt.xyz - rd * along;
  float h2 = R * R - dot(off, off);
  if (h2 <= 0.0) {
    if (dot(spark, spark) < 1e-8) discard;
    fragColor = vec4(spark * here * airTo(rd, dist).w, 0.0);
    return;
  }
  // In its own frame, in metres from where its pilot's eye would be.
  float M = SPHERE_R / R;
  vec3 o = -uAt.xyz * axes * M, d = rd * axes;
  o = vec3(o.xy, -o.z) + SPHERE_CENTER;
  d = vec3(d.xy, -d.z);
  float h = sqrt(h2);
  float t0 = max(0.0, along - h) * M, t1 = (along + h) * M;
  vec3 inv = 1.0 / (d + vec3(1e-6));
  vec3 b0 = (vec3(-0.80, -1.02, -1.08) - o) * inv, b1 = (vec3(0.80, 0.08, 0.62) - o) * inv;
  vec3 lo = min(b0, b1), hi = max(b0, b1);
  float t = max(t0, max(lo.x, max(lo.y, lo.z))), end = min(t1, min(hi.x, min(hi.y, hi.z)));
  float eps = max(0.0010, dist * M * uPixel * 0.35);

  vec3 w = toLocal(uCamPos + uAt.xyz);
  vec3 col = vec3(0.0);
  float cover = 0.0, seen = 1e9;
  vec2 hit = vec2(1.0, 0.0);
  vec3 q = vec3(0.0);
  if (t < end) {
    for (int i = 0; i < 72; i++) {
      q = o + d * t;
      hit = inside(q);
      if (hit.x < eps || t > end) break;
      t += max(hit.x * 0.92, 0.0015);
    }
    if (t <= end && hit.x < eps * 2.0) {
      seen = t;
      const vec2 e = vec2(0.0018, -0.0018);
      vec3 nl = normalize(e.xyy * inside(q + e.xyy).x + e.yyx * inside(q + e.yyx).x + e.yxy * inside(q + e.yxy).x + e.xxx * inside(q + e.xxx).x);
      vec3 n = axes * vec3(nl.xy, -nl.z);
      float corner = clamp(inside(q + nl * 0.06).x / 0.06, 0.0, 1.0) * 0.65 + 0.35;
      vec3 matte, glint;
      vec3 p = rd * (t / M);
      lightning(p, n, -rd, 30.0, matte, glint);
      vec3 light = (daylight(w, n) * 1.0 + matte * 0.7) * corner + lampOn(p, n) * 0.8;
      // Two screens and the little planet light the seat.
      for (int k = 0; k < 3; k++) {
        vec3 at = k == 0 ? vec3(-0.330, -0.440, -0.868) : k == 1 ? vec3(0.330, -0.440, -0.868) : HOLO_POS;
        vec3 to = at - q;
        float dd = dot(to, to);
        to /= sqrt(dd);
        float facing = k == 2 ? 0.75 : clamp(dot(-to, vec3(k == 0 ? 0.28 : -0.28, 0.44, 0.853)) * 1.3, 0.0, 1.0);
        light += lit * alive * (k == 2 ? 0.110 : 0.200) * facing * (0.16 + 0.84 * max(dot(nl, to), 0.0)) * corner / (0.055 + dd);
      }
      if (hit.y > 6.5 && hit.y < 8.5) {
        // The same instruments, turned low.
        vec3 qw = toWingLocal(q, sign(q.x));
        vec2 uv = vec2(qw.x / 0.130, -(qw.z - 0.004) / 0.054);
        float edge = max(abs(uv.x), abs(uv.y));
        float row = floor((uv.y + 1.0) * 4.5);
        float len = fract(sin(row * 12.9898 + sign(q.x) * 3.1) * 43758.5);
        float line = step(abs(fract((uv.y + 1.0) * 4.5) - 0.5), 0.16) * step(uv.x + 0.86, 0.25 + 1.4 * len) * step(-0.86, uv.x);
        float trace = exp(-abs(uv.y - 0.10 - 0.22 * sin(uv.x * 6.0 + uOver.w * 0.6)) * 26.0);
        col = lit * alive * (0.090 + 0.85 * line * step(edge, 0.88) + 0.9 * trace * step(edge, 0.88) + 0.5 * step(0.90, edge) * step(edge, 0.97));
      } else {
        vec3 skin = hit.y > 19.5 ? (hit.y > 21.5 ? vec3(0.20, 0.02, 0.015) : hit.y > 20.5 ? vec3(0.34, 0.29, 0.22) : vec3(0.085, 0.045, 0.026))
                  : hit.y > 8.5 ? vec3(0.085, 0.078, 0.072) : vec3(0.050, 0.052, 0.056);
        col = skin * (0.80 + 0.4 * noise3(q * 23.0)) * light + glint * 0.05;
      }
      cover = 1.0;
    }
  }
  // The planet over its console.
  vec3 oh = o - HOLO_POS;
  float hb = dot(oh, d), hh = hb * hb - dot(oh, oh) + 0.0072;
  if (hh > 0.0 && -hb < seen) {
    float g = sqrt(hh);
    float rim = pow(1.0 - g / 0.0849, 2.0);
    vec3 a = (oh + d * (-hb - g)) / 0.0849;
    float grid = smoothstep(0.90, 1.0, abs(cos(a.y * 9.4))) * 0.5 + smoothstep(0.93, 1.0, abs(cos(atan(a.x, a.z) * 4.0))) * 0.5;
    col += lit * alive * (0.06 + 0.55 * rim + 0.30 * grid);
    cover = max(cover, 0.22);
  }

  // Its glass: thin, and only seen where it gives something back, or where ice has caught on it.
  vec3 p0 = rd * (t0 / M);
  vec3 ng = normalize(p0 - uAt.xyz);
  float facing = clamp(dot(ng, -rd), 0.0, 1.0);
  float fresnel = 0.035 + 0.965 * pow(1.0 - facing, 5.0);
  vec3 matte, glint;
  lightning(p0, ng, -rd, 420.0, matte, glint);
  vec3 lg = ng * axes;
  float ice = smoothstep(0.50, 0.70, noise3(lg * 19.0) * 0.6 + noise3(lg * 57.0) * 0.4 + 0.10 * smoothstep(0.1, -0.9, lg.y) - 0.06 * lg.z);
  vec3 glass = (daylight(w, reflect(rd, ng)) * 1.1 + matte * 0.10) * fresnel + glint * 0.8;
  glass += daylight(w, ng) * vec3(0.56, 0.62, 0.68) * ice * 0.30 + lit * alive * 0.010 * ice;
  // One's own lamp, small and round in the middle of it, and on the rime.
  glass += lampOn(p0, ng) * (vec3(0.50, 0.54, 0.58) * ice * 0.030 + 9.0 * pow(facing, 5200.0));
  // The far side of the glass gives back the console.
  vec3 far = normalize(rd * (t1 / M) - uAt.xyz) * axes;
  glass += lit * alive * 0.007 * (pow(1.0 - clamp(dot(axes * far, rd), 0.0, 1.0), 2.0) + 0.15) * smoothstep(0.2, 0.9, far.z) * (1.0 - cover);
  float veil = clamp(fresnel * 0.55 + ice * 0.26, 0.0, 0.7);
  col = col * (1.0 - veil) + glass;
  cover = max(cover, veil);
  cover *= smoothstep(0.0, 0.05, facing);
  vec4 body = stand(col / max(cover, 0.02), cover * here, rd, dist);
  fragColor = vec4(body.rgb + spark * here * (1.0 - cover), body.a);
}
`;

// ---- the source ---------------------------------------------------------------------------------------
// A ball of another sky. A ray that goes in comes out at the other end, there; one that only passes by
// is bent, and so what stands behind the ball is seen drawn round it. The nearer one is, the less is
// turned aside, till at its edge there is no edge, only the other place.
const SOURCE = `${HEAD}
uniform highp samplerCube uThere;
uniform sampler2D uBack;       // what is behind it, on this side
uniform mat3 uTurn;            // from directions here to directions there
uniform float uLantern;        // someone's lamp there, and where it is
uniform vec3 uLanternAt;

void main() {
  vec3 rd = rayDir();
  float R = uAt.w;
  float along = dot(uAt.xyz, rd);
  if (along <= 0.0) discard;
  float dist = length(uAt.xyz);
  vec3 off = rd * along - uAt.xyz;       // from its centre to the ray, square to the ray
  float b = length(off) / R;
  if (b > 4.6) discard;
  float here = uAhead.w;
  float px = along * uPixel / R;
  vec3 side = off / max(length(off), 1e-6);
  float strength = 1.0 - exp(-(dist / R - 1.0) * 1.15);

  float cover = smoothstep(1.0 + px, 1.0 - px, b);
  vec3 col = vec3(0.0);
  if (cover > 0.0) {
    float x = clamp(b, 0.0, 0.9997);
    float turn = strength * (1.18 * x + 0.60 * x * x * x / sqrt(1.0 - x * x));
    vec3 d = uTurn * (rd * cos(turn) - side * sin(turn));
    // Near the rim the whole sky is pressed into a line: its mean is what is seen of it.
    float squeeze = (1.18 + 1.8 * x * x / pow(1.0 - x * x, 1.5)) * strength * px + uPixel;
    col = textureLod(uThere, d, clamp(log2(squeeze / (1.5708 / 1024.0)), 0.0, 9.0)).rgb;
    float q = dot(d - uLanternAt, d - uLanternAt);
    float eye = max(0.0017, squeeze * 0.75);
    col += vec3(1.0, 0.44, 0.10) * uLantern * (exp(-q / (eye * eye)) * 1.6 * min(1.0, 0.0034 / eye) + exp(-sqrt(q) / 0.010) * 0.05);
  }

  // Past it, light falls towards it: what is seen at a place comes from further in, or from across. Right in
  // front of it there is little of that; and what lies outside the picture is not known, so it stays as it is.
  vec3 bent = vec3(0.0);
  float reach = 0.0;
  if (cover < 1.0) {
    float turn = 1.02 * strength * R / (dist * b * b);
    vec3 d = rd * cos(turn) - side * sin(turn);
    float ahead = dot(d, uCamForward);
    vec2 at = vec2(dot(d, uCamRight) / uAspect, dot(d, uCamUp)) / max(ahead, 0.05) / uTanHalfFov * 0.5 + 0.5;
    vec2 inside = min(at, 1.0 - at);
    reach = smoothstep(4.6, 2.2, b) * step(0.05, ahead) * smoothstep(0.0, 0.12, min(inside.x, inside.y)) * (1.0 - cover);
    bent = textureLod(uBack, clamp(at, 0.002, 0.998), 0.0).rgb;
  }
  fragColor = vec4(col * cover + bent * reach, cover + reach) * here;
}
`;

// ---- a lamp a long way ahead, that blinks twice ---------------------------------------------------------
const LANTERN = `${HEAD}
void main() {
  vec3 rd = rayDir();
  float dist = length(uAt.xyz);
  vec3 to = uAt.xyz / dist;
  float miss = length(rd - to);
  if (dot(rd, to) <= 0.0 || miss > 0.03) discard;
  float eye = max(uPixel * 1.3, 0.0010);
  vec3 col = vec3(1.0, 0.44, 0.10) * (exp(-miss * miss / (eye * eye)) * 2.8 + exp(-miss / 0.0042) * 0.13) * (0.16 + uAccent);
  fragColor = vec4(col * uAhead.w * texture(uClouds, vUv).a, 0.0);
}
`;

const SOURCES: Record<string, string> = {
  uap_orb: ORB,
  beacon_lijun: RELAY,
  cigar: CIGAR,
  triangle: TRIANGLE,
  empty_pod: POD,
  abyss_origin: SOURCE,
  lantern: LANTERN,
};

/** Seen from the upper mouth: against the giant's night, a little inside its edge. */
const LANTERN_THERE: Vec3 = normalize3([-0.155, -0.9405, -0.3022]);

// Exact analytical tangent-cone projection of a 3D bounding sphere (in camera space) to 2D pixel scissor rect.
// Returns null if completely behind the camera or outside the viewport!
function computeSphereScissor(
  relPos: Vec3,
  boundR: number,
  right: Vec3,
  up: Vec3,
  forward: Vec3,
  tanHalfFov: number,
  aspect: number,
  fbW: number,
  fbH: number,
  minPinprickPx: number
): { sx: number; sy: number; sw: number; sh: number } | null {
  const cz = dot3(relPos, forward);
  if (cz + boundR <= 0.0 && minPinprickPx <= 0) return null;

  const cx = dot3(relPos, right);
  const cy = dot3(relPos, up);
  const dist2 = cx * cx + cy * cy + cz * cz;
  const r2 = boundR * boundR;

  // Camera inside or grazing the bounding sphere -> full viewport conservative scissor
  if (dist2 <= r2 * 1.05 || (cz - boundR <= 0.0005 && cz + boundR > 0.0)) {
    return { sx: 0, sy: 0, sw: fbW, sh: fbH };
  }
  if (cz <= 0.0) return null;

  const tanX = tanHalfFov * aspect;
  const tanY = tanHalfFov;

  // Exact horizontal tangent-cone NDC bounds in X-Z plane
  let ndcMinX = -1.0;
  let ndcMaxX = 1.0;
  const d2xz = cx * cx + cz * cz;
  if (d2xz > r2) {
    const t = Math.sqrt(d2xz - r2);
    const lx = cx * t - cz * boundR;
    const lz = cz * t + cx * boundR;
    const rx = cx * t + cz * boundR;
    const rz = cz * t - cx * boundR;
    if (lz > 1e-5) ndcMinX = lx / (lz * tanX);
    if (rz > 1e-5) ndcMaxX = rx / (rz * tanX);
  }

  // Exact vertical tangent-cone NDC bounds in Y-Z plane
  let ndcMinY = -1.0;
  let ndcMaxY = 1.0;
  const d2yz = cy * cy + cz * cz;
  if (d2yz > r2) {
    const t = Math.sqrt(d2yz - r2);
    const by = cy * t - cz * boundR;
    const bz = cz * t + cy * boundR;
    const ty = cy * t + cz * boundR;
    const tz = cz * t - cy * boundR;
    if (bz > 1e-5) ndcMinY = by / (bz * tanY);
    if (tz > 1e-5) ndcMaxY = ty / (tz * tanY);
  }

  let pxMinX = Math.floor((ndcMinX * 0.5 + 0.5) * fbW) - 4;
  let pxMaxX = Math.ceil((ndcMaxX * 0.5 + 0.5) * fbW) + 4;
  let pxMinY = Math.floor((ndcMinY * 0.5 + 0.5) * fbH) - 4;
  let pxMaxY = Math.ceil((ndcMaxY * 0.5 + 0.5) * fbH) + 4;

  // Expand to small 48x48 box around projected center for long-range human transponder pinpricks
  if (minPinprickPx > 0 && cz > 0.05) {
    const centerPxX = ((cx / (cz * tanX)) * 0.5 + 0.5) * fbW;
    const centerPxY = ((cy / (cz * tanY)) * 0.5 + 0.5) * fbH;
    const halfBox = minPinprickPx * 0.5;
    pxMinX = Math.min(pxMinX, Math.floor(centerPxX - halfBox));
    pxMaxX = Math.max(pxMaxX, Math.ceil(centerPxX + halfBox));
    pxMinY = Math.min(pxMinY, Math.floor(centerPxY - halfBox));
    pxMaxY = Math.max(pxMaxY, Math.ceil(centerPxY + halfBox));
  }

  const sx = Math.max(0, Math.min(fbW, pxMinX));
  const sy = Math.max(0, Math.min(fbH, pxMinY));
  const ex = Math.max(0, Math.min(fbW, pxMaxX));
  const ey = Math.max(0, Math.min(fbH, pxMaxY));
  const sw = ex - sx;
  const sh = ey - sy;
  if (sw <= 0 || sh <= 0) return null;

  return { sx, sy, sw, sh };
}

export class EntityPass {
  private programs = new Map<string, { prog: WebGLProgram; u: UniformCache }>();
  private vao: WebGLVertexArrayObject;
  private readonly flashes = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);

  constructor(private gl: WebGL2RenderingContext) {
    for (const kind of KINDS) {
      const prog = createProgram(gl, FULLSCREEN_VERT, SOURCES[kind], `entity:${kind}`);
      this.programs.set(kind, { prog, u: new UniformCache(gl, prog) });
    }
    this.vao = gl.createVertexArray()!;
  }

  render(p: EntityRenderParams): void {
    const gl = this.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const cam = p.camPos;
    const alt = getSphericalAltKm(cam);

    const seen: { e: WorldEntityRenderItem; rel: Vec3; dist: number; box: { sx: number; sy: number; sw: number; sh: number } }[] = [];
    for (const e of p.entities) {
      if (e.alpha <= 0.004 || !this.programs.has(e.kind)) continue;
      const rel: Vec3 = [e.pos[0] - cam[0], e.pos[1] - cam[1], e.pos[2] - cam[2]];
      const dist = Math.hypot(...rel);
      if (e.kind === 'abyss_origin' && !p.gate.ready) continue;
      const spark = e.kind !== 'uap_orb' && e.kind !== 'cigar' && e.kind !== 'abyss_origin';
      const box = computeSphereScissor(rel, e.radiusKm * REACH[e.kind], p.right, p.up, p.forward, p.tanHalfFov, p.aspect, w, h, spark ? Math.round(h * 0.045) : 0);
      if (box) seen.push({ e, rel, dist, box });
    }
    if (seen.length === 0) return;
    seen.sort((a, b) => b.dist - a.dist);

    const from = p.lightning.posRadiusData;
    for (let k = 0; k < MAX_VOLUMETRIC_FLASHES; k++) {
      const o = k * 4;
      this.flashes.set([from[o] - cam[0], from[o + 1] - cam[1], from[o + 2] - cam[2], Math.max(from[o + 3], 1)], o);
    }

    gl.bindVertexArray(this.vao);
    const bind = (unit: number, target: number, tex: WebGLTexture) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, tex);
    };
    bind(0, gl.TEXTURE_3D, p.fieldTex);
    bind(1, gl.TEXTURE_3D, p.lightTex);
    bind(2, gl.TEXTURE_3D, p.shapeTex);
    bind(3, gl.TEXTURE_2D, p.cloudTex);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    for (const { e, rel, box } of seen) {
      const { prog, u } = this.programs.get(e.kind)!;
      gl.useProgram(prog);
      gl.uniform1i(u.loc('uField'), 0);
      gl.uniform1i(u.loc('uLight'), 1);
      gl.uniform1i(u.loc('uShapeTex'), 2);
      gl.uniform1i(u.loc('uClouds'), 3);
      gl.uniform3fv(u.loc('uCamPos'), cam);
      gl.uniform3fv(u.loc('uCamRight'), p.right);
      gl.uniform3fv(u.loc('uCamUp'), p.up);
      gl.uniform3fv(u.loc('uCamForward'), p.forward);
      gl.uniform1f(u.loc('uTanHalfFov'), p.tanHalfFov);
      gl.uniform1f(u.loc('uAspect'), p.aspect);
      gl.uniform1f(u.loc('uPixel'), (2 * p.tanHalfFov) / h);
      gl.uniform1f(u.loc('uTime'), p.time);
      gl.uniform1f(u.loc('uAlt'), alt);
      gl.uniform1f(u.loc('uFogHere'), clamp(p.fogHere, 0, 1));
      gl.uniform4fv(u.loc('uFlashPos'), this.flashes);
      gl.uniform3fv(u.loc('uKeyDir'), p.key.dir);
      gl.uniform3fv(u.loc('uKeyLight'), p.key.colour);
      gl.uniform4fv(u.loc('uFlashCol'), p.lightning.colorPowerData);
      gl.uniform4f(u.loc('uLamp'), p.lamp.dir[0], p.lamp.dir[1], p.lamp.dir[2], p.lamp.level);
      gl.uniform4f(u.loc('uAt'), rel[0], rel[1], rel[2], e.radiusKm);
      gl.uniform4f(u.loc('uAhead'), e.forward[0], e.forward[1], e.forward[2], clamp(e.alpha, 0, 1));
      gl.uniform4f(u.loc('uOver'), e.up[0], e.up[1], e.up[2], e.phase);
      gl.uniform1f(u.loc('uAccent'), clamp(e.accent, 0, 1));
      if (e.kind === 'empty_pod') gl.uniform1f(u.loc('uOwn'), e.own ? 1 : 0);
      if (e.kind === 'abyss_origin') {
        bind(4, gl.TEXTURE_CUBE_MAP, p.gate.sky);
        gl.uniform1i(u.loc('uThere'), 4);
        bind(5, gl.TEXTURE_2D, p.backTex);
        gl.uniform1i(u.loc('uBack'), 5);
        gl.uniformMatrix3fv(u.loc('uTurn'), false, turnThrough(p.gate.mouth));
        gl.uniform1f(u.loc('uLantern'), p.gate.mouth === 'below' ? clamp(e.accent, 0, 1) : 0);
        gl.uniform3fv(u.loc('uLanternAt'), LANTERN_THERE);
      }
      gl.scissor(box.sx, box.sy, box.sw, box.sh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    for (const { prog } of this.programs.values()) this.gl.deleteProgram(prog);
    this.gl.deleteVertexArray(this.vao);
  }
}

for (const kind of KINDS) early(FULLSCREEN_VERT, SOURCES[kind]);
