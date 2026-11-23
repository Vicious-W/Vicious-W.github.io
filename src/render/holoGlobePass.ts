// 3D Holographic Planetary Spatial Map (M2) rendered in true craft-local 3D space.
// Projects a restrained translucent amber & muted-green holographic gas giant above the
// lower-forward cockpit pedestal at (0.0, -0.435, -0.88) meters, adapting continuously
// from 230,000+ km deep-space orbital approach down through the 70,000 km Jovian interior
// to the planetary core boundary. Purely graphical (zero text/digits), linear HDR additive.

import { UniformCache, createProgram } from '../core/gl';
import { Vec3, clamp, cross3, lerp, normalize3, smoothstep } from '../core/math';
import { PLANET_RADIUS_KM, PLANET_RING_NORMAL } from '../world/atmosphereConfig';
import { ShipTelemetry } from '../world/shipState';

export interface HoloGlobeRenderParams {
  camLookRight: Vec3;
  camLookUp: Vec3;
  camLookForward: Vec3;
  tanHalfFov: number;
  aspect: number;
  telemetry: ShipTelemetry;
}

// Craft-local placement (meters): floats cleanly above the dark forward-lower pedestal.
const HOLO_CENTER: Vec3 = [0.0, -0.435, -0.88];
const HOLO_DISPLAY_R = 0.14;
const HOLO_NEAR_PLANET_R = 0.092;
const HOLO_CLIP_OUTER_R = 0.184;
const HOLO_FLOOR_Y = HOLO_CENTER[1] - 0.136;

// Theoretical Jovian internal boundary ratios (matching atmosphereConfig & pressureSystem).
const SHELL_SUPERCRITICAL_R = 0.82;
const SHELL_METALLIC_R = 0.55;
const SHELL_CORE_R = 0.18;

// Planetary ring radii matching skyPass.ts (1.28..2.26 R).
const RING_INNER_R = 1.28;
const RING_OUTER_R = 2.26;

// Dynamic buffer capacities (vertices, 8 floats each) — generous headroom, zero per-frame allocations.
const MAX_DYN_LINE_VERTS = 6144;
const MAX_DYN_TRI_VERTS = 1024;
const LINE_STRIDE_FLOATS = 8; // pos(3) + col(3) + alpha(1) + group(1)
const SHELL_STRIDE_FLOATS = 9; // pos(3) + normal(3) + params(3)

// Restrained linear-HDR cockpit instrument palette (tuned for ACES + gamma 2.2 + 0.85 bloom threshold).
const COL_GREEN_DIM: Vec3 = [0.045, 0.28, 0.155];
const COL_GREEN_MID: Vec3 = [0.075, 0.44, 0.245];
const COL_GREEN_HI: Vec3 = [0.14, 0.72, 0.40];
const COL_TEAL_INNER: Vec3 = [0.055, 0.34, 0.28];
const COL_AMBER_DIM: Vec3 = [0.46, 0.19, 0.032];
const COL_AMBER_MID: Vec3 = [0.78, 0.34, 0.055];
const COL_AMBER_HI: Vec3 = [1.28, 0.62, 0.12];
const COL_CRAFT_CORE: Vec3 = [1.85, 1.34, 0.68];
const COL_CRAFT_TICK: Vec3 = [1.35, 0.96, 0.42];
const COL_SIGNAL_CORE: Vec3 = [1.65, 0.92, 0.20];
const COL_SIGNAL_RING: Vec3 = [0.36, 0.96, 0.56];
const COL_CRIMSON_WARN: Vec3 = [1.65, 0.045, 0.028];
const COL_CALM_POCKET: Vec3 = [0.36, 0.78, 0.82];

const SHELL_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aParams; // x = shellId, y = lat/ringU, z = azimuth

uniform mat4 uViewProj;
uniform vec3 uPlanetCenter;
uniform float uPlanetRadius;
uniform vec3 uAxisX;
uniform vec3 uAxisY;
uniform vec3 uAxisZ;

out vec3 vCraftPos;
out vec3 vCraftNormal;
out vec3 vParams;

void main() {
  vec3 rotated = uAxisX * aPos.x + uAxisY * aPos.y + uAxisZ * aPos.z;
  vec3 craftPos = uPlanetCenter + rotated * uPlanetRadius;
  vec3 craftNorm = normalize(uAxisX * aNormal.x + uAxisY * aNormal.y + uAxisZ * aNormal.z);

  vCraftPos = craftPos;
  vCraftNormal = craftNorm;
  vParams = aParams;
  gl_Position = uViewProj * vec4(craftPos, 1.0);
}
`;

const SHELL_FRAG = `#version 300 es
precision highp float;

in vec3 vCraftPos;
in vec3 vCraftNormal;
in vec3 vParams;

out vec4 fragColor;

uniform vec3 uHoloCenter;
uniform vec3 uPlanetCenter;
uniform float uPlanetRadius;
uniform float uTime;
uniform float uPower;
uniform float uWarning;
uniform float uCalmPocket;
uniform float uDepthFactor;
uniform float uClipOuterR;
uniform float uFloorY;

void main() {
  // Soft holographic projection containment & console emitter floor fade.
  float rFromHolo = length(vCraftPos - uHoloCenter);
  float outerFade = 1.0 - smoothstep(uClipOuterR - 0.044, uClipOuterR, rFromHolo);
  float floorFade = smoothstep(uFloorY, uFloorY + 0.022, vCraftPos.y);
  float envMask = outerFade * floorFade;
  if (envMask <= 0.002) discard;

  vec3 viewDir = normalize(-vCraftPos);
  vec3 n = normalize(vCraftNormal);
  float ndv = dot(n, viewDir);
  float absNdv = clamp(abs(ndv), 0.0, 1.0);
  float oneMinusNdv = max(1e-4, 1.0 - absNdv);
  float frontWeight = mix(0.32, 1.0, smoothstep(-0.18, 0.22, ndv));
  float scan = 0.89 + 0.11 * sin(vCraftPos.y * 540.0 - uTime * 2.8);

  float shellId = vParams.x;
  vec3 radiance = vec3(0.0);
  float alpha = 0.0;

  if (shellId < 0.5) {
    // 0: Outer colossal 70,000 km gas giant holographic shell with Jovian zonal bands.
    float lat = vParams.y;
    float az = vParams.z;
    float wave = sin(az * 3.0 + uTime * 0.14) * 0.18;
    float bMajor = 0.5 + 0.5 * sin(lat * 20.0 + wave);
    float bFine = 0.5 + 0.5 * sin(lat * 44.0 - 0.8);
    float eqZone = exp(-lat * lat * 7.0);

    float fresnel = pow(oneMinusNdv, 2.9);
    vec3 greenCol = vec3(0.050, 0.34, 0.19);
    vec3 amberCol = vec3(0.56, 0.24, 0.042);
    vec3 baseCol = mix(greenCol, amberCol, eqZone * 0.36 + bMajor * 0.14);

    // Subtle crimson stress tint along lower shell rim when deep in warning zone.
    float warnPulse = 0.55 + 0.45 * sin(uTime * (4.0 + uWarning * 4.5));
    baseCol = mix(baseCol, vec3(0.75, 0.06, 0.04), uWarning * 0.26 * warnPulse * (1.0 - uCalmPocket));

    float fill = (0.022 + 0.036 * bMajor * (0.65 + 0.35 * bFine)) * frontWeight;
    float rim = fresnel * 0.36 * mix(0.45, 1.0, frontWeight);
    alpha = (fill + rim) * scan;
    radiance = baseCol * (0.72 + fresnel * 1.18);
  } else if (shellId < 1.5) {
    // 1: Liquid Metallic Hydrogen dynamo transition shell (~0.55 R).
    float fresnel = pow(oneMinusNdv, 2.4);
    float warnPulse = 0.52 + 0.48 * sin(uTime * (4.2 + uWarning * 4.8));
    vec3 nomCol = vec3(0.18, 0.36, 0.18);
    vec3 warnCol = mix(vec3(1.55, 0.048, 0.030), vec3(0.30, 0.72, 0.78), uCalmPocket * 0.85);
    vec3 col = mix(nomCol, warnCol, clamp(uWarning * 1.15, 0.0, 1.0));

    float nomAlpha = (0.014 + 0.095 * fresnel) * (0.55 + 0.45 * uDepthFactor);
    float warnAlpha = (0.045 + 0.30 * fresnel) * warnPulse;
    alpha = mix(nomAlpha, warnAlpha, uWarning) * frontWeight * scan;
    radiance = col * (0.70 + fresnel * 0.95);
  } else if (shellId < 2.5) {
    // 2: Dim-amber Planetary Core (~0.18 R), flaring pulsing dark crimson under critical pressure.
    float fresnel = pow(oneMinusNdv, 1.9);
    float breath = 0.86 + 0.14 * sin(uTime * 1.65);
    float warnPulse = 0.55 + 0.45 * sin(uTime * (4.8 + uWarning * 5.2));
    vec3 coreAmber = vec3(0.92, 0.36, 0.055);
    vec3 coreCrimson = mix(vec3(1.90, 0.055, 0.032), vec3(0.38, 0.82, 0.88), uCalmPocket * 0.78);
    vec3 col = mix(coreAmber, coreCrimson, clamp(uWarning * 1.1, 0.0, 1.0));

    float baseA = (0.14 + 0.32 * fresnel) * breath;
    float warnA = (0.24 + 0.44 * fresnel) * warnPulse;
    alpha = mix(baseA, warnA, uWarning) * mix(0.55, 1.0, frontWeight) * scan;
    radiance = col * (0.85 + fresnel * 0.65);
  } else {
    // 3: Tilted Planetary Ring Plane (1.28..2.26 R) with Cassini & Encke structure.
    float u = vParams.y;
    float az = vParams.z;
    float ringC = smoothstep(0.0, 0.16, u) * (1.0 - smoothstep(0.16, 0.32, u)) * 0.30;
    float ringB = smoothstep(0.14, 0.27, u) * (1.0 - smoothstep(0.52, 0.60, u)) * 0.76;
    float ringA = smoothstep(0.60, 0.67, u) * (1.0 - smoothstep(0.82, 1.0, u)) * 0.55;
    float dCas = (u - 0.585) / 0.024;
    float dEnc = (u - 0.86) / 0.009;
    float cassini = 1.0 - 0.94 * exp(-dCas * dCas);
    float encke = 1.0 - 0.82 * exp(-dEnc * dEnc);
    float ringlets = 0.74 + 0.26 * sin(u * 130.0);
    float shimmer = 0.90 + 0.10 * sin(az * 6.0 - uTime * 0.55);
    float density = (ringC + ringB + ringA) * cassini * encke * ringlets * shimmer;
    if (density <= 0.005) discard;

    // Subtle 3D depth cue: ring arc in front of planet center reads crisper than far arc behind it.
    vec3 toCenter = normalize(-uPlanetCenter);
    float sideDepth = dot(vCraftPos - uPlanetCenter, toCenter) / max(uPlanetRadius, 1e-4);
    float depthCue = mix(0.42, 1.0, smoothstep(-0.75, 0.45, sideDepth));

    // Gently attenuate ring pixels occluded behind the opaque-feeling planet sphere silhouette.
    vec3 oc = -uPlanetCenter;
    float b = dot(oc, -viewDir);
    float perpSq = dot(oc, oc) - b * b;
    float behindGlobe = step(0.0, -sideDepth) * (1.0 - smoothstep(uPlanetRadius * 0.90, uPlanetRadius * 1.02, sqrt(max(0.0, perpSq))));
    depthCue *= mix(1.0, 0.36, behindGlobe);

    vec3 ringCol = mix(vec3(0.075, 0.38, 0.21), vec3(0.68, 0.31, 0.055), 0.38 + 0.24 * ringB);
    alpha = density * 0.28 * depthCue * scan;
    radiance = ringCol * (0.75 + 0.35 * density);
  }

  fragColor = vec4(radiance * uPower, clamp(alpha * envMask, 0.0, 1.0));
}
`;

const LINE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in float aAlpha;
layout(location = 3) in float aGroup;

uniform mat4 uViewProj;
uniform float uUsePlanetModel;
uniform vec3 uPlanetCenter;
uniform float uPlanetRadius;
uniform vec3 uAxisX;
uniform vec3 uAxisY;
uniform vec3 uAxisZ;
uniform float uTime;
uniform float uWarning;
uniform float uCalmPocket;
uniform float uDepthFactor;

out vec3 vCraftPos;
out vec3 vColor;
out float vAlpha;
out float vGroup;

void main() {
  vec3 craftPos = aPos;
  vec3 col = aColor;
  float alpha = aAlpha;

  if (uUsePlanetModel > 0.5) {
    vec3 rotated = uAxisX * aPos.x + uAxisY * aPos.y + uAxisZ * aPos.z;
    craftPos = uPlanetCenter + rotated * uPlanetRadius;

    vec3 viewDir = normalize(-craftPos);
    vec3 radialDir = normalize(rotated + vec3(1e-6));
    float facing = dot(radialDir, viewDir);

    if (aGroup < 0.5) {
      // 0: Outer planet sphere wireframes — front hemisphere crisp, back dimmed for 3D legibility.
      alpha *= mix(0.32, 1.0, smoothstep(-0.28, 0.35, facing));
    } else if (aGroup < 1.5) {
      // 1: Tilted planetary ring wire arcs — gentle front/back depth gradient.
      vec3 toCamCenter = normalize(-uPlanetCenter);
      float side = dot(rotated, toCamCenter);
      alpha *= mix(0.40, 1.0, smoothstep(-0.85, 0.55, side));
    } else if (aGroup < 2.5) {
      // 2: Supercritical H2 mantle (~0.82 R).
      alpha *= mix(0.38, 1.0, smoothstep(-0.35, 0.40, facing)) * (0.68 + 0.42 * uDepthFactor);
    } else if (aGroup < 3.5) {
      // 3: Liquid Metallic Hydrogen shell (~0.55 R) — pulses ominous dark crimson under warning.
      float warnPulse = 0.52 + 0.48 * sin(uTime * (4.2 + uWarning * 4.8));
      vec3 warnCol = mix(vec3(1.65, 0.048, 0.030), vec3(0.34, 0.78, 0.84), uCalmPocket * 0.85);
      col = mix(col, warnCol, clamp(uWarning * 1.15, 0.0, 1.0));
      float frontDim = mix(0.42, 1.0, smoothstep(-0.35, 0.40, facing));
      alpha *= frontDim * mix(0.65 + 0.40 * uDepthFactor, 1.45 * warnPulse, uWarning);
    } else if (aGroup < 4.5) {
      // 4: Planetary Core (~0.18 R) — dim amber -> intense crimson warning pulse.
      float warnPulse = 0.56 + 0.44 * sin(uTime * (4.8 + uWarning * 5.2));
      vec3 warnCol = mix(vec3(1.90, 0.055, 0.032), vec3(0.42, 0.86, 0.90), uCalmPocket * 0.80);
      col = mix(col, warnCol, clamp(uWarning * 1.15, 0.0, 1.0));
      alpha *= mix(0.85, 1.35 * warnPulse, uWarning);
    }
  }

  vCraftPos = craftPos;
  vColor = col;
  vAlpha = alpha;
  vGroup = aGroup;
  gl_Position = uViewProj * vec4(craftPos, 1.0);
}
`;

const LINE_FRAG = `#version 300 es
precision highp float;

in vec3 vCraftPos;
in vec3 vColor;
in float vAlpha;
in float vGroup;

out vec4 fragColor;

uniform vec3 uHoloCenter;
uniform float uTime;
uniform float uPower;
uniform float uClipOuterR;
uniform float uFloorY;

void main() {
  float envMask = 1.0;
  float scan = 1.0;

  if (vGroup < 5.5) {
    float rFromHolo = length(vCraftPos - uHoloCenter);
    float outerFade = 1.0 - smoothstep(uClipOuterR - 0.038, uClipOuterR, rFromHolo);
    float floorFade = smoothstep(uFloorY, uFloorY + 0.018, vCraftPos.y);
    envMask = outerFade * floorFade;
    if (envMask <= 0.002) discard;
    scan = 0.91 + 0.09 * sin(vCraftPos.y * 540.0 - uTime * 2.8);
  }

  float a = clamp(vAlpha * envMask * scan, 0.0, 1.0);
  if (a <= 0.001) discard;
  fragColor = vec4(vColor * uPower, a);
}
`;

// Helper: write a perspective matrix directly from tanHalfFov & aspect into out (zero alloc).
function writePerspective(out: Float32Array, tanHalfFov: number, aspect: number, near: number, far: number): void {
  const f = 1.0 / Math.max(tanHalfFov, 1e-4);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / Math.max(aspect, 1e-4);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
}

// Helper: write camera view matrix for eye = (0, 0, 0) in craft-local space (zero alloc).
function writeOriginView(out: Float32Array, right: Vec3, up: Vec3, forward: Vec3): void {
  out[0] = right[0];
  out[1] = up[0];
  out[2] = -forward[0];
  out[3] = 0;

  out[4] = right[1];
  out[5] = up[1];
  out[6] = -forward[1];
  out[7] = 0;

  out[8] = right[2];
  out[9] = up[2];
  out[10] = -forward[2];
  out[11] = 0;

  out[12] = 0;
  out[13] = 0;
  out[14] = 0;
  out[15] = 1;
}

// Helper: column-major 4x4 matrix multiply into preallocated out.
function mulMat4Into(out: Float32Array, a: Float32Array, b: Float32Array): void {
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4 + 0];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

function buildStaticShellGeometry(): Float32Array {
  const data: number[] = [];

  const pushVert = (
    px: number, py: number, pz: number,
    nx: number, ny: number, nz: number,
    shellId: number, u: number, v: number
  ) => {
    data.push(px, py, pz, nx, ny, nz, shellId, u, v);
  };

  const addUvSphere = (radius: number, segU: number, segV: number, shellId: number) => {
    for (let j = 0; j < segV; j++) {
      const v0 = j / segV;
      const v1 = (j + 1) / segV;
      const phi0 = (v0 - 0.5) * Math.PI;
      const phi1 = (v1 - 0.5) * Math.PI;
      const sp0 = Math.sin(phi0);
      const cp0 = Math.cos(phi0);
      const sp1 = Math.sin(phi1);
      const cp1 = Math.cos(phi1);

      for (let i = 0; i < segU; i++) {
        const az0 = (i / segU) * Math.PI * 2;
        const az1 = ((i + 1) / segU) * Math.PI * 2;
        const ca0 = Math.cos(az0);
        const sa0 = Math.sin(az0);
        const ca1 = Math.cos(az1);
        const sa1 = Math.sin(az1);

        const n00x = cp0 * ca0, n00y = sp0, n00z = cp0 * sa0;
        const n10x = cp0 * ca1, n10y = sp0, n10z = cp0 * sa1;
        const n01x = cp1 * ca0, n01y = sp1, n01z = cp1 * sa0;
        const n11x = cp1 * ca1, n11y = sp1, n11z = cp1 * sa1;

        // Triangle 1
        pushVert(n00x * radius, n00y * radius, n00z * radius, n00x, n00y, n00z, shellId, sp0, az0);
        pushVert(n10x * radius, n10y * radius, n10z * radius, n10x, n10y, n10z, shellId, sp0, az1);
        pushVert(n11x * radius, n11y * radius, n11z * radius, n11x, n11y, n11z, shellId, sp1, az1);
        // Triangle 2
        pushVert(n00x * radius, n00y * radius, n00z * radius, n00x, n00y, n00z, shellId, sp0, az0);
        pushVert(n11x * radius, n11y * radius, n11z * radius, n11x, n11y, n11z, shellId, sp1, az1);
        pushVert(n01x * radius, n01y * radius, n01z * radius, n01x, n01y, n01z, shellId, sp1, az0);
      }
    }
  };

  // 0: Outer gas giant shell (R = 1.0)
  addUvSphere(1.0, 36, 20, 0.0);
  // 1: Liquid Metallic Hydrogen transition shell (0.55 R)
  addUvSphere(SHELL_METALLIC_R, 24, 14, 1.0);
  // 2: Dim-amber Planetary Core (0.18 R)
  addUvSphere(SHELL_CORE_R, 20, 12, 2.0);

  // 3: Tilted Planetary Ring Annulus (1.28..2.26 R in planet equatorial XZ plane)
  const ringSegs = 72;
  for (let i = 0; i < ringSegs; i++) {
    const az0 = (i / ringSegs) * Math.PI * 2;
    const az1 = ((i + 1) / ringSegs) * Math.PI * 2;
    const c0 = Math.cos(az0), s0 = Math.sin(az0);
    const c1 = Math.cos(az1), s1 = Math.sin(az1);

    pushVert(c0 * RING_INNER_R, 0, s0 * RING_INNER_R, 0, 1, 0, 3.0, 0.0, az0);
    pushVert(c0 * RING_OUTER_R, 0, s0 * RING_OUTER_R, 0, 1, 0, 3.0, 1.0, az0);
    pushVert(c1 * RING_OUTER_R, 0, s1 * RING_OUTER_R, 0, 1, 0, 3.0, 1.0, az1);

    pushVert(c0 * RING_INNER_R, 0, s0 * RING_INNER_R, 0, 1, 0, 3.0, 0.0, az0);
    pushVert(c1 * RING_OUTER_R, 0, s1 * RING_OUTER_R, 0, 1, 0, 3.0, 1.0, az1);
    pushVert(c1 * RING_INNER_R, 0, s1 * RING_INNER_R, 0, 1, 0, 3.0, 0.0, az1);
  }

  return new Float32Array(data);
}

function buildStaticPlanetWireGeometry(): Float32Array {
  const data: number[] = [];

  const pushSeg = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    col: Vec3, alpha: number, group: number
  ) => {
    data.push(ax, ay, az, col[0], col[1], col[2], alpha, group);
    data.push(bx, by, bz, col[0], col[1], col[2], alpha, group);
  };

  const addLatRing = (radius: number, latDeg: number, segs: number, col: Vec3, alpha: number, group: number) => {
    const rad = (latDeg * Math.PI) / 180;
    const y = Math.sin(rad) * radius;
    const r = Math.cos(rad) * radius;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      pushSeg(
        Math.cos(a0) * r, y, Math.sin(a0) * r,
        Math.cos(a1) * r, y, Math.sin(a1) * r,
        col, alpha, group
      );
    }
  };

  const addMeridians = (radius: number, count: number, segs: number, col: Vec3, alpha: number, group: number) => {
    for (let m = 0; m < count; m++) {
      const az = (m / count) * Math.PI;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      for (let i = 0; i < segs; i++) {
        const t0 = (i / segs) * Math.PI * 2;
        const t1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(t0) * radius;
        const s0 = Math.sin(t0) * radius;
        const c1 = Math.cos(t1) * radius;
        const s1 = Math.sin(t1) * radius;
        pushSeg(c0 * ca, s0, c0 * sa, c1 * ca, s1, c1 * sa, col, alpha, group);
      }
    }
  };

  // --- Group 0: Outer 70,000 km Gas Giant Wireframe ---
  addLatRing(1.0, 0, 72, COL_AMBER_MID, 0.56, 0.0);
  for (const lat of [-72, -52, -34, -17, 17, 34, 52, 72]) {
    const isMajor = Math.abs(lat) === 34;
    addLatRing(1.0, lat, 60, isMajor ? COL_GREEN_MID : COL_GREEN_DIM, isMajor ? 0.42 : 0.28, 0.0);
  }
  addMeridians(1.0, 6, 48, COL_GREEN_DIM, 0.27, 0.0); // 6 great circles = 12 longitude meridians

  // Delicate polar spin-axis ticks
  pushSeg(0, 1.03, 0, 0, 1.14, 0, COL_GREEN_MID, 0.46, 0.0);
  pushSeg(0, -1.03, 0, 0, -1.14, 0, COL_GREEN_MID, 0.46, 0.0);

  // --- Group 1: Tilted Planetary Ring Plane Wire Arcs (1.28..2.26 R) ---
  addLatRing(RING_INNER_R, 0, 76, COL_GREEN_MID, 0.34, 1.0);
  addLatRing(1.52, 0, 76, COL_AMBER_DIM, 0.26, 1.0);
  addLatRing(1.855, 0, 80, COL_AMBER_MID, 0.32, 1.0); // Cassini Division outer lip
  addLatRing(RING_OUTER_R, 0, 84, COL_GREEN_DIM, 0.28, 1.0);

  // 12 subtle radial tick marks across inner & outer ring boundaries
  for (let i = 0; i < 12; i++) {
    const az = (i / 12) * Math.PI * 2;
    const c = Math.cos(az);
    const s = Math.sin(az);
    pushSeg(c * RING_INNER_R, 0, s * RING_INNER_R, c * (RING_INNER_R + 0.08), 0, s * (RING_INNER_R + 0.08), COL_AMBER_DIM, 0.32, 1.0);
    pushSeg(c * (RING_OUTER_R - 0.09), 0, s * (RING_OUTER_R - 0.09), c * RING_OUTER_R, 0, s * RING_OUTER_R, COL_GREEN_DIM, 0.28, 1.0);
  }

  // --- Group 2: Supercritical Fluid H2 Mantle (~0.82 R) ---
  addLatRing(SHELL_SUPERCRITICAL_R, 0, 56, COL_TEAL_INNER, 0.26, 2.0);
  addLatRing(SHELL_SUPERCRITICAL_R, 38, 44, COL_TEAL_INNER, 0.16, 2.0);
  addLatRing(SHELL_SUPERCRITICAL_R, -38, 44, COL_TEAL_INNER, 0.16, 2.0);
  addMeridians(SHELL_SUPERCRITICAL_R, 2, 36, COL_TEAL_INNER, 0.17, 2.0);

  // --- Group 3: Liquid Metallic Hydrogen Transition (~0.55 R) ---
  addLatRing(SHELL_METALLIC_R, 0, 48, COL_AMBER_DIM, 0.36, 3.0);
  addLatRing(SHELL_METALLIC_R, 42, 36, COL_AMBER_DIM, 0.22, 3.0);
  addLatRing(SHELL_METALLIC_R, -42, 36, COL_AMBER_DIM, 0.22, 3.0);
  addMeridians(SHELL_METALLIC_R, 3, 32, COL_AMBER_DIM, 0.24, 3.0);

  // --- Group 4: Planetary Core Boundary (~0.18 R) ---
  addLatRing(SHELL_CORE_R, 0, 32, COL_AMBER_HI, 0.62, 4.0);
  addMeridians(SHELL_CORE_R, 3, 24, COL_AMBER_MID, 0.48, 4.0);

  return new Float32Array(data);
}

export class HoloGlobePass {
  private shellProg: WebGLProgram;
  private lineProg: WebGLProgram;
  private uShell: UniformCache;
  private uLine: UniformCache;

  private shellVao: WebGLVertexArrayObject;
  private shellBuf: WebGLBuffer;
  private shellVertCount: number;

  private staticWireVao: WebGLVertexArrayObject;
  private staticWireBuf: WebGLBuffer;
  private staticWireVertCount: number;

  private dynLineVao: WebGLVertexArrayObject;
  private dynLineBuf: WebGLBuffer;
  private dynLineData = new Float32Array(MAX_DYN_LINE_VERTS * LINE_STRIDE_FLOATS);
  private dynLineVertCount = 0;

  private dynTriVao: WebGLVertexArrayObject;
  private dynTriBuf: WebGLBuffer;
  private dynTriData = new Float32Array(MAX_DYN_TRI_VERTS * LINE_STRIDE_FLOATS);
  private dynTriVertCount = 0;

  // Preallocated scratch matrices (zero per-frame GC).
  private projMat = new Float32Array(16);
  private viewMat = new Float32Array(16);
  private viewProjMat = new Float32Array(16);

  // Active frame planetary transform state.
  private cosYaw = 1;
  private sinYaw = 0;
  private planetCenterHolo: Vec3 = [HOLO_CENTER[0], HOLO_CENTER[1], HOLO_CENTER[2]];
  private planetRadiusM = HOLO_NEAR_PLANET_R;
  private kmToMeters = HOLO_NEAR_PLANET_R / PLANET_RADIUS_KM;

  constructor(private gl: WebGL2RenderingContext) {
    this.shellProg = createProgram(gl, SHELL_VERT, SHELL_FRAG, 'holoGlobeShell');
    this.lineProg = createProgram(gl, LINE_VERT, LINE_FRAG, 'holoGlobeLine');
    this.uShell = new UniformCache(gl, this.shellProg);
    this.uLine = new UniformCache(gl, this.lineProg);

    // 1. Static translucent holographic shells + ring disc VAO
    const shellVerts = buildStaticShellGeometry();
    this.shellVertCount = shellVerts.length / SHELL_STRIDE_FLOATS;
    this.shellVao = gl.createVertexArray()!;
    this.shellBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.shellVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shellBuf);
    gl.bufferData(gl.ARRAY_BUFFER, shellVerts, gl.STATIC_DRAW);
    const shellStrideBytes = SHELL_STRIDE_FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, shellStrideBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, shellStrideBytes, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, shellStrideBytes, 24);

    // Helper to configure the shared 8-float layout used by static wireframes & dynamic geometry.
    const setupLineVao = (buf: WebGLBuffer, dataOrBytes: Float32Array | number, usage: number): WebGLVertexArrayObject => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      if (typeof dataOrBytes === 'number') {
        gl.bufferData(gl.ARRAY_BUFFER, dataOrBytes, usage);
      } else {
        gl.bufferData(gl.ARRAY_BUFFER, dataOrBytes, usage);
      }
      const stride = LINE_STRIDE_FLOATS * 4;
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 28);
      return vao;
    };

    // 2. Static planet + rings + interior Jovian shell wireframes VAO
    const staticWires = buildStaticPlanetWireGeometry();
    this.staticWireVertCount = staticWires.length / LINE_STRIDE_FLOATS;
    this.staticWireBuf = gl.createBuffer()!;
    this.staticWireVao = setupLineVao(this.staticWireBuf, staticWires, gl.STATIC_DRAW);

    // 3. Dynamic lines VAO (route, trail, depth needle, craft ticks, signal rings, emitter ring)
    this.dynLineBuf = gl.createBuffer()!;
    this.dynLineVao = setupLineVao(this.dynLineBuf, this.dynLineData.byteLength, gl.DYNAMIC_DRAW);

    // 4. Dynamic triangles VAO (craft octahedron, signal octahedron, emitter projector cone)
    this.dynTriBuf = gl.createBuffer()!;
    this.dynTriVao = setupLineVao(this.dynTriBuf, this.dynTriData.byteLength, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private pushDynLine(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cr: number, cg: number, cb: number,
    alphaA: number, alphaB: number,
    group: number
  ): void {
    if (this.dynLineVertCount + 2 > MAX_DYN_LINE_VERTS) return;
    let o = this.dynLineVertCount * LINE_STRIDE_FLOATS;
    const d = this.dynLineData;
    d[o++] = ax; d[o++] = ay; d[o++] = az;
    d[o++] = cr; d[o++] = cg; d[o++] = cb;
    d[o++] = alphaA; d[o++] = group;

    d[o++] = bx; d[o++] = by; d[o++] = bz;
    d[o++] = cr; d[o++] = cg; d[o++] = cb;
    d[o++] = alphaB; d[o++] = group;
    this.dynLineVertCount += 2;
  }

  private pushDynTri(
    ax: number, ay: number, az: number, aAlpha: number,
    bx: number, by: number, bz: number, bAlpha: number,
    cx: number, cy: number, cz: number, cAlpha: number,
    cr: number, cg: number, cb: number,
    group: number
  ): void {
    if (this.dynTriVertCount + 3 > MAX_DYN_TRI_VERTS) return;
    let o = this.dynTriVertCount * LINE_STRIDE_FLOATS;
    const d = this.dynTriData;
    d[o++] = ax; d[o++] = ay; d[o++] = az;
    d[o++] = cr; d[o++] = cg; d[o++] = cb;
    d[o++] = aAlpha; d[o++] = group;

    d[o++] = bx; d[o++] = by; d[o++] = bz;
    d[o++] = cr; d[o++] = cg; d[o++] = cb;
    d[o++] = bAlpha; d[o++] = group;

    d[o++] = cx; d[o++] = cy; d[o++] = cz;
    d[o++] = cr; d[o++] = cg; d[o++] = cb;
    d[o++] = cAlpha; d[o++] = group;
    this.dynTriVertCount += 3;
  }

  // Rotate world vector by -craftYaw around Y so craft forward maps to craft-local -Z.
  private rotateWorldDir(wx: number, wy: number, wz: number, out: Vec3): void {
    out[0] = this.cosYaw * wx + this.sinYaw * wz;
    out[1] = wy;
    out[2] = -this.sinYaw * wx + this.cosYaw * wz;
  }

  // Exact IEEE-754 float64 world km -> craft-local hologram meters.
  private worldKmToHolo(wp: Vec3, out: Vec3): void {
    const rx = wp[0];
    const ry = wp[1] + PLANET_RADIUS_KM;
    const rz = wp[2];
    const hx = this.cosYaw * rx + this.sinYaw * rz;
    const hz = -this.sinYaw * rx + this.cosYaw * rz;
    const s = this.kmToMeters;
    out[0] = this.planetCenterHolo[0] + hx * s;
    out[1] = this.planetCenterHolo[1] + ry * s;
    out[2] = this.planetCenterHolo[2] + hz * s;
  }

  private pushOctahedron(
    cx: number, cy: number, cz: number,
    rad: number, col: Vec3, alpha: number, group: number
  ): void {
    const r = rad;
    const tx = cx, ty = cy + r, tz = cz;
    const bx = cx, by = cy - r, bz = cz;
    const px = cx + r, py = cy, pz = cz;
    const nx = cx - r, ny = cy, nz = cz;
    const fz = cz + r, bz2 = cz - r;

    // Upper 4 faces
    this.pushDynTri(tx, ty, tz, alpha, px, py, pz, alpha * 0.85, cx, cy, fz, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, cx, cy, fz, alpha * 0.85, nx, ny, nz, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, nx, ny, nz, alpha * 0.85, cx, cy, bz2, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, cx, cy, bz2, alpha * 0.85, px, py, pz, alpha * 0.85, col[0], col[1], col[2], group);
    // Lower 4 faces
    this.pushDynTri(bx, by, bz, alpha * 0.9, cx, cy, fz, alpha * 0.8, px, py, pz, alpha * 0.8, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, nx, ny, nz, alpha * 0.8, cx, cy, fz, alpha * 0.8, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, cx, cy, bz2, alpha * 0.8, nx, ny, nz, alpha * 0.8, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, px, py, pz, alpha * 0.8, cx, cy, bz2, alpha * 0.8, col[0], col[1], col[2], group);
  }

  private pushRing3D(
    cx: number, cy: number, cz: number,
    uAxis: Vec3, vAxis: Vec3,
    radius: number, segs: number,
    col: Vec3, alpha: number, group: number
  ): void {
    let prevX = cx + uAxis[0] * radius;
    let prevY = cy + uAxis[1] * radius;
    let prevZ = cz + uAxis[2] * radius;
    for (let i = 1; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const ca = Math.cos(ang) * radius;
      const sa = Math.sin(ang) * radius;
      const nx = cx + uAxis[0] * ca + vAxis[0] * sa;
      const ny = cy + uAxis[1] * ca + vAxis[1] * sa;
      const nz = cz + uAxis[2] * ca + vAxis[2] * sa;
      this.pushDynLine(prevX, prevY, prevZ, nx, ny, nz, col[0], col[1], col[2], alpha, alpha, group);
      prevX = nx;
      prevY = ny;
      prevZ = nz;
    }
  }

  private buildDynamicGeometry(telemetry: ShipTelemetry, warning: number, calmPocket: number): void {
    this.dynLineVertCount = 0;
    this.dynTriVertCount = 0;

    const t = telemetry.time;
    const altKm = telemetry.altKm;

    // -------------------------------------------------------------------------
    // 1. Subtle Holographic Emitter Base Dish, Projector Cone & Yaw Compass Ring
    // -------------------------------------------------------------------------
    const baseY = HOLO_CENTER[1] - 0.132;
    const coneTopY = HOLO_CENTER[1] - 0.088;
    const baseR = 0.056;
    const topR = 0.094;
    const warnPulse = 0.55 + 0.45 * Math.sin(t * (4.4 + warning * 4.5));
    const emitterCol: Vec3 = [
      lerp(COL_GREEN_DIM[0], COL_CRIMSON_WARN[0] * 0.55, warning * (1 - calmPocket)),
      lerp(COL_GREEN_DIM[1], COL_CRIMSON_WARN[1] * 0.55, warning * (1 - calmPocket)),
      lerp(COL_GREEN_DIM[2], COL_CRIMSON_WARN[2] * 0.55, warning * (1 - calmPocket)),
    ];

    // Faint upward optical projection cone anchoring globe to cockpit console lip
    const coneSegs = 28;
    for (let i = 0; i < coneSegs; i++) {
      const a0 = (i / coneSegs) * Math.PI * 2;
      const a1 = ((i + 1) / coneSegs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const bAlpha = 0.12 + 0.05 * warning * warnPulse;

      this.pushDynTri(
        HOLO_CENTER[0] + c0 * baseR, baseY, HOLO_CENTER[2] + s0 * baseR, bAlpha,
        HOLO_CENTER[0] + c1 * baseR, baseY, HOLO_CENTER[2] + s1 * baseR, bAlpha,
        HOLO_CENTER[0] + c1 * topR, coneTopY, HOLO_CENTER[2] + s1 * topR, 0.0,
        emitterCol[0], emitterCol[1], emitterCol[2], 6.0
      );
      this.pushDynTri(
        HOLO_CENTER[0] + c0 * baseR, baseY, HOLO_CENTER[2] + s0 * baseR, bAlpha,
        HOLO_CENTER[0] + c1 * topR, coneTopY, HOLO_CENTER[2] + s1 * topR, 0.0,
        HOLO_CENTER[0] + c0 * topR, coneTopY, HOLO_CENTER[2] + s0 * topR, 0.0,
        emitterCol[0], emitterCol[1], emitterCol[2], 6.0
      );
    }

    // Crisp emitter base ring + heading-coupled azimuth graduation ticks (zero text!)
    const hRight: Vec3 = [1, 0, 0];
    const hBack: Vec3 = [0, 0, 1];
    this.pushRing3D(HOLO_CENTER[0], baseY, HOLO_CENTER[2], hRight, hBack, baseR, 44, emitterCol, 0.42, 6.0);
    this.pushRing3D(HOLO_CENTER[0], baseY + 0.002, HOLO_CENTER[2], hRight, hBack, baseR * 0.68, 32, COL_AMBER_DIM, 0.24, 6.0);
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 - telemetry.craftYaw;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const isCardinal = i % 4 === 0;
      const r0 = baseR * (isCardinal ? 1.02 : 1.04);
      const r1 = baseR * (isCardinal ? 1.24 : 1.13);
      const tickCol = isCardinal ? COL_AMBER_MID : COL_GREEN_DIM;
      this.pushDynLine(
        HOLO_CENTER[0] + ca * r0, baseY, HOLO_CENTER[2] + sa * r0,
        HOLO_CENTER[0] + ca * r1, baseY, HOLO_CENTER[2] + sa * r1,
        tickCol[0], tickCol[1], tickCol[2],
        isCardinal ? 0.48 : 0.25, isCardinal ? 0.30 : 0.16, 6.0
      );
    }

    // Whisper-subtle outer holographic display cage arcs framing the 0.14m spherical volume
    for (let k = 0; k < 4; k++) {
      const az = (k * 0.5 + 0.25) * Math.PI;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const segs = 6;
      for (let s = 0; s < segs; s++) {
        const p0 = lerp(-0.24, 0.24, s / segs);
        const p1 = lerp(-0.24, 0.24, (s + 1) / segs);
        const r0 = Math.cos(p0) * HOLO_DISPLAY_R;
        const r1 = Math.cos(p1) * HOLO_DISPLAY_R;
        const aMid = 1.0 - Math.abs((s + 0.5) / segs - 0.5) * 1.6;
        this.pushDynLine(
          HOLO_CENTER[0] + ca * r0, HOLO_CENTER[1] + Math.sin(p0) * HOLO_DISPLAY_R, HOLO_CENTER[2] + sa * r0,
          HOLO_CENTER[0] + ca * r1, HOLO_CENTER[1] + Math.sin(p1) * HOLO_DISPLAY_R, HOLO_CENTER[2] + sa * r1,
          COL_GREEN_DIM[0], COL_GREEN_DIM[1], COL_GREEN_DIM[2],
          0.16 * aMid, 0.16 * aMid, 6.0
        );
      }
    }

    // Craft position in hologram space
    const craftHolo: Vec3 = [0, 0, 0];
    this.worldKmToHolo(telemetry.pos, craftHolo);
    const craftRelY = telemetry.pos[1] + PLANET_RADIUS_KM;
    const craftDistKm = Math.hypot(telemetry.pos[0], craftRelY, telemetry.pos[2]);
    const craftRatio = craftDistKm / PLANET_RADIUS_KM;

    // -------------------------------------------------------------------------
    // 2. 3D Auto-Nav Route Waypoints (dim amber/green, brighter & pulsed when Auto-Nav ON)
    // -------------------------------------------------------------------------
    const waypoints = telemetry.routeWaypoints;
    if (waypoints.length >= 2) {
      const autoOn = telemetry.autoNav;
      const baseRouteAlpha = autoOn ? 0.62 : 0.24;
      const routeCol = autoOn ? COL_GREEN_HI : COL_AMBER_DIM;

      const pA: Vec3 = [0, 0, 0];
      const pB: Vec3 = [0, 0, 0];
      let arcAccum = 0;

      for (let i = 0; i < waypoints.length - 1; i++) {
        const wpA = waypoints[i];
        const wpB = waypoints[i + 1];
        this.worldKmToHolo(wpA, pA);
        this.worldKmToHolo(wpB, pB);

        const segLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
        if (segLen < 1e-5) continue;

        // Dim already-passed high-orbit legs softly compared to active upcoming route
        const wpBAlt = Math.hypot(wpB[0], wpB[1] + PLANET_RADIUS_KM, wpB[2]) - PLANET_RADIUS_KM;
        const passedDim = wpBAlt > altKm + 800.0 ? 0.42 : 1.0;

        // Subdivide longer chords for smooth directional pulse waves & clean boundary fade
        const subs = clamp(Math.ceil(segLen / 0.012), 1, 16);
        for (let s = 0; s < subs; s++) {
          const f0 = s / subs;
          const f1 = (s + 1) / subs;
          const x0 = lerp(pA[0], pB[0], f0), y0 = lerp(pA[1], pB[1], f0), z0 = lerp(pA[2], pB[2], f0);
          const x1 = lerp(pA[0], pB[0], f1), y1 = lerp(pA[1], pB[1], f1), z1 = lerp(pA[2], pB[2], f1);

          // Skip sub-segments wholly outside the holographic projection volume.
          const mx = (x0 + x1) * 0.5 - HOLO_CENTER[0];
          const my = (y0 + y1) * 0.5 - HOLO_CENTER[1];
          const mz = (z0 + z1) * 0.5 - HOLO_CENTER[2];
          if (mx * mx + my * my + mz * mz > (HOLO_CLIP_OUTER_R + 0.03) * (HOLO_CLIP_OUTER_R + 0.03)) {
            continue;
          }

          const dist0 = arcAccum + segLen * f0;
          const dist1 = arcAccum + segLen * f1;
          const pulse0 = autoOn ? 0.62 + 0.58 * Math.pow(0.5 + 0.5 * Math.sin(dist0 * 110.0 - t * 6.5), 3.0) : 1.0;
          const pulse1 = autoOn ? 0.62 + 0.58 * Math.pow(0.5 + 0.5 * Math.sin(dist1 * 110.0 - t * 6.5), 3.0) : 1.0;

          const cr = lerp(routeCol[0], COL_AMBER_HI[0], autoOn ? 0.28 * (pulse0 - 0.6) : 0.0);
          const cg = lerp(routeCol[1], COL_AMBER_HI[1], autoOn ? 0.28 * (pulse0 - 0.6) : 0.0);
          const cb = lerp(routeCol[2], COL_AMBER_HI[2], autoOn ? 0.28 * (pulse0 - 0.6) : 0.0);

          this.pushDynLine(
            x0, y0, z0, x1, y1, z1,
            cr, cg, cb,
            baseRouteAlpha * passedDim * pulse0,
            baseRouteAlpha * passedDim * pulse1,
            5.0
          );
        }
        arcAccum += segLen;

        // Tiny graphic waypoint pip if inside display sphere
        const dFromCenter = Math.hypot(
          pB[0] - HOLO_CENTER[0],
          pB[1] - HOLO_CENTER[1],
          pB[2] - HOLO_CENTER[2]
        );
        if (dFromCenter < HOLO_CLIP_OUTER_R - 0.02 && segLen > 0.004) {
          const pip = 0.0018;
          this.pushDynLine(pB[0] - pip, pB[1], pB[2], pB[0] + pip, pB[1], pB[2], COL_AMBER_MID[0], COL_AMBER_MID[1], COL_AMBER_MID[2], 0.45 * passedDim, 0.45 * passedDim, 5.0);
          this.pushDynLine(pB[0], pB[1] - pip, pB[2], pB[0], pB[1] + pip, pB[2], COL_AMBER_MID[0], COL_AMBER_MID[1], COL_AMBER_MID[2], 0.45 * passedDim, 0.45 * passedDim, 5.0);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. Live 3D Dive Trail (true planetary wake + micro-scale atmospheric wake)
    // -------------------------------------------------------------------------
    const trail = telemetry.trailPoints;
    const trailLen = trail.length;
    if (trailLen >= 2) {
      // Stride if an integration ever passes hundreds of trail points
      const maxSteps = 120;
      const step = Math.max(1, Math.floor(trailLen / maxSteps));
      const prevH: Vec3 = [0, 0, 0];
      const currH: Vec3 = [0, 0, 0];

      let maxTrueSpan = 0;
      let started = false;

      for (let i = 0; i < trailLen; i += step) {
        this.worldKmToHolo(trail[i], currH);
        const dc = Math.hypot(currH[0] - craftHolo[0], currH[1] - craftHolo[1], currH[2] - craftHolo[2]);
        if (dc > maxTrueSpan) maxTrueSpan = dc;

        if (started) {
          const u0 = (i - step) / Math.max(1, trailLen - 1);
          const u1 = i / Math.max(1, trailLen - 1);
          const a0 = u0 * u0 * 0.82;
          const a1 = u1 * u1 * 0.82;
          const cr = lerp(COL_AMBER_DIM[0], COL_AMBER_HI[0], u1);
          const cg = lerp(COL_AMBER_DIM[1], COL_AMBER_HI[1], u1);
          const cb = lerp(COL_AMBER_DIM[2], COL_AMBER_HI[2], u1);
          this.pushDynLine(prevH[0], prevH[1], prevH[2], currH[0], currH[1], currH[2], cr, cg, cb, a0, a1, 5.0);
        }
        prevH[0] = currH[0];
        prevH[1] = currH[1];
        prevH[2] = currH[2];
        started = true;
      }

      // Connect final trail sample seamlessly into real-time craft position
      if (started) {
        this.pushDynLine(
          prevH[0], prevH[1], prevH[2],
          craftHolo[0], craftHolo[1], craftHolo[2],
          COL_AMBER_HI[0], COL_AMBER_HI[1], COL_AMBER_HI[2],
          0.78, 0.92, 5.0
        );
      }

      // When flying inside the thin atmospheric crust (where 100 km is < 0.2 mm on a 70,000 km globe),
      // add a delicate local micro-wake filament curling behind the craft beacon so live motion reads crisply.
      if (Math.abs(altKm) < 900 && maxTrueSpan < 0.012) {
        const localFade = smoothstep(0.012, 0.002, maxTrueSpan) * smoothstep(900.0, 200.0, Math.abs(altKm));
        // Measure km extent of recent trail relative to craft
        let maxKmSpan = 0;
        const startIdx = Math.max(0, trailLen - 48);
        for (let i = startIdx; i < trailLen; i++) {
          const tp = trail[i];
          const dKm = Math.hypot(tp[0] - telemetry.pos[0], tp[1] - telemetry.pos[1], tp[2] - telemetry.pos[2]);
          if (dKm > maxKmSpan) maxKmSpan = dKm;
        }
        if (maxKmSpan > 0.5) {
          const microScale = Math.min(0.024 / maxKmSpan, 0.00045);
          const relDir: Vec3 = [0, 0, 0];
          let px = 0, py = 0, pz = 0;
          let hasPrev = false;
          for (let i = startIdx; i < trailLen; i++) {
            const tp = trail[i];
            this.rotateWorldDir(
              tp[0] - telemetry.pos[0],
              tp[1] - telemetry.pos[1],
              tp[2] - telemetry.pos[2],
              relDir
            );
            const nx = craftHolo[0] + relDir[0] * microScale;
            const ny = craftHolo[1] + relDir[1] * microScale;
            const nz = craftHolo[2] + relDir[2] * microScale;
            if (hasPrev) {
              const u0 = (i - 1 - startIdx) / Math.max(1, trailLen - 1 - startIdx);
              const u1 = (i - startIdx) / Math.max(1, trailLen - 1 - startIdx);
              this.pushDynLine(
                px, py, pz, nx, ny, nz,
                COL_AMBER_HI[0], COL_AMBER_HI[1], COL_AMBER_HI[2],
                u0 * u0 * 0.65 * localFade,
                u1 * u1 * 0.78 * localFade,
                6.0
              );
            }
            px = nx; py = ny; pz = nz;
            hasPrev = true;
          }
          if (hasPrev) {
            this.pushDynLine(
              px, py, pz,
              craftHolo[0], craftHolo[1], craftHolo[2],
              COL_AMBER_HI[0], COL_AMBER_HI[1], COL_AMBER_HI[2],
              0.72 * localFade, 0.88 * localFade, 6.0
            );
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 4. Radial Depth Needle / Dive Line & Dynamic Pressure-Depth Shell Ring
    // -------------------------------------------------------------------------
    const needleVis = smoothstep(9500.0, 2400.0, altKm);
    if (needleVis > 0.005 && craftDistKm > 10.0) {
      const radDir: Vec3 = [0, 0, 0];
      this.rotateWorldDir(
        telemetry.pos[0] / craftDistKm,
        craftRelY / craftDistKm,
        telemetry.pos[2] / craftDistKm,
        radDir
      );
      const radLen = Math.hypot(radDir[0], radDir[1], radDir[2]);
      if (radLen > 1e-5) {
        radDir[0] /= radLen;
        radDir[1] /= radLen;
        radDir[2] /= radLen;
      }

      // Build tangent vectors perpendicular to radial shaft for depth graduation ticks
      const refVec: Vec3 = Math.abs(radDir[0]) < 0.85 ? [1, 0, 0] : [0, 0, 1];
      const tanA = normalize3(cross3(radDir, refVec));
      const tanB = normalize3(cross3(radDir, tanA));

      const pcx = this.planetCenterHolo[0];
      const pcy = this.planetCenterHolo[1];
      const pcz = this.planetCenterHolo[2];
      const R = this.planetRadiusM;

      const surfX = pcx + radDir[0] * R;
      const surfY = pcy + radDir[1] * R;
      const surfZ = pcz + radDir[2] * R;

      // Subtle guide shaft from planetary center up to craft (deep descent axis)
      const shaftCol: Vec3 = [
        lerp(COL_GREEN_MID[0], COL_CRIMSON_WARN[0], warning * 0.75 * (1 - calmPocket)),
        lerp(COL_GREEN_MID[1], COL_CRIMSON_WARN[1], warning * 0.75 * (1 - calmPocket)),
        lerp(COL_GREEN_MID[2], COL_CRIMSON_WARN[2], warning * 0.75 * (1 - calmPocket)),
      ];
      this.pushDynLine(
        pcx, pcy, pcz,
        craftHolo[0], craftHolo[1], craftHolo[2],
        shaftCol[0], shaftCol[1], shaftCol[2],
        0.18 * needleVis, 0.56 * needleVis, 5.0
      );

      // Penetrated dive column from cloud-top surface (1.0 R) down to craft when below cloud datum
      if (craftRatio < 0.999) {
        const diveCol: Vec3 = [
          lerp(COL_AMBER_HI[0], COL_CRIMSON_WARN[0], warning * (1 - calmPocket)),
          lerp(COL_AMBER_HI[1], COL_CRIMSON_WARN[1], warning * (1 - calmPocket)),
          lerp(COL_AMBER_HI[2], COL_CRIMSON_WARN[2], warning * (1 - calmPocket)),
        ];
        this.pushDynLine(
          surfX, surfY, surfZ,
          craftHolo[0], craftHolo[1], craftHolo[2],
          diveCol[0], diveCol[1], diveCol[2],
          0.42 * needleVis, 0.92 * needleVis, 5.0
        );
      } else {
        // Above cloud tops (horizon -> entry): draw crisp drop vector & tiny surface entry ring
        this.pushDynLine(
          surfX, surfY, surfZ,
          craftHolo[0], craftHolo[1], craftHolo[2],
          COL_GREEN_HI[0], COL_GREEN_HI[1], COL_GREEN_HI[2],
          0.55 * needleVis, 0.78 * needleVis, 5.0
        );
      }

      // Surface entry collar ring right at 1.0 R on the planet's outer skin
      this.pushRing3D(surfX, surfY, surfZ, tanA, tanB, 0.0052, 20, COL_GREEN_HI, 0.45 * needleVis, 5.0);

      // Purely graphic depth graduation ticks along radial needle at 1.0, 0.82, 0.55, 0.18 R
      const shellTicks: [number, Vec3][] = [
        [1.0, COL_GREEN_HI],
        [SHELL_SUPERCRITICAL_R, COL_TEAL_INNER],
        [SHELL_METALLIC_R, warning > 0.05 ? COL_CRIMSON_WARN : COL_AMBER_MID],
        [SHELL_CORE_R, warning > 0.05 ? COL_CRIMSON_WARN : COL_AMBER_HI],
      ];
      for (const [rFrac, col] of shellTicks) {
        const tx = pcx + radDir[0] * (R * rFrac);
        const ty = pcy + radDir[1] * (R * rFrac);
        const tz = pcz + radDir[2] * (R * rFrac);
        const half = 0.0036;
        this.pushDynLine(
          tx - tanA[0] * half, ty - tanA[1] * half, tz - tanA[2] * half,
          tx + tanA[0] * half, ty + tanA[1] * half, tz + tanA[2] * half,
          col[0], col[1], col[2], 0.58 * needleVis, 0.58 * needleVis, 5.0
        );
      }

      // Dynamic pressure-front ring at craft's current radius inside the giant (deep interior / warning)
      if (craftRatio < 0.96 && (warning > 0.01 || altKm < -1500)) {
        const ringAlpha = lerp(0.24, 0.78 * warnPulse, warning) * needleVis;
        const pCol: Vec3 = calmPocket > 0.5
          ? COL_CALM_POCKET
          : [
              lerp(COL_AMBER_MID[0], COL_CRIMSON_WARN[0], warning),
              lerp(COL_AMBER_MID[1], COL_CRIMSON_WARN[1], warning),
              lerp(COL_AMBER_MID[2], COL_CRIMSON_WARN[2], warning),
            ];
        this.pushRing3D(
          craftHolo[0], craftHolo[1], craftHolo[2],
          tanA, tanB,
          0.011 + 0.004 * warning * warnPulse,
          28, pCol, ringAlpha, 6.0
        );
      }
    }

    // -------------------------------------------------------------------------
    // 5. Craft Real-Time Position Diamond & 3D Heading Vector Tick
    // -------------------------------------------------------------------------
    const craftBeaconCol: Vec3 = calmPocket > 0.5
      ? [lerp(COL_CRAFT_CORE[0], COL_CALM_POCKET[0], 0.45), lerp(COL_CRAFT_CORE[1], COL_CALM_POCKET[1], 0.45), lerp(COL_CRAFT_CORE[2], COL_CALM_POCKET[2], 0.45)]
      : COL_CRAFT_CORE;

    this.pushOctahedron(craftHolo[0], craftHolo[1], craftHolo[2], 0.0034, craftBeaconCol, 0.96, 6.0);

    // Subtle crisp 3D corner crosshair around craft diamond for instant microscopic legibility
    const chIn = 0.0048;
    const chOut = 0.0076;
    const cc = COL_CRAFT_TICK;
    this.pushDynLine(craftHolo[0] - chOut, craftHolo[1], craftHolo[2], craftHolo[0] - chIn, craftHolo[1], craftHolo[2], cc[0], cc[1], cc[2], 0.55, 0.85, 6.0);
    this.pushDynLine(craftHolo[0] + chIn, craftHolo[1], craftHolo[2], craftHolo[0] + chOut, craftHolo[1], craftHolo[2], cc[0], cc[1], cc[2], 0.85, 0.55, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1] - chOut, craftHolo[2], craftHolo[0], craftHolo[1] - chIn, craftHolo[2], cc[0], cc[1], cc[2], 0.55, 0.85, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1] + chIn, craftHolo[2], craftHolo[0], craftHolo[1] + chOut, craftHolo[2], cc[0], cc[1], cc[2], 0.85, 0.55, 6.0);

    // 3D Heading vector tick (craft nose aligned with actual dive velocity during rapid climbs/dives)
    const cp = Math.cos(telemetry.craftPitch);
    const sp = Math.sin(telemetry.craftPitch);
    let hx = 0;
    let hy = sp;
    let hz = -cp;
    if (telemetry.speedKmS > 0.05 && telemetry.throttle >= -0.01) {
      const rotV: Vec3 = [0, 0, 0];
      this.rotateWorldDir(telemetry.vel[0], telemetry.vel[1], telemetry.vel[2], rotV);
      const vn = normalize3(rotV);
      hx = lerp(hx, vn[0], 0.65);
      hy = lerp(hy, vn[1], 0.65);
      hz = lerp(hz, vn[2], 0.65);
      const hl = Math.hypot(hx, hy, hz);
      if (hl > 1e-5) {
        hx /= hl; hy /= hl; hz /= hl;
      }
    }
    const tickLen = 0.019;
    const tipX = craftHolo[0] + hx * tickLen;
    const tipY = craftHolo[1] + hy * tickLen;
    const tipZ = craftHolo[2] + hz * tickLen;
    this.pushDynLine(
      craftHolo[0] + hx * 0.0042, craftHolo[1] + hy * 0.0042, craftHolo[2] + hz * 0.0042,
      tipX, tipY, tipZ,
      craftBeaconCol[0], craftBeaconCol[1], craftBeaconCol[2],
      0.92, 0.96, 6.0
    );

    // Small crisp heading chevron wings
    const hDir: Vec3 = [hx, hy, hz];
    const wingUp: Vec3 = Math.abs(hy) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const wingSide = normalize3(cross3(hDir, wingUp));
    const backLen = 0.0042;
    const sideLen = 0.0028;
    this.pushDynLine(
      tipX, tipY, tipZ,
      tipX - hx * backLen + wingSide[0] * sideLen,
      tipY - hy * backLen + wingSide[1] * sideLen,
      tipZ - hz * backLen + wingSide[2] * sideLen,
      cc[0], cc[1], cc[2], 0.90, 0.45, 6.0
    );
    this.pushDynLine(
      tipX, tipY, tipZ,
      tipX - hx * backLen - wingSide[0] * sideLen,
      tipY - hy * backLen - wingSide[1] * sideLen,
      tipZ - hz * backLen - wingSide[2] * sideLen,
      cc[0], cc[1], cc[2], 0.90, 0.45, 6.0
    );

    // -------------------------------------------------------------------------
    // 6. Mysterious Signal Source Beacon (pulsing concentric 3D diamond & rings)
    // -------------------------------------------------------------------------
    const sigHolo: Vec3 = [0, 0, 0];
    this.worldKmToHolo(telemetry.signalTargetPos, sigHolo);
    const sigDirHolo: Vec3 = [0, 0, 0];
    this.rotateWorldDir(
      telemetry.signalDirWorld[0],
      telemetry.signalDirWorld[1],
      telemetry.signalDirWorld[2],
      sigDirHolo
    );
    const sigDirN = normalize3(sigDirHolo);

    // Maintain a delicate minimum readable visual separation in thin atmospheric crust
    // so the mystery signal bearing never collapses invisibly underneath the craft diamond,
    // smoothly converging to exact coincidence as you reach the source (< 20 km -> 2 km).
    const trueSep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    const desiredMinSep = 0.019 * smoothstep(2.0, 24.0, telemetry.signalDistanceKm);
    if (trueSep < desiredMinSep) {
      const pull = desiredMinSep;
      sigHolo[0] = craftHolo[0] + sigDirN[0] * pull;
      sigHolo[1] = craftHolo[1] + sigDirN[1] * pull;
      sigHolo[2] = craftHolo[2] + sigDirN[2] * pull;
    }

    const pulse = clamp(telemetry.signalPulse, 0, 1);
    const sigCoreScale = 0.0028 + 0.0014 * pulse;
    const sigCoreCol: Vec3 = [
      COL_SIGNAL_CORE[0] * (0.72 + 0.58 * pulse),
      COL_SIGNAL_CORE[1] * (0.72 + 0.58 * pulse),
      COL_SIGNAL_CORE[2] * (0.72 + 0.58 * pulse),
    ];
    this.pushOctahedron(sigHolo[0], sigHolo[1], sigHolo[2], sigCoreScale, sigCoreCol, 0.94, 6.0);

    // Build orthonormal frame for dual orthogonal pulsing 3D signal rings
    const sigRef: Vec3 = Math.abs(sigDirN[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const sigU = normalize3(cross3(sigDirN, sigRef));
    const sigV = normalize3(cross3(sigDirN, sigU));

    // Inner steady concentric diamond ring (rotated gently with time)
    const rotA = t * 0.65;
    const ca = Math.cos(rotA);
    const sa = Math.sin(rotA);
    const innerR = 0.0064;
    const d0x = (sigU[0] * ca + sigV[0] * sa) * innerR;
    const d0y = (sigU[1] * ca + sigV[1] * sa) * innerR;
    const d0z = (sigU[2] * ca + sigV[2] * sa) * innerR;
    const d1x = (-sigU[0] * sa + sigV[0] * ca) * innerR;
    const d1y = (-sigU[1] * sa + sigV[1] * ca) * innerR;
    const d1z = (-sigU[2] * sa + sigV[2] * ca) * innerR;
    const sc = COL_SIGNAL_RING;
    const innerAlpha = 0.45 + 0.45 * pulse;
    this.pushDynLine(sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, sc[0], sc[1], sc[2], innerAlpha, innerAlpha, 6.0);
    this.pushDynLine(sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, sc[0], sc[1], sc[2], innerAlpha, innerAlpha, 6.0);
    this.pushDynLine(sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, sc[0], sc[1], sc[2], innerAlpha, innerAlpha, 6.0);
    this.pushDynLine(sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, sc[0], sc[1], sc[2], innerAlpha, innerAlpha, 6.0);

    // Expanding orthogonal 3D pulse rings synchronized with signalPulse
    const pulseWaveR = 0.0072 + 0.0125 * (0.25 + 0.75 * pulse);
    const pulseRingAlpha = (0.18 + 0.68 * pulse) * (1.0 - 0.35 * pulse);
    this.pushRing3D(sigHolo[0], sigHolo[1], sigHolo[2], sigU, sigV, pulseWaveR, 28, COL_SIGNAL_RING, pulseRingAlpha, 6.0);
    this.pushRing3D(sigHolo[0], sigHolo[1], sigHolo[2], sigU, sigDirN, pulseWaveR * 0.86, 24, COL_AMBER_HI, pulseRingAlpha * 0.72, 6.0);

    // Whisper-faint segmented bearing sightline connecting craft -> mystery signal beacon
    const displaySep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    if (displaySep > 0.012) {
      const dashes = 5;
      const sightAlpha = (0.14 + 0.22 * pulse) * smoothstep(0.012, 0.025, displaySep);
      for (let d = 0; d < dashes; d++) {
        const f0 = lerp(0.16, 0.86, d / dashes);
        const f1 = lerp(0.16, 0.86, (d + 0.45) / dashes);
        this.pushDynLine(
          lerp(craftHolo[0], sigHolo[0], f0), lerp(craftHolo[1], sigHolo[1], f0), lerp(craftHolo[2], sigHolo[2], f0),
          lerp(craftHolo[0], sigHolo[0], f1), lerp(craftHolo[1], sigHolo[1], f1), lerp(craftHolo[2], sigHolo[2], f1),
          COL_SIGNAL_RING[0], COL_SIGNAL_RING[1], COL_SIGNAL_RING[2],
          sightAlpha * 0.7, sightAlpha, 5.0
        );
      }
    }
  }

  render(params: HoloGlobeRenderParams): void {
    const { telemetry } = params;
    const t = telemetry.time;

    // Power blackout & hull implosion reactivity.
    let power = clamp(telemetry.gravityCorePower, 0, 1);
    if (telemetry.pressure.imploded) {
      const it = telemetry.pressure.implosionTimer;
      power *= it < 0.16 ? 1.0 + (1.0 - it / 0.16) * 0.8 : Math.max(0, 1.0 - (it - 0.16) / 0.14);
    } else if (power < 0.96 && power > 0.002) {
      // Crisp physical voltage stutter during blackout drop / gravity-core restart
      const stutter = 0.72 + 0.28 * Math.sin(t * 71.0) * Math.sin(t * 29.0);
      power *= lerp(stutter, 1.0, smoothstep(0.05, 0.85, power));
    }
    if (power <= 0.002) return;

    // Fast frustum culling: skip rendering if pilot is looking completely behind the console.
    const toHoloLen = Math.hypot(HOLO_CENTER[0], HOLO_CENTER[1], HOLO_CENTER[2]);
    const cosAim =
      (HOLO_CENTER[0] * params.camLookForward[0] +
        HOLO_CENTER[1] * params.camLookForward[1] +
        HOLO_CENTER[2] * params.camLookForward[2]) /
      toHoloLen;
    if (cosAim < -0.35) return;

    // Craft-local perspective * look view matrix (eye = 0,0,0).
    writePerspective(this.projMat, params.tanHalfFov, params.aspect, 0.04, 6.0);
    writeOriginView(this.viewMat, params.camLookRight, params.camLookUp, params.camLookForward);
    mulMat4Into(this.viewProjMat, this.projMat, this.viewMat);

    // Craft yaw alignment (rotY(-craftYaw)) so map forward matches craft nose.
    this.cosYaw = Math.cos(telemetry.craftYaw);
    this.sinYaw = Math.sin(telemetry.craftYaw);

    // Adaptive multi-scale framing:
    // - Deep space (altKm > 3000): scales down planet & rings smoothly so planet + rings + craft + Auto-Nav curve fit cleanly.
    // - Near/inside planet (altKm <= 3000): frames full 70,000 km sphere cleanly at HOLO_NEAR_PLANET_R.
    const craftRelY = telemetry.pos[1] + PLANET_RADIUS_KM;
    const craftDistKm = Math.hypot(telemetry.pos[0], craftRelY, telemetry.pos[2]);
    const rRatio = craftDistKm / PLANET_RADIUS_KM;
    const altKm = telemetry.altKm;

    const craftDirHolo: Vec3 = [0, 1, 0];
    if (craftDistKm > 1e-3) {
      this.rotateWorldDir(
        telemetry.pos[0] / craftDistKm,
        craftRelY / craftDistKm,
        telemetry.pos[2] / craftDistKm,
        craftDirHolo
      );
    }

    const deepShiftFactor = smoothstep(3000.0, 140000.0, altKm);
    const shiftMeters = 0.040 * deepShiftFactor;
    const deepBlend = smoothstep(3000.0, 28000.0, altKm);
    const craftFitR = (0.126 + shiftMeters) / Math.max(1.0, rRatio);
    const ringFitR = (0.136 - shiftMeters) / RING_OUTER_R;
    const deepTargetR = lerp(HOLO_NEAR_PLANET_R, Math.min(craftFitR, ringFitR), deepBlend);

    this.planetRadiusM = clamp(Math.min(HOLO_NEAR_PLANET_R, craftFitR, deepTargetR), 0.018, HOLO_NEAR_PLANET_R);
    this.kmToMeters = this.planetRadiusM / PLANET_RADIUS_KM;
    this.planetCenterHolo[0] = HOLO_CENTER[0] - craftDirHolo[0] * shiftMeters;
    this.planetCenterHolo[1] = HOLO_CENTER[1] - craftDirHolo[1] * shiftMeters;
    this.planetCenterHolo[2] = HOLO_CENTER[2] - craftDirHolo[2] * shiftMeters;

    // Planet orthonormal spin/ring basis matching skyPass.ts PLANET_RING_NORMAL + gentle rotation.
    const ringNormalHolo: Vec3 = [0, 0, 1];
    this.rotateWorldDir(
      PLANET_RING_NORMAL[0],
      PLANET_RING_NORMAL[1],
      PLANET_RING_NORMAL[2],
      ringNormalHolo
    );
    const axisY = normalize3(ringNormalHolo);
    const refUp: Vec3 = Math.abs(axisY[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
    const baseX = normalize3(cross3(refUp, axisY));
    const baseZ = normalize3(cross3(baseX, axisY));

    const spin = t * 0.045;
    const cs = Math.cos(spin);
    const ss = Math.sin(spin);
    const axisX: Vec3 = [
      baseX[0] * cs + baseZ[0] * ss,
      baseX[1] * cs + baseZ[1] * ss,
      baseX[2] * cs + baseZ[2] * ss,
    ];
    const axisZ: Vec3 = [
      -baseX[0] * ss + baseZ[0] * cs,
      -baseX[1] * ss + baseZ[1] * cs,
      -baseX[2] * ss + baseZ[2] * cs,
    ];

    const warning = clamp(telemetry.pressure.warningLevel, 0, 1);
    const calmPocket = telemetry.pressure.inCalmAnomalyPocket ? 1.0 : 0.0;
    const depthFactor = smoothstep(500.0, -42000.0, altKm);

    // Populate dynamic spatial geometry into preallocated Float32Arrays.
    this.buildDynamicGeometry(telemetry, warning, calmPocket);

    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.disable(gl.CULL_FACE);

    // --- Pass 1: Translucent Holographic Planet Shell, Metallic H2 Shell, Core & Rings ---
    gl.useProgram(this.shellProg);
    gl.bindVertexArray(this.shellVao);
    gl.uniformMatrix4fv(this.uShell.loc('uViewProj'), false, this.viewProjMat);
    gl.uniform3fv(this.uShell.loc('uHoloCenter'), HOLO_CENTER);
    gl.uniform3fv(this.uShell.loc('uPlanetCenter'), this.planetCenterHolo);
    gl.uniform1f(this.uShell.loc('uPlanetRadius'), this.planetRadiusM);
    gl.uniform3fv(this.uShell.loc('uAxisX'), axisX);
    gl.uniform3fv(this.uShell.loc('uAxisY'), axisY);
    gl.uniform3fv(this.uShell.loc('uAxisZ'), axisZ);
    gl.uniform1f(this.uShell.loc('uTime'), t);
    gl.uniform1f(this.uShell.loc('uPower'), power);
    gl.uniform1f(this.uShell.loc('uWarning'), warning);
    gl.uniform1f(this.uShell.loc('uCalmPocket'), calmPocket);
    gl.uniform1f(this.uShell.loc('uDepthFactor'), depthFactor);
    gl.uniform1f(this.uShell.loc('uClipOuterR'), HOLO_CLIP_OUTER_R);
    gl.uniform1f(this.uShell.loc('uFloorY'), HOLO_FLOOR_Y);
    gl.drawArrays(gl.TRIANGLES, 0, this.shellVertCount);

    // --- Pass 2: Static Planet Lat/Lon Wireframe, Ring Arcs & Nested Jovian Interior Shells ---
    gl.useProgram(this.lineProg);
    gl.uniformMatrix4fv(this.uLine.loc('uViewProj'), false, this.viewProjMat);
    gl.uniform3fv(this.uLine.loc('uHoloCenter'), HOLO_CENTER);
    gl.uniform3fv(this.uLine.loc('uPlanetCenter'), this.planetCenterHolo);
    gl.uniform1f(this.uLine.loc('uPlanetRadius'), this.planetRadiusM);
    gl.uniform3fv(this.uLine.loc('uAxisX'), axisX);
    gl.uniform3fv(this.uLine.loc('uAxisY'), axisY);
    gl.uniform3fv(this.uLine.loc('uAxisZ'), axisZ);
    gl.uniform1f(this.uLine.loc('uTime'), t);
    gl.uniform1f(this.uLine.loc('uPower'), power);
    gl.uniform1f(this.uLine.loc('uWarning'), warning);
    gl.uniform1f(this.uLine.loc('uCalmPocket'), calmPocket);
    gl.uniform1f(this.uLine.loc('uDepthFactor'), depthFactor);
    gl.uniform1f(this.uLine.loc('uClipOuterR'), HOLO_CLIP_OUTER_R);
    gl.uniform1f(this.uLine.loc('uFloorY'), HOLO_FLOOR_Y);

    gl.uniform1f(this.uLine.loc('uUsePlanetModel'), 1.0);
    gl.bindVertexArray(this.staticWireVao);
    gl.drawArrays(gl.LINES, 0, this.staticWireVertCount);

    // --- Pass 3: Dynamic 3D Auto-Nav Route, Dive Wake, Depth Needle, Emitter & Beacons ---
    gl.uniform1f(this.uLine.loc('uUsePlanetModel'), 0.0);

    if (this.dynLineVertCount > 0) {
      gl.bindVertexArray(this.dynLineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynLineBuf);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.dynLineData.subarray(0, this.dynLineVertCount * LINE_STRIDE_FLOATS)
      );
      gl.drawArrays(gl.LINES, 0, this.dynLineVertCount);
    }

    if (this.dynTriVertCount > 0) {
      gl.bindVertexArray(this.dynTriVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dynTriBuf);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        0,
        this.dynTriData.subarray(0, this.dynTriVertCount * LINE_STRIDE_FLOATS)
      );
      gl.drawArrays(gl.TRIANGLES, 0, this.dynTriVertCount);
    }

    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.shellBuf);
    gl.deleteBuffer(this.staticWireBuf);
    gl.deleteBuffer(this.dynLineBuf);
    gl.deleteBuffer(this.dynTriBuf);
    gl.deleteVertexArray(this.shellVao);
    gl.deleteVertexArray(this.staticWireVao);
    gl.deleteVertexArray(this.dynLineVao);
    gl.deleteVertexArray(this.dynTriVao);
    gl.deleteProgram(this.shellProg);
    gl.deleteProgram(this.lineProg);
  }
}
