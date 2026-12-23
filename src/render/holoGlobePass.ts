// 3D Radar-Green Planetary Spatial Map (M2.5 Multi-Scale Tactical Upgrade) in craft-local 3D space.
// Monochrome P31 aviation/radar phosphor-green hierarchy, surgical pinpoint craft telemetry
// (true 3D inertial velocity arrow vs. nose heading tick, radial depth plumb-line & active radius ring),
// click-to-zoom 3D inspection with scroll-wheel 1x..28x local 3D storm-sector magnification
// (curved +96/+34/-28/-140 km cloud-deck strata + rotating Jovian storm cyclone vortices),
// calibrated 7-layer vertical depth bar, and screen-space hit testing. Pure WebGL2, zero text.

import { UniformCache, createProgram, early } from '../core/gl';
import { Vec3, clamp, cross3, lerp, normalize3, smoothstep } from '../core/math';
import { LANDMARKS, PLANET_RADIUS_KM, PLANET_RING_NORMAL } from '../world/atmosphereConfig';
import { JovianLayerId, ShipTelemetry } from '../world/shipState';

export interface HoloGlobeRenderParams {
  camLookRight: Vec3;
  camLookUp: Vec3;
  camLookForward: Vec3;
  tanHalfFov: number;
  aspect: number;
  telemetry: ShipTelemetry;
}

// Compact (mapZoom = 0, aligned 2.2cm above elevated -0.495m collimator bay)
// vs. Expanded Inspection (mapZoom = 1) craft-local layout (meters).
const COMPACT_CENTER_X = 0.0;
const COMPACT_CENTER_Y = -0.355;
const COMPACT_CENTER_Z = -0.895;
const COMPACT_DISPLAY_R = 0.118;
const COMPACT_HIT_R = 0.138;

const ZOOM_CENTER_X = 0.0;
const ZOOM_CENTER_Y = -0.015;
const ZOOM_CENTER_Z = -0.78;
const ZOOM_DISPLAY_R = 0.335;
const ZOOM_HIT_R = 0.355;

// Theoretical Jovian internal boundary ratios (matching atmosphereConfig & pressureSystem).
const SHELL_SUPERCRITICAL_R = 0.82;
const SHELL_METALLIC_R = 0.55;
const SHELL_CORE_R = 0.18;

// Planetary ring radii matching skyPass.ts (1.28..2.26 R).
const RING_INNER_R = 1.28;
const RING_CASSINI_R = 1.855;
const RING_OUTER_R = 2.26;

// Preallocated dynamic vertex buffer capacities (zero per-frame heap allocations).
const MAX_DYN_LINE_VERTS = 12288;
const MAX_DYN_TRI_VERTS = 512;
const LINE_STRIDE_FLOATS = 8; // pos(3) + col(3) + alpha(1) + group(1)
const SHELL_STRIDE_FLOATS = 9; // pos(3) + normal(3) + params(3)

// Monochrome P31 aviation/radar phosphor-green linear-HDR hierarchy
// (calibrated for RGBA16F hdrRT -> 0.85 Kawase bloom threshold -> ACES + gamma 2.2).
const COL_PHOSPHOR_DIM: Vec3 = [0.016, 0.14, 0.062];
const COL_PHOSPHOR_MID: Vec3 = [0.055, 0.44, 0.195];
const COL_PHOSPHOR_SUB: Vec3 = [0.10, 0.64, 0.285];
const COL_PHOSPHOR_HI: Vec3 = [0.24, 1.05, 0.46];
const COL_CRIMSON_WARN: Vec3 = [1.35, 0.045, 0.025];
const COL_CALM_POCKET: Vec3 = [0.22, 0.72, 0.80];
const COL_HUMAN_AMBER: Vec3 = [0.52, 0.22, 0.04];

function hash11(p: number): number {
  const x = Math.sin(p * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

// Key Jovian atmospheric strata altitudes (km) for local 3D sector visualization.
const CLOUD_DECK_STRATA: readonly { altKm: number; major: boolean }[] = [
  { altKm: 96.0, major: true },   // Ammonia-Ice Supercell Top
  { altKm: 34.0, major: false },  // NH4SH Inter-Deck Chasm Ceiling
  { altKm: -28.0, major: false }, // Deep Water-Storm Top
  { altKm: -140.0, major: true }, // Supercritical H2 Base
];

// Named Jovian storm vortex systems inside the dive sector.
const STORM_VORTICES: readonly { center: Vec3; radiusKm: number; spin: number; heightKm: number }[] = [
  { center: LANDMARKS.supercellCenter, radiusKm: 85.0, spin: 0.34, heightKm: 26.0 },
  { center: LANDMARKS.fastVortexCenter, radiusKm: 26.0, spin: 0.95, heightKm: 18.0 },
  { center: LANDMARKS.vortexCenter, radiusKm: 58.0, spin: -0.28, heightKm: 28.0 },
  { center: LANDMARKS.twinStormCenter, radiusKm: 64.0, spin: 0.31, heightKm: 24.0 },
];

// Piecewise vertical 7-layer Jovian depth bar mapping altKm -> normalized [-1.0 .. +1.0].
const DEPTH_KNOTS: readonly [number, number][] = [
  [-60000.0, -1.00], // Core crush floor
  [-53000.0, -0.90], // Critical crush threshold
  [-41000.0, -0.78], // 1.8 Mbar pressure warning zone
  [-12000.0, -0.54], // Liquid Metallic H2 transition
  [-140.0,   -0.26], // Supercritical H2 ocean top
  [-65.0,    -0.13], // Galileo 22.7 bar mark
  [-28.0,     0.00], // Deep H2O storm top
  [34.0,      0.28], // NH4SH chasm ceiling
  [96.0,      0.56], // Ammonia supercell cloud-top
  [250000.0,  1.00], // Deep space approach
];

function altKmToDepthBarNorm(altKm: number): number {
  if (altKm <= DEPTH_KNOTS[0][0]) return DEPTH_KNOTS[0][1];
  const last = DEPTH_KNOTS.length - 1;
  if (altKm >= DEPTH_KNOTS[last][0]) return DEPTH_KNOTS[last][1];

  // Use log compression on the outer exosphere/deep-space segment [96 .. 250,000 km].
  if (altKm > 96.0) {
    const t = Math.log(1.0 + (altKm - 96.0) * 0.008) / Math.log(1.0 + (250000.0 - 96.0) * 0.008);
    return lerp(0.56, 1.00, clamp(t, 0, 1));
  }

  for (let i = 0; i < last; i++) {
    const a0 = DEPTH_KNOTS[i][0];
    const a1 = DEPTH_KNOTS[i + 1][0];
    if (altKm >= a0 && altKm <= a1) {
      const f = (altKm - a0) / Math.max(1e-5, a1 - a0);
      return lerp(DEPTH_KNOTS[i][1], DEPTH_KNOTS[i + 1][1], f);
    }
  }
  return 0.0;
}

// =============================================================================
// Shader 1: Zoomed Radar Scope Dark Translucent Backdrop Disc (Standard Alpha)
// =============================================================================
const BACKDROP_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner; // [-1, 1]^2

uniform mat4 uViewProj;
uniform vec3 uScopeCenter;
uniform vec3 uScopeRight;
uniform vec3 uScopeUp;
uniform float uScopeRadius;
uniform float uCrtCollapse;

out vec2 vLocal;

void main() {
  float yCollapsed = aCorner.y * (1.0 - 0.90 * uCrtCollapse);
  vec3 craftPos = uScopeCenter + (uScopeRight * aCorner.x + uScopeUp * yCollapsed) * uScopeRadius;
  vLocal = aCorner;
  gl_Position = uViewProj * vec4(craftPos, 1.0);
}
`;

const BACKDROP_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
out vec4 fragColor;

uniform float uZoomAlpha; // 0.78 * mapZoom * power
uniform float uInsetFade;
uniform float uWarning;
uniform float uCalmPocket;

void main() {
  float r = length(vLocal);
  if (r > 1.0) discard;

  float edgeAA = 1.0 - smoothstep(0.985, 1.0, r);

  vec3 baseGlass = vec3(0.006, 0.018, 0.010);
  vec3 warnGlass = vec3(0.022, 0.006, 0.006);
  vec3 calmGlass = vec3(0.006, 0.016, 0.022);
  vec3 col = mix(baseGlass, warnGlass, uWarning * 0.45 * (1.0 - uCalmPocket));
  col = mix(col, calmGlass, uCalmPocket * 0.45);
  col *= mix(1.08, 0.72, r * r);

  // Subtle deeper matte optical well under the lower-left 3D Global Planet Inset.
  float rIns = length(vLocal - vec2(-0.4306, -0.4498));
  float insWell = (1.0 - smoothstep(0.192, 0.212, rIns)) * uInsetFade;
  col *= mix(1.0, 0.78, insWell);

  // Clean outer circular scope perimeter containment rim ONLY (zero flat 2D sonar circles or 2D crosshair!).
  float dE = (r - 0.976) * 112.0;
  float ringEdge = exp(-dE * dE);
  col += vec3(0.032, 0.24, 0.105) * (ringEdge * 0.36);

  float alpha = clamp((uZoomAlpha + 0.10 * insWell) * edgeAA, 0.0, 0.92);
  fragColor = vec4(col, alpha);
}
`;

// =============================================================================
// Shader 2: Translucent Monochrome Radar-Green Spherical Shells (Additive HDR)
// =============================================================================
const SHELL_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aParams; // x = shellId (0 outer, 1 metallic, 2 core), y = sin(lat), z = az

uniform mat4 uViewProj;
uniform vec3 uHoloCenter;
uniform vec3 uScopeUp;
uniform float uCrtCollapse;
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
  if (uCrtCollapse > 0.001) {
    float vOff = dot(craftPos - uHoloCenter, uScopeUp);
    craftPos -= uScopeUp * (vOff * 0.90 * uCrtCollapse);
  }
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
uniform vec3 uScopeAxis;
uniform float uScopeMaxTan;
uniform float uMapZoom;
uniform float uGlobalFade;
uniform float uTime;
uniform float uPower;
uniform float uWarning;
uniform float uCalmPocket;
uniform float uDepthFactor;
uniform float uClipOuterR;
uniform float uFloorY;

void main() {
  float rFromHolo = length(vCraftPos - uHoloCenter);
  float fadeW = min(0.022, uClipOuterR * 0.16);
  float outerFade = 1.0 - smoothstep(uClipOuterR - fadeW, uClipOuterR, rFromHolo);
  float floorFade = smoothstep(uFloorY, uFloorY + 0.018, vCraftPos.y);

  // Exact perspective cone clip so zoomed 3D geometry never spills past the circular scope bezel.
  float projD = max(dot(vCraftPos, uScopeAxis), 1e-4);
  float perpR = length(vCraftPos - uScopeAxis * projD);
  float coneRatio = perpR / max(projD * uScopeMaxTan, 1e-5);
  float coneMask = 1.0 - smoothstep(0.955, 1.0, coneRatio);

  float envMask = outerFade * floorFade * mix(1.0, coneMask, smoothstep(0.20, 0.65, uMapZoom)) * uGlobalFade;
  if (envMask <= 0.002) discard;

  vec3 viewDir = normalize(-vCraftPos);
  vec3 n = normalize(vCraftNormal);
  float ndv = dot(n, viewDir);
  float absNdv = clamp(abs(ndv), 0.0, 1.0);
  float oneMinusNdv = max(1e-4, 1.0 - absNdv);
  float frontWeight = mix(0.26, 1.0, smoothstep(-0.18, 0.24, ndv));
  float scan = 0.93 + 0.07 * sin(vCraftPos.y * 560.0 - uTime * 2.2);

  float shellId = vParams.x;
  float warnActive = smoothstep(0.05, 0.22, uWarning);
  float warnPulse = 0.54 + 0.46 * sin(uTime * (4.2 + uWarning * 4.8));
  vec3 warnCol = mix(vec3(1.35, 0.045, 0.025), vec3(0.22, 0.72, 0.80), uCalmPocket * 0.88);

  vec3 radiance = vec3(0.0);
  float alpha = 0.0;

  if (shellId < 0.5) {
    float fresnel = pow(oneMinusNdv, 3.1);
    float lat = vParams.y;
    float bands = 0.5 + 0.5 * sin(lat * 22.0);
    vec3 col = vec3(0.040, 0.34, 0.148);
    col = mix(col, vec3(0.65, 0.04, 0.025), warnActive * uWarning * 0.16 * warnPulse * (1.0 - uCalmPocket));

    float fill = (0.010 + 0.014 * bands) * frontWeight;
    float rim = fresnel * 0.28 * mix(0.40, 1.0, frontWeight);
    alpha = (fill + rim) * scan;
    radiance = col * (0.72 + fresnel * 1.05);
  } else if (shellId < 1.5) {
    float fresnel = pow(oneMinusNdv, 2.5);
    vec3 nomCol = vec3(0.045, 0.36, 0.158);
    vec3 col = mix(nomCol, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));

    float nomAlpha = (0.008 + 0.065 * fresnel) * (0.50 + 0.50 * uDepthFactor);
    float warnAlpha = (0.036 + 0.26 * fresnel) * warnPulse;
    alpha = mix(nomAlpha, warnAlpha, warnActive * uWarning) * frontWeight * scan;
    radiance = col * (0.70 + fresnel * 0.90);
  } else {
    float fresnel = pow(oneMinusNdv, 2.0);
    vec3 nomCol = vec3(0.068, 0.52, 0.23);
    vec3 col = mix(nomCol, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));

    float nomAlpha = (0.075 + 0.22 * fresnel) * (0.85 + 0.15 * sin(uTime * 1.5));
    float warnAlpha = (0.18 + 0.40 * fresnel) * warnPulse;
    alpha = mix(nomAlpha, warnAlpha, warnActive * uWarning) * mix(0.50, 1.0, frontWeight) * scan;
    radiance = col * (0.80 + fresnel * 0.65);
  }

  fragColor = vec4(radiance * uPower, clamp(alpha * envMask, 0.0, 1.0));
}
`;

// =============================================================================
// Shader 3: Crisp 3D Radar Wireframes, Strata, Vortices, Vectors & Scope Bezel
// =============================================================================
const LINE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aColor;
layout(location = 2) in float aAlpha;
layout(location = 3) in float aGroup;

uniform mat4 uViewProj;
uniform float uUsePlanetModel;
uniform vec3 uHoloCenter;
uniform vec3 uScopeUp;
uniform float uCrtCollapse;
uniform vec3 uPlanetCenter;
uniform float uPlanetRadius;
uniform vec3 uAxisX;
uniform vec3 uAxisY;
uniform vec3 uAxisZ;
uniform float uGlobalFade;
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
    alpha *= uGlobalFade;

    vec3 viewDir = normalize(-craftPos);
    vec3 radialDir = normalize(rotated + vec3(1e-6));
    float facing = dot(radialDir, viewDir);

    float warnActive = smoothstep(0.05, 0.22, uWarning);
    float warnPulse = 0.52 + 0.48 * sin(uTime * (4.2 + uWarning * 4.8));
    vec3 warnCol = mix(vec3(1.35, 0.045, 0.025), vec3(0.22, 0.72, 0.80), uCalmPocket * 0.88);

    if (aGroup < 0.5) {
      float frontMix = smoothstep(-0.28, 0.35, facing);
      col = mix(vec3(0.016, 0.14, 0.062), col, frontMix);
      alpha *= mix(0.42, 1.0, frontMix);
    } else if (aGroup < 1.5) {
      vec3 toCamCenter = normalize(-uPlanetCenter);
      float side = dot(rotated, toCamCenter);
      float frontMix = smoothstep(-0.85, 0.55, side);
      col = mix(vec3(0.016, 0.14, 0.062), col, frontMix);
      alpha *= mix(0.40, 1.0, frontMix);
    } else if (aGroup < 2.5) {
      alpha *= mix(0.45, 1.0, smoothstep(-0.35, 0.40, facing)) * (0.72 + 0.35 * uDepthFactor);
    } else if (aGroup < 3.5) {
      col = mix(col, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));
      float frontDim = mix(0.44, 1.0, smoothstep(-0.35, 0.40, facing));
      alpha *= frontDim * mix(0.68 + 0.36 * uDepthFactor, 1.40 * warnPulse, warnActive * uWarning);
    } else if (aGroup < 4.5) {
      col = mix(col, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));
      alpha *= mix(0.82, 1.32 * warnPulse, warnActive * uWarning);
    }
  }

  if (uCrtCollapse > 0.001) {
    float vOff = dot(craftPos - uHoloCenter, uScopeUp);
    craftPos -= uScopeUp * (vOff * 0.90 * uCrtCollapse);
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
uniform vec3 uScopeAxis;
uniform float uScopeMaxTan;
uniform vec3 uInsetAxis;
uniform float uInsetMaxTan;
uniform float uInsetOcc;
uniform float uDistortion;
uniform float uMapZoom;
uniform float uTime;
uniform float uPower;
uniform float uClipOuterR;
uniform float uFloorY;

float hash11(float p) {
  return fract(sin(p * 127.1 + 311.7) * 43758.5453123);
}

void main() {
  float envMask = 1.0;
  float scan = 1.0;

  // Groups 0..6 (all planetary & dynamic 3D radar geometry) clip strictly to uClipOuterR & scope cone!
  // Only Group 7 (outer scope bezel, compact emitter ring, right 7-layer depth column, left zoom bar & global inset HUD) is unclipped.
  if (vGroup < 6.5) {
    float rFromHolo = length(vCraftPos - uHoloCenter);
    float fadeW = min(mix(0.024, 0.014, uMapZoom), uClipOuterR * 0.15);
    float outerFade = 1.0 - smoothstep(uClipOuterR - fadeW, uClipOuterR, rFromHolo);

    // Floor clip applies to groups 0..5 when compact (and vanishes smoothly when zoomed).
    float floorFade = (vGroup < 5.5) ? smoothstep(uFloorY, uFloorY + 0.016, vCraftPos.y) : 1.0;

    // Exact perspective circular bezel cone clip when zoomed so zero lines leak outside the dark scope disc!
    float projD = max(dot(vCraftPos, uScopeAxis), 1e-4);
    float perpR = length(vCraftPos - uScopeAxis * projD);
    float coneRatio = perpR / max(projD * uScopeMaxTan, 1e-5);
    float coneMask = 1.0 - smoothstep(0.96, 1.0, coneRatio);

    envMask = outerFade * floorFade * mix(1.0, coneMask, smoothstep(0.20, 0.65, uMapZoom));

    // Gently clear main-view grid lines behind the lower-left 3D Global Planet Mini-Globe Inset.
    if (uInsetOcc > 0.01 && vGroup < 5.5) {
      float pIns = max(dot(vCraftPos, uInsetAxis), 1e-4);
      float rIns = length(vCraftPos - uInsetAxis * pIns) / max(pIns * uInsetMaxTan, 1e-5);
      float inHole = 1.0 - smoothstep(0.86, 1.02, rIns);
      envMask *= mix(1.0, 0.12, uInsetOcc * inHole);
    }

    if (envMask <= 0.002) discard;

    if (vGroup < 5.5) {
      scan = 0.94 + 0.06 * sin(vCraftPos.y * 560.0 - uTime * 2.2);
      // Grounded analog CRT scan-band dropout flicker on wireframe strata when near non-human UAPs
      if (uDistortion > 0.03) {
        float bandId = floor(vCraftPos.y * 68.0 + floor(uTime * 19.0) * 3.7);
        float dropRnd = hash11(bandId);
        float dropGate = step(uDistortion * 0.58, dropRnd);
        scan *= mix(0.18, 1.0, dropGate);
      }
    }
  }

  float a = clamp(vAlpha * envMask * scan, 0.0, 1.0);
  if (a <= 0.001) discard;
  fragColor = vec4(vColor * uPower, a);
}
`;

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
      const phi0 = (j / segV - 0.5) * Math.PI;
      const phi1 = ((j + 1) / segV - 0.5) * Math.PI;
      const sp0 = Math.sin(phi0), cp0 = Math.cos(phi0);
      const sp1 = Math.sin(phi1), cp1 = Math.cos(phi1);

      for (let i = 0; i < segU; i++) {
        const az0 = (i / segU) * Math.PI * 2;
        const az1 = ((i + 1) / segU) * Math.PI * 2;
        const ca0 = Math.cos(az0), sa0 = Math.sin(az0);
        const ca1 = Math.cos(az1), sa1 = Math.sin(az1);

        const n00x = cp0 * ca0, n00y = sp0, n00z = cp0 * sa0;
        const n10x = cp0 * ca1, n10y = sp0, n10z = cp0 * sa1;
        const n01x = cp1 * ca0, n01y = sp1, n01z = cp1 * sa0;
        const n11x = cp1 * ca1, n11y = sp1, n11z = cp1 * sa1;

        pushVert(n00x * radius, n00y * radius, n00z * radius, n00x, n00y, n00z, shellId, sp0, az0);
        pushVert(n10x * radius, n10y * radius, n10z * radius, n10x, n10y, n10z, shellId, sp0, az1);
        pushVert(n11x * radius, n11y * radius, n11z * radius, n11x, n11y, n11z, shellId, sp1, az1);

        pushVert(n00x * radius, n00y * radius, n00z * radius, n00x, n00y, n00z, shellId, sp0, az0);
        pushVert(n11x * radius, n11y * radius, n11z * radius, n11x, n11y, n11z, shellId, sp1, az1);
        pushVert(n01x * radius, n01y * radius, n01z * radius, n01x, n01y, n01z, shellId, sp1, az0);
      }
    }
  };

  addUvSphere(1.0, 36, 20, 0.0);
  addUvSphere(SHELL_METALLIC_R, 24, 14, 1.0);
  addUvSphere(SHELL_CORE_R, 20, 12, 2.0);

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

  const addLatRing = (
    radius: number, latDeg: number, segs: number,
    col: Vec3, alpha: number, group: number, dashed = false
  ) => {
    const rad = (latDeg * Math.PI) / 180;
    const y = Math.sin(rad) * radius;
    const r = Math.cos(rad) * radius;
    for (let i = 0; i < segs; i++) {
      if (dashed && i % 2 === 1) continue;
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
        const c0 = Math.cos(t0) * radius, s0 = Math.sin(t0) * radius;
        const c1 = Math.cos(t1) * radius, s1 = Math.sin(t1) * radius;
        pushSeg(c0 * ca, s0, c0 * sa, c1 * ca, s1, c1 * sa, col, alpha, group);
      }
    }
  };

  // --- Group 0: Outer Cloud-Top Sphere (1.0 R = 70,000 km) ---
  addLatRing(1.0, 0, 72, COL_PHOSPHOR_SUB, 0.56, 0.0);
  for (const lat of [-75, -60, -30, -15, 15, 30, 60, 75]) {
    const isMajor = Math.abs(lat) === 30 || Math.abs(lat) === 60;
    addLatRing(1.0, lat, 60, isMajor ? COL_PHOSPHOR_MID : COL_PHOSPHOR_DIM, isMajor ? 0.42 : 0.32, 0.0);
  }
  addMeridians(1.0, 6, 48, COL_PHOSPHOR_MID, 0.28, 0.0);

  // --- Group 1: Clean Minimalist Dashed Radar Planetary Rings (1.28..2.26 R) ---
  addLatRing(RING_INNER_R, 0, 96, COL_PHOSPHOR_MID, 0.36, 1.0, true);
  addLatRing(RING_CASSINI_R, 0, 112, COL_PHOSPHOR_MID, 0.28, 1.0, true);
  addLatRing(RING_OUTER_R, 0, 120, COL_PHOSPHOR_DIM, 0.30, 1.0, true);

  for (let i = 0; i < 8; i++) {
    const az = (i / 8) * Math.PI * 2;
    const c = Math.cos(az);
    const s = Math.sin(az);
    pushSeg(c * RING_INNER_R, 0, s * RING_INNER_R, c * (RING_INNER_R + 0.065), 0, s * (RING_INNER_R + 0.065), COL_PHOSPHOR_MID, 0.34, 1.0);
    pushSeg(c * (RING_OUTER_R - 0.075), 0, s * (RING_OUTER_R - 0.075), c * RING_OUTER_R, 0, s * RING_OUTER_R, COL_PHOSPHOR_DIM, 0.30, 1.0);
  }

  // --- Group 2: Supercritical Fluid H2 Mantle (0.82 R) + Spin-Axis Calibration Ruler ---
  addLatRing(SHELL_SUPERCRITICAL_R, 0, 64, COL_PHOSPHOR_MID, 0.28, 2.0, true);
  addLatRing(SHELL_SUPERCRITICAL_R, 38, 48, COL_PHOSPHOR_DIM, 0.22, 2.0, true);
  addLatRing(SHELL_SUPERCRITICAL_R, -38, 48, COL_PHOSPHOR_DIM, 0.22, 2.0, true);
  addMeridians(SHELL_SUPERCRITICAL_R, 2, 36, COL_PHOSPHOR_DIM, 0.20, 2.0);

  pushSeg(0, -1.06, 0, 0, 2.06, 0, COL_PHOSPHOR_DIM, 0.36, 2.0);
  const rulerMarks: [number, number, boolean][] = [
    [SHELL_CORE_R, 0.055, false],
    [SHELL_METALLIC_R, 0.060, false],
    [SHELL_SUPERCRITICAL_R, 0.060, false],
    [1.0, 0.085, true],
    [2.0, 0.075, true],
    [-1.0, 0.070, false],
  ];
  for (const [rPos, halfLen, major] of rulerMarks) {
    const col = major ? COL_PHOSPHOR_SUB : COL_PHOSPHOR_MID;
    const a = major ? 0.58 : 0.44;
    pushSeg(-halfLen, rPos, 0, halfLen, rPos, 0, col, a, 2.0);
    pushSeg(0, rPos, -halfLen, 0, rPos, halfLen, col, a, 2.0);
  }

  // --- Group 3: Liquid Metallic Hydrogen Transition (0.55 R) ---
  addLatRing(SHELL_METALLIC_R, 0, 48, COL_PHOSPHOR_MID, 0.36, 3.0);
  addLatRing(SHELL_METALLIC_R, 42, 36, COL_PHOSPHOR_DIM, 0.26, 3.0);
  addLatRing(SHELL_METALLIC_R, -42, 36, COL_PHOSPHOR_DIM, 0.26, 3.0);
  addMeridians(SHELL_METALLIC_R, 3, 32, COL_PHOSPHOR_MID, 0.24, 3.0);

  // --- Group 4: Planetary Core Boundary (0.18 R) ---
  addLatRing(SHELL_CORE_R, 0, 32, COL_PHOSPHOR_SUB, 0.62, 4.0);
  addMeridians(SHELL_CORE_R, 3, 24, COL_PHOSPHOR_MID, 0.48, 4.0);

  return new Float32Array(data);
}

export class HoloGlobePass {
  private backdropProg: WebGLProgram;
  private shellProg: WebGLProgram;
  private lineProg: WebGLProgram;
  private uBackdrop: UniformCache;
  private uShell: UniformCache;
  private uLine: UniformCache;

  private backdropVao: WebGLVertexArrayObject;
  private backdropBuf: WebGLBuffer;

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

  private projMat = new Float32Array(16);
  private viewMat = new Float32Array(16);
  private viewProjMat = new Float32Array(16);

  private mapMat = new Float32Array(9);
  private lastFwdHorizX = 0;
  private lastFwdHorizZ = -1;

  private holoCenter: Vec3 = [COMPACT_CENTER_X, COMPACT_CENTER_Y, COMPACT_CENTER_Z];
  private displayR = COMPACT_DISPLAY_R;
  private planetCenterHolo: Vec3 = [COMPACT_CENTER_X, COMPACT_CENTER_Y, COMPACT_CENTER_Z];
  private planetRadiusM = COMPACT_DISPLAY_R * 0.72;
  private kmToMeters = (COMPACT_DISPLAY_R * 0.72) / PLANET_RADIUS_KM;
  private zoomMag = 1.0;
  private reliefMag = 1.0;
  private segClipT: [number, number] = [0, 1];

  constructor(private gl: WebGL2RenderingContext) {
    this.backdropProg = createProgram(gl, BACKDROP_VERT, BACKDROP_FRAG, 'holoGlobeBackdrop');
    this.shellProg = createProgram(gl, SHELL_VERT, SHELL_FRAG, 'holoGlobeShell');
    this.lineProg = createProgram(gl, LINE_VERT, LINE_FRAG, 'holoGlobeLine');
    this.uBackdrop = new UniformCache(gl, this.backdropProg);
    this.uShell = new UniformCache(gl, this.shellProg);
    this.uLine = new UniformCache(gl, this.lineProg);

    const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    this.backdropVao = gl.createVertexArray()!;
    this.backdropBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.backdropVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.backdropBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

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

    const staticWires = buildStaticPlanetWireGeometry();
    this.staticWireVertCount = staticWires.length / LINE_STRIDE_FLOATS;
    this.staticWireBuf = gl.createBuffer()!;
    this.staticWireVao = setupLineVao(this.staticWireBuf, staticWires, gl.STATIC_DRAW);

    this.dynLineBuf = gl.createBuffer()!;
    this.dynLineVao = setupLineVao(this.dynLineBuf, this.dynLineData.byteLength, gl.DYNAMIC_DRAW);

    this.dynTriBuf = gl.createBuffer()!;
    this.dynTriVao = setupLineVao(this.dynTriBuf, this.dynTriData.byteLength, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // Screen-space hit test for click-to-zoom & drag-to-inspect radar interaction.
  hitTestScreen(normX: number, normY: number, params: HoloGlobeRenderParams): boolean {
    const z = clamp(params.telemetry.mapZoom, 0, 1);
    const cx = lerp(COMPACT_CENTER_X, ZOOM_CENTER_X, z);
    const cy = lerp(COMPACT_CENTER_Y, ZOOM_CENTER_Y, z);
    const cz = lerp(COMPACT_CENTER_Z, ZOOM_CENTER_Z, z);
    const hitR = lerp(COMPACT_HIT_R, ZOOM_HIT_R, z);

    const r = params.camLookRight;
    const u = params.camLookUp;
    const f = params.camLookForward;

    const vx = cx * r[0] + cy * r[1] + cz * r[2];
    const vy = cx * u[0] + cy * u[1] + cz * u[2];
    const depth = cx * f[0] + cy * f[1] + cz * f[2];
    if (depth <= 0.08) return false;

    const tanF = Math.max(params.tanHalfFov, 1e-4);
    const asp = Math.max(params.aspect, 1e-4);
    const centerNdcX = vx / (depth * tanF * asp);
    const centerNdcY = vy / (depth * tanF);
    const radNdcY = hitR / (depth * tanF);

    const ptrNdcX = normX * 2.0 - 1.0;
    const ptrNdcY = 1.0 - normY * 2.0;

    const dx = (ptrNdcX - centerNdcX) * asp;
    const dy = ptrNdcY - centerNdcY;
    return dx * dx + dy * dy <= radNdcY * radNdcY;
  }

  private updateMapRotationMatrix(telemetry: ShipTelemetry, mapZoom: number): void {
    const fwd = telemetry.craftForward;
    const right = telemetry.craftRight;

    const fx = fwd[0];
    const fz = fwd[2];
    const fHoriz = Math.hypot(fx, fz);

    const rx = right[0];
    const rz = right[2];
    const rHoriz = Math.hypot(rx, rz);

    let hx = this.lastFwdHorizX;
    let hz = this.lastFwdHorizZ;

    if (fHoriz > 0.34) {
      hx = fx / fHoriz;
      hz = fz / fHoriz;
    } else {
      let rfx = hx;
      let rfz = hz;
      if (rHoriz > 0.12) {
        rfx = rz / rHoriz;
        rfz = -rx / rHoriz;
        const refX = fHoriz > 0.03 ? fx : hx;
        const refZ = fHoriz > 0.03 ? fz : hz;
        if (rfx * refX + rfz * refZ < 0) {
          rfx = -rfx;
          rfz = -rfz;
        }
      }
      const wf = smoothstep(0.05, 0.34, fHoriz);
      if (fHoriz > 0.02) {
        hx = lerp(rfx, fx / fHoriz, wf);
        hz = lerp(rfz, fz / fHoriz, wf);
      } else {
        hx = rfx;
        hz = rfz;
      }
      const hl = Math.hypot(hx, hz);
      if (hl > 1e-5) {
        hx /= hl;
        hz /= hl;
      } else {
        hx = this.lastFwdHorizX;
        hz = this.lastFwdHorizZ;
      }
    }

    this.lastFwdHorizX = hx;
    this.lastFwdHorizZ = hz;

    const cy = -hz;
    const sy = hx;

    const iy = telemetry.mapInspectYaw * mapZoom;
    const ip = telemetry.mapInspectPitch * mapZoom;
    const ciy = Math.cos(iy);
    const siy = Math.sin(iy);
    const cip = Math.cos(ip);
    const sip = Math.sin(ip);

    const cTot = ciy * cy - siy * sy;
    const sTot = ciy * sy + siy * cy;

    const m = this.mapMat;
    m[0] = cTot;        m[1] = 0.0; m[2] = sTot;
    m[3] = sip * sTot;  m[4] = cip; m[5] = -sip * cTot;
    m[6] = -cip * sTot; m[7] = sip; m[8] = cip * cTot;
  }

  private transformMapDir(wx: number, wy: number, wz: number, out: Vec3): void {
    const m = this.mapMat;
    out[0] = m[0] * wx + m[1] * wy + m[2] * wz;
    out[1] = m[3] * wx + m[4] * wy + m[5] * wz;
    out[2] = m[6] * wx + m[7] * wy + m[8] * wz;
  }

  // Apply smooth atmospheric radial relief magnification to radial distance (km from planet center).
  private evalEffectiveDistKm(rawDistKm: number): number {
    if (this.reliefMag <= 1.001) return rawDistKm;
    const altKm = rawDistKm - PLANET_RADIUS_KM;
    // Smooth Gaussian envelope keeps relief focused cleanly on the atmospheric storm zone (-2500..+2500 km)
    // so deep interior shells (-45,000 km) never invert past planet center!
    const env = Math.exp(-(altKm * altKm) / (2600.0 * 2600.0));
    const effAlt = altKm * (1.0 + (this.reliefMag - 1.0) * env);
    return Math.max(100.0, PLANET_RADIUS_KM + effAlt);
  }

  // Exact IEEE-754 float64 world km -> craft-local radar meters (with reliefMag & craft-centered pan).
  private worldKmToHoloXYZ(wx: number, wy: number, wz: number, out: Vec3): void {
    const rx = wx;
    const ry = wy + PLANET_RADIUS_KM;
    const rz = wz;
    const rawDist = Math.hypot(rx, ry, rz);
    let sx = rx;
    let sy = ry;
    let sz = rz;
    if (rawDist > 1e-4 && this.reliefMag > 1.001) {
      const ratio = this.evalEffectiveDistKm(rawDist) / rawDist;
      sx *= ratio;
      sy *= ratio;
      sz *= ratio;
    }
    const m = this.mapMat;
    const s = this.kmToMeters;
    out[0] = this.planetCenterHolo[0] + (m[0] * sx + m[1] * sy + m[2] * sz) * s;
    out[1] = this.planetCenterHolo[1] + (m[3] * sx + m[4] * sy + m[5] * sz) * s;
    out[2] = this.planetCenterHolo[2] + (m[6] * sx + m[7] * sy + m[8] * sz) * s;
  }

  private worldKmToHolo(wp: Vec3, out: Vec3): void {
    this.worldKmToHoloXYZ(wp[0], wp[1], wp[2], out);
  }

  // Convert horizontal (wx, wz) at exact spherical altitude altKm into craft-local radar meters.
  private sphericalHorizKmToHolo(wx: number, wz: number, altKm: number, out: Vec3): void {
    const rTarget = PLANET_RADIUS_KM + altKm;
    const hSq = wx * wx + wz * wz;
    const ry = Math.sqrt(Math.max(1.0, rTarget * rTarget - hSq));
    this.worldKmToHoloXYZ(wx, ry - PLANET_RADIUS_KM, wz, out);
  }

  // Exact O(1) zero-alloc 3D segment-vs-sphere interval clip: writes [t0, t1] in [0, 1] into this.segClipT.
  private clipSegmentToSphere(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    rad: number
  ): boolean {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const ox = ax - cx;
    const oy = ay - cy;
    const oz = az - cz;
    const rSq = rad * rad;
    const a = dx * dx + dy * dy + dz * dz;
    if (a < 1e-10) {
      if (ox * ox + oy * oy + oz * oz > rSq) return false;
      this.segClipT[0] = 0.0;
      this.segClipT[1] = 1.0;
      return true;
    }
    const b = ox * dx + oy * dy + oz * dz;
    const c = ox * ox + oy * oy + oz * oz - rSq;
    const disc = b * b - a * c;
    if (disc < 0.0) return false;
    const sqrtD = Math.sqrt(disc);
    const t0 = Math.max(0.0, (-b - sqrtD) / a);
    const t1 = Math.min(1.0, (-b + sqrtD) / a);
    if (t0 >= t1) return false;
    this.segClipT[0] = t0;
    this.segClipT[1] = t1;
    return true;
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

  private pushPinpointOctahedron(
    cx: number, cy: number, cz: number,
    rad: number, col: Vec3, alpha: number, group: number
  ): void {
    const r = rad;
    const tx = cx, ty = cy + r, tz = cz;
    const bx = cx, by = cy - r, bz = cz;
    const px = cx + r, py = cy, pz = cz;
    const nx = cx - r, ny = cy, nz = cz;
    const fz = cz + r, bz2 = cz - r;

    this.pushDynTri(tx, ty, tz, alpha, px, py, pz, alpha * 0.9, cx, cy, fz, alpha * 0.9, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, cx, cy, fz, alpha * 0.9, nx, ny, nz, alpha * 0.9, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, nx, ny, nz, alpha * 0.9, cx, cy, bz2, alpha * 0.9, col[0], col[1], col[2], group);
    this.pushDynTri(tx, ty, tz, alpha, cx, cy, bz2, alpha * 0.9, px, py, pz, alpha * 0.9, col[0], col[1], col[2], group);

    this.pushDynTri(bx, by, bz, alpha * 0.9, cx, cy, fz, alpha * 0.85, px, py, pz, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, nx, ny, nz, alpha * 0.85, cx, cy, fz, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, cx, cy, bz2, alpha * 0.85, nx, ny, nz, alpha * 0.85, col[0], col[1], col[2], group);
    this.pushDynTri(bx, by, bz, alpha * 0.9, px, py, pz, alpha * 0.85, cx, cy, bz2, alpha * 0.85, col[0], col[1], col[2], group);
  }

  private pushRing3D(
    cx: number, cy: number, cz: number,
    uAxis: Vec3, vAxis: Vec3,
    radius: number, segs: number,
    col: Vec3, alpha: number, group: number, dashed = false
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
      if (!dashed || i % 2 === 1) {
        this.pushDynLine(prevX, prevY, prevZ, nx, ny, nz, col[0], col[1], col[2], alpha, alpha, group);
      }
      prevX = nx;
      prevY = ny;
      prevZ = nz;
    }
  }

  // Helper: place a point in the 2D zoomed scope plane (scopeRight, scopeUp) around holoCenter.
  private scopePlanePos(sx: number, sy: number, out: Vec3, scopeRight: Vec3, scopeUp: Vec3): void {
    out[0] = this.holoCenter[0] + scopeRight[0] * sx + scopeUp[0] * sy;
    out[1] = this.holoCenter[1] + scopeRight[1] * sx + scopeUp[1] * sy;
    out[2] = this.holoCenter[2] + scopeRight[2] * sx + scopeUp[2] * sy;
  }

  private buildScopeHudBars(
    telemetry: ShipTelemetry,
    mapZoom: number,
    warning: number,
    calmPocket: number,
    scopeRight: Vec3,
    scopeUp: Vec3
  ): void {
    const hudVis = smoothstep(0.25, 0.72, mapZoom);
    if (hudVis <= 0.005) return;

    const R = this.displayR;
    const t = telemetry.time;
    const warnActive = smoothstep(0.05, 0.22, warning);
    const warnPulse = 0.54 + 0.46 * Math.sin(t * (4.4 + warning * 4.6));

    const p0: Vec3 = [0, 0, 0];
    const p1: Vec3 = [0, 0, 0];
    const p2: Vec3 = [0, 0, 0];

    // -------------------------------------------------------------------------
    // A) Right Inner Chord: Calibrated Vertical 7-Layer Jovian Depth Column Bar
    // -------------------------------------------------------------------------
    const barX = R * 0.74;
    const barW = R * 0.018;
    const halfH = R * 0.52;

    const activeLayerRanges: Record<JovianLayerId, [number, number]> = {
      exosphere: [0.56, 1.00],
      ammonia: [0.28, 0.56],
      nh4sh: [0.00, 0.28],
      water: [-0.26, 0.00],
      supercritical: [-0.54, -0.26],
      metallic: [-0.78, -0.54],
      core_edge: [-1.00, -0.78],
    };

    // Segmented double-rail spine highlighting the active Jovian layer
    const bandBounds = [-1.00, -0.78, -0.54, -0.26, 0.00, 0.28, 0.56, 1.00];
    const curRange = activeLayerRanges[telemetry.layerId];
    for (let b = 0; b < bandBounds.length - 1; b++) {
      const n0 = bandBounds[b];
      const n1 = bandBounds[b + 1];
      const y0 = n0 * halfH;
      const y1 = n1 * halfH;
      const isCurrent = Math.abs(n0 - curRange[0]) < 0.02;
      const isCrushBand = n1 <= -0.77;
      const railCol: Vec3 = isCrushBand && warnActive > 0.05
        ? COL_CRIMSON_WARN
        : isCurrent
          ? COL_PHOSPHOR_SUB
          : COL_PHOSPHOR_DIM;
      const railA = (isCurrent ? 0.72 : 0.36) * hudVis;

      this.scopePlanePos(barX, y0, p0, scopeRight, scopeUp);
      this.scopePlanePos(barX, y1, p1, scopeRight, scopeUp);
      this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], railCol[0], railCol[1], railCol[2], railA, railA, 7.0);

      this.scopePlanePos(barX + barW, y0, p0, scopeRight, scopeUp);
      this.scopePlanePos(barX + barW, y1, p1, scopeRight, scopeUp);
      this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], railCol[0], railCol[1], railCol[2], railA * 0.75, railA * 0.75, 7.0);
    }

    // Calibrated milestone ticks: +250k, +96, +34, -28, -65 (Galileo dashed), -140, -12k, -41k (warn), -53k (crush)
    const ticks: { alt: number; len: number; kind: 'major' | 'minor' | 'galileo' | 'warn' | 'crush' }[] = [
      { alt: 250000.0, len: 0.036, kind: 'major' },
      { alt: 96.0,     len: 0.042, kind: 'major' },
      { alt: 34.0,     len: 0.028, kind: 'minor' },
      { alt: -28.0,    len: 0.028, kind: 'minor' },
      { alt: -65.0,    len: 0.036, kind: 'galileo' },
      { alt: -140.0,   len: 0.040, kind: 'major' },
      { alt: -12000.0, len: 0.030, kind: 'minor' },
      { alt: -41000.0, len: 0.042, kind: 'warn' },
      { alt: -53000.0, len: 0.044, kind: 'crush' },
      { alt: -60000.0, len: 0.036, kind: 'crush' },
    ];

    for (const tk of ticks) {
      const yn = altKmToDepthBarNorm(tk.alt) * halfH;
      const w = R * tk.len;
      const isCrimson = tk.kind === 'warn' || tk.kind === 'crush';
      const col: Vec3 = isCrimson
        ? [lerp(COL_PHOSPHOR_MID[0], COL_CRIMSON_WARN[0], 0.72 + 0.28 * warnActive), lerp(COL_PHOSPHOR_MID[1], COL_CRIMSON_WARN[1], 0.72), lerp(COL_PHOSPHOR_MID[2], COL_CRIMSON_WARN[2], 0.72)]
        : tk.kind === 'major'
          ? COL_PHOSPHOR_SUB
          : COL_PHOSPHOR_MID;
      const a = (tk.kind === 'major' || isCrimson ? 0.68 : 0.46) * hudVis;

      if (tk.kind === 'galileo') {
        // 3 crisp mini-dashes marking Galileo's 22.7 bar atmospheric milestone (-65 km)
        for (let d = 0; d < 3; d++) {
          const x0 = barX - w * (0.20 + d * 0.30);
          const x1 = barX - w * (0.05 + d * 0.30);
          this.scopePlanePos(x0, yn, p0, scopeRight, scopeUp);
          this.scopePlanePos(x1, yn, p1, scopeRight, scopeUp);
          this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2], 0.62 * hudVis, 0.62 * hudVis, 7.0);
        }
      } else {
        this.scopePlanePos(barX - w * 0.55, yn, p0, scopeRight, scopeUp);
        this.scopePlanePos(barX + barW + w * 0.35, yn, p1, scopeRight, scopeUp);
        this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], col[0], col[1], col[2], a, a, 7.0);
      }
    }

    // Crimson diagonal hazard hatch ticks inside the critical crush zone (-53,000 .. -60,000 km)
    const yCrushTop = altKmToDepthBarNorm(-53000.0) * halfH;
    const yCrushBot = altKmToDepthBarNorm(-60000.0) * halfH;
    const hatchCol: Vec3 = [
      lerp(COL_PHOSPHOR_MID[0], COL_CRIMSON_WARN[0], 0.82),
      lerp(COL_PHOSPHOR_MID[1], COL_CRIMSON_WARN[1], 0.82),
      lerp(COL_PHOSPHOR_MID[2], COL_CRIMSON_WARN[2], 0.82),
    ];
    for (let h = 0; h < 5; h++) {
      const fy0 = lerp(yCrushBot, yCrushTop, h / 5);
      const fy1 = lerp(yCrushBot, yCrushTop, (h + 0.85) / 5);
      this.scopePlanePos(barX, fy0, p0, scopeRight, scopeUp);
      this.scopePlanePos(barX + barW, fy1, p1, scopeRight, scopeUp);
      this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], hatchCol[0], hatchCol[1], hatchCol[2], 0.58 * hudVis, 0.58 * hudVis, 7.0);
    }

    // Live real-time altitude cursor needle + chevron tracking telemetry.altKm!
    const distort = clamp(telemetry.instrumentDistortion ?? 0, 0, 1);
    let curY = altKmToDepthBarNorm(telemetry.altKm) * halfH;
    let curNeedleVis = hudVis;
    if (distort > 0.02) {
      const qStep = Math.floor(t * 15.0);
      const jRnd = hash11(qStep + 7.3) - 0.5;
      curY = clamp(curY + jRnd * halfH * 0.42 * distort, -halfH, halfH);
      // Heavy UAP distortion (> 0.55): intermittent depth gauge zeroing / lock loss
      if (distort > 0.55) {
        const dropRnd = hash11(Math.floor(t * 9.0) + 31.1);
        if (dropRnd < (distort - 0.45) * 1.15) {
          curY = 0.0;
          curNeedleVis *= 0.34;
        }
      }
    }
    const curCol: Vec3 = calmPocket > 0.5
      ? COL_CALM_POCKET
      : warnActive > 0.05
        ? [
            lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warnPulse),
            lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warnPulse),
            lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warnPulse),
          ]
        : COL_PHOSPHOR_HI;

    const needleLeft = barX - R * 0.048;
    const needleRight = barX + barW + R * 0.022;
    this.scopePlanePos(needleLeft, curY, p0, scopeRight, scopeUp);
    this.scopePlanePos(needleRight, curY, p1, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], curCol[0], curCol[1], curCol[2], 0.96 * curNeedleVis, 0.96 * curNeedleVis, 7.0);

    // Crisp pointer chevron (`>`) on left edge of depth needle
    const chev = R * 0.018;
    this.scopePlanePos(needleLeft - chev, curY + chev * 0.72, p0, scopeRight, scopeUp);
    this.scopePlanePos(needleLeft, curY, p1, scopeRight, scopeUp);
    this.scopePlanePos(needleLeft - chev, curY - chev * 0.72, p2, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], curCol[0], curCol[1], curCol[2], 0.88 * curNeedleVis, 0.96 * curNeedleVis, 7.0);
    this.pushDynLine(p2[0], p2[1], p2[2], p1[0], p1[1], p1[2], curCol[0], curCol[1], curCol[2], 0.88 * curNeedleVis, 0.96 * curNeedleVis, 7.0);

    // -------------------------------------------------------------------------
    // B) Left Inner Chord: Scroll-Wheel Sector Magnification Bar (1x .. 28x)
    // -------------------------------------------------------------------------
    const zBarX = -R * 0.74;
    const zHalfH = R * 0.40;
    this.scopePlanePos(zBarX, -zHalfH, p0, scopeRight, scopeUp);
    this.scopePlanePos(zBarX, zHalfH, p1, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_DIM[2], 0.40 * hudVis, 0.40 * hudVis, 7.0);

    const zSteps = [1.0, 2.0, 4.0, 8.0, 16.0, 28.0];
    const invLogMax = 1.0 / Math.log(28.0);
    for (const zs of zSteps) {
      const u = Math.log(zs) * invLogMax;
      const zy = lerp(-zHalfH, zHalfH, u);
      const isEnd = zs === 1.0 || zs === 28.0;
      const tw = R * (isEnd ? 0.030 : 0.018);
      this.scopePlanePos(zBarX - tw * 0.35, zy, p0, scopeRight, scopeUp);
      this.scopePlanePos(zBarX + tw, zy, p1, scopeRight, scopeUp);
      this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], (isEnd ? 0.58 : 0.38) * hudVis, (isEnd ? 0.58 : 0.38) * hudVis, 7.0);
    }

    // Purely graphical '+' magnifier glyph at top of zoom bar & tiny globe ring at bottom
    const iconOff = zHalfH + R * 0.038;
    const iconS = R * 0.014;
    this.scopePlanePos(zBarX - iconS, iconOff, p0, scopeRight, scopeUp);
    this.scopePlanePos(zBarX + iconS, iconOff, p1, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.55 * hudVis, 0.55 * hudVis, 7.0);
    this.scopePlanePos(zBarX, iconOff - iconS, p0, scopeRight, scopeUp);
    this.scopePlanePos(zBarX, iconOff + iconS, p1, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.55 * hudVis, 0.55 * hudVis, 7.0);

    this.scopePlanePos(zBarX, -iconOff, p0, scopeRight, scopeUp);
    this.pushRing3D(p0[0], p0[1], p0[2], scopeRight, scopeUp, iconS * 0.95, 16, COL_PHOSPHOR_MID, 0.48 * hudVis, 7.0);

    // Live zoom slider indicator tracking current zoomMag
    const zNorm = clamp(Math.log(Math.max(1.0, this.zoomMag)) * invLogMax, 0, 1);
    const zCurY = lerp(-zHalfH, zHalfH, zNorm);
    this.scopePlanePos(zBarX - R * 0.018, zCurY, p0, scopeRight, scopeUp);
    this.scopePlanePos(zBarX + R * 0.040, zCurY, p1, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.92 * hudVis, 0.92 * hudVis, 7.0);

    this.scopePlanePos(zBarX + R * 0.040 + chev * 0.85, zCurY + chev * 0.62, p0, scopeRight, scopeUp);
    this.scopePlanePos(zBarX + R * 0.040, zCurY, p1, scopeRight, scopeUp);
    this.scopePlanePos(zBarX + R * 0.040 + chev * 0.85, zCurY - chev * 0.62, p2, scopeRight, scopeUp);
    this.pushDynLine(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.82 * hudVis, 0.92 * hudVis, 7.0);
    this.pushDynLine(p2[0], p2[1], p2[2], p1[0], p1[1], p1[2], COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.82 * hudVis, 0.92 * hudVis, 7.0);
  }

  private buildLocalStormSector(telemetry: ShipTelemetry, mapZoom: number, clipOuterR: number): void {
    const altKm = telemetry.altKm;
    const sectorVis =
      smoothstep(0.35, 0.72, mapZoom) *
      smoothstep(1.5, 3.0, this.zoomMag) *
      (1.0 - smoothstep(1050.0, 1800.0, Math.abs(altKm)));
    if (sectorVis <= 0.005) return;

    const t = telemetry.time;
    const cxKm = telemetry.pos[0];
    const czKm = telemetry.pos[2];
    const visibleRadiusKm = (clipOuterR * 1.08) / Math.max(this.kmToMeters, 1e-8);
    const patchR = clamp(visibleRadiusKm, 36.0, 320.0);
    const gridStep = patchR < 95.0 ? 20.0 : patchR < 190.0 ? 40.0 : 80.0;
    const snapX = Math.floor(cxKm / gridStep) * gridStep;
    const snapZ = Math.floor(czKm / gridStep) * gridStep;
    const maxLines = Math.ceil(patchR / gridStep);

    const pA: Vec3 = [0, 0, 0];
    const pB: Vec3 = [0, 0, 0];

    // 1. Curved Local Spherical Cloud-Deck Strata (+96, +34, -28, -140 km)
    for (const deck of CLOUD_DECK_STRATA) {
      const distAlt = Math.abs(altKm - deck.altKm);
      const nearBoost = 1.0 - smoothstep(15.0, 95.0, distAlt);
      const col = nearBoost > 0.35 ? COL_PHOSPHOR_MID : COL_PHOSPHOR_DIM;
      const baseAlpha = (deck.major ? 0.36 : 0.26) * (1.0 + 0.55 * nearBoost) * sectorVis;

      // World-anchored curved X & Z grid lines inside the active sector radius
      for (let k = -maxLines; k <= maxLines; k++) {
        const lineX = snapX + k * gridStep;
        const dx = lineX - cxKm;
        if (Math.abs(dx) < patchR - 2.0) {
          const zSpan = Math.sqrt(patchR * patchR - dx * dx);
          const segs = 6;
          for (let s = 0; s < segs; s++) {
            const z0 = czKm + lerp(-zSpan, zSpan, s / segs);
            const z1 = czKm + lerp(-zSpan, zSpan, (s + 1) / segs);
            const r0 = Math.hypot(dx, z0 - czKm) / patchR;
            const r1 = Math.hypot(dx, z1 - czKm) / patchR;
            const fade0 = 1.0 - r0 * r0 * 0.78;
            const fade1 = 1.0 - r1 * r1 * 0.78;
            this.sphericalHorizKmToHolo(lineX, z0, deck.altKm, pA);
            this.sphericalHorizKmToHolo(lineX, z1, deck.altKm, pB);
            this.pushDynLine(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], col[0], col[1], col[2], baseAlpha * fade0, baseAlpha * fade1, 5.0);
          }
        }

        const lineZ = snapZ + k * gridStep;
        const dz = lineZ - czKm;
        if (Math.abs(dz) < patchR - 2.0) {
          const xSpan = Math.sqrt(patchR * patchR - dz * dz);
          const segs = 6;
          for (let s = 0; s < segs; s++) {
            const x0 = cxKm + lerp(-xSpan, xSpan, s / segs);
            const x1 = cxKm + lerp(-xSpan, xSpan, (s + 1) / segs);
            const r0 = Math.hypot(x0 - cxKm, dz) / patchR;
            const r1 = Math.hypot(x1 - cxKm, dz) / patchR;
            const fade0 = 1.0 - r0 * r0 * 0.78;
            const fade1 = 1.0 - r1 * r1 * 0.78;
            this.sphericalHorizKmToHolo(x0, lineZ, deck.altKm, pA);
            this.sphericalHorizKmToHolo(x1, lineZ, deck.altKm, pB);
            this.pushDynLine(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], col[0], col[1], col[2], baseAlpha * fade0, baseAlpha * fade1, 5.0);
          }
        }
      }

      // Dashed circular patch rim on each cloud deck
      const rimSegs = 48;
      for (let i = 0; i < rimSegs; i += 2) {
        const a0 = (i / rimSegs) * Math.PI * 2;
        const a1 = ((i + 1) / rimSegs) * Math.PI * 2;
        this.sphericalHorizKmToHolo(cxKm + Math.cos(a0) * patchR, czKm + Math.sin(a0) * patchR, deck.altKm, pA);
        this.sphericalHorizKmToHolo(cxKm + Math.cos(a1) * patchR, czKm + Math.sin(a1) * patchR, deck.altKm, pB);
        this.pushDynLine(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], col[0], col[1], col[2], baseAlpha * 0.68, baseAlpha * 0.68, 5.0);
      }
    }

    // 2. Rotating Concentric 3D Storm Cyclone Vortex Rings (LANDMARKS)
    const hcx = this.holoCenter[0];
    const hcy = this.holoCenter[1];
    const hcz = this.holoCenter[2];
    const vortexClipR = clipOuterR * 1.12;
    for (const v of STORM_VORTICES) {
      const vx = v.center[0];
      const vy = v.center[1];
      const vz = v.center[2];
      if (Math.hypot(vx - cxKm, vz - czKm) - v.radiusKm > visibleRadiusKm * 1.35) continue;

      const vAlt = Math.hypot(vx, vy + PLANET_RADIUS_KM, vz) - PLANET_RADIUS_KM;

      // Vertical vortex core axis spine across the storm tower
      this.sphericalHorizKmToHolo(vx, vz, vAlt - v.heightKm, pA);
      this.sphericalHorizKmToHolo(vx, vz, vAlt + v.heightKm, pB);
      if (this.clipSegmentToSphere(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], hcx, hcy, hcz, vortexClipR)) {
        const [t0, t1] = this.segClipT;
        this.pushDynLine(
          lerp(pA[0], pB[0], t0), lerp(pA[1], pB[1], t0), lerp(pA[2], pB[2], t0),
          lerp(pA[0], pB[0], t1), lerp(pA[1], pB[1], t1), lerp(pA[2], pB[2], t1),
          COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
          0.38 * sectorVis, 0.52 * sectorVis, 5.0
        );
      }

      // 3 concentric rotating radar vortex rings (outer wall, mid spiral band, inner eye wall)
      const rings: [number, number, Vec3, number][] = [
        [1.00, 32, COL_PHOSPHOR_SUB, 0.60],
        [0.62, 24, COL_PHOSPHOR_MID, 0.48],
        [0.26, 16, COL_PHOSPHOR_HI,  0.66],
      ];
      for (const [rFrac, segs, col, alpha] of rings) {
        const rk = v.radiusKm * rFrac;
        const rot = t * v.spin * (1.35 - 0.5 * rFrac);
        for (let i = 0; i < segs; i++) {
          if (rFrac > 0.4 && i % 2 === 1) continue;
          const a0 = rot + (i / segs) * Math.PI * 2;
          const a1 = rot + ((i + 0.82) / segs) * Math.PI * 2;
          this.sphericalHorizKmToHolo(vx + Math.cos(a0) * rk, vz + Math.sin(a0) * rk, vAlt, pA);
          this.sphericalHorizKmToHolo(vx + Math.cos(a1) * rk, vz + Math.sin(a1) * rk, vAlt, pB);
          if (!this.clipSegmentToSphere(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], hcx, hcy, hcz, vortexClipR)) continue;
          const [t0, t1] = this.segClipT;
          this.pushDynLine(
            lerp(pA[0], pB[0], t0), lerp(pA[1], pB[1], t0), lerp(pA[2], pB[2], t0),
            lerp(pA[0], pB[0], t1), lerp(pA[1], pB[1], t1), lerp(pA[2], pB[2], t1),
            col[0], col[1], col[2], alpha * sectorVis, alpha * sectorVis, 5.0
          );
        }
      }

      // 4 curved inflow spiral arms indicating CW / CCW cyclone rotation direction
      const armRot = t * v.spin;
      const spinSign = v.spin >= 0 ? 1 : -1;
      for (let arm = 0; arm < 4; arm++) {
        const baseA = armRot + (arm * 0.5) * Math.PI;
        const aOuter = baseA - spinSign * 0.52;
        const aInner = baseA;
        this.sphericalHorizKmToHolo(vx + Math.cos(aOuter) * v.radiusKm, vz + Math.sin(aOuter) * v.radiusKm, vAlt, pA);
        this.sphericalHorizKmToHolo(vx + Math.cos(aInner) * (v.radiusKm * 0.42), vz + Math.sin(aInner) * (v.radiusKm * 0.42), vAlt, pB);
        if (!this.clipSegmentToSphere(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], hcx, hcy, hcz, vortexClipR)) continue;
        const [t0, t1] = this.segClipT;
        this.pushDynLine(
          lerp(pA[0], pB[0], t0), lerp(pA[1], pB[1], t0), lerp(pA[2], pB[2], t0),
          lerp(pA[0], pB[0], t1), lerp(pA[1], pB[1], t1), lerp(pA[2], pB[2], t1),
          COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
          lerp(0.24, 0.54, t0) * sectorVis, lerp(0.24, 0.54, t1) * sectorVis, 5.0
        );
      }
    }
  }

  private buildGlobalPlanetInset(
    telemetry: ShipTelemetry,
    insetCenter: Vec3,
    insetBezelR: number,
    insetPlanetR: number,
    insetFade: number,
    warning: number,
    calmPocket: number,
    scopeRight: Vec3,
    scopeUp: Vec3,
    clipOuterR: number
  ): void {
    if (insetFade <= 0.01) return;

    const icx = insetCenter[0];
    const icy = insetCenter[1];
    const icz = insetCenter[2];

    // 1. Delicate crisp radar-green circular containment ring & 4 cardinal ticks (Group 7)
    this.pushRing3D(icx, icy, icz, scopeRight, scopeUp, insetBezelR, 56, COL_PHOSPHOR_MID, 0.36 * insetFade, 7.0);
    for (let k = 0; k < 4; k++) {
      const ang = (k * 0.5) * Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const dx = scopeRight[0] * ca + scopeUp[0] * sa;
      const dy = scopeRight[1] * ca + scopeUp[1] * sa;
      const dz = scopeRight[2] * ca + scopeUp[2] * sa;
      const r0 = insetBezelR - 0.0052;
      const r1 = insetBezelR;
      this.pushDynLine(
        icx + dx * r0, icy + dy * r0, icz + dz * r0,
        icx + dx * r1, icy + dy * r1, icz + dz * r1,
        COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2],
        0.52 * insetFade, 0.52 * insetFade, 7.0
      );
    }

    // 2. Exact un-exaggerated 1:1 global craft position inside the 70,000 km sphere
    const craftRelY = telemetry.pos[1] + PLANET_RADIUS_KM;
    const craftDistKm = Math.hypot(telemetry.pos[0], craftRelY, telemetry.pos[2]);
    if (craftDistKm <= 1.0) return;

    const craftRatio = craftDistKm / PLANET_RADIUS_KM;
    const maxMiniRatio = (insetBezelR * 0.90) / Math.max(insetPlanetR, 1e-5);
    const clampedRatio = Math.min(craftRatio, maxMiniRatio);

    const radDir: Vec3 = [0, 0, 0];
    this.transformMapDir(
      telemetry.pos[0] / craftDistKm,
      craftRelY / craftDistKm,
      telemetry.pos[2] / craftDistKm,
      radDir
    );
    const radN = normalize3(radDir);

    const craftMiniBaseX = icx + radN[0] * (clampedRatio * insetPlanetR);
    const craftMiniBaseY = icy + radN[1] * (clampedRatio * insetPlanetR);
    const craftMiniBaseZ = icz + radN[2] * (clampedRatio * insetPlanetR);

    // Echo subtle coordinate jitter on the global mini-globe craft marker when near non-human UAPs
    const distort = clamp(telemetry.instrumentDistortion ?? 0, 0, 1);
    let miniJitX = 0, miniJitY = 0, miniJitZ = 0;
    if (distort > 0.02) {
      const qT = Math.floor(telemetry.time * 16.0);
      const jAmp = insetPlanetR * 0.065 * distort;
      miniJitX = (hash11(qT + 1.3) - 0.5) * jAmp;
      miniJitY = (hash11(qT + 5.9) - 0.5) * jAmp;
      miniJitZ = (hash11(qT + 9.7) - 0.5) * jAmp;
    }
    const craftMiniX = craftMiniBaseX + miniJitX;
    const craftMiniY = craftMiniBaseY + miniJitY;
    const craftMiniZ = craftMiniBaseZ + miniJitZ;

    const surfMiniX = icx + radN[0] * insetPlanetR;
    const surfMiniY = icy + radN[1] * insetPlanetR;
    const surfMiniZ = icz + radN[2] * insetPlanetR;

    const warnActive = smoothstep(0.05, 0.22, warning);
    const craftCol: Vec3 = calmPocket > 0.5 ? COL_CALM_POCKET : COL_PHOSPHOR_HI;

    // Thin radial plumb-line from insetCenter -> craftMini -> surface 1.0 R
    if (craftRatio < 0.999) {
      const diveCol: Vec3 = calmPocket > 0.5
        ? COL_CALM_POCKET
        : [
            lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warning),
            lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warning),
            lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warning),
          ];
      this.pushDynLine(
        icx, icy, icz,
        craftMiniX, craftMiniY, craftMiniZ,
        COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
        0.22 * insetFade, 0.50 * insetFade, 7.0
      );
      this.pushDynLine(
        surfMiniX, surfMiniY, surfMiniZ,
        craftMiniX, craftMiniY, craftMiniZ,
        diveCol[0], diveCol[1], diveCol[2],
        0.55 * insetFade, 0.90 * insetFade, 7.0
      );
    } else {
      this.pushDynLine(
        icx, icy, icz,
        surfMiniX, surfMiniY, surfMiniZ,
        COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_DIM[2],
        0.22 * insetFade, 0.44 * insetFade, 7.0
      );
      this.pushDynLine(
        surfMiniX, surfMiniY, surfMiniZ,
        craftMiniX, craftMiniY, craftMiniZ,
        COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
        0.58 * insetFade, 0.85 * insetFade, 7.0
      );
    }

    // Bright phosphor-green pinpoint at craftMini
    this.pushPinpointOctahedron(craftMiniX, craftMiniY, craftMiniZ, 0.0016, craftCol, 0.96 * insetFade, 7.0);

    // 3. Tiny crisp radar-green 3D square sector bracket around craftMini showing the magnified local view!
    const refV: Vec3 = Math.abs(radN[0]) < 0.85 ? [1, 0, 0] : [0, 0, 1];
    const tanA = normalize3(cross3(radN, refV));
    const tanB = normalize3(cross3(radN, tanA));
    const visibleRadiusKm = (clipOuterR * 1.08) / Math.max(this.kmToMeters, 1e-8);
    const secHalf = clamp((visibleRadiusKm / PLANET_RADIUS_KM) * insetPlanetR, 0.0038, 0.0088);
    const leg = secHalf * 0.58;
    const brA = 0.78 * insetFade;

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const cx = craftMiniX + tanA[0] * (sx * secHalf) + tanB[0] * (sy * secHalf);
        const cy = craftMiniY + tanA[1] * (sx * secHalf) + tanB[1] * (sy * secHalf);
        const cz = craftMiniZ + tanA[2] * (sx * secHalf) + tanB[2] * (sy * secHalf);

        this.pushDynLine(
          cx, cy, cz,
          cx - tanA[0] * (sx * leg), cy - tanA[1] * (sx * leg), cz - tanA[2] * (sx * leg),
          COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], brA, brA * 0.75, 7.0
        );
        this.pushDynLine(
          cx, cy, cz,
          cx - tanB[0] * (sy * leg), cy - tanB[1] * (sy * leg), cz - tanB[2] * (sy * leg),
          COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], brA, brA * 0.75, 7.0
        );
      }
    }

    // 4. Pulsing global Signal Target pinpoint on the mini-planet
    const sp = telemetry.signalTargetPos;
    const sigRelY = sp[1] + PLANET_RADIUS_KM;
    const sigDistKm = Math.hypot(sp[0], sigRelY, sp[2]);
    if (sigDistKm > 1.0) {
      const sigRatio = Math.min(sigDistKm / PLANET_RADIUS_KM, maxMiniRatio);
      const sigRadDir: Vec3 = [0, 0, 0];
      this.transformMapDir(sp[0] / sigDistKm, sigRelY / sigDistKm, sp[2] / sigDistKm, sigRadDir);
      const sigRadN = normalize3(sigRadDir);

      let sigMiniX = icx + sigRadN[0] * (sigRatio * insetPlanetR);
      let sigMiniY = icy + sigRadN[1] * (sigRatio * insetPlanetR);
      let sigMiniZ = icz + sigRadN[2] * (sigRatio * insetPlanetR);

      // Keep delicate 3.4mm separation on mini-globe when nearby in the storm crust so both pinpoints read cleanly
      const dMini = Math.hypot(sigMiniX - craftMiniX, sigMiniY - craftMiniY, sigMiniZ - craftMiniZ);
      const minMiniSep = 0.0034 * smoothstep(3.0, 22.0, telemetry.signalDistanceKm);
      if (dMini < minMiniSep) {
        const sigDirMap: Vec3 = [0, 0, 0];
        this.transformMapDir(telemetry.signalDirWorld[0], telemetry.signalDirWorld[1], telemetry.signalDirWorld[2], sigDirMap);
        const sdn = normalize3(sigDirMap);
        sigMiniX = craftMiniX + sdn[0] * minMiniSep;
        sigMiniY = craftMiniY + sdn[1] * minMiniSep;
        sigMiniZ = craftMiniZ + sdn[2] * minMiniSep;
      }

      const pulse = clamp(telemetry.signalPulse, 0, 1);
      const dR = 0.0026 * (0.86 + 0.34 * pulse);
      const pA = (0.48 + 0.46 * pulse) * insetFade;
      const ux = scopeRight[0] * dR, uy = scopeRight[1] * dR, uz = scopeRight[2] * dR;
      const vx = scopeUp[0] * dR, vy = scopeUp[1] * dR, vz = scopeUp[2] * dR;
      this.pushDynLine(sigMiniX + ux, sigMiniY + uy, sigMiniZ + uz, sigMiniX + vx, sigMiniY + vy, sigMiniZ + vz, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], pA, pA, 7.0);
      this.pushDynLine(sigMiniX + vx, sigMiniY + vy, sigMiniZ + vz, sigMiniX - ux, sigMiniY - uy, sigMiniZ - uz, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], pA, pA, 7.0);
      this.pushDynLine(sigMiniX - ux, sigMiniY - uy, sigMiniZ - uz, sigMiniX - vx, sigMiniY - vy, sigMiniZ - vz, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], pA, pA, 7.0);
      this.pushDynLine(sigMiniX - vx, sigMiniY - vy, sigMiniZ - vz, sigMiniX + ux, sigMiniY + uy, sigMiniZ + uz, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], pA, pA, 7.0);
    }

    // 5. Discovered Human Hardware Marker on Global Mini-Globe (Li Jun Relay / Empty Pod-02 ONLY)
    const hb = telemetry.humanBeaconPos;
    if (hb !== null) {
      const hbRelY = hb[1] + PLANET_RADIUS_KM;
      const hbDistKm = Math.hypot(hb[0], hbRelY, hb[2]);
      if (hbDistKm > 1.0) {
        const hbRatio = Math.min(hbDistKm / PLANET_RADIUS_KM, maxMiniRatio);
        const hbRadDir: Vec3 = [0, 0, 0];
        this.transformMapDir(hb[0] / hbDistKm, hbRelY / hbDistKm, hb[2] / hbDistKm, hbRadDir);
        const hbRadN = normalize3(hbRadDir);

        let hbMiniX = icx + hbRadN[0] * (hbRatio * insetPlanetR);
        let hbMiniY = icy + hbRadN[1] * (hbRatio * insetPlanetR);
        let hbMiniZ = icz + hbRadN[2] * (hbRatio * insetPlanetR);

        const dCraftHbKm = Math.hypot(hb[0] - telemetry.pos[0], hb[1] - telemetry.pos[1], hb[2] - telemetry.pos[2]);
        const dMiniHb = Math.hypot(hbMiniX - craftMiniBaseX, hbMiniY - craftMiniBaseY, hbMiniZ - craftMiniBaseZ);
        const minHbSep = 0.0030 * smoothstep(2.0, 18.0, dCraftHbKm);
        if (dMiniHb < minHbSep && dCraftHbKm > 0.5) {
          const hbDirMap: Vec3 = [0, 0, 0];
          this.transformMapDir(
            (hb[0] - telemetry.pos[0]) / dCraftHbKm,
            (hb[1] - telemetry.pos[1]) / dCraftHbKm,
            (hb[2] - telemetry.pos[2]) / dCraftHbKm,
            hbDirMap
          );
          const hbdn = normalize3(hbDirMap);
          hbMiniX = craftMiniBaseX + hbdn[0] * minHbSep;
          hbMiniY = craftMiniBaseY + hbdn[1] * minHbSep;
          hbMiniZ = craftMiniBaseZ + hbdn[2] * minHbSep;
        }

        const chirp = clamp(telemetry.beaconChirpPulse ?? 0, 0, 1);
        const sqR = 0.0022;
        const sqA = (0.74 + 0.24 * chirp) * insetFade;
        const bc: Vec3 = [
          COL_HUMAN_AMBER[0] * (0.90 + 0.45 * chirp),
          COL_HUMAN_AMBER[1] * (0.90 + 0.45 * chirp),
          COL_HUMAN_AMBER[2] * (0.90 + 0.45 * chirp),
        ];
        const rx = scopeRight[0] * sqR, ry = scopeRight[1] * sqR, rz = scopeRight[2] * sqR;
        const ux = scopeUp[0] * sqR, uy = scopeUp[1] * sqR, uz = scopeUp[2] * sqR;
        this.pushDynLine(hbMiniX - rx - ux, hbMiniY - ry - uy, hbMiniZ - rz - uz, hbMiniX + rx - ux, hbMiniY + ry - uy, hbMiniZ + rz - uz, bc[0], bc[1], bc[2], sqA, sqA, 7.0);
        this.pushDynLine(hbMiniX + rx - ux, hbMiniY + ry - uy, hbMiniZ + rz - uz, hbMiniX + rx + ux, hbMiniY + ry + uy, hbMiniZ + rz + uz, bc[0], bc[1], bc[2], sqA, sqA, 7.0);
        this.pushDynLine(hbMiniX + rx + ux, hbMiniY + ry + uy, hbMiniZ + rz + uz, hbMiniX - rx + ux, hbMiniY - ry + uy, hbMiniZ - rz + uz, bc[0], bc[1], bc[2], sqA, sqA, 7.0);
        this.pushDynLine(hbMiniX - rx + ux, hbMiniY - ry + uy, hbMiniZ - rz + uz, hbMiniX - rx - ux, hbMiniY - ry - uy, hbMiniZ - rz - uz, bc[0], bc[1], bc[2], sqA, sqA, 7.0);
      }
    }
  }

  private buildDynamicGeometry(
    telemetry: ShipTelemetry,
    mapZoom: number,
    globalFade: number,
    insetCenter: Vec3,
    insetBezelR: number,
    insetPlanetR: number,
    insetFade: number,
    warning: number,
    calmPocket: number,
    scopeRight: Vec3,
    scopeUp: Vec3,
    clipOuterR: number
  ): void {
    this.dynLineVertCount = 0;
    this.dynTriVertCount = 0;

    const t = telemetry.time;
    const altKm = telemetry.altKm;
    const warnActive = smoothstep(0.05, 0.22, warning);
    const warnPulse = 0.54 + 0.46 * Math.sin(t * (4.4 + warning * 4.6));
    const hcx = this.holoCenter[0];
    const hcy = this.holoCenter[1];
    const hcz = this.holoCenter[2];

    // -------------------------------------------------------------------------
    // 1. Minimal Emitter Ring (Compact, Group 7) & 360° Scope Bezel + HUD Bars (Zoomed, Group 7)
    // -------------------------------------------------------------------------
    const compactFade = 1.0 - smoothstep(0.0, 0.35, mapZoom);
    if (compactFade > 0.01) {
      const emitY = hcy - 0.115;
      const emitR = 0.042;
      const hX: Vec3 = [1, 0, 0];
      const hZ: Vec3 = [0, 0, 1];
      this.pushRing3D(hcx, emitY, hcz, hX, hZ, emitR, 36, COL_PHOSPHOR_DIM, 0.36 * compactFade, 7.0);
      for (let i = 0; i < 4; i++) {
        const ang = (i * 0.5) * Math.PI;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        this.pushDynLine(
          hcx + ca * emitR, emitY, hcz + sa * emitR,
          hcx + ca * (emitR + 0.0075), emitY, hcz + sa * (emitR + 0.0075),
          COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
          0.42 * compactFade, 0.18 * compactFade, 7.0
        );
      }
    }

    if (mapZoom > 0.01) {
      const bezelR = this.displayR * 1.03;
      const innerBezelR = this.displayR * 0.995;
      const zAlpha = smoothstep(0.01, 0.45, mapZoom);

      this.pushRing3D(hcx, hcy, hcz, scopeRight, scopeUp, bezelR, 96, COL_PHOSPHOR_MID, 0.64 * zAlpha, 7.0);
      this.pushRing3D(hcx, hcy, hcz, scopeRight, scopeUp, innerBezelR, 96, COL_PHOSPHOR_DIM, 0.38 * zAlpha, 7.0);

      for (let i = 0; i < 72; i++) {
        const ang = (i / 72) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const isCardinal = i % 18 === 0;
        const isMajor = i % 9 === 0;
        const isMid = i % 3 === 0;
        const tickLen = isCardinal ? 0.020 : isMajor ? 0.014 : isMid ? 0.009 : 0.005;
        const r0 = bezelR - tickLen;
        const r1 = bezelR;
        const col = isCardinal ? COL_PHOSPHOR_HI : isMajor ? COL_PHOSPHOR_SUB : COL_PHOSPHOR_MID;
        const a = (isCardinal ? 0.85 : isMajor ? 0.60 : isMid ? 0.42 : 0.25) * zAlpha;

        const dirX = scopeRight[0] * ca + scopeUp[0] * sa;
        const dirY = scopeRight[1] * ca + scopeUp[1] * sa;
        const dirZ = scopeRight[2] * ca + scopeUp[2] * sa;
        this.pushDynLine(
          hcx + dirX * r0, hcy + dirY * r0, hcz + dirZ * r0,
          hcx + dirX * r1, hcy + dirY * r1, hcz + dirZ * r1,
          col[0], col[1], col[2], a, a, 7.0
        );
      }

      this.buildScopeHudBars(telemetry, mapZoom, warning, calmPocket, scopeRight, scopeUp);
      this.buildGlobalPlanetInset(
        telemetry,
        insetCenter,
        insetBezelR,
        insetPlanetR,
        insetFade,
        warning,
        calmPocket,
        scopeRight,
        scopeUp,
        clipOuterR
      );
    }

    // Local 3D curved cloud-deck strata & rotating storm cyclones when zoomed into atmospheric sector
    this.buildLocalStormSector(telemetry, mapZoom, clipOuterR);

    // Craft position in hologram space (with subtle analog sensor drift under UAP distortion)
    const distort = clamp(telemetry.instrumentDistortion ?? 0, 0, 1);
    const craftHolo: Vec3 = [0, 0, 0];
    this.worldKmToHolo(telemetry.pos, craftHolo);
    if (distort > 0.02) {
      const qT = Math.floor(t * 16.0);
      const jAmp = this.displayR * 0.026 * distort;
      craftHolo[0] += (hash11(qT + 1.3) - 0.5) * jAmp;
      craftHolo[1] += (hash11(qT + 5.9) - 0.5) * jAmp;
      craftHolo[2] += (hash11(qT + 9.7) - 0.5) * jAmp;
    }
    const craftRelY = telemetry.pos[1] + PLANET_RADIUS_KM;
    const craftDistKm = Math.hypot(telemetry.pos[0], craftRelY, telemetry.pos[2]);
    const craftRatio = craftDistKm / PLANET_RADIUS_KM;
    const segSphereClipR = clipOuterR * 1.08;

    // Transient scattered P31 radar phosphor micro-echo snow sparks when near non-human anomalies
    if (distort > 0.04) {
      const sparkTick = Math.floor(t * 22.0);
      const sparkCount = Math.round(6 + 38 * distort);
      const sparkHalf = lerp(0.0009, 0.0020, mapZoom);
      const maxSnowR = clipOuterR * 0.86;
      for (let s = 0; s < sparkCount; s++) {
        const seed = sparkTick * 53.7 + s * 17.31;
        const u = hash11(seed) * 2.0 - 1.0;
        const az = hash11(seed + 3.1) * Math.PI * 2;
        const rad = Math.cbrt(hash11(seed + 7.9)) * maxSnowR;
        const xy = Math.sqrt(Math.max(0.0, 1.0 - u * u)) * rad;
        const sx = hcx + Math.cos(az) * xy;
        const sy = hcy + u * rad;
        const sz = hcz + Math.sin(az) * xy;
        const sa = (0.14 + 0.36 * hash11(seed + 13.7)) * distort;
        const scol = hash11(seed + 21.3) > 0.72 ? COL_PHOSPHOR_SUB : COL_PHOSPHOR_MID;
        this.pushDynLine(
          sx - scopeRight[0] * sparkHalf, sy - scopeRight[1] * sparkHalf, sz - scopeRight[2] * sparkHalf,
          sx + scopeRight[0] * sparkHalf, sy + scopeRight[1] * sparkHalf, sz + scopeRight[2] * sparkHalf,
          scol[0], scol[1], scol[2], sa, sa * 0.4, 5.0
        );
      }
    }

    // -------------------------------------------------------------------------
    // 2. 3D Auto-Nav Route Waypoints (clamped per-segment to scope sphere before subdividing!)
    // -------------------------------------------------------------------------
    const waypoints = telemetry.routeWaypoints;
    if (waypoints.length >= 2) {
      const autoOn = telemetry.autoNav;
      const baseRouteAlpha = autoOn ? 0.66 : 0.26;
      const routeCol = autoOn ? COL_PHOSPHOR_SUB : COL_PHOSPHOR_DIM;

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

        const wpBAlt = Math.hypot(wpB[0], wpB[1] + PLANET_RADIUS_KM, wpB[2]) - PLANET_RADIUS_KM;
        const passedDim = wpBAlt > altKm + 800.0 ? 0.36 : 1.0;

        // Analytically clamp/cull huge 70,000+ km deep-space chords to the scope sphere in O(1)
        if (this.clipSegmentToSphere(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2], hcx, hcy, hcz, segSphereClipR)) {
          const [t0, t1] = this.segClipT;
          const visLen = segLen * (t1 - t0);
          const subs = clamp(Math.ceil(visLen / (this.displayR * 0.075)), 1, 16);
          for (let s = 0; s < subs; s++) {
            const f0 = lerp(t0, t1, s / subs);
            const f1 = lerp(t0, t1, (s + 1) / subs);
            const x0 = lerp(pA[0], pB[0], f0), y0 = lerp(pA[1], pB[1], f0), z0 = lerp(pA[2], pB[2], f0);
            const x1 = lerp(pA[0], pB[0], f1), y1 = lerp(pA[1], pB[1], f1), z1 = lerp(pA[2], pB[2], f1);

            const dist0 = arcAccum + segLen * f0;
            const dist1 = arcAccum + segLen * f1;
            const phaseFreq = 95.0 / Math.max(this.displayR / COMPACT_DISPLAY_R, 0.5);
            const pulse0 = autoOn ? 0.65 + 0.50 * Math.pow(0.5 + 0.5 * Math.sin(dist0 * phaseFreq - t * 5.8), 3.0) : 1.0;
            const pulse1 = autoOn ? 0.65 + 0.50 * Math.pow(0.5 + 0.5 * Math.sin(dist1 * phaseFreq - t * 5.8), 3.0) : 1.0;

            const boost = autoOn ? clamp(pulse0 - 0.65, 0, 0.5) * 1.4 : 0.0;
            const cr = lerp(routeCol[0], COL_PHOSPHOR_HI[0], boost);
            const cg = lerp(routeCol[1], COL_PHOSPHOR_HI[1], boost);
            const cb = lerp(routeCol[2], COL_PHOSPHOR_HI[2], boost);

            this.pushDynLine(
              x0, y0, z0, x1, y1, z1,
              cr, cg, cb,
              baseRouteAlpha * passedDim * pulse0,
              baseRouteAlpha * passedDim * pulse1,
              5.0
            );
          }
        }
        arcAccum += segLen;

        const dFromCenter = Math.hypot(pB[0] - hcx, pB[1] - hcy, pB[2] - hcz);
        if (dFromCenter < clipOuterR - 0.015 && segLen > 0.002) {
          const pip = lerp(0.0016, 0.0036, mapZoom);
          this.pushDynLine(
            pB[0] - pip, pB[1], pB[2], pB[0] + pip, pB[1], pB[2],
            COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
            0.56 * passedDim, 0.56 * passedDim, 5.0
          );
          this.pushDynLine(
            pB[0], pB[1] - pip, pB[2], pB[0], pB[1] + pip, pB[2],
            COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
            0.56 * passedDim, 0.56 * passedDim, 5.0
          );
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. Real 3D Breadcrumb Trail (clamped per-segment to scope sphere + compact micro-wake)
    // -------------------------------------------------------------------------
    const trail = telemetry.trailPoints;
    const trailLen = trail.length;
    if (trailLen >= 2) {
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

        if (started && this.clipSegmentToSphere(prevH[0], prevH[1], prevH[2], currH[0], currH[1], currH[2], hcx, hcy, hcz, segSphereClipR)) {
          const [t0, t1] = this.segClipT;
          const u0 = lerp((i - step) / Math.max(1, trailLen - 1), i / Math.max(1, trailLen - 1), t0);
          const u1 = lerp((i - step) / Math.max(1, trailLen - 1), i / Math.max(1, trailLen - 1), t1);
          const a0 = u0 * u0 * 0.74;
          const a1 = u1 * u1 * 0.74;
          const cr = lerp(COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_SUB[0], u1);
          const cg = lerp(COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_SUB[1], u1);
          const cb = lerp(COL_PHOSPHOR_DIM[2], COL_PHOSPHOR_SUB[2], u1);
          this.pushDynLine(
            lerp(prevH[0], currH[0], t0), lerp(prevH[1], currH[1], t0), lerp(prevH[2], currH[2], t0),
            lerp(prevH[0], currH[0], t1), lerp(prevH[1], currH[1], t1), lerp(prevH[2], currH[2], t1),
            cr, cg, cb, a0, a1, 5.0
          );
        }
        prevH[0] = currH[0];
        prevH[1] = currH[1];
        prevH[2] = currH[2];
        started = true;
      }

      if (started && this.clipSegmentToSphere(prevH[0], prevH[1], prevH[2], craftHolo[0], craftHolo[1], craftHolo[2], hcx, hcy, hcz, segSphereClipR)) {
        const [t0, t1] = this.segClipT;
        this.pushDynLine(
          lerp(prevH[0], craftHolo[0], t0), lerp(prevH[1], craftHolo[1], t0), lerp(prevH[2], craftHolo[2], t0),
          lerp(prevH[0], craftHolo[0], t1), lerp(prevH[1], craftHolo[1], t1), lerp(prevH[2], craftHolo[2], t1),
          COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2],
          0.68, 0.86, 5.0
        );
      }

      // Micro-wake ONLY when at unmagnified 1x scale inside the thin atmospheric crust
      const minLocalSpan = this.displayR * 0.095;
      const microZoomFade = 1.0 - smoothstep(1.4, 2.8, this.zoomMag);
      if (microZoomFade > 0.01 && Math.abs(altKm) < 900 && maxTrueSpan < minLocalSpan) {
        const localFade =
          microZoomFade *
          (1.0 - smoothstep(minLocalSpan * 0.18, minLocalSpan, maxTrueSpan)) *
          (1.0 - smoothstep(200.0, 900.0, Math.abs(altKm)));
        let maxKmSpan = 0;
        const startIdx = Math.max(0, trailLen - 48);
        for (let i = startIdx; i < trailLen; i++) {
          const tp = trail[i];
          const dKm = Math.hypot(tp[0] - telemetry.pos[0], tp[1] - telemetry.pos[1], tp[2] - telemetry.pos[2]);
          if (dKm > maxKmSpan) maxKmSpan = dKm;
        }
        if (maxKmSpan > 0.5) {
          const microScale = Math.min((this.displayR * 0.18) / maxKmSpan, (this.displayR / COMPACT_DISPLAY_R) * 0.00042);
          const relDir: Vec3 = [0, 0, 0];
          let px = 0, py = 0, pz = 0;
          let hasPrev = false;
          for (let i = startIdx; i < trailLen; i++) {
            const tp = trail[i];
            this.transformMapDir(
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
                COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2],
                u0 * u0 * 0.55 * localFade,
                u1 * u1 * 0.72 * localFade,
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
              COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2],
              0.66 * localFade, 0.80 * localFade, 6.0
            );
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 4. Radial Altitude / Depth Plumb-Line, Piercing Ticks & Active Immersion Ring
    // -------------------------------------------------------------------------
    if (craftDistKm > 10.0) {
      const ux = telemetry.pos[0] / craftDistKm;
      const uy = craftRelY / craftDistKm;
      const uz = telemetry.pos[2] / craftDistKm;

      const radDir: Vec3 = [0, 0, 0];
      this.transformMapDir(ux, uy, uz, radDir);
      const radLen = Math.hypot(radDir[0], radDir[1], radDir[2]);
      if (radLen > 1e-5) {
        radDir[0] /= radLen;
        radDir[1] /= radLen;
        radDir[2] /= radLen;
      }

      const refVec: Vec3 = Math.abs(radDir[0]) < 0.85 ? [1, 0, 0] : [0, 0, 1];
      const tanA = normalize3(cross3(radDir, refVec));
      const tanB = normalize3(cross3(radDir, tanA));

      const pcx = this.planetCenterHolo[0];
      const pcy = this.planetCenterHolo[1];
      const pcz = this.planetCenterHolo[2];
      const R = this.planetRadiusM;

      let surfX = pcx + radDir[0] * R;
      let surfY = pcy + radDir[1] * R;
      let surfZ = pcz + radDir[2] * R;
      let plumbMalfunctionGain = 1.0;
      if (distort > 0.02) {
        const pq = Math.floor(t * 14.0);
        const drift = this.displayR * 0.055 * distort;
        surfX += tanA[0] * (hash11(pq + 2.1) - 0.5) * drift + tanB[0] * (hash11(pq + 8.3) - 0.5) * drift;
        surfY += tanA[1] * (hash11(pq + 2.1) - 0.5) * drift + tanB[1] * (hash11(pq + 8.3) - 0.5) * drift;
        surfZ += tanA[2] * (hash11(pq + 2.1) - 0.5) * drift + tanB[2] * (hash11(pq + 8.3) - 0.5) * drift;
        if (distort > 0.55 && hash11(Math.floor(t * 11.0) + 41.7) < (distort - 0.45) * 1.1) {
          plumbMalfunctionGain = 0.14;
        }
      }

      // Clamp plumb-line bottom inside 2 * clipOuterR so giant 30m magnified radius stays crisp
      const maxPlumbSpan = clipOuterR * 1.45;
      const toCenterDist = Math.hypot(craftHolo[0] - pcx, craftHolo[1] - pcy, craftHolo[2] - pcz);
      const plumbStartFrac = toCenterDist > maxPlumbSpan ? 1.0 - maxPlumbSpan / toCenterDist : 0.0;
      const pbX = lerp(pcx, craftHolo[0], plumbStartFrac);
      const pbY = lerp(pcy, craftHolo[1], plumbStartFrac);
      const pbZ = lerp(pcz, craftHolo[2], plumbStartFrac);

      const plumbCol: Vec3 = calmPocket > 0.5
        ? COL_CALM_POCKET
        : [
            lerp(COL_PHOSPHOR_MID[0], COL_CRIMSON_WARN[0], warnActive * warning * 0.75),
            lerp(COL_PHOSPHOR_MID[1], COL_CRIMSON_WARN[1], warnActive * warning * 0.75),
            lerp(COL_PHOSPHOR_MID[2], COL_CRIMSON_WARN[2], warnActive * warning * 0.75),
          ];

      if (craftRatio < 0.9999) {
        this.pushDynLine(pbX, pbY, pbZ, craftHolo[0], craftHolo[1], craftHolo[2], plumbCol[0], plumbCol[1], plumbCol[2], 0.22 * plumbMalfunctionGain, 0.56 * plumbMalfunctionGain, 5.0);
        const diveCol: Vec3 = calmPocket > 0.5
          ? COL_CALM_POCKET
          : [
              lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warning),
            ];
        if (this.clipSegmentToSphere(surfX, surfY, surfZ, craftHolo[0], craftHolo[1], craftHolo[2], hcx, hcy, hcz, segSphereClipR)) {
          const [t0, t1] = this.segClipT;
          this.pushDynLine(
            lerp(surfX, craftHolo[0], t0), lerp(surfY, craftHolo[1], t0), lerp(surfZ, craftHolo[2], t0),
            lerp(surfX, craftHolo[0], t1), lerp(surfY, craftHolo[1], t1), lerp(surfZ, craftHolo[2], t1),
            diveCol[0], diveCol[1], diveCol[2], lerp(0.48, 0.88, t0) * plumbMalfunctionGain, lerp(0.48, 0.88, t1) * plumbMalfunctionGain, 5.0
          );
        }
      } else {
        if (this.clipSegmentToSphere(pbX, pbY, pbZ, surfX, surfY, surfZ, hcx, hcy, hcz, segSphereClipR)) {
          const [t0, t1] = this.segClipT;
          this.pushDynLine(
            lerp(pbX, surfX, t0), lerp(pbY, surfY, t0), lerp(pbZ, surfZ, t0),
            lerp(pbX, surfX, t1), lerp(pbY, surfY, t1), lerp(pbZ, surfZ, t1),
            COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_DIM[2], 0.18 * plumbMalfunctionGain, 0.36 * plumbMalfunctionGain, 5.0
          );
        }
        if (this.clipSegmentToSphere(surfX, surfY, surfZ, craftHolo[0], craftHolo[1], craftHolo[2], hcx, hcy, hcz, segSphereClipR)) {
          const [t0, t1] = this.segClipT;
          this.pushDynLine(
            lerp(surfX, craftHolo[0], t0), lerp(surfY, craftHolo[1], t0), lerp(surfZ, craftHolo[2], t0),
            lerp(surfX, craftHolo[0], t1), lerp(surfY, craftHolo[1], t1), lerp(surfZ, craftHolo[2], t1),
            COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.52 * plumbMalfunctionGain, 0.68 * plumbMalfunctionGain, 5.0
          );
        }
      }

      // Also extend plumb-line cleanly through +96 km ceiling when magnified inside storm decks
      if (this.zoomMag > 1.8 && Math.abs(altKm) < 1500) {
        const topPlumb: Vec3 = [0, 0, 0];
        const pDeck: Vec3 = [0, 0, 0];
        this.worldKmToHoloXYZ(ux * (PLANET_RADIUS_KM + 125.0), uy * (PLANET_RADIUS_KM + 125.0) - PLANET_RADIUS_KM, uz * (PLANET_RADIUS_KM + 125.0), topPlumb);
        this.pushDynLine(craftHolo[0], craftHolo[1], craftHolo[2], topPlumb[0], topPlumb[1], topPlumb[2], COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_DIM[2], 0.44, 0.16, 5.0);

        // Crisp ticks right where craft's radial plumb-line pierces +96, +34, -28, -65, -140 km!
        const tkHalf = this.displayR * 0.026;
        for (const dAlt of [96.0, 34.0, -28.0, -65.0, -140.0]) {
          const rD = PLANET_RADIUS_KM + dAlt;
          this.worldKmToHoloXYZ(ux * rD, uy * rD - PLANET_RADIUS_KM, uz * rD, pDeck);
          const col = dAlt === -65.0 ? COL_PHOSPHOR_HI : COL_PHOSPHOR_SUB;
          this.pushDynLine(
            pDeck[0] - tanA[0] * tkHalf, pDeck[1] - tanA[1] * tkHalf, pDeck[2] - tanA[2] * tkHalf,
            pDeck[0] + tanA[0] * tkHalf, pDeck[1] + tanA[1] * tkHalf, pDeck[2] + tanA[2] * tkHalf,
            col[0], col[1], col[2], 0.68, 0.68, 5.0
          );
        }
      }

      // Sharp tick mark right where radial plumb-line pierces 70,000 km (0 km datum)
      const pierceTick = this.displayR * 0.034;
      this.pushDynLine(
        surfX - tanA[0] * pierceTick, surfY - tanA[1] * pierceTick, surfZ - tanA[2] * pierceTick,
        surfX + tanA[0] * pierceTick, surfY + tanA[1] * pierceTick, surfZ + tanA[2] * pierceTick,
        COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.78, 0.78, 5.0
      );
      this.pushDynLine(
        surfX - tanB[0] * pierceTick, surfY - tanB[1] * pierceTick, surfZ - tanB[2] * pierceTick,
        surfX + tanB[0] * pierceTick, surfY + tanB[1] * pierceTick, surfZ + tanB[2] * pierceTick,
        COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.78, 0.78, 5.0
      );

      // Active subtle latitude ring at craft's current radius
      const latRingVis = 1.0 - smoothstep(2800.0, 32000.0, altKm);
      if (latRingVis > 0.01 && craftRatio > 0.05) {
        const activeRingCol: Vec3 = calmPocket > 0.5
          ? COL_CALM_POCKET
          : [
              lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warning),
            ];
        const ringAlpha = lerp(0.36, 0.78 * warnPulse, warnActive * warning) * latRingVis;

        if (globalFade > 0.02) {
          const mapX: Vec3 = [this.mapMat[0], this.mapMat[3], this.mapMat[6]];
          const mapZ: Vec3 = [this.mapMat[2], this.mapMat[5], this.mapMat[8]];
          const effCraftR_m = this.evalEffectiveDistKm(craftDistKm) * this.kmToMeters;
          this.pushRing3D(pcx, pcy, pcz, mapX, mapZ, effCraftR_m, 64, activeRingCol, ringAlpha * 0.72 * globalFade, 5.0, true);
        }

        if (craftRatio < 0.985 || this.zoomMag > 2.0) {
          this.pushRing3D(
            craftHolo[0], craftHolo[1], craftHolo[2],
            tanA, tanB,
            this.displayR * (0.058 + 0.024 * warnActive * warning * warnPulse),
            28, activeRingCol, ringAlpha * 0.85, 6.0, this.zoomMag > 2.0
          );
        }
      }
    }

    // -------------------------------------------------------------------------
    // 5. Surgical Pinpoint Craft Marker + True 3D Inertial Velocity Arrow + Nose Heading Tick
    // -------------------------------------------------------------------------
    const craftCol: Vec3 = calmPocket > 0.5 ? COL_CALM_POCKET : COL_PHOSPHOR_HI;

    const pinpointR = lerp(0.0015, 0.0030, mapZoom);
    this.pushPinpointOctahedron(craftHolo[0], craftHolo[1], craftHolo[2], pinpointR, craftCol, 0.96, 6.0);

    const gapIn = lerp(0.0042, 0.0090, mapZoom);
    const gapOut = lerp(0.0078, 0.0170, mapZoom);
    const chCol = COL_PHOSPHOR_HI;
    this.pushDynLine(craftHolo[0] - gapOut, craftHolo[1], craftHolo[2], craftHolo[0] - gapIn, craftHolo[1], craftHolo[2], chCol[0], chCol[1], chCol[2], 0.45, 0.78, 6.0);
    this.pushDynLine(craftHolo[0] + gapIn, craftHolo[1], craftHolo[2], craftHolo[0] + gapOut, craftHolo[1], craftHolo[2], chCol[0], chCol[1], chCol[2], 0.78, 0.45, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1] - gapOut, craftHolo[2], craftHolo[0], craftHolo[1] - gapIn, craftHolo[2], chCol[0], chCol[1], chCol[2], 0.45, 0.78, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1] + gapIn, craftHolo[2], craftHolo[0], craftHolo[1] + gapOut, craftHolo[2], chCol[0], chCol[1], chCol[2], 0.78, 0.45, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1], craftHolo[2] - gapOut, craftHolo[0], craftHolo[1], craftHolo[2] - gapIn, chCol[0], chCol[1], chCol[2], 0.36, 0.65, 6.0);
    this.pushDynLine(craftHolo[0], craftHolo[1], craftHolo[2] + gapIn, craftHolo[0], craftHolo[1], craftHolo[2] + gapOut, chCol[0], chCol[1], chCol[2], 0.65, 0.36, 6.0);

    // A) Craft Nose Heading Tick (short crisp dimmer-green T-tick along telemetry.craftForward)
    const noseMap: Vec3 = [0, 0, -1];
    this.transformMapDir(telemetry.craftForward[0], telemetry.craftForward[1], telemetry.craftForward[2], noseMap);
    const noseN = normalize3(noseMap);
    const noseStart = gapIn * 0.75;
    const noseLen = this.displayR * 0.145;
    const nTipX = craftHolo[0] + noseN[0] * noseLen;
    const nTipY = craftHolo[1] + noseN[1] * noseLen;
    const nTipZ = craftHolo[2] + noseN[2] * noseLen;

    this.pushDynLine(
      craftHolo[0] + noseN[0] * noseStart,
      craftHolo[1] + noseN[1] * noseStart,
      craftHolo[2] + noseN[2] * noseStart,
      nTipX, nTipY, nTipZ,
      COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
      0.72, 0.84, 6.0
    );
    const noseUpRef: Vec3 = Math.abs(noseN[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const noseSide = normalize3(cross3(noseN, noseUpRef));
    const noseCap = this.displayR * 0.018;
    this.pushDynLine(
      nTipX - noseSide[0] * noseCap, nTipY - noseSide[1] * noseCap, nTipZ - noseSide[2] * noseCap,
      nTipX + noseSide[0] * noseCap, nTipY + noseSide[1] * noseCap, nTipZ + noseSide[2] * noseCap,
      COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.75, 0.75, 6.0
    );

    // B) True 3D Inertial Velocity Vector Arrow (with analog sensor hunting / zeroing under UAP distortion)
    const spd = telemetry.speedKmS;
    let velVis = smoothstep(0.0012, 0.010, spd);
    const vQuant = Math.floor(t * 15.0);
    if (distort > 0.55 && hash11(vQuant + 63.1) < (distort - 0.44) * 1.2) {
      // Momentary inertial velocity readout zeroing near non-human UAPs
      velVis = 0.0;
    }
    if (velVis > 0.005) {
      const velMap: Vec3 = [0, 0, 0];
      this.transformMapDir(telemetry.vel[0], telemetry.vel[1], telemetry.vel[2], velMap);
      if (distort > 0.02) {
        const huntAmp = Math.max(0.04, Math.hypot(velMap[0], velMap[1], velMap[2])) * 0.55 * distort;
        velMap[0] += (hash11(vQuant + 11.4) - 0.5) * huntAmp;
        velMap[1] += (hash11(vQuant + 17.8) - 0.5) * huntAmp;
        velMap[2] += (hash11(vQuant + 23.2) - 0.5) * huntAmp;
      }
      const vLen3 = Math.hypot(velMap[0], velMap[1], velMap[2]);
      if (vLen3 > 1e-6) {
        const vx = velMap[0] / vLen3;
        const vy = velMap[1] / vLen3;
        const vz = velMap[2] / vLen3;
        const vDir: Vec3 = [vx, vy, vz];

        const logNorm = clamp(Math.log10(1.0 + spd * 18.0) / 4.8, 0.0, 1.0);
        const jitterScale = distort > 0.02 ? lerp(1.0, 0.35 + 1.15 * hash11(vQuant + 29.5), distort * 0.72) : 1.0;
        const arrowLen = this.displayR * (0.085 + 0.255 * logNorm) * velVis * jitterScale;
        const startOff = pinpointR * 1.4;

        if (arrowLen > startOff + 0.0015) {
          const vTipX = craftHolo[0] + vx * arrowLen;
          const vTipY = craftHolo[1] + vy * arrowLen;
          const vTipZ = craftHolo[2] + vz * arrowLen;

          this.pushDynLine(
            craftHolo[0] + vx * startOff,
            craftHolo[1] + vy * startOff,
            craftHolo[2] + vz * startOff,
            vTipX, vTipY, vTipZ,
            COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
            0.88 * velVis, 0.98 * velVis, 6.0
          );

          const vRef: Vec3 = Math.abs(vy) < 0.85 ? [0, 1, 0] : [1, 0, 0];
          const vSideA = normalize3(cross3(vDir, vRef));
          const vSideB = normalize3(cross3(vDir, vSideA));
          const headBack = Math.min(arrowLen * 0.34, this.displayR * 0.036);
          const headWing = headBack * 0.52;

          for (const side of [vSideA, vSideB]) {
            this.pushDynLine(
              vTipX, vTipY, vTipZ,
              vTipX - vx * headBack + side[0] * headWing,
              vTipY - vy * headBack + side[1] * headWing,
              vTipZ - vz * headBack + side[2] * headWing,
              COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
              0.94 * velVis, 0.52 * velVis, 6.0
            );
            this.pushDynLine(
              vTipX, vTipY, vTipZ,
              vTipX - vx * headBack - side[0] * headWing,
              vTipY - vy * headBack - side[1] * headWing,
              vTipZ - vz * headBack - side[2] * headWing,
              COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
              0.94 * velVis, 0.52 * velVis, 6.0
            );
          }

          if (telemetry.braking) {
            const brakeTick = this.displayR * 0.024;
            const midD = arrowLen * 0.55;
            const bx = craftHolo[0] + vx * midD;
            const by = craftHolo[1] + vy * midD;
            const bz = craftHolo[2] + vz * midD;
            this.pushDynLine(
              bx - vSideA[0] * brakeTick, by - vSideA[1] * brakeTick, bz - vSideA[2] * brakeTick,
              bx + vSideA[0] * brakeTick, by + vSideA[1] * brakeTick, bz + vSideA[2] * brakeTick,
              COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], 0.90, 0.90, 6.0
            );
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 6. Mysterious Signal Target Crosshair / Diamond Bracket (Group 6, Clipped to Scope)
    // -------------------------------------------------------------------------
    const sigHolo: Vec3 = [0, 0, 0];
    this.worldKmToHolo(telemetry.signalTargetPos, sigHolo);
    const sigDirMap: Vec3 = [0, 0, 0];
    this.transformMapDir(
      telemetry.signalDirWorld[0],
      telemetry.signalDirWorld[1],
      telemetry.signalDirWorld[2],
      sigDirMap
    );
    const sigDirN = normalize3(sigDirMap);

    // At 1x global scale, keep readable separation; when magnified (zoomMag > 2), lock to exact 3D coordinate
    // (and if target lies beyond the magnified scope perimeter, clamp neatly onto the inner edge as a directional bracket!).
    const trueSep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    const desiredMinSep =
      this.displayR *
      0.145 *
      smoothstep(2.0, 24.0, telemetry.signalDistanceKm) *
      (1.0 - smoothstep(1.8, 3.8, this.zoomMag));
    if (trueSep < desiredMinSep) {
      sigHolo[0] = craftHolo[0] + sigDirN[0] * desiredMinSep;
      sigHolo[1] = craftHolo[1] + sigDirN[1] * desiredMinSep;
      sigHolo[2] = craftHolo[2] + sigDirN[2] * desiredMinSep;
    } else if (mapZoom > 0.35) {
      const dScope = Math.hypot(sigHolo[0] - hcx, sigHolo[1] - hcy, sigHolo[2] - hcz);
      const maxSigR = clipOuterR * 0.88;
      if (dScope > maxSigR && dScope > 1e-5) {
        const k = maxSigR / dScope;
        sigHolo[0] = hcx + (sigHolo[0] - hcx) * k;
        sigHolo[1] = hcy + (sigHolo[1] - hcy) * k;
        sigHolo[2] = hcz + (sigHolo[2] - hcz) * k;
      }
    }

    const pulse = clamp(telemetry.signalPulse, 0, 1);
    const sigPipR = lerp(0.0014, 0.0028, mapZoom) * (0.85 + 0.35 * pulse);
    const sigCol: Vec3 = [
      COL_PHOSPHOR_HI[0] * (0.76 + 0.36 * pulse),
      COL_PHOSPHOR_HI[1] * (0.76 + 0.36 * pulse),
      COL_PHOSPHOR_HI[2] * (0.76 + 0.36 * pulse),
    ];
    this.pushPinpointOctahedron(sigHolo[0], sigHolo[1], sigHolo[2], sigPipR, sigCol, 0.92, 6.0);

    const sigRef: Vec3 = Math.abs(sigDirN[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const sigU = normalize3(cross3(sigDirN, sigRef));
    const sigV = normalize3(cross3(sigDirN, sigU));

    const diaR = lerp(0.0054, 0.0115, mapZoom);
    const d0x = sigU[0] * diaR, d0y = sigU[1] * diaR, d0z = sigU[2] * diaR;
    const d1x = sigV[0] * diaR, d1y = sigV[1] * diaR, d1z = sigV[2] * diaR;
    const diaA = 0.52 + 0.44 * pulse;
    this.pushDynLine(sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);

    const pulseR = lerp(0.0066, 0.0142, mapZoom) * (1.0 + 1.15 * pulse);
    const pulseA = (0.16 + 0.64 * pulse) * (1.0 - 0.38 * pulse);
    this.pushRing3D(sigHolo[0], sigHolo[1], sigHolo[2], sigU, sigV, pulseR, 28, COL_PHOSPHOR_HI, pulseA, 6.0);

    // Passive short-range Signal Capture Lock Ring (contracts cleanly 0 -> 1 onto sigHolo, zero text!)
    const scanProg = clamp(telemetry.beaconScanProgress ?? 0, 0, 1);
    if (scanProg > 0.02) {
      const lockEase = smoothstep(0.0, 1.0, scanProg);
      const lockR = lerp(lerp(0.0175, 0.036, mapZoom), diaR * 1.12, lockEase);
      const lockAlpha = 0.36 + 0.62 * scanProg;
      const lockRot = (1.0 - lockEase) * 1.65;

      // 4 crisp contracting radar lock-arcs snapping into cardinal alignment at completion
      for (let q = 0; q < 4; q++) {
        const baseAng = lockRot + (q * 0.5) * Math.PI;
        const arcSpan = lerp(0.32, 0.44, lockEase) * Math.PI;
        const arcSegs = 5;
        for (let s = 0; s < arcSegs; s++) {
          const a0 = baseAng - arcSpan * 0.5 + (s / arcSegs) * arcSpan;
          const a1 = baseAng - arcSpan * 0.5 + ((s + 1) / arcSegs) * arcSpan;
          const c0 = Math.cos(a0) * lockR, s0 = Math.sin(a0) * lockR;
          const c1 = Math.cos(a1) * lockR, s1 = Math.sin(a1) * lockR;
          this.pushDynLine(
            sigHolo[0] + sigU[0] * c0 + sigV[0] * s0,
            sigHolo[1] + sigU[1] * c0 + sigV[1] * s0,
            sigHolo[2] + sigU[2] * c0 + sigV[2] * s0,
            sigHolo[0] + sigU[0] * c1 + sigV[0] * s1,
            sigHolo[1] + sigU[1] * c1 + sigV[1] * s1,
            sigHolo[2] + sigU[2] * c1 + sigV[2] * s1,
            COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
            lockAlpha, lockAlpha, 6.0
          );
        }
      }

      // Continuous circular handshake progress sweep arc inside lockR
      const progSegs = Math.max(1, Math.round(28 * scanProg));
      const progR = lockR * 0.88;
      for (let s = 0; s < progSegs; s++) {
        const a0 = -Math.PI * 0.5 + (s / 28) * Math.PI * 2;
        const a1 = -Math.PI * 0.5 + ((s + 1) / 28) * Math.PI * 2;
        const c0 = Math.cos(a0) * progR, s0 = Math.sin(a0) * progR;
        const c1 = Math.cos(a1) * progR, s1 = Math.sin(a1) * progR;
        this.pushDynLine(
          sigHolo[0] + sigU[0] * c0 + sigV[0] * s0,
          sigHolo[1] + sigU[1] * c0 + sigV[1] * s0,
          sigHolo[2] + sigU[2] * c0 + sigV[2] * s0,
          sigHolo[0] + sigU[0] * c1 + sigV[0] * s1,
          sigHolo[1] + sigU[1] * c1 + sigV[1] * s1,
          sigHolo[2] + sigU[2] * c1 + sigV[2] * s1,
          COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2],
          0.78, 0.86, 6.0
        );
      }
    }

    const displaySep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    if (displaySep > this.displayR * 0.07) {
      const dashes = 6;
      const sightA = (0.16 + 0.24 * pulse) * smoothstep(this.displayR * 0.07, this.displayR * 0.16, displaySep);
      for (let d = 0; d < dashes; d++) {
        const f0 = lerp(0.14, 0.88, d / dashes);
        const f1 = lerp(0.14, 0.88, (d + 0.42) / dashes);
        this.pushDynLine(
          lerp(craftHolo[0], sigHolo[0], f0), lerp(craftHolo[1], sigHolo[1], f0), lerp(craftHolo[2], sigHolo[2], f0),
          lerp(craftHolo[0], sigHolo[0], f1), lerp(craftHolo[1], sigHolo[1], f1), lerp(craftHolo[2], sigHolo[2], f1),
          COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
          sightA * 0.7, sightA, 5.0
        );
      }
    }

    // -------------------------------------------------------------------------
    // 7. Discovered Human Hardware Marker (Li Jun Relay / Empty Pod-02 ONLY — UAPs stay zero-echo!)
    // -------------------------------------------------------------------------
    const humanPos = telemetry.humanBeaconPos;
    if (humanPos !== null) {
      const hbHolo: Vec3 = [0, 0, 0];
      this.worldKmToHolo(humanPos, hbHolo);
      const dHbKm = Math.hypot(
        humanPos[0] - telemetry.pos[0],
        humanPos[1] - telemetry.pos[1],
        humanPos[2] - telemetry.pos[2]
      );
      const hbTrueSep = Math.hypot(
        hbHolo[0] - craftHolo[0],
        hbHolo[1] - craftHolo[1],
        hbHolo[2] - craftHolo[2]
      );
      const minHbSep =
        this.displayR *
        0.115 *
        smoothstep(1.5, 18.0, dHbKm) *
        (1.0 - smoothstep(1.8, 3.8, this.zoomMag));
      if (hbTrueSep < minHbSep && dHbKm > 0.3) {
        const hbDirMap: Vec3 = [0, 0, 0];
        this.transformMapDir(
          (humanPos[0] - telemetry.pos[0]) / dHbKm,
          (humanPos[1] - telemetry.pos[1]) / dHbKm,
          (humanPos[2] - telemetry.pos[2]) / dHbKm,
          hbDirMap
        );
        const hbdn = normalize3(hbDirMap);
        hbHolo[0] = craftHolo[0] + hbdn[0] * minHbSep;
        hbHolo[1] = craftHolo[1] + hbdn[1] * minHbSep;
        hbHolo[2] = craftHolo[2] + hbdn[2] * minHbSep;
      } else if (mapZoom > 0.35) {
        const dScope = Math.hypot(hbHolo[0] - hcx, hbHolo[1] - hcy, hbHolo[2] - hcz);
        const maxHbR = clipOuterR * 0.88;
        if (dScope > maxHbR && dScope > 1e-5) {
          const k = maxHbR / dScope;
          hbHolo[0] = hcx + (hbHolo[0] - hcx) * k;
          hbHolo[1] = hcy + (hbHolo[1] - hcy) * k;
          hbHolo[2] = hcz + (hbHolo[2] - hcz) * k;
        }
      }

      const chirp = clamp(telemetry.beaconChirpPulse ?? 0, 0, 1);
      const hbCol: Vec3 = [
        COL_HUMAN_AMBER[0] * (0.90 + 0.55 * chirp),
        COL_HUMAN_AMBER[1] * (0.90 + 0.55 * chirp),
        COL_HUMAN_AMBER[2] * (0.90 + 0.55 * chirp),
      ];
      const sqHalf = lerp(0.0030, 0.0064, mapZoom);
      const sqAlpha = 0.82 + 0.16 * chirp;

      // Tiny dark-amber center pip + crisp upright micro-square blip
      this.pushPinpointOctahedron(hbHolo[0], hbHolo[1], hbHolo[2], lerp(0.0011, 0.0021, mapZoom), hbCol, 0.88, 6.0);

      const rx = scopeRight[0] * sqHalf, ry = scopeRight[1] * sqHalf, rz = scopeRight[2] * sqHalf;
      const ux = scopeUp[0] * sqHalf, uy = scopeUp[1] * sqHalf, uz = scopeUp[2] * sqHalf;
      this.pushDynLine(hbHolo[0] - rx - ux, hbHolo[1] - ry - uy, hbHolo[2] - rz - uz, hbHolo[0] + rx - ux, hbHolo[1] + ry - uy, hbHolo[2] + rz - uz, hbCol[0], hbCol[1], hbCol[2], sqAlpha, sqAlpha, 6.0);
      this.pushDynLine(hbHolo[0] + rx - ux, hbHolo[1] + ry - uy, hbHolo[2] + rz - uz, hbHolo[0] + rx + ux, hbHolo[1] + ry + uy, hbHolo[2] + rz + uz, hbCol[0], hbCol[1], hbCol[2], sqAlpha, sqAlpha, 6.0);
      this.pushDynLine(hbHolo[0] + rx + ux, hbHolo[1] + ry + uy, hbHolo[2] + rz + uz, hbHolo[0] - rx + ux, hbHolo[1] - ry + uy, hbHolo[2] - rz + uz, hbCol[0], hbCol[1], hbCol[2], sqAlpha, sqAlpha, 6.0);
      this.pushDynLine(hbHolo[0] - rx + ux, hbHolo[1] - ry + uy, hbHolo[2] - rz + uz, hbHolo[0] - rx - ux, hbHolo[1] - ry - uy, hbHolo[2] - rz - uz, hbCol[0], hbCol[1], hbCol[2], sqAlpha, sqAlpha, 6.0);
    }
  }

  render(params: HoloGlobeRenderParams): void {
    const { telemetry } = params;
    const t = telemetry.time;

    // Direct lightning blackout & gravity-core cutoff: kill projection cleanly in darkness,
    // with a crisp analog CRT vertical collapse/flicker during 0.08..0.60 power recovery!
    const blackout = clamp(telemetry.blackoutIntensity ?? 0, 0, 1);
    const corePower = clamp(telemetry.gravityCorePower, 0, 1);
    if (!telemetry.pressure.imploded && (blackout > 0.05 || corePower < 0.08)) {
      return;
    }

    let power = corePower * (1.0 - smoothstep(0.0, 0.05, blackout));
    let crtCollapse = 0.0;
    if (telemetry.pressure.imploded) {
      const it = telemetry.pressure.implosionTimer;
      power = it < 0.16 ? 1.0 + (1.0 - it / 0.16) * 0.65 : Math.max(0, 1.0 - (it - 0.16) / 0.14);
      crtCollapse = smoothstep(0.12, 0.28, it);
    } else if (corePower < 0.62) {
      const rec = clamp((corePower - 0.08) / 0.52, 0, 1);
      crtCollapse = Math.pow(1.0 - rec, 2.2);
      const relayGate = hash11(Math.floor(t * 28.0) + 3.7) > (1.0 - rec) * 0.58 ? 1.0 : 0.16;
      power *= lerp(relayGate, 1.0, smoothstep(0.15, 0.95, rec));
    } else if (power < 0.96 && power > 0.002) {
      const stutter = 0.72 + 0.28 * Math.sin(t * 71.0) * Math.sin(t * 29.0);
      power *= lerp(stutter, 1.0, smoothstep(0.05, 0.85, power));
    }
    if (power <= 0.002) return;

    const distort = clamp(telemetry.instrumentDistortion ?? 0, 0, 1);

    const mapZoom = clamp(telemetry.mapZoom, 0, 1);
    this.holoCenter[0] = lerp(COMPACT_CENTER_X, ZOOM_CENTER_X, mapZoom);
    this.holoCenter[1] = lerp(COMPACT_CENTER_Y, ZOOM_CENTER_Y, mapZoom);
    this.holoCenter[2] = lerp(COMPACT_CENTER_Z, ZOOM_CENTER_Z, mapZoom);
    this.displayR = lerp(COMPACT_DISPLAY_R, ZOOM_DISPLAY_R, mapZoom);

    const toHoloLen = Math.hypot(this.holoCenter[0], this.holoCenter[1], this.holoCenter[2]);
    const cosAim =
      (this.holoCenter[0] * params.camLookForward[0] +
        this.holoCenter[1] * params.camLookForward[1] +
        this.holoCenter[2] * params.camLookForward[2]) /
      Math.max(toHoloLen, 1e-4);
    if (cosAim < -0.35) return;

    writePerspective(this.projMat, params.tanHalfFov, params.aspect, 0.04, 1600.0);
    writeOriginView(this.viewMat, params.camLookRight, params.camLookUp, params.camLookForward);
    mulMat4Into(this.viewProjMat, this.projMat, this.viewMat);

    this.updateMapRotationMatrix(telemetry, mapZoom);

    const craftRelY = telemetry.pos[1] + PLANET_RADIUS_KM;
    const craftDistKm = Math.hypot(telemetry.pos[0], craftRelY, telemetry.pos[2]);
    const rRatio = craftDistKm / PLANET_RADIUS_KM;
    const altKm = telemetry.altKm;

    const craftDirHolo: Vec3 = [0, 1, 0];
    if (craftDistKm > 1e-3) {
      this.transformMapDir(
        telemetry.pos[0] / craftDistKm,
        craftRelY / craftDistKm,
        telemetry.pos[2] / craftDistKm,
        craftDirHolo
      );
    }

    // Multi-scale scroll-wheel magnification (1.0 .. 28.0) -> pow(zoomMag, 2.35) (~224x at 10x, ~2508x at 28x)
    // so the 320 km storm sector & 4 cloud-deck strata fill ~75% of the zoomed radar scope!
    const rawZoomScale = clamp(telemetry.mapZoomScale ?? 1.0, 1.0, 28.0);
    this.zoomMag = mapZoom > 0.01 ? lerp(1.0, rawZoomScale, mapZoom) : 1.0;
    const spatialZoom = Math.pow(this.zoomMag, 2.35);
    this.reliefMag = lerp(
      1.0,
      1.35,
      smoothstep(1.3, 5.0, this.zoomMag) * (1.0 - smoothstep(400.0, 2500.0, Math.abs(altKm)))
    );

    const nearPlanetR = this.displayR * 0.72;
    const deepShiftFactor = smoothstep(3000.0, 140000.0, altKm);
    const shiftMeters = this.displayR * 0.30 * deepShiftFactor;
    const deepBlend = smoothstep(3000.0, 28000.0, altKm);
    const craftFitR = (this.displayR * 0.90 + shiftMeters) / Math.max(1.0, rRatio);
    const ringFitR = (this.displayR * 0.96 - shiftMeters) / RING_OUTER_R;
    const deepTargetR = lerp(nearPlanetR, Math.min(craftFitR, ringFitR), deepBlend);

    const globalPlanetR = clamp(
      Math.min(nearPlanetR, craftFitR, deepTargetR),
      this.displayR * 0.14,
      nearPlanetR
    );

    this.planetRadiusM = globalPlanetR * spatialZoom;
    this.kmToMeters = this.planetRadiusM / PLANET_RADIUS_KM;

    // Global center vs. craft-centered pan as zoomMag increases above 1.0
    const globalCenterX = this.holoCenter[0] - craftDirHolo[0] * shiftMeters;
    const globalCenterY = this.holoCenter[1] - craftDirHolo[1] * shiftMeters;
    const globalCenterZ = this.holoCenter[2] - craftDirHolo[2] * shiftMeters;

    const effCraftDistM = this.evalEffectiveDistKm(craftDistKm) * this.kmToMeters;
    const craftCenteredPlanetX = this.holoCenter[0] - craftDirHolo[0] * effCraftDistM;
    const craftCenteredPlanetY = this.holoCenter[1] - craftDirHolo[1] * effCraftDistM;
    const craftCenteredPlanetZ = this.holoCenter[2] - craftDirHolo[2] * effCraftDistM;

    const panToCraft = smoothstep(1.05, 2.2, this.zoomMag);
    this.planetCenterHolo[0] = lerp(globalCenterX, craftCenteredPlanetX, panToCraft);
    this.planetCenterHolo[1] = lerp(globalCenterY, craftCenteredPlanetY, panToCraft);
    this.planetCenterHolo[2] = lerp(globalCenterZ, craftCenteredPlanetZ, panToCraft);

    // Smoothly fade coarse global 36x20 UV sphere as high-res curved local storm-sector strata take over.
    const localReplacingGlobal =
      smoothstep(2.0, 4.8, this.zoomMag) * (1.0 - smoothstep(1050.0, 1800.0, Math.abs(altKm)));
    const globalFade = 1.0 - localReplacingGlobal;

    const ringNormalMap: Vec3 = [0, 0, 1];
    this.transformMapDir(
      PLANET_RING_NORMAL[0],
      PLANET_RING_NORMAL[1],
      PLANET_RING_NORMAL[2],
      ringNormalMap
    );
    const axisY = normalize3(ringNormalMap);
    const refUp: Vec3 = Math.abs(axisY[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
    const baseX = normalize3(cross3(refUp, axisY));
    const baseZ = normalize3(cross3(baseX, axisY));

    const spin = t * 0.038;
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

    const scopeAxis: Vec3 = [
      this.holoCenter[0] / Math.max(toHoloLen, 1e-4),
      this.holoCenter[1] / Math.max(toHoloLen, 1e-4),
      this.holoCenter[2] / Math.max(toHoloLen, 1e-4),
    ];
    const toEye: Vec3 = [-scopeAxis[0], -scopeAxis[1], -scopeAxis[2]];
    const scopeRight = normalize3(cross3([0, 1, 0], toEye));
    const scopeUp = normalize3(cross3(toEye, scopeRight));

    const warning = clamp(telemetry.pressure.warningLevel, 0, 1);
    const calmPocket = telemetry.pressure.inCalmAnomalyPocket ? 1.0 : 0.0;
    const depthFactor = smoothstep(500.0, -42000.0, altKm);

    // Clip containment radius & exact perspective bezel cone tangent.
    const clipOuterR = this.displayR * lerp(1.36, 0.985, mapZoom);
    const scopeMaxTan = (this.displayR * 0.988) / Math.max(toHoloLen, 1e-4);
    const floorY = lerp(this.holoCenter[1] - 0.118, -2.0, smoothstep(0.05, 0.35, mapZoom));

    // Simultaneous 3D Global 70,000 km Planet Mini-Globe Inset in lower-left quadrant when zoomed into local sector.
    const insetFade = smoothstep(0.20, 0.55, mapZoom) * smoothstep(1.85, 3.6, this.zoomMag);
    const insetCenter: Vec3 = [
      this.holoCenter[0] - scopeRight[0] * (this.displayR * 0.45) - scopeUp[0] * (this.displayR * 0.47),
      this.holoCenter[1] - scopeRight[1] * (this.displayR * 0.45) - scopeUp[1] * (this.displayR * 0.47),
      this.holoCenter[2] - scopeRight[2] * (this.displayR * 0.45) - scopeUp[2] * (this.displayR * 0.47),
    ];
    const insetBezelR = this.displayR * 0.215;
    const insetPlanetR = insetBezelR * 0.56;
    const insetLen = Math.hypot(insetCenter[0], insetCenter[1], insetCenter[2]);
    const insetAxis: Vec3 = [
      insetCenter[0] / Math.max(insetLen, 1e-4),
      insetCenter[1] / Math.max(insetLen, 1e-4),
      insetCenter[2] / Math.max(insetLen, 1e-4),
    ];
    const insetMaxTan = (insetBezelR * 1.02) / Math.max(insetLen, 1e-4);

    this.buildDynamicGeometry(
      telemetry,
      mapZoom,
      globalFade,
      insetCenter,
      insetBezelR,
      insetPlanetR,
      insetFade,
      warning,
      calmPocket,
      scopeRight,
      scopeUp,
      clipOuterR
    );

    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    // --- Pass 0: Dark Translucent Circular Radar Scope Backdrop Disc (Standard Alpha Blend) ---
    if (mapZoom > 0.004) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.backdropProg);
      gl.bindVertexArray(this.backdropVao);
      gl.uniformMatrix4fv(this.uBackdrop.loc('uViewProj'), false, this.viewProjMat);
      gl.uniform3fv(this.uBackdrop.loc('uScopeCenter'), this.holoCenter);
      gl.uniform3fv(this.uBackdrop.loc('uScopeRight'), scopeRight);
      gl.uniform3fv(this.uBackdrop.loc('uScopeUp'), scopeUp);
      gl.uniform1f(this.uBackdrop.loc('uScopeRadius'), this.displayR * 1.045);
      gl.uniform1f(this.uBackdrop.loc('uCrtCollapse'), crtCollapse);
      gl.uniform1f(this.uBackdrop.loc('uZoomAlpha'), 0.78 * mapZoom * power);
      gl.uniform1f(this.uBackdrop.loc('uInsetFade'), insetFade);
      gl.uniform1f(this.uBackdrop.loc('uWarning'), smoothstep(0.05, 0.22, warning) * warning);
      gl.uniform1f(this.uBackdrop.loc('uCalmPocket'), calmPocket);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // --- Pass 1A & 1B: Translucent Monochrome Radar-Green Spherical Shells (Main + Global Inset) ---
    if (globalFade > 0.015 || insetFade > 0.015) {
      gl.useProgram(this.shellProg);
      gl.bindVertexArray(this.shellVao);
      gl.uniformMatrix4fv(this.uShell.loc('uViewProj'), false, this.viewProjMat);
      gl.uniform3fv(this.uShell.loc('uScopeUp'), scopeUp);
      gl.uniform1f(this.uShell.loc('uCrtCollapse'), crtCollapse);
      gl.uniform3fv(this.uShell.loc('uScopeAxis'), scopeAxis);
      gl.uniform1f(this.uShell.loc('uScopeMaxTan'), scopeMaxTan);
      gl.uniform3fv(this.uShell.loc('uAxisX'), axisX);
      gl.uniform3fv(this.uShell.loc('uAxisY'), axisY);
      gl.uniform3fv(this.uShell.loc('uAxisZ'), axisZ);
      gl.uniform1f(this.uShell.loc('uTime'), t);
      gl.uniform1f(this.uShell.loc('uPower'), power);
      gl.uniform1f(this.uShell.loc('uWarning'), warning);
      gl.uniform1f(this.uShell.loc('uCalmPocket'), calmPocket);
      gl.uniform1f(this.uShell.loc('uDepthFactor'), depthFactor);

      if (globalFade > 0.015) {
        gl.uniform3fv(this.uShell.loc('uHoloCenter'), this.holoCenter);
        gl.uniform1f(this.uShell.loc('uMapZoom'), mapZoom);
        gl.uniform1f(this.uShell.loc('uGlobalFade'), globalFade);
        gl.uniform3fv(this.uShell.loc('uPlanetCenter'), this.planetCenterHolo);
        gl.uniform1f(this.uShell.loc('uPlanetRadius'), this.planetRadiusM);
        gl.uniform1f(this.uShell.loc('uClipOuterR'), clipOuterR);
        gl.uniform1f(this.uShell.loc('uFloorY'), floorY);
        gl.drawArrays(gl.TRIANGLES, 0, this.shellVertCount);
      }

      if (insetFade > 0.015) {
        gl.uniform3fv(this.uShell.loc('uHoloCenter'), insetCenter);
        gl.uniform1f(this.uShell.loc('uMapZoom'), 0.0);
        gl.uniform1f(this.uShell.loc('uGlobalFade'), insetFade * 0.92);
        gl.uniform3fv(this.uShell.loc('uPlanetCenter'), insetCenter);
        gl.uniform1f(this.uShell.loc('uPlanetRadius'), insetPlanetR);
        gl.uniform1f(this.uShell.loc('uClipOuterR'), insetBezelR * 1.02);
        gl.uniform1f(this.uShell.loc('uFloorY'), -5.0);
        gl.drawArrays(gl.TRIANGLES, 0, this.shellVertCount);
      }
    }

    // --- Pass 2A & 2B: Static Graticule, Dashed Rings, Interior Shells & Spin-Axis Ruler ---
    gl.useProgram(this.lineProg);
    gl.uniformMatrix4fv(this.uLine.loc('uViewProj'), false, this.viewProjMat);
    gl.uniform3fv(this.uLine.loc('uScopeUp'), scopeUp);
    gl.uniform1f(this.uLine.loc('uCrtCollapse'), crtCollapse);
    gl.uniform3fv(this.uLine.loc('uScopeAxis'), scopeAxis);
    gl.uniform1f(this.uLine.loc('uScopeMaxTan'), scopeMaxTan);
    gl.uniform3fv(this.uLine.loc('uInsetAxis'), insetAxis);
    gl.uniform1f(this.uLine.loc('uInsetMaxTan'), insetMaxTan);
    gl.uniform3fv(this.uLine.loc('uAxisX'), axisX);
    gl.uniform3fv(this.uLine.loc('uAxisY'), axisY);
    gl.uniform3fv(this.uLine.loc('uAxisZ'), axisZ);
    gl.uniform1f(this.uLine.loc('uTime'), t);
    gl.uniform1f(this.uLine.loc('uPower'), power);
    gl.uniform1f(this.uLine.loc('uWarning'), warning);
    gl.uniform1f(this.uLine.loc('uCalmPocket'), calmPocket);
    gl.uniform1f(this.uLine.loc('uDepthFactor'), depthFactor);

    if (insetFade > 0.015) {
      gl.uniform3fv(this.uLine.loc('uHoloCenter'), insetCenter);
      gl.uniform1f(this.uLine.loc('uMapZoom'), 0.0);
      gl.uniform1f(this.uLine.loc('uInsetOcc'), 0.0);
      gl.uniform1f(this.uLine.loc('uDistortion'), distort * 0.18);
      gl.uniform1f(this.uLine.loc('uGlobalFade'), insetFade * 0.92);
      gl.uniform3fv(this.uLine.loc('uPlanetCenter'), insetCenter);
      gl.uniform1f(this.uLine.loc('uPlanetRadius'), insetPlanetR);
      gl.uniform1f(this.uLine.loc('uClipOuterR'), insetBezelR * 1.02);
      gl.uniform1f(this.uLine.loc('uFloorY'), -5.0);
      gl.uniform1f(this.uLine.loc('uUsePlanetModel'), 1.0);
      gl.bindVertexArray(this.staticWireVao);
      gl.drawArrays(gl.LINES, 0, this.staticWireVertCount);
    }

    // Restore main-scope clip & inset background-dimming uniforms for Pass 2A & Pass 3
    gl.uniform3fv(this.uLine.loc('uHoloCenter'), this.holoCenter);
    gl.uniform1f(this.uLine.loc('uMapZoom'), mapZoom);
    gl.uniform1f(this.uLine.loc('uInsetOcc'), insetFade);
    gl.uniform1f(this.uLine.loc('uDistortion'), distort);
    gl.uniform1f(this.uLine.loc('uGlobalFade'), globalFade);
    gl.uniform3fv(this.uLine.loc('uPlanetCenter'), this.planetCenterHolo);
    gl.uniform1f(this.uLine.loc('uPlanetRadius'), this.planetRadiusM);
    gl.uniform1f(this.uLine.loc('uClipOuterR'), clipOuterR);
    gl.uniform1f(this.uLine.loc('uFloorY'), floorY);

    if (globalFade > 0.015) {
      gl.uniform1f(this.uLine.loc('uUsePlanetModel'), 1.0);
      gl.bindVertexArray(this.staticWireVao);
      gl.drawArrays(gl.LINES, 0, this.staticWireVertCount);
    }

    // --- Pass 3: Dynamic Strata, Vortices, Depth Bar, Vectors, Route, Trail & Beacons ---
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
    gl.deleteBuffer(this.backdropBuf);
    gl.deleteBuffer(this.shellBuf);
    gl.deleteBuffer(this.staticWireBuf);
    gl.deleteBuffer(this.dynLineBuf);
    gl.deleteBuffer(this.dynTriBuf);
    gl.deleteVertexArray(this.backdropVao);
    gl.deleteVertexArray(this.shellVao);
    gl.deleteVertexArray(this.staticWireVao);
    gl.deleteVertexArray(this.dynLineVao);
    gl.deleteVertexArray(this.dynTriVao);
    gl.deleteProgram(this.backdropProg);
    gl.deleteProgram(this.shellProg);
    gl.deleteProgram(this.lineProg);
  }
}

early(BACKDROP_VERT, BACKDROP_FRAG);
early(SHELL_VERT, SHELL_FRAG);
early(LINE_VERT, LINE_FRAG);
