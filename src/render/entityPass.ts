// Hard-sci-fi / Lacanian "Intrusion of the Real" 3D World Entity Renderer for Night Flight (《夜航》).
// Renders active M4 + M5 world entities into Linear HDR hdrRT BEFORE GlassWeatherPass ->
// CockpitPass -> HoloGlobePass using back-to-front premultiplied alpha (gl.ONE, gl.ONE_MINUS_SRC_ALPHA).
//
// Ultra-Fast GPU Architecture (<0.2 ms @ 2560x1600 on Laptop RTX 3060):
// - Zero-cost instant return when entities.length === 0
// - 7 separate tiny specialized WebGL2 fragment programs (one per entity kind -> tiny register footprint!)
// - Exact float64 CPU camera-relative subtraction for both entities AND 3D volumetric lightning flashes
// - Back-to-front CPU sorting by distKm + exact tangent-cone screen-space gl.SCISSOR_TEST culling
//   (eliminates >92% of empty fragment invocations and skips offscreen/behind-camera entities completely!)
// - True volumetric cloud-depth occlusion & chasm aerial perspective via uCloudDepthTex + uCloudTex

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Vec3, clamp, dot3 } from '../core/math';
import { getSphericalAltKm } from '../world/atmosphereConfig';
import { LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';
import { WorldEntityKind, WorldEntityRenderItem } from '../world/shipState';

const MAX_ENTITIES = 8;

const KIND_ORDER: WorldEntityKind[] = [
  'uap_orb',
  'beacon_lijun',
  'leviathan',
  'cigar',
  'triangle',
  'empty_pod',
  'abyss_origin',
];

const KIND_TO_IDX: Record<WorldEntityKind, number> = {
  uap_orb: 0,
  beacon_lijun: 1,
  leviathan: 2,
  cigar: 3,
  triangle: 4,
  empty_pod: 5,
  abyss_origin: 6,
};

// Tight bounding-sphere multiplier per entity kind (matched strictly between CPU scissor & GPU early-out!)
const KIND_BOUND_MUL: number[] = [
  1.56, // 0: uap_orb (crisp sphere + tight heatless corona)
  1.06, // 1: beacon_lijun
  1.24, // 2: leviathan (sweeping dark shadow silhouette + subtle backlit mist)
  1.06, // 3: cigar
  1.05, // 4: triangle
  0.86, // 5: empty_pod (outer glass shell radius 0.82 + margin)
  2.22, // 6: abyss_origin (rings + relativistic Einstein lensing halo)
];

export interface EntityRenderParams {
  camPos: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  tanHalfFov: number;
  aspect: number;
  time: number;
  cloudDepthTex: WebGLTexture;
  cloudTex: WebGLTexture;
  skyTex: WebGLTexture;
  lightning: LightningSystem;
  entities: WorldEntityRenderItem[];
  blackoutIntensity: number;
}

// ---------------------------------------------------------------------------
// Shared Compact GLSL ES 3.00 Header (Single-Entity Uniforms + Helpers)
// ---------------------------------------------------------------------------
const COMMON_HEADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCloudDepthTex;
uniform sampler2D uCloudTex;
uniform sampler2D uSkyTex;

uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uCamAltKm;
uniform float uBlackoutIntensity;

uniform vec4 uEntRelPosRad;  // xyz = float64 (entityPos - camPos) km, w = radiusKm
uniform vec4 uEntFwdAlpha;   // xyz = unit forward axis, w = alpha [0..1]
uniform vec4 uEntUpPhase;    // xyz = unit up axis, w = phase
uniform vec4 uEntAccentDist; // x = accent [0..1], y = distKm, z = boundMul, w = unused

uniform vec4 uFlashRelPosRad[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashColPow[${MAX_VOLUMETRIC_FLASHES}];

vec3 getRayDir() {
  vec2 ndc = vUv * 2.0 - 1.0;
  return normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );
}

float safeAtan(float y, float x) {
  return (abs(x) + abs(y) < 1e-6) ? 0.0 : atan(y, x);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  return sdBox(p, b) - r;
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 pa = p - a;
  vec3 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h) - r;
}

float sdCylinderY(vec3 p, float r, float h) {
  vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdOctagonY(vec3 p, float r, float h) {
  vec2 q = abs(p.xz);
  float oct = max(max(q.x, q.y), (q.x + q.y) * 0.70710678) - r;
  float dy = abs(p.y) - h;
  return min(max(oct, dy), 0.0) + length(max(vec2(oct, dy), 0.0));
}

mat3 buildEntityBasis(vec3 fwd, vec3 upHint) {
  vec3 f = normalize(fwd);
  vec3 r = cross(f, upHint);
  if (dot(r, r) < 1e-6) {
    r = cross(f, abs(f.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0));
  }
  r = normalize(r);
  vec3 u = normalize(cross(r, f));
  return mat3(r, u, f);
}

void evalLightningAtPoint(
  vec3 pRel,
  vec3 N,
  vec3 V,
  float specPower,
  float specGain,
  out vec3 diffSum,
  out vec3 specSum,
  out vec3 backRimSum
) {
  diffSum = vec3(0.0);
  specSum = vec3(0.0);
  backRimSum = vec3(0.0);

  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 3.2);

  for (int k = 0; k < ${MAX_VOLUMETRIC_FLASHES}; k++) {
    vec4 pr = uFlashRelPosRad[k];
    vec4 cp = uFlashColPow[k];
    float power = cp.w;
    float rad = pr.w;
    if (power <= 0.01 || rad <= 0.01) continue;

    vec3 toL = pr.xyz - pRel;
    float d2 = dot(toL, toL);
    float dist = sqrt(max(d2, 1e-6));
    vec3 L = toL / dist;

    float atten = power / (1.0 + d2 / max(rad * rad * 0.58, 18.0));
    float ndl = max(dot(N, L), 0.0);
    float wrap = clamp((dot(N, L) + 0.35) / 1.35, 0.0, 1.0);

    vec3 H = normalize(L + V);
    float ndh = max(dot(N, H), 0.0);
    float spec = pow(ndh, specPower) * specGain;

    float backAlign = clamp(dot(-V, L), 0.0, 1.0);
    backRimSum += cp.rgb * atten * (0.28 + 0.72 * backAlign * backAlign) * fres;

    diffSum += cp.rgb * atten * (ndl * 0.85 + wrap * 0.22);
    specSum += cp.rgb * atten * spec;
  }
}

void evalCloudOcclusion(
  float hitDistKm,
  float cloudDepth,
  float cloudTrans,
  float blendSpan,
  float fogDist,
  out float vis,
  out float aerialFog
) {
  if (uCamAltKm < -150.0) {
    vis = 1.0;
    aerialFog = 1.0 - exp(-hitDistKm * 0.012);
    return;
  }
  if (hitDistKm < 0.24) {
    vis = 1.0;
    aerialFog = 1.0 - exp(-hitDistKm * 0.045);
    return;
  }
  float behindKm = max(0.0, hitDistKm - cloudDepth);
  float softBehind = smoothstep(0.0, blendSpan, behindKm);
  float behindVis = clamp(cloudTrans * 0.88 + exp(-behindKm * 0.075) * 0.32, 0.025, 1.0);
  vis = mix(1.0, behindVis, softBehind);
  aerialFog = (1.0 - exp(-hitDistKm / fogDist)) * mix(0.68, 0.92, softBehind);
}

vec3 evalStormAmbient(vec3 N) {
  float deepT = smoothstep(35.0, -45.0, uCamAltKm);
  vec3 topSky = mix(vec3(0.026, 0.036, 0.058), vec3(0.014, 0.028, 0.050), deepT);
  vec3 botSky = mix(vec3(0.010, 0.018, 0.034), vec3(0.008, 0.022, 0.038), deepT);
  return mix(botSky, topSky, N.y * 0.5 + 0.5);
}
`;

// ---------------------------------------------------------------------------
// Program 0: Zero-Echo Luminous Sphere (uap_orb)
// Crisp, smooth, unnaturally physical metallic-photonic sphere with tight heatless corona!
// ---------------------------------------------------------------------------
const FRAG_UAP_ORB = `${COMMON_HEADER}
void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float accent = uEntAccentDist.x;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  if (proj < -boundR) discard;

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;
  if (perp2 >= boundR2) discard;

  float cloudDepth = texture(uCloudDepthTex, vUv).r;
  float cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
  float rClosest = sqrt(max(perp2, 0.0)) / max(R, 1e-6);
  float R2 = R * R;

  vec3 outRgb = vec3(0.0);
  float outA = 0.0;

  // Crisp analytic hit on the smooth physical metallic-photonic sphere |q| == 1.0
  if (perp2 < R2 && proj > -R) {
    float h = sqrt(max(R2 - perp2, 0.0));
    float tHit = max(0.0, proj - h);
    vec3 pRel = rd * tHit;
    vec3 N = normalize(pRel - relPos);
    float ndv = clamp(dot(N, -rd), 0.0, 1.0);

    float vis, fog;
    evalCloudOcclusion(tHit, cloudDepth, cloudTrans, 7.5, 95.0, vis, fog);

    // Tangible 3D pearlescent spherical luminance gradient (never a flat 2D pure-white disc!)
    vec3 V = -rd;
    float dome = pow(ndv, 0.72);
    float fres = pow(1.0 - ndv, 3.2);

    // Subtle exterior storm reflection & directional lightning catch on smooth matte-photonic shell
    vec3 lDiff, lSpec, lRim;
    evalLightningAtPoint(pRel, N, V, 68.0, 0.36, lDiff, lSpec, lRim);
    vec3 reflDir = reflect(rd, N);
    vec3 stormRefl = mix(vec3(0.015, 0.028, 0.056), vec3(0.068, 0.115, 0.205), clamp(reflDir.y * 0.5 + 0.5, 0.0, 1.0));
    float formShade = 0.84 + 0.16 * clamp(dot(N, normalize(vec3(-0.32, 0.74, 0.58))) * 0.5 + 0.5, 0.0, 1.0);

    // Cooler silver-blue luminous center transitioning smoothly to darker translucent steel-blue atmospheric rim
    vec3 centerSilver = vec3(0.68, 0.82, 0.98);
    vec3 midSteel = vec3(0.24, 0.44, 0.72);
    vec3 rimSteel = vec3(0.075, 0.145, 0.275);
    vec3 surfCol = mix(rimSteel, midSteel, smoothstep(0.04, 0.48, dome));
    surfCol = mix(surfCol, centerSilver, smoothstep(0.42, 0.98, dome));

    // Controlled HDR (~1.22 peak core, ~0.14 steel rim) preserves tactile 3D curvature through ACES tonemapping
    vec3 col = surfCol * (0.42 + 0.84 * dome) * formShade * (0.90 + 0.12 * accent);
    col += stormRefl * (0.35 + 1.15 * fres) + lSpec * 0.42 + lRim * 0.18;
    col += vec3(0.32, 0.56, 0.86) * pow(1.0 - ndv, 4.4) * 0.24;

    float limbAA = smoothstep(0.0, 0.09, ndv);
    outA = clamp(alpha * limbAA * vis, 0.0, 1.0);
    col = mix(col, vec3(0.008, 0.014, 0.028), fog * 0.45);
    outRgb = col * outA;
  }

  // Tight, restrained heatless atmospheric corona & whisper-thin lensing rim
  if (rClosest > 0.96 && rClosest < 1.56 && proj > 0.0) {
    float visG, fogG;
    evalCloudOcclusion(proj, cloudDepth, cloudTrans, 7.5, 95.0, visG, fogG);
    float edgeD = max(0.0, rClosest - 1.0);
    float tightHalo = exp(-edgeD * 18.0) * 0.12 + exp(-edgeD * 6.0) * 0.025;
    float lensWhisper = exp(-pow((rClosest - 1.055) / 0.026, 2.0)) * 0.075;
    vec3 auraCol = vec3(0.42, 0.68, 0.98) * (tightHalo + lensWhisper) * (0.85 + 0.15 * accent);
    outRgb += auraCol * alpha * visG * (1.0 - fogG * 0.55) * (1.0 - outA * 0.88);
  }

  if (outA <= 0.001 && dot(outRgb, outRgb) <= 1e-6) discard;
  fragColor = vec4(max(outRgb, vec3(0.0)), clamp(outA, 0.0, 1.0));
}
`;

// ---------------------------------------------------------------------------
// Program 1: Li Jun's Frosted Relay Fragment (beacon_lijun)
// Dark machined titanium + 3 octagonal ribs + pale ammonia frost + bent whip + ONE crisp side amber LED!
// ---------------------------------------------------------------------------
const FRAG_BEACON_LIJUN = `${COMMON_HEADER}
const vec3 STROBE_LOCAL = vec3(0.196, 0.305, 0.055);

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
  float led = length(q - STROBE_LOCAL) - 0.024;
  if (led < d) {
    d = led;
    matId = 3.0;
  }

  return vec2(d, matId);
}

vec3 calcBeaconNormal(vec3 q) {
  const float e = 0.0028;
  return normalize(vec3(
    mapBeacon(q + vec3(e, 0.0, 0.0)).x - mapBeacon(q - vec3(e, 0.0, 0.0)).x,
    mapBeacon(q + vec3(0.0, e, 0.0)).x - mapBeacon(q - vec3(0.0, e, 0.0)).x,
    mapBeacon(q + vec3(0.0, 0.0, e)).x - mapBeacon(q - vec3(0.0, 0.0, e)).x
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float accent = uEntAccentDist.x;
  float distKm = uEntAccentDist.y;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  vec3 glowCol = vec3(0.0);
  bool cloudSampled = false;
  float cloudDepth = 440.0;
  float cloudTrans = 1.0;

  // Long-range crisp warm-amber transponder pinprick when far away in the storm
  if (proj > 0.16 && distKm > 0.18) {
    vec3 perpFar = relPos - rd * proj;
    float sinAng = length(perpFar) / max(distKm, 0.001);
    if (sinAng < 0.015) {
      cloudDepth = texture(uCloudDepthTex, vUv).r;
      cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
      cloudSampled = true;
      float visP, fogP;
      evalCloudOcclusion(distKm, cloudDepth, cloudTrans, 7.5, 95.0, visP, fogP);
      float corePin = exp(-pow(sinAng / 0.0016, 2.0));
      float softPin = exp(-pow(sinAng / 0.0055, 2.0)) * 0.22;
      float distAtten = smoothstep(85.0, 1.5, distKm) * smoothstep(0.18, 0.55, distKm);
      glowCol = vec3(1.35, 0.48, 0.08) * (corePin + softPin) * (0.14 + 1.65 * accent) * distAtten * alpha * visP * (1.0 - fogP * 0.55);
    }
  }

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;

  vec3 hitCol = vec3(0.0);
  float hitA = 0.0;

  if (proj > -boundR && perp2 < boundR2) {
    if (!cloudSampled) {
      cloudDepth = texture(uCloudDepthTex, vUv).r;
      cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
      cloudSampled = true;
    }

    float hBound = sqrt(max(boundR2 - perp2, 0.0));
    float tNear = max(0.0, proj - hBound);
    float tFar = proj + hBound;

    if (tFar > 0.0) {
      mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
      mat3 invBasis = transpose(basis);

      // Tight, crisp optical halo strictly around the single side navigation strobe LED
      vec3 ledPos = relPos + basis * (STROBE_LOCAL * R);
      float pLed = dot(ledPos, rd);
      float minLedD = length(ledPos - rd * max(pLed, 0.0)) / max(R, 1e-6);
      if (minLedD < 0.18 && accent > 0.06 && pLed > 0.0) {
        float visG, fogG;
        evalCloudOcclusion(pLed, cloudDepth, cloudTrans, 7.5, 95.0, visG, fogG);
        float halo = exp(-minLedD * minLedD * 260.0) * (0.12 + 0.72 * accent);
        glowCol += vec3(1.35, 0.48, 0.08) * halo * alpha * visG * (1.0 - fogG * 0.6);
      }

      float t = tNear;
      float hitMat = 0.0;
      vec3 qHit = vec3(0.0);
      bool hit = false;

      for (int i = 0; i < 32; i++) {
        if (t > tFar) break;
        vec3 q = (invBasis * (rd * t - relPos)) / R;
        vec2 res = mapBeacon(q);
        if (res.x < 0.0022) {
          hit = true;
          hitMat = res.y;
          qHit = q;
          break;
        }
        t += max(res.x, 0.008) * R;
      }

      if (hit) {
        vec3 N = normalize(basis * calcBeaconNormal(qHit));
        vec3 pRel = rd * t;
        vec3 V = -rd;

        vec3 lDiff, lSpec, lRim;
        evalLightningAtPoint(pRel, N, V, hitMat == 2.0 ? 28.0 : 54.0, hitMat == 2.0 ? 0.55 : 0.85, lDiff, lSpec, lRim);

        float craftProx = smoothstep(0.18, 0.02, t) * (1.0 - uBlackoutIntensity);
        vec3 craftFill = vec3(0.050, 0.074, 0.105) * craftProx * (0.38 + 0.62 * max(dot(N, V), 0.0));
        vec3 amb = evalStormAmbient(N);
        vec3 col = vec3(0.0);

        if (hitMat < 1.5) {
          float grain = noise3(qHit * 36.0);
          float panelLine = smoothstep(0.012, 0.003, abs(fract(qHit.y * 4.2) - 0.5));
          vec3 albedo = mix(vec3(0.090, 0.102, 0.118), vec3(0.045, 0.052, 0.062), panelLine) * (0.88 + 0.24 * grain);
          float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 3.4);
          col = albedo * (amb * 2.8 + lDiff * 1.15 + craftFill) + lSpec * 0.56 + lRim * 0.36 + vec3(0.045, 0.068, 0.098) * fres;
          // Restrained local warm-amber spill strictly near the single side strobe housing
          float dToStrobe = length(qHit - STROBE_LOCAL);
          col += albedo * vec3(1.35, 0.48, 0.08) * (0.04 + 0.52 * accent) / (1.0 + dToStrobe * dToStrobe * 42.0);
        } else if (hitMat < 2.5) {
          float sparkle = pow(noise3(qHit * 55.0), 3.0);
          vec3 iceAlb = vec3(0.44, 0.54, 0.66);
          col = iceAlb * (amb * 3.2 + lDiff * 1.35 + craftFill * 1.45) + lSpec * (0.48 + 0.65 * sparkle) + lRim * 0.44;
        } else {
          col = vec3(1.35, 0.48, 0.08) * (0.22 + 2.35 * accent);
        }

        float vis, fog;
        evalCloudOcclusion(t, cloudDepth, cloudTrans, 7.5, 95.0, vis, fog);
        col = mix(col, vec3(0.008, 0.014, 0.028), fog * 0.72);
        hitA = clamp(alpha * vis, 0.0, 1.0);
        hitCol = col * hitA;
        // Suppress behind-body halo bleed when LED is on the far hidden side of the canister
        if (pLed > t + R * 0.06) {
          glowCol *= 0.18;
        }
      }
    }
  }

  vec3 outRgb = hitCol + glowCol * (1.0 - hitA * 0.35);
  if (hitA <= 0.001 && dot(outRgb, outRgb) <= 1e-6) discard;
  fragColor = vec4(max(outRgb, vec3(0.0)), clamp(hitA, 0.0, 1.0));
}
`;

// ---------------------------------------------------------------------------
// Program 2: Colossal Atmospheric Leviathan Silhouette (leviathan)
// Vast ~17 km asymmetric brooding dark shadow-mass with 9-10 tattered vertical filaments,
// DARKER than the lightning-lit cloud mist behind it, with ONLY a razor-thin cold grazing rim!
// ---------------------------------------------------------------------------
const FRAG_LEVIATHAN = `${COMMON_HEADER}
float mapLeviathan(vec3 q, float phase, out float filamentMask) {
  // Slow ponderous pelagic undulation across ~17 km horizontal span (local Z)
  float undul = sin(q.z * 3.1 - phase * 0.34) * 0.042 + cos(q.z * 1.6 + q.x * 2.4 - phase * 0.22) * 0.024;
  vec3 p = q;
  p.y -= undul;

  // Vast, flat, sweeping asymmetric dark dorsal arch-wing/ridge (ZERO eyes, ZERO jellyfish bell!)
  float asymArch = 0.095 * exp(-pow((p.z - 0.18) / 0.56, 2.0)) - 0.055 * smoothstep(-0.15, -0.95, p.z);
  vec3 dm = p - vec3(0.0, 0.15 + asymArch, 0.0);
  float ridgeFold = sin(dm.z * 9.5 + dm.x * 4.0) * 0.012 * smoothstep(0.95, 0.15, abs(dm.z));
  float wingThick = mix(0.055, 0.145, exp(-pow((dm.z - 0.12) / 0.52, 2.0)));
  vec3 wingScaled = vec3(dm.x / 0.25, (dm.y - ridgeFold) / wingThick, dm.z / 0.96);
  float dWing = (length(wingScaled) - 1.0) * 0.18;
  // Crisp flat dark underside sweeping across the chasm
  dWing = max(dWing, -(p.y - (0.04 + asymArch * 0.45 - 0.03 * abs(p.z))));

  // 9-10 long, slender, uneven, tattered vertical shadow-filaments & veils drifting down into the chasm mist
  float shearDrift = sin(q.y * 2.5 - q.z * 3.8 - phase * 0.42) * 0.055
                   + cos(q.y * 5.2 + q.z * 6.5 + phase * 0.26) * 0.024;
  float xSheet = abs(q.x - shearDrift * smoothstep(0.12, -0.88, q.y));

  // Irregular spacing & uneven trailing lengths tapering smoothly into finely pointed wispy tips
  float zWarp = q.z + 0.052 * sin(q.y * 3.1 - phase * 0.32) + 0.024 * cos(q.y * 6.4 + phase * 0.21);
  float strandWave = sin(zWarp * 15.8) * 0.55 + sin(zWarp * 25.4 + 1.3) * 0.45;
  float strandMask = smoothstep(-0.18, 0.68, strandWave);
  float unevenBottom = -0.32 - 0.58 * (0.5 + 0.5 * sin(q.z * 8.4 + 0.7) * cos(q.z * 14.2));
  // Continuous vertical tip taper -> smoothly narrows to wispy pointed tips (zero blunt paper-cutout ends!)
  float tipFrac = clamp((q.y - unevenBottom) / max(0.14 - unevenBottom, 0.24), 0.0, 1.0);
  float tipProfile = pow(tipFrac, 1.45);
  float strandThick = mix(0.002, 0.078, tipProfile) * (0.20 + 0.80 * strandMask);

  float zSpan = abs(q.z) - mix(0.56, 0.88, tipFrac);
  float ySpan = max(q.y - (0.14 + asymArch * 0.5), -(q.y - unevenBottom));
  // Progressively narrow filaments into delicate mist-dissolved strands toward the bottom
  float gapCarve = (0.42 - strandMask * tipFrac) * 0.115 * smoothstep(0.08, -0.22, q.y);
  float dFilaments = max(max(xSheet - strandThick, zSpan), ySpan) + max(0.0, gapCarve);

  float h = clamp(0.5 + 0.5 * (dFilaments - dWing) / 0.11, 0.0, 1.0);
  float d = mix(dFilaments, dWing, h) - 0.11 * h * (1.0 - h);
  filamentMask = 1.0 - h;
  return d;
}

vec3 calcLeviathanNormal(vec3 q, float phase) {
  const float e = 0.008;
  float fm;
  return normalize(vec3(
    mapLeviathan(q + vec3(e, 0.0, 0.0), phase, fm) - mapLeviathan(q - vec3(e, 0.0, 0.0), phase, fm),
    mapLeviathan(q + vec3(0.0, e, 0.0), phase, fm) - mapLeviathan(q - vec3(0.0, e, 0.0), phase, fm),
    mapLeviathan(q + vec3(0.0, 0.0, e), phase, fm) - mapLeviathan(q - vec3(0.0, 0.0, e), phase, fm)
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float phase = uEntUpPhase.w;
  float accent = uEntAccentDist.x;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  if (proj < -boundR) discard;

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;
  if (perp2 >= boundR2) discard;

  float cloudDepth = texture(uCloudDepthTex, vUv).r;
  float cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
  float rClosest = sqrt(max(perp2, 0.0)) / max(R, 1e-6);

  // Restrained backlit cloud-mist scatter BEHIND the dark silhouette during lightning flashes
  vec3 backHalo = vec3(0.0);
  if (accent > 0.06 && proj > 0.0 && rClosest < 1.24) {
    float visB, fogB;
    evalCloudOcclusion(proj, cloudDepth, cloudTrans, 16.0, 62.0, visB, fogB);
    float halo = exp(-rClosest * rClosest * 2.5) * smoothstep(1.24, 0.22, rClosest);
    vec3 mistLit = mix(vec3(0.045, 0.135, 0.30), vec3(0.11, 0.29, 0.56), accent);
    backHalo = mistLit * halo * accent * 0.24 * alpha * visB;
  }

  float hBound = sqrt(max(boundR2 - perp2, 0.0));
  float tNear = max(0.0, proj - hBound);
  float tFar = proj + hBound;

  mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
  mat3 invBasis = transpose(basis);

  float t = tNear;
  bool hit = false;
  vec3 qHit = vec3(0.0);
  float hitFil = 0.0;

  for (int i = 0; i < 30; i++) {
    if (t > tFar) break;
    vec3 q = (invBasis * (rd * t - relPos)) / R;
    float fm = 0.0;
    float d = mapLeviathan(q, phase, fm);
    if (d < 0.006) {
      hit = true;
      qHit = q;
      hitFil = fm;
      break;
    }
    t += max(d * 0.84, 0.016) * R;
  }

  if (!hit) {
    if (dot(backHalo, backHalo) <= 1e-6) discard;
    fragColor = vec4(backHalo, 0.0);
    return;
  }

  vec3 N = normalize(basis * calcLeviathanNormal(qHit, phase));
  vec3 pRel = rd * t;
  vec3 V = -rd;
  float ndv = clamp(dot(N, V), 0.0, 1.0);

  vec3 lDiff, lSpec, lRim;
  evalLightningAtPoint(pRel, N, V, 12.0, 0.08, lDiff, lSpec, lRim);

  // Pitch-dark brooding shadow interior (DARKER than lightning-lit cloud mist behind it!)
  vec3 voidBody = vec3(0.0010, 0.0018, 0.0036);
  // Razor-thin cold electric blue-white grazing silhouette rim ONLY — zero glowing jellyfish fill!
  float razorRim = pow(1.0 - ndv, 4.6);
  vec3 edgeCol = mix(vec3(0.24, 0.52, 0.88), vec3(0.56, 0.80, 1.0), accent);

  vec3 col = voidBody + voidBody * lDiff * 0.45;
  col += edgeCol * accent * (razorRim * 0.48 + hitFil * pow(1.0 - ndv, 3.2) * 0.045);
  col += lRim * 0.24 * pow(1.0 - ndv, 1.8);

  float vis, fog;
  evalCloudOcclusion(t, cloudDepth, cloudTrans, 16.0, 66.0, vis, fog);

  // Subtle dark chasm veil so immense silhouette stays starkly darker than lit mist behind it
  vec3 darkChasmHaze = vec3(0.0035, 0.0072, 0.0155) + edgeCol * accent * 0.018;
  col = mix(col, darkChasmHaze, fog * 0.34);

  // Soft wispy lower-veil dissolve into chasm fog + feathered edge + lightning-driven presence!
  // In calm darkness it stays a ghostly half-dissolved shadow (0.24) that sharpens & looms solid ONLY on lightning flash!
  float filFade = mix(1.0, smoothstep(-0.92, -0.18, qHit.y), hitFil);
  float edgeFeather = smoothstep(0.0, 0.28, ndv);
  float flashReveal = 0.24 + 0.76 * clamp(accent, 0.0, 1.0);
  float outA = clamp(alpha * vis * filFade * edgeFeather * flashReveal, 0.0, 1.0);

  // Silhouette blocks the backlit cloud halo directly behind it (negative-contrast dread!)
  vec3 finalRgb = col * outA + backHalo * (1.0 - outA);
  fragColor = vec4(max(finalRgb, vec3(0.0)), outA);
}
`;

// ---------------------------------------------------------------------------
// Program 3: Colossal Matte-Obsidian Cigar Monolith (cigar)
// ---------------------------------------------------------------------------
const FRAG_CIGAR = `${COMMON_HEADER}
float mapCigar(vec3 q) {
  vec3 p = vec3(q.x, q.y * 1.05, q.z);
  return sdCapsule(p, vec3(0.0, 0.0, -0.78), vec3(0.0, 0.0, 0.78), 0.116);
}

vec3 calcCigarNormal(vec3 q) {
  const float e = 0.0025;
  return normalize(vec3(
    mapCigar(q + vec3(e, 0.0, 0.0)) - mapCigar(q - vec3(e, 0.0, 0.0)),
    mapCigar(q + vec3(0.0, e, 0.0)) - mapCigar(q - vec3(0.0, e, 0.0)),
    mapCigar(q + vec3(0.0, 0.0, e)) - mapCigar(q - vec3(0.0, 0.0, e))
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float accent = uEntAccentDist.x;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  if (proj < -boundR) discard;

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;
  if (perp2 >= boundR2) discard;

  float hBound = sqrt(max(boundR2 - perp2, 0.0));
  float tNear = max(0.0, proj - hBound);
  float tFar = proj + hBound;
  if (tFar <= 0.0) discard;

  mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
  mat3 invBasis = transpose(basis);

  float t = tNear;
  bool hit = false;
  vec3 qHit = vec3(0.0);

  for (int i = 0; i < 28; i++) {
    if (t > tFar) break;
    vec3 q = (invBasis * (rd * t - relPos)) / R;
    float d = mapCigar(q);
    if (d < 0.0018) {
      hit = true;
      qHit = q;
      break;
    }
    t += max(d, 0.006) * R;
  }

  if (!hit) discard;

  float cloudDepth = texture(uCloudDepthTex, vUv).r;
  float cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);

  vec3 nLocal = calcCigarNormal(qHit);
  vec3 micro = vec3(
    noise3(qHit * 44.0) - 0.5,
    noise3(qHit * 44.0 + vec3(7.1, 2.3, 5.4)) - 0.5,
    noise3(qHit * 44.0 + vec3(1.9, 8.7, 3.2)) - 0.5
  );
  vec3 N = normalize(basis * normalize(nLocal + micro * 0.028));
  vec3 pRel = rd * t;
  vec3 V = -rd;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = 0.04 + 0.96 * pow(1.0 - ndv, 4.2);

  vec3 lDiff, lSpec, lRim;
  evalLightningAtPoint(pRel, N, V, 36.0, 0.65, lDiff, lSpec, lRim);

  vec3 albedo = vec3(0.011, 0.013, 0.018);
  vec3 amb = evalStormAmbient(N);
  float cycloneSky = smoothstep(-0.3, 0.85, N.y) * (0.042 + 0.085 * accent);

  vec3 col = albedo * (amb * 2.4 + lDiff * 1.15);
  col += lSpec * 0.58 + lRim * 0.44;
  col += vec3(0.16, 0.24, 0.36) * fres * (0.14 + 0.42 * accent) + vec3(0.045, 0.068, 0.115) * cycloneSky * (0.5 + 0.5 * fres);

  float vis, fog;
  evalCloudOcclusion(t, cloudDepth, cloudTrans, 7.5, 95.0, vis, fog);
  col = mix(col, vec3(0.008, 0.013, 0.025), fog * 0.68);

  float outA = clamp(alpha * vis, 0.0, 1.0);
  fragColor = vec4(max(col * outA, vec3(0.0)), outA);
}
`;

// ---------------------------------------------------------------------------
// Program 4: Silent Matte-Black Equilateral Triangular UAP (triangle)
// ---------------------------------------------------------------------------
const FRAG_TRIANGLE = `${COMMON_HEADER}
float sdEquilateralTriangle2D(vec2 p, float r) {
  const float k = 1.7320508;
  p.x = abs(p.x) - r;
  p.y = p.y + r / k;
  if (p.x + k * p.y > 0.0) {
    p = vec2(p.x - k * p.y, -k * p.x - p.y) * 0.5;
  }
  p.x -= clamp(p.x, -2.0 * r, 0.0);
  return -length(p) * sign(p.y);
}

float mapTriangle(vec3 q, out float nodeMask) {
  float tri2D = sdEquilateralTriangle2D(vec2(q.x, q.z), 0.78);

  float rCenter = length(q.xz);
  float topH = 0.064 + 0.042 * smoothstep(0.84, 0.0, rCenter);
  float botH = 0.056;
  float yDist = max(q.y - topH, -q.y - botH);

  float bevel = max(tri2D + abs(q.y) * 0.85, yDist);
  float d = max(bevel, tri2D - 0.006);

  vec2 c0 = vec2( 0.000,  0.620);
  vec2 c1 = vec2(-0.537, -0.310);
  vec2 c2 = vec2( 0.537, -0.310);
  float rMin = min(length(q.xz - c0), min(length(q.xz - c1), length(q.xz - c2)));

  float aperture = smoothstep(0.072, 0.048, rMin) * step(q.y, -0.02);
  d += aperture * 0.015;
  nodeMask = smoothstep(0.056, 0.038, rMin) * smoothstep(-0.022, -0.042, q.y);
  return d;
}

vec3 calcTriangleNormal(vec3 q) {
  const float e = 0.0024;
  float nm;
  return normalize(vec3(
    mapTriangle(q + vec3(e, 0.0, 0.0), nm) - mapTriangle(q - vec3(e, 0.0, 0.0), nm),
    mapTriangle(q + vec3(0.0, e, 0.0), nm) - mapTriangle(q - vec3(0.0, e, 0.0), nm),
    mapTriangle(q + vec3(0.0, 0.0, e), nm) - mapTriangle(q - vec3(0.0, 0.0, e), nm)
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float accent = uEntAccentDist.x;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  if (proj < -boundR) discard;

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;
  if (perp2 >= boundR2) discard;

  float hBound = sqrt(max(boundR2 - perp2, 0.0));
  float tNear = max(0.0, proj - hBound);
  float tFar = proj + hBound;
  if (tFar <= 0.0) discard;

  mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
  mat3 invBasis = transpose(basis);

  float t = tNear;
  bool hit = false;
  vec3 qHit = vec3(0.0);
  float hitNode = 0.0;

  for (int i = 0; i < 30; i++) {
    if (t > tFar) break;
    vec3 q = (invBasis * (rd * t - relPos)) / R;
    float nm = 0.0;
    float d = mapTriangle(q, nm);
    if (d < 0.0016) {
      hit = true;
      qHit = q;
      hitNode = nm;
      break;
    }
    t += max(d * 0.90, 0.006) * R;
  }

  if (!hit) discard;

  float cloudDepth = texture(uCloudDepthTex, vUv).r;
  float cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);

  vec3 N = normalize(basis * calcTriangleNormal(qHit));
  vec3 pRel = rd * t;
  vec3 V = -rd;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 4.4);

  vec3 lDiff, lSpec, lRim;
  evalLightningAtPoint(pRel, N, V, 62.0, 0.72, lDiff, lSpec, lRim);

  vec3 hullAlbedo = vec3(0.0045, 0.0055, 0.0075);
  vec3 amb = evalStormAmbient(N);
  vec3 col = hullAlbedo * (amb * 2.2 + lDiff * 0.95);
  col += lSpec * 0.55 + lRim * 0.48 + vec3(0.08, 0.14, 0.24) * fres * 0.24;

  if (hitNode > 0.01) {
    vec3 nodeCol = vec3(0.56, 0.78, 0.94) * (0.95 + 0.35 * accent);
    col = mix(col, nodeCol, hitNode);
  }

  float vis, fog;
  evalCloudOcclusion(t, cloudDepth, cloudTrans, 7.5, 95.0, vis, fog);
  col = mix(col, vec3(0.007, 0.013, 0.025), fog * 0.55);

  float outA = clamp(alpha * vis, 0.0, 1.0);
  fragColor = vec4(max(col * outA, vec3(0.0)), outA);
}
`;

// ---------------------------------------------------------------------------
// Program 5: Li Jun's Intact Empty Spherical Pod-02 (empty_pod)
// ---------------------------------------------------------------------------
const FRAG_EMPTY_POD = `${COMMON_HEADER}
vec2 mapEmptyPodInterior(vec3 q) {
  float deck = sdOctagonY(q - vec3(0.0, -0.52, 0.0), 0.56, 0.13) - 0.012;
  float lowerSkirt = sdCylinderY(q - vec3(0.0, -0.68, 0.0), 0.42, 0.09) - 0.012;
  float d = min(deck, lowerSkirt);
  float matId = 1.0;

  float consStem = sdBox(q - vec3(0.0, -0.34, 0.39), vec3(0.09, 0.10, 0.08)) - 0.008;
  float consHead = sdBox(q - vec3(0.0, -0.22, 0.41), vec3(0.24, 0.055, 0.095)) - 0.010;
  float wingL = sdBox(q - vec3(-0.27, -0.20, 0.37), vec3(0.095, 0.048, 0.055)) - 0.008;
  float wingR = sdBox(q - vec3( 0.27, -0.20, 0.37), vec3(0.095, 0.048, 0.055)) - 0.008;
  float throttlePed = sdBox(q - vec3(0.32, -0.31, 0.16), vec3(0.045, 0.11, 0.12)) - 0.008;
  float consoleD = min(min(consStem, consHead), min(min(wingL, wingR), throttlePed));
  if (consoleD < d) {
    d = consoleD;
    matId = 1.0;
  }

  float seatBase = sdCylinderY(q - vec3(0.0, -0.36, -0.08), 0.075, 0.09);
  float seatPan = sdRoundBox(q - vec3(0.0, -0.26, -0.04), vec3(0.165, 0.035, 0.165), 0.014);
  vec3 qb = q - vec3(0.0, -0.02, -0.21);
  vec3 qbr = vec3(qb.x, qb.y * 0.978 + qb.z * 0.208, -qb.y * 0.208 + qb.z * 0.978);
  float backrest = sdRoundBox(qbr, vec3(0.155, 0.22, 0.032), 0.015);
  float bolsterL = sdRoundBox(qbr - vec3(-0.145, -0.02, 0.045), vec3(0.028, 0.17, 0.042), 0.010);
  float bolsterR = sdRoundBox(qbr - vec3( 0.145, -0.02, 0.045), vec3(0.028, 0.17, 0.042), 0.010);
  float headrest = sdRoundBox(qbr - vec3(0.0, 0.285, 0.012), vec3(0.095, 0.068, 0.032), 0.015);
  float armL = sdRoundBox(q - vec3(-0.20, -0.15, -0.04), vec3(0.024, 0.022, 0.14), 0.008);
  float armR = sdRoundBox(q - vec3( 0.20, -0.15, -0.04), vec3(0.024, 0.022, 0.14), 0.008);
  float seatD = min(min(seatBase, seatPan), min(min(backrest, headrest), min(min(bolsterL, bolsterR), min(armL, armR))));
  if (seatD < d) {
    d = seatD;
    matId = 2.0;
  }

  float screenFace = sdBox(q - vec3(0.0, -0.205, 0.325), vec3(0.28, 0.036, 0.014));
  float coreGrille = sdCylinderY(q - vec3(0.0, -0.395, 0.12), 0.095, 0.020);
  float emD = min(screenFace, coreGrille);
  if (emD < d) {
    d = emD;
    matId = 3.0;
  }

  d = max(d, length(q) - 0.805);
  return vec2(d, matId);
}

vec3 calcEmptyPodNormal(vec3 q) {
  const float e = 0.0028;
  return normalize(vec3(
    mapEmptyPodInterior(q + vec3(e, 0.0, 0.0)).x - mapEmptyPodInterior(q - vec3(e, 0.0, 0.0)).x,
    mapEmptyPodInterior(q + vec3(0.0, e, 0.0)).x - mapEmptyPodInterior(q - vec3(0.0, e, 0.0)).x,
    mapEmptyPodInterior(q + vec3(0.0, 0.0, e)).x - mapEmptyPodInterior(q - vec3(0.0, 0.0, e)).x
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float accent = uEntAccentDist.x;
  float distKm = uEntAccentDist.y;

  float proj = dot(relPos, rd);
  vec3 glowCol = vec3(0.0);
  bool cloudSampled = false;
  float cloudDepth = 440.0;
  float cloudTrans = 1.0;

  // Far-range dark-amber pinprick beacon when Pod-02 is kilometers away in the calm wind-gap
  if (proj > 0.16 && distKm > 0.18) {
    vec3 perpFar = relPos - rd * proj;
    float sinAng = length(perpFar) / max(distKm, 0.001);
    if (sinAng < 0.015) {
      cloudDepth = texture(uCloudDepthTex, vUv).r;
      cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
      cloudSampled = true;
      float visP, fogP;
      evalCloudOcclusion(distKm, cloudDepth, cloudTrans, 7.5, 95.0, visP, fogP);
      float corePin = exp(-pow(sinAng / 0.0017, 2.0));
      float softPin = exp(-pow(sinAng / 0.0058, 2.0)) * 0.24;
      float distAtten = smoothstep(85.0, 1.2, distKm) * smoothstep(0.18, 0.50, distKm);
      glowCol = vec3(0.85, 0.34, 0.06) * (corePin + softPin) * (0.32 + 0.82 * accent) * distAtten * alpha * visP * (1.0 - fogP * 0.55);
    }
  }

  float glassR = R * 0.82;
  float glassR2 = glassR * glassR;
  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);

  if (perp2 >= glassR2 || proj < -glassR) {
    if (dot(glowCol, glowCol) <= 1e-6) discard;
    fragColor = vec4(glowCol, 0.0);
    return;
  }

  float h = sqrt(max(glassR2 - perp2, 0.0));
  float tEnter = max(0.0, proj - h);
  float tExit = proj + h;
  if (tExit <= 0.0) discard;

  if (!cloudSampled) {
    cloudDepth = texture(uCloudDepthTex, vUv).r;
    cloudTrans = clamp(texture(uCloudTex, vUv).a, 0.0, 1.0);
  }

  mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
  mat3 invBasis = transpose(basis);
  vec3 amberGlowCol = vec3(0.58, 0.22, 0.04) * (0.68 + 0.58 * accent);

  float t = tEnter;
  bool intHit = false;
  float intMat = 0.0;
  vec3 qHit = vec3(0.0);

  for (int i = 0; i < 30; i++) {
    if (t > tExit) break;
    vec3 q = (invBasis * (rd * t - relPos)) / R;
    vec2 res = mapEmptyPodInterior(q);
    if (res.x < 0.0024) {
      intHit = true;
      intMat = res.y;
      qHit = q;
      break;
    }
    t += max(res.x, 0.008) * R;
  }

  vec3 interiorRgb = vec3(0.0);
  float interiorAlpha = 0.0;

  if (intHit) {
    vec3 nLocal = calcEmptyPodNormal(qHit);
    vec3 N = normalize(basis * nLocal);
    vec3 pRel = rd * t;
    vec3 V = -rd;

    vec3 lDiff, lSpec, lRim;
    evalLightningAtPoint(pRel, N, V, 38.0, 0.45, lDiff, lSpec, lRim);
    vec3 amb = evalStormAmbient(N);

    vec3 consPos = vec3(0.0, -0.14, 0.34);
    vec3 toCons = consPos - qHit;
    float dCons2 = dot(toCons, toCons);
    vec3 lCons = toCons / max(sqrt(dCons2), 1e-4);
    float consNdl = clamp(dot(nLocal, lCons) * 0.72 + 0.28, 0.0, 1.0);
    vec3 amberLight = amberGlowCol * (consNdl * 1.45 / (0.18 + dCons2 * 3.8));

    float craftProx = smoothstep(0.08, 0.012, t) * (1.0 - uBlackoutIntensity);
    vec3 craftFill = vec3(0.032, 0.052, 0.078) * craftProx * (0.35 + 0.65 * max(dot(N, V), 0.0));

    if (intMat < 1.5) {
      vec3 alb = vec3(0.068, 0.075, 0.088);
      interiorRgb = alb * (amb * 2.2 + lDiff * 0.85 + amberLight * 1.6 + craftFill) + lSpec * 0.30;
    } else if (intMat < 2.5) {
      vec3 alb = vec3(0.082, 0.080, 0.086);
      interiorRgb = alb * (amb * 2.1 + lDiff * 0.80 + amberLight * 2.35 + craftFill * 1.15) + lSpec * 0.16;
    } else {
      interiorRgb = amberGlowCol * 1.85;
    }
    interiorAlpha = 1.0;
  }

  vec3 holoCenterRel = relPos + basis * (vec3(0.0, -0.075, 0.36) * R);
  float pHolo = dot(holoCenterRel, rd);
  if (pHolo > tEnter && pHolo < (intHit ? t : tExit)) {
    float dHolo = length(holoCenterRel - rd * pHolo) / R;
    if (dHolo < 0.115) {
      float coreH = exp(-dHolo * dHolo * 420.0) * 0.65;
      float ringH = exp(-pow((dHolo - 0.062) / 0.012, 2.0)) * 0.52;
      interiorRgb += amberGlowCol * (coreH + ringH) * 1.35;
      interiorAlpha = max(interiorAlpha, clamp((coreH + ringH) * 0.55, 0.0, 0.85));
    }
  }

  if (!intHit) {
    vec3 pBack = rd * tExit;
    vec3 Nb = normalize(relPos - pBack);
    float ndvBack = clamp(dot(Nb, -rd), 0.0, 1.0);
    float backFres = pow(1.0 - ndvBack, 3.6);
    interiorRgb += (vec3(0.018, 0.032, 0.058) + amberGlowCol * 0.28) * backFres * 0.55;
    interiorAlpha = max(interiorAlpha, backFres * 0.22);
  }

  vec3 pGlass = rd * tEnter;
  vec3 Ng = normalize(pGlass - relPos);
  vec3 V = -rd;
  float ndv = clamp(dot(Ng, V), 0.0, 1.0);
  float fresnel = 0.048 + 0.952 * pow(1.0 - ndv, 4.2);

  vec3 gDiff, gSpec, gRim;
  evalLightningAtPoint(pGlass, Ng, V, 110.0, 1.25, gDiff, gSpec, gRim);

  vec3 reflDir = reflect(-V, Ng);
  vec3 stormRefl = mix(vec3(0.015, 0.028, 0.056), vec3(0.068, 0.105, 0.175), clamp(reflDir.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 glassSpec = stormRefl * fresnel * 1.65 + gSpec * (0.45 + 0.95 * fresnel) + gRim * 0.55;
  glassSpec += amberGlowCol * pow(1.0 - ndv, 2.8) * 0.24;

  vec3 qGlassLocal = (invBasis * (pGlass - relPos)) / R;
  float collarBand = smoothstep(0.028, 0.010, abs(qGlassLocal.y + 0.52));
  vec3 collarCol = vec3(0.045, 0.052, 0.062) * (evalStormAmbient(Ng) * 2.2 + gDiff * 0.9);

  float glassAlpha = clamp(fresnel * 0.72 + 0.045, 0.0, 0.88);
  glassAlpha = max(glassAlpha, collarBand * 0.95);
  vec3 glassCol = mix(glassSpec, collarCol, collarBand);

  vec3 finalRgb = glassCol + interiorRgb * (1.0 - glassAlpha * 0.82);
  float finalA = clamp(glassAlpha + interiorAlpha * (1.0 - glassAlpha), 0.0, 1.0);
  finalA *= smoothstep(0.0, 0.065, ndv);

  float vis, fog;
  evalCloudOcclusion(tEnter, cloudDepth, cloudTrans, 7.5, 95.0, vis, fog);
  finalRgb = mix(finalRgb, vec3(0.007, 0.012, 0.024) * finalA, fog * 0.60);

  float outA = clamp(finalA * alpha * vis, 0.0, 1.0);
  vec3 outRgb = finalRgb * (alpha * vis) + glowCol * (1.0 - outA * 0.75);
  fragColor = vec4(max(outRgb, vec3(0.0)), outA);
}
`;

// ---------------------------------------------------------------------------
// Program 6: Ultimate Deep Abyssal Origin (abyss_origin)
// Austere brutalist pitch-black obsidian monolith rings + razor-thin relativistic Einstein photon ring!
// ---------------------------------------------------------------------------
const FRAG_ABYSS_ORIGIN = `${COMMON_HEADER}
mat3 rotAxisAngle(vec3 axis, float a) {
  float c = cos(a);
  float s = sin(a);
  float t = 1.0 - c;
  vec3 n = normalize(axis);
  return mat3(
    t * n.x * n.x + c,       t * n.x * n.y - s * n.z, t * n.x * n.z + s * n.y,
    t * n.x * n.y + s * n.z, t * n.y * n.y + c,       t * n.y * n.z - s * n.x,
    t * n.x * n.z - s * n.y, t * n.y * n.z + s * n.x, t * n.z * n.z + c
  );
}

float sdHexRing(vec3 p, float ringR, float halfW, float halfH) {
  vec2 a = abs(p.xz);
  float rHex = max(a.x, a.x * 0.5 + a.y * 0.8660254);
  float dr = abs(rHex - ringR) - halfW;
  float dy = abs(p.y) - halfH;
  return min(max(dr, dy), 0.0) + length(max(vec2(dr, dy), 0.0)) - 0.007;
}

float sdOctRing(vec3 p, float ringR, float halfW, float halfH) {
  vec2 a = abs(p.xz);
  float rOct = max(max(a.x, a.y), (a.x + a.y) * 0.70710678);
  float dr = abs(rOct - ringR) - halfW;
  float dy = abs(p.y) - halfH;
  return min(max(dr, dy), 0.0) + length(max(vec2(dr, dy), 0.0)) - 0.007;
}

vec2 mapAbyssOrigin(vec3 q, mat3 m1, mat3 m2, mat3 m3) {
  float d = length(q) - 0.245;
  float matId = 1.0;

  float r1 = sdHexRing(m1 * q, 0.49, 0.048, 0.044);
  if (r1 < d) { d = r1; matId = 2.0; }

  float r2 = sdOctRing(m2 * q, 0.73, 0.052, 0.048);
  if (r2 < d) { d = r2; matId = 2.0; }

  float r3 = sdHexRing(m3 * q, 0.96, 0.056, 0.054);
  if (r3 < d) { d = r3; matId = 2.0; }

  return vec2(d, matId);
}

vec3 calcAbyssNormal(vec3 q, mat3 m1, mat3 m2, mat3 m3) {
  const float e = 0.0030;
  return normalize(vec3(
    mapAbyssOrigin(q + vec3(e, 0.0, 0.0), m1, m2, m3).x - mapAbyssOrigin(q - vec3(e, 0.0, 0.0), m1, m2, m3).x,
    mapAbyssOrigin(q + vec3(0.0, e, 0.0), m1, m2, m3).x - mapAbyssOrigin(q - vec3(0.0, e, 0.0), m1, m2, m3).x,
    mapAbyssOrigin(q + vec3(0.0, 0.0, e), m1, m2, m3).x - mapAbyssOrigin(q - vec3(0.0, 0.0, e), m1, m2, m3).x
  ));
}

void main() {
  vec3 rd = getRayDir();
  vec3 relPos = uEntRelPosRad.xyz;
  float R = uEntRelPosRad.w;
  float alpha = uEntFwdAlpha.w;
  float phase = uEntUpPhase.w;
  float accent = uEntAccentDist.x;
  float boundR = R * uEntAccentDist.z;

  float proj = dot(relPos, rd);
  if (proj < -boundR) discard;

  vec3 perp = relPos - rd * max(proj, 0.0);
  float perp2 = dot(perp, perp);
  float boundR2 = boundR * boundR;
  if (perp2 >= boundR2) discard;

  float bUnit = sqrt(max(perp2, 0.0)) / max(R, 1e-6);

  // 1. Relativistic Einstein Gravitational Lensing Background Warp + Razor-Thin Photon Ring
  vec3 lensBgCol = vec3(0.0);
  float lensBgA = 0.0;
  vec3 lensArcCol = vec3(0.0);

  if (proj > 0.0 && bUnit < 2.20) {
    float pRight = -dot(perp, uCamRight);
    float pUp = -dot(perp, uCamUp);
    vec2 rad2D = vec2(pRight, pUp);
    float radLen = length(rad2D);
    vec2 radDir = (radLen > 1e-5) ? (rad2D / radLen) : vec2(1.0, 0.0);

    float envFade = smoothstep(2.20, 0.50, bUnit);
    float einsteinBend = (0.20 / max(bUnit * bUnit, 0.072)) * envFade;
    vec2 uvOffset = vec2(radDir.x / max(uAspect, 0.5), radDir.y) * clamp(einsteinBend * 0.072, 0.0, 0.16);
    vec2 warpedUv = clamp(vUv - uvOffset, vec2(0.002), vec2(0.998));

    vec2 tang = vec2(-radDir.y, radDir.x) * (0.011 * envFade);
    vec3 skyWarped = texture(uSkyTex, warpedUv).rgb * 0.74
                   + texture(uSkyTex, clamp(warpedUv + tang, vec2(0.002), vec2(0.998))).rgb * 0.13
                   + texture(uSkyTex, clamp(warpedUv - tang, vec2(0.002), vec2(0.998))).rgb * 0.13;

    // Deep dark event-horizon shadow depression immediately outside the central void
    float voidShadow = smoothstep(0.245, 0.33, bUnit);
    float causticBoost = 1.0 + 0.52 * exp(-pow((bUnit - 0.42) / 0.22, 2.0));
    skyWarped *= mix(0.03, causticBoost, voidShadow);

    // Razor-thin, physically sharp relativistic Einstein photon ring (zero puffy white/purple donut!)
    float ang = safeAtan(pUp, pRight);
    float arcShear = 0.56 + 0.44 * cos(2.0 * ang - phase * 0.14);
    float primaryArc = exp(-pow((bUnit - 0.295) / 0.011, 2.0)) * arcShear;
    float secondaryArc = exp(-pow((bUnit - 0.342) / 0.042, 2.0)) * 0.11;
    float outerShimmer = exp(-pow((bUnit - 0.46) / 0.13, 2.0)) * 0.025;

    vec3 colSilverCyan = vec3(0.38, 0.74, 0.90);
    vec3 colDeepIndigo = vec3(0.22, 0.29, 0.58);
    vec3 arcCol = mix(colDeepIndigo, colSilverCyan, clamp(primaryArc * 0.92 + 0.18 * sin(ang + phase * 0.18), 0.0, 1.0));
    float pulseBoost = 0.55 + 0.55 * accent;
    lensArcCol = arcCol * (primaryArc * 1.55 + secondaryArc * 0.52 + outerShimmer) * pulseBoost * alpha;

    float lMask = smoothstep(2.18, 1.12, bUnit) * alpha;
    lensBgCol = skyWarped * lMask;
    lensBgA = lMask;
  }

  // 2. Raymarch 3 Non-Orthogonal Brutalist Pitch-Black Obsidian Rings + Central Void Sphere
  float hitDist = 1e9;
  vec3 hitCol = vec3(0.0);
  float hitA = 0.0;

  float structR = R * 1.16;
  float structR2 = structR * structR;
  if (perp2 < structR2 && proj > -structR) {
    float hs = sqrt(max(structR2 - perp2, 0.0));
    float tNear = max(0.0, proj - hs);
    float tFar = proj + hs;

    mat3 basis = buildEntityBasis(uEntFwdAlpha.xyz, uEntUpPhase.xyz);
    mat3 invBasis = transpose(basis);

    mat3 m1 = rotAxisAngle(vec3(0.32, 0.88, 0.35),  phase * 0.082) * rotAxisAngle(vec3(1.0, 0.0, 0.0), 0.58);
    mat3 m2 = rotAxisAngle(vec3(-0.56, 0.64, 0.52), -phase * 0.056) * rotAxisAngle(vec3(0.0, 0.0, 1.0), 0.94);
    mat3 m3 = rotAxisAngle(vec3(0.18, 0.94, -0.28),  phase * 0.034) * rotAxisAngle(vec3(0.65, 0.0, 0.76), 1.18);

    float t = tNear;
    bool hit = false;
    float hitMat = 0.0;
    vec3 qHit = vec3(0.0);

    for (int i = 0; i < 34; i++) {
      if (t > tFar) break;
      vec3 q = (invBasis * (rd * t - relPos)) / R;
      vec2 res = mapAbyssOrigin(q, m1, m2, m3);
      if (res.x < 0.0022) {
        hit = true;
        hitMat = res.y;
        qHit = q;
        break;
      }
      t += max(res.x, 0.008) * R;
    }

    if (hit) {
      vec3 col = vec3(0.0);
      if (hitMat < 1.5) {
        // Absolute pitch-black central void sphere with hair-thin photon-horizon grazing edge
        vec3 N = normalize(basis * normalize(qHit));
        float ndv = clamp(dot(N, -rd), 0.0, 1.0);
        float edgePhoton = pow(1.0 - ndv, 9.0) * (0.30 + 0.38 * accent);
        col = vec3(0.34, 0.72, 0.88) * edgePhoton;
      } else {
        // Heavy, pitch-black matte basalt / anodized-obsidian monoliths catching ONLY sharp thin inner specular glints
        vec3 nLocal = calcAbyssNormal(qHit, m1, m2, m3);
        vec3 N = normalize(basis * nLocal);
        vec3 V = -rd;
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fres = 0.035 + 0.965 * pow(1.0 - ndv, 4.8);

        float rDist = max(length(qHit), 0.25);
        vec3 toCenterLocal = -qHit / rDist;
        float innerFace = clamp(dot(nLocal, toCenterLocal), 0.0, 1.0);
        vec3 toCenterW = normalize(basis * toCenterLocal);
        vec3 Hc = normalize(toCenterW + V);
        // Tight razor-crisp silver-cyan specular glint along chamfered inner monolith edges
        float innerSpec = pow(max(dot(N, Hc), 0.0), 86.0);

        vec3 glintCol = mix(vec3(0.28, 0.40, 0.70), vec3(0.56, 0.82, 0.94), innerFace);
        float attenC = (0.48 + 0.58 * accent) / (0.34 + rDist * rDist * 1.75);

        vec3 outerAmb = mix(vec3(0.005, 0.008, 0.018), vec3(0.011, 0.018, 0.034), N.y * 0.5 + 0.5);
        vec3 obsidianAlb = vec3(0.004, 0.005, 0.009);

        col = obsidianAlb * outerAmb * 1.1;
        col += (obsidianAlb * 1.8 * innerFace + vec3(0.062 * innerFace + 0.62 * innerSpec)) * glintCol * attenC;
        col += vec3(0.14, 0.28, 0.44) * fres * (0.065 + 0.11 * accent);
      }
      hitDist = t;
      hitA = clamp(alpha, 0.0, 1.0);
      hitCol = col * hitA;
    }
  }

  // Front-to-back composite: monolith rings/void OVER warped sky; photon arc in front of rear rings, behind front rings!
  vec3 outRgb = hitCol + lensBgCol * (1.0 - hitA);
  float outA = clamp(hitA + lensBgA * (1.0 - hitA), 0.0, 1.0);
  float arcOcc = (hitDist < proj) ? (1.0 - hitA) : 1.0;
  outRgb += lensArcCol * arcOcc;

  if (outA <= 0.001 && dot(outRgb, outRgb) <= 1e-6) discard;
  fragColor = vec4(max(outRgb, vec3(0.0)), outA);
}
`;

const FRAG_SOURCES: string[] = [
  FRAG_UAP_ORB,
  FRAG_BEACON_LIJUN,
  FRAG_LEVIATHAN,
  FRAG_CIGAR,
  FRAG_TRIANGLE,
  FRAG_EMPTY_POD,
  FRAG_ABYSS_ORIGIN,
];

interface PreparedEntity {
  kindIdx: number;
  rx: number;
  ry: number;
  rz: number;
  distKm: number;
  radiusKm: number;
  boundMul: number;
  fwd: Vec3;
  up: Vec3;
  alpha: number;
  phase: number;
  accent: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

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
  private programs: WebGLProgram[] = [];
  private uniforms: UniformCache[] = [];
  private vao: WebGLVertexArrayObject;
  private readonly flashRelPosRad = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);

  constructor(private gl: WebGL2RenderingContext) {
    for (let i = 0; i < KIND_ORDER.length; i++) {
      const prog = createProgram(gl, FULLSCREEN_VERT, FRAG_SOURCES[i], `entityPass:${KIND_ORDER[i]}`);
      this.programs.push(prog);
      this.uniforms.push(new UniformCache(gl, prog));
    }
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create EntityPass VAO');
    this.vao = vao;
  }

  render(params: EntityRenderParams): void {
    const count = Math.min(MAX_ENTITIES, params.entities.length);
    if (count === 0) return; // Zero-cost instant skip when no world entities are active!

    const gl = this.gl;
    const fbW = gl.drawingBufferWidth;
    const fbH = gl.drawingBufferHeight;
    if (fbW <= 0 || fbH <= 0) return;

    const camPos = params.camPos;
    const camAltKm = getSphericalAltKm(camPos);

    // 1. CPU float64 camera-relative transform + exact screen-space scissor culling
    const visible: PreparedEntity[] = [];
    for (let i = 0; i < count; i++) {
      const e = params.entities[i];
      if (e.alpha <= 0.004 || e.radiusKm <= 0) continue;

      const kindIdx = KIND_TO_IDX[e.kind] ?? 0;
      const rx = e.pos[0] - camPos[0];
      const ry = e.pos[1] - camPos[1];
      const rz = e.pos[2] - camPos[2];
      const distKm = Math.hypot(rx, ry, rz);

      const boundMul = KIND_BOUND_MUL[kindIdx] ?? 1.1;
      const boundR = e.radiusKm * boundMul;
      const needsPinprick = (kindIdx === 1 || kindIdx === 5) && distKm > 0.18;
      const rect = computeSphereScissor(
        [rx, ry, rz],
        boundR,
        params.right,
        params.up,
        params.forward,
        params.tanHalfFov,
        params.aspect,
        fbW,
        fbH,
        needsPinprick ? 52 : 0
      );
      if (!rect) continue; // Completely behind camera or offscreen -> skip draw call!

      visible.push({
        kindIdx,
        rx,
        ry,
        rz,
        distKm,
        radiusKm: e.radiusKm,
        boundMul,
        fwd: e.forward,
        up: e.up,
        alpha: clamp(e.alpha, 0.0, 1.0),
        phase: e.phase,
        accent: clamp(e.accent, 0.0, 1.0),
        sx: rect.sx,
        sy: rect.sy,
        sw: rect.sw,
        sh: rect.sh,
      });
    }

    if (visible.length === 0) return;

    // 2. Sort back-to-front by distKm (furthest first, nearest last) for exact premultiplied depth layering!
    visible.sort((a, b) => b.distKm - a.distKm);

    // 3. Exact float64 CPU camera-relative transform for active volumetric lightning flashes
    const lPos = params.lightning.posRadiusData;
    for (let k = 0; k < MAX_VOLUMETRIC_FLASHES; k++) {
      const o = k * 4;
      const rad = lPos[o + 3];
      if (rad > 0.001) {
        this.flashRelPosRad[o + 0] = lPos[o + 0] - camPos[0];
        this.flashRelPosRad[o + 1] = lPos[o + 1] - camPos[1];
        this.flashRelPosRad[o + 2] = lPos[o + 2] - camPos[2];
        this.flashRelPosRad[o + 3] = rad;
      } else {
        this.flashRelPosRad[o + 0] = 0;
        this.flashRelPosRad[o + 1] = 0;
        this.flashRelPosRad[o + 2] = 0;
        this.flashRelPosRad[o + 3] = 0;
      }
    }

    // 4. Bind shared textures & render state once, then draw each visible entity in its tight scissor box!
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, params.cloudDepthTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, params.cloudTex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, params.skyTex);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);

    const blackoutVal = clamp(params.blackoutIntensity, 0.0, 1.0);
    let lastKindIdx = -1;

    for (let i = 0; i < visible.length; i++) {
      const item = visible[i];
      const prog = this.programs[item.kindIdx];
      const u = this.uniforms[item.kindIdx];

      if (item.kindIdx !== lastKindIdx) {
        gl.useProgram(prog);
        gl.uniform1i(u.loc('uCloudDepthTex'), 0);
        gl.uniform1i(u.loc('uCloudTex'), 1);
        gl.uniform1i(u.loc('uSkyTex'), 2);
        gl.uniform3fv(u.loc('uCamRight'), params.right);
        gl.uniform3fv(u.loc('uCamUp'), params.up);
        gl.uniform3fv(u.loc('uCamForward'), params.forward);
        gl.uniform1f(u.loc('uTanHalfFov'), params.tanHalfFov);
        gl.uniform1f(u.loc('uAspect'), params.aspect);
        gl.uniform1f(u.loc('uTime'), params.time);
        gl.uniform1f(u.loc('uCamAltKm'), camAltKm);
        gl.uniform1f(u.loc('uBlackoutIntensity'), blackoutVal);
        gl.uniform4fv(u.loc('uFlashRelPosRad'), this.flashRelPosRad);
        gl.uniform4fv(u.loc('uFlashColPow'), params.lightning.colorPowerData);
        lastKindIdx = item.kindIdx;
      }

      gl.uniform4f(u.loc('uEntRelPosRad'), item.rx, item.ry, item.rz, item.radiusKm);
      gl.uniform4f(u.loc('uEntFwdAlpha'), item.fwd[0], item.fwd[1], item.fwd[2], item.alpha);
      gl.uniform4f(u.loc('uEntUpPhase'), item.up[0], item.up[1], item.up[2], item.phase);
      gl.uniform4f(u.loc('uEntAccentDist'), item.accent, item.distKm, item.boundMul, 0.0);

      gl.scissor(item.sx, item.sy, item.sw, item.sh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const prog of this.programs) {
      gl.deleteProgram(prog);
    }
    this.programs = [];
    this.uniforms = [];
    gl.deleteVertexArray(this.vao);
  }
}
