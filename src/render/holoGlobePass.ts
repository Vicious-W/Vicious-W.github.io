// 3D Radar-Green Planetary Spatial Map (M2 Hard-Sci-Fi Overhaul) in craft-local 3D space.
// Monochrome P31 aviation/radar phosphor-green hierarchy, pinpoint craft telemetry (true 3D
// inertial velocity arrow vs. nose heading tick, radial depth plumb-line & active radius ring),
// calibrated Jovian interior shells + spin-axis scale ruler, and click-to-zoom 3D inspection
// with dark translucent radar-scope backdrop and screen-space hit testing. Pure WebGL2, zero text.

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

// Compact (mapZoom = 0) vs. Expanded Inspection (mapZoom = 1) craft-local layout (meters).
const COMPACT_CENTER_X = 0.0;
const COMPACT_CENTER_Y = -0.425;
const COMPACT_CENTER_Z = -0.88;
const COMPACT_DISPLAY_R = 0.125;
const COMPACT_HIT_R = 0.145;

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
const MAX_DYN_LINE_VERTS = 8192;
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

out vec2 vLocal;

void main() {
  vec3 craftPos = uScopeCenter + (uScopeRight * aCorner.x + uScopeUp * aCorner.y) * uScopeRadius;
  vLocal = aCorner;
  gl_Position = uViewProj * vec4(craftPos, 1.0);
}
`;

const BACKDROP_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
out vec4 fragColor;

uniform float uZoomAlpha; // 0.78 * mapZoom * power
uniform float uWarning;
uniform float uCalmPocket;

void main() {
  float r = length(vLocal);
  if (r > 1.0) discard;

  // Anti-aliased circular scope perimeter.
  float edgeAA = 1.0 - smoothstep(0.985, 1.0, r);

  // Deep matte radar-scope phosphor glass with subtle radial depth darkening.
  vec3 baseGlass = vec3(0.006, 0.018, 0.010);
  vec3 warnGlass = vec3(0.022, 0.006, 0.006);
  vec3 calmGlass = vec3(0.006, 0.016, 0.022);
  vec3 col = mix(baseGlass, warnGlass, uWarning * 0.45 * (1.0 - uCalmPocket));
  col = mix(col, calmGlass, uCalmPocket * 0.45);
  col *= mix(1.08, 0.72, r * r);

  // Subtle etched optical range circles & crosshair axis inside the glass disc.
  float d1 = (r - 0.34) * 95.0;
  float d2 = (r - 0.67) * 95.0;
  float dE = (r - 0.975) * 110.0;
  float dAx = vLocal.y * 260.0;
  float dAy = vLocal.x * 260.0;
  float ring1 = exp(-d1 * d1);
  float ring2 = exp(-d2 * d2);
  float ringEdge = exp(-dE * dE);
  float axX = exp(-dAx * dAx) * step(0.18, r) * (1.0 - step(0.97, r));
  float axY = exp(-dAy * dAy) * step(0.18, r) * (1.0 - step(0.97, r));
  float etch = (ring1 + ring2) * 0.14 + (axX + axY) * 0.09 + ringEdge * 0.36;
  col += vec3(0.032, 0.24, 0.105) * etch;

  float alpha = clamp(uZoomAlpha * edgeAA, 0.0, 0.92);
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
uniform float uTime;
uniform float uPower;
uniform float uWarning;
uniform float uCalmPocket;
uniform float uDepthFactor;
uniform float uClipOuterR;
uniform float uFloorY;

void main() {
  float rFromHolo = length(vCraftPos - uHoloCenter);
  float outerFade = 1.0 - smoothstep(uClipOuterR - 0.028, uClipOuterR, rFromHolo);
  float floorFade = smoothstep(uFloorY, uFloorY + 0.018, vCraftPos.y);
  float envMask = outerFade * floorFade;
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
    // 0: Outer 70,000 km gas giant radar Fresnel envelope (clean monochrome phosphor green).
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
    // 1: Liquid Metallic Hydrogen transition shell (~0.55 R).
    float fresnel = pow(oneMinusNdv, 2.5);
    vec3 nomCol = vec3(0.045, 0.36, 0.158);
    vec3 col = mix(nomCol, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));

    float nomAlpha = (0.008 + 0.065 * fresnel) * (0.50 + 0.50 * uDepthFactor);
    float warnAlpha = (0.036 + 0.26 * fresnel) * warnPulse;
    alpha = mix(nomAlpha, warnAlpha, warnActive * uWarning) * frontWeight * scan;
    radiance = col * (0.70 + fresnel * 0.90);
  } else {
    // 2: Planetary Core (~0.18 R) — crisp phosphor green nominally, pulsing crimson under crush warning.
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
// Shader 3: Crisp 3D Radar Wireframes, Dashed Rings, Vectors & Pinpoint Markers
// =============================================================================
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

    float warnActive = smoothstep(0.05, 0.22, uWarning);
    float warnPulse = 0.52 + 0.48 * sin(uTime * (4.2 + uWarning * 4.8));
    vec3 warnCol = mix(vec3(1.35, 0.045, 0.025), vec3(0.22, 0.72, 0.80), uCalmPocket * 0.88);

    if (aGroup < 0.5) {
      // 0: Outer 70,000 km graticule — front crisp mid-phosphor, back deep muted emerald.
      float frontMix = smoothstep(-0.28, 0.35, facing);
      col = mix(vec3(0.016, 0.14, 0.062), col, frontMix);
      alpha *= mix(0.42, 1.0, frontMix);
    } else if (aGroup < 1.5) {
      // 1: Minimalist dashed planetary ring arcs — gentle front/back depth cue.
      vec3 toCamCenter = normalize(-uPlanetCenter);
      float side = dot(rotated, toCamCenter);
      float frontMix = smoothstep(-0.85, 0.55, side);
      col = mix(vec3(0.016, 0.14, 0.062), col, frontMix);
      alpha *= mix(0.40, 1.0, frontMix);
    } else if (aGroup < 2.5) {
      // 2: Supercritical H2 mantle (~0.82 R) & spin-axis scale ruler.
      alpha *= mix(0.45, 1.0, smoothstep(-0.35, 0.40, facing)) * (0.72 + 0.35 * uDepthFactor);
    } else if (aGroup < 3.5) {
      // 3: Liquid Metallic H2 (~0.55 R) — strictly crimson ONLY when warningLevel > 0.05.
      col = mix(col, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));
      float frontDim = mix(0.44, 1.0, smoothstep(-0.35, 0.40, facing));
      alpha *= frontDim * mix(0.68 + 0.36 * uDepthFactor, 1.40 * warnPulse, warnActive * uWarning);
    } else if (aGroup < 4.5) {
      // 4: Planetary Core (~0.18 R) — crisp green nominally, pulsing crimson under warning.
      col = mix(col, warnCol, warnActive * clamp(uWarning * 1.15, 0.0, 1.0));
      alpha *= mix(0.82, 1.32 * warnPulse, warnActive * uWarning);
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
    float outerFade = 1.0 - smoothstep(uClipOuterR - 0.026, uClipOuterR, rFromHolo);
    float floorFade = smoothstep(uFloorY, uFloorY + 0.016, vCraftPos.y);
    envMask = outerFade * floorFade;
    if (envMask <= 0.002) discard;
    scan = 0.94 + 0.06 * sin(vCraftPos.y * 560.0 - uTime * 2.2);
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

  // Clean monochrome spheres only — no noisy golden solid ring disc!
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

  // 8 subtle calibration ticks marking inner & outer ring plane extents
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

  // Vertical radial calibration tick ruler along planet spin axis (0.18, 0.55, 0.82, 1.0, 2.0 R)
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

  // Preallocated scratch matrices & frame transform state (zero per-frame allocations).
  private projMat = new Float32Array(16);
  private viewMat = new Float32Array(16);
  private viewProjMat = new Float32Array(16);

  // Combined 3x3 orthogonal world-relative -> map-local rotation (tactical yaw + zoom inspect orbit).
  private mapMat = new Float32Array(9);
  private lastFwdHorizX = 0;
  private lastFwdHorizZ = -1;

  private holoCenter: Vec3 = [COMPACT_CENTER_X, COMPACT_CENTER_Y, COMPACT_CENTER_Z];
  private displayR = COMPACT_DISPLAY_R;
  private planetCenterHolo: Vec3 = [COMPACT_CENTER_X, COMPACT_CENTER_Y, COMPACT_CENTER_Z];
  private planetRadiusM = COMPACT_DISPLAY_R * 0.72;
  private kmToMeters = (COMPACT_DISPLAY_R * 0.72) / PLANET_RADIUS_KM;

  constructor(private gl: WebGL2RenderingContext) {
    this.backdropProg = createProgram(gl, BACKDROP_VERT, BACKDROP_FRAG, 'holoGlobeBackdrop');
    this.shellProg = createProgram(gl, SHELL_VERT, SHELL_FRAG, 'holoGlobeShell');
    this.lineProg = createProgram(gl, LINE_VERT, LINE_FRAG, 'holoGlobeLine');
    this.uBackdrop = new UniformCache(gl, this.backdropProg);
    this.uShell = new UniformCache(gl, this.shellProg);
    this.uLine = new UniformCache(gl, this.lineProg);

    // 0. Zoomed circular radar scope backdrop quad VAO
    const quadVerts = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    this.backdropVao = gl.createVertexArray()!;
    this.backdropBuf = gl.createBuffer()!;
    gl.bindVertexArray(this.backdropVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.backdropBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // 1. Static translucent monochrome spherical shells VAO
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

    // 2. Static planetary graticule, dashed rings, interior shells & spin-axis ruler
    const staticWires = buildStaticPlanetWireGeometry();
    this.staticWireVertCount = staticWires.length / LINE_STRIDE_FLOATS;
    this.staticWireBuf = gl.createBuffer()!;
    this.staticWireVao = setupLineVao(this.staticWireBuf, staticWires, gl.STATIC_DRAW);

    // 3. Dynamic navigation lines VAO
    this.dynLineBuf = gl.createBuffer()!;
    this.dynLineVao = setupLineVao(this.dynLineBuf, this.dynLineData.byteLength, gl.DYNAMIC_DRAW);

    // 4. Dynamic pinpoint marker triangles VAO
    this.dynTriBuf = gl.createBuffer()!;
    this.dynTriVao = setupLineVao(this.dynTriBuf, this.dynTriData.byteLength, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  // Screen-space hit test for click-to-zoom & drag-to-inspect radar interaction.
  // normX in [0..1] (left -> right), normY in [0..1] (top -> bottom).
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

  // Build orthogonal world -> radar-local 3x3 matrix:
  // 1) Planetary-north-up (+Y), horizontal yaw aligned smoothly to craftForward / craftRight XZ projection.
  // 2) Interactive zoom orbit (rotY(mapInspectYaw) then rotX(mapInspectPitch)) scaled by mapZoom.
  private updateMapRotationMatrix(telemetry: ShipTelemetry, mapZoom: number): void {
    const fwd = telemetry.craftForward;
    const right = telemetry.craftRight;

    const fx = fwd[0];
    const fz = fwd[2];
    const fHoriz = Math.hypot(fx, fz);

    // Fallback horizontal forward implied by craftRight projected on XZ:
    // right = (cosY, 0, sinY) => forward = (sinY, 0, -cosY) = (right.z, 0, -right.x).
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
        // Keep continuity if craft pitches inverted through vertical nadir/zenith.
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

    // Horizontal yaw alignment matrix Ry(-tacYaw): maps (hx, 0, hz) -> (0, 0, -1).
    const cy = -hz;
    const sy = hx;

    // Interactive orbit inspection when zoomed (smoothly unwinds as mapZoom -> 0).
    const iy = telemetry.mapInspectYaw * mapZoom;
    const ip = telemetry.mapInspectPitch * mapZoom;
    const ciy = Math.cos(iy);
    const siy = Math.sin(iy);
    const cip = Math.cos(ip);
    const sip = Math.sin(ip);

    // Combined Y rotation: totalY = inspectYaw - tacYaw -> angle delta with:
    // rotY(iy) * rotY(-tacYaw):
    // First rotY(-tacYaw): x1 = cy*x + sy*z, z1 = -sy*x + cy*z
    // Then  rotY(iy):      x2 = ciy*x1 + siy*z1, z2 = -siy*x1 + ciy*z1
    const cTot = ciy * cy - siy * sy;
    const sTot = ciy * sy + siy * cy;

    // Then rotX(ip):
    // fx = x2 = cTot*x + sTot*z
    // fy = cip*y - sip*z2 = cip*y - sip*(-sTot*x + cTot*z) = (sip*sTot)*x + cip*y - (sip*cTot)*z
    // fz = sip*y + cip*z2 = sip*y + cip*(-sTot*x + cTot*z) = (-cip*sTot)*x + sip*y + (cip*cTot)*z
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

  // Exact IEEE-754 float64 world km -> craft-local radar meters.
  private worldKmToHolo(wp: Vec3, out: Vec3): void {
    const rx = wp[0];
    const ry = wp[1] + PLANET_RADIUS_KM;
    const rz = wp[2];
    const m = this.mapMat;
    const s = this.kmToMeters;
    out[0] = this.planetCenterHolo[0] + (m[0] * rx + m[1] * ry + m[2] * rz) * s;
    out[1] = this.planetCenterHolo[1] + (m[3] * rx + m[4] * ry + m[5] * rz) * s;
    out[2] = this.planetCenterHolo[2] + (m[6] * rx + m[7] * ry + m[8] * rz) * s;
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

  private buildDynamicGeometry(
    telemetry: ShipTelemetry,
    mapZoom: number,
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
    // 1. Minimal Emitter Ring (Compact) & Calibrated 360° Radar Bezel (Zoomed)
    // -------------------------------------------------------------------------
    const compactFade = 1.0 - smoothstep(0.0, 0.35, mapZoom);
    if (compactFade > 0.01) {
      // Crisp minimal emitter reference ring right below compact globe (zero fuzzy cone!)
      const emitY = hcy - 0.122;
      const emitR = 0.044;
      const hX: Vec3 = [1, 0, 0];
      const hZ: Vec3 = [0, 0, 1];
      this.pushRing3D(hcx, emitY, hcz, hX, hZ, emitR, 36, COL_PHOSPHOR_DIM, 0.36 * compactFade, 6.0);
      // 4 tiny cardinal ticks on minimal emitter ring
      for (let i = 0; i < 4; i++) {
        const ang = (i * 0.5) * Math.PI;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        this.pushDynLine(
          hcx + ca * emitR, emitY, hcz + sa * emitR,
          hcx + ca * (emitR + 0.008), emitY, hcz + sa * (emitR + 0.008),
          COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
          0.42 * compactFade, 0.18 * compactFade, 6.0
        );
      }
    }

    if (mapZoom > 0.01) {
      // Calibrated 360° circular radar scope bezel & degree graduation ticks when zoomed
      const bezelR = this.displayR * 1.03;
      const innerBezelR = this.displayR * 0.995;
      const zAlpha = smoothstep(0.01, 0.45, mapZoom);

      this.pushRing3D(hcx, hcy, hcz, scopeRight, scopeUp, bezelR, 96, COL_PHOSPHOR_MID, 0.62 * zAlpha, 6.0);
      this.pushRing3D(hcx, hcy, hcz, scopeRight, scopeUp, innerBezelR, 96, COL_PHOSPHOR_DIM, 0.36 * zAlpha, 6.0);

      // 72 degree graduation ticks around the 360° radar scope perimeter (every 5° / 15° / 45°)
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
          col[0], col[1], col[2], a, a, 6.0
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
    // 2. 3D Auto-Nav Route Waypoints (crisp monochrome phosphor green)
    // -------------------------------------------------------------------------
    const waypoints = telemetry.routeWaypoints;
    if (waypoints.length >= 2) {
      const autoOn = telemetry.autoNav;
      const baseRouteAlpha = autoOn ? 0.62 : 0.22;
      const routeCol = autoOn ? COL_PHOSPHOR_SUB : COL_PHOSPHOR_DIM;

      const pA: Vec3 = [0, 0, 0];
      const pB: Vec3 = [0, 0, 0];
      let arcAccum = 0;
      const cullSq = (clipOuterR + 0.03) * (clipOuterR + 0.03);

      for (let i = 0; i < waypoints.length - 1; i++) {
        const wpA = waypoints[i];
        const wpB = waypoints[i + 1];
        this.worldKmToHolo(wpA, pA);
        this.worldKmToHolo(wpB, pB);

        const segLen = Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
        if (segLen < 1e-5) continue;

        const wpBAlt = Math.hypot(wpB[0], wpB[1] + PLANET_RADIUS_KM, wpB[2]) - PLANET_RADIUS_KM;
        const passedDim = wpBAlt > altKm + 800.0 ? 0.36 : 1.0;

        const subs = clamp(Math.ceil(segLen / (this.displayR * 0.095)), 1, 16);
        for (let s = 0; s < subs; s++) {
          const f0 = s / subs;
          const f1 = (s + 1) / subs;
          const x0 = lerp(pA[0], pB[0], f0), y0 = lerp(pA[1], pB[1], f0), z0 = lerp(pA[2], pB[2], f0);
          const x1 = lerp(pA[0], pB[0], f1), y1 = lerp(pA[1], pB[1], f1), z1 = lerp(pA[2], pB[2], f1);

          const mx = (x0 + x1) * 0.5 - hcx;
          const my = (y0 + y1) * 0.5 - hcy;
          const mz = (z0 + z1) * 0.5 - hcz;
          if (mx * mx + my * my + mz * mz > cullSq) continue;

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
        arcAccum += segLen;

        // Crisp tiny waypoint cross-tick inside display scope
        const dFromCenter = Math.hypot(pB[0] - hcx, pB[1] - hcy, pB[2] - hcz);
        if (dFromCenter < clipOuterR - 0.015 && segLen > 0.004) {
          const pip = lerp(0.0016, 0.0032, mapZoom);
          this.pushDynLine(
            pB[0] - pip, pB[1], pB[2], pB[0] + pip, pB[1], pB[2],
            COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
            0.46 * passedDim, 0.46 * passedDim, 5.0
          );
          this.pushDynLine(
            pB[0], pB[1] - pip, pB[2], pB[0], pB[1] + pip, pB[2],
            COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2],
            0.46 * passedDim, 0.46 * passedDim, 5.0
          );
        }
      }
    }

    // -------------------------------------------------------------------------
    // 3. Real 3D Breadcrumb Trail (true planetary wake + thin-crust local wake)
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

        if (started) {
          const u0 = (i - step) / Math.max(1, trailLen - 1);
          const u1 = i / Math.max(1, trailLen - 1);
          const a0 = u0 * u0 * 0.70;
          const a1 = u1 * u1 * 0.70;
          const cr = lerp(COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_SUB[0], u1);
          const cg = lerp(COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_SUB[1], u1);
          const cb = lerp(COL_PHOSPHOR_DIM[2], COL_PHOSPHOR_SUB[2], u1);
          this.pushDynLine(prevH[0], prevH[1], prevH[2], currH[0], currH[1], currH[2], cr, cg, cb, a0, a1, 5.0);
        }
        prevH[0] = currH[0];
        prevH[1] = currH[1];
        prevH[2] = currH[2];
        started = true;
      }

      if (started) {
        this.pushDynLine(
          prevH[0], prevH[1], prevH[2],
          craftHolo[0], craftHolo[1], craftHolo[2],
          COL_PHOSPHOR_SUB[0], COL_PHOSPHOR_SUB[1], COL_PHOSPHOR_SUB[2],
          0.64, 0.80, 5.0
        );
      }

      // Delicate local micro-wake inside the thin atmospheric crust (where 100 km < 0.2 mm at 1:1 scale)
      const minLocalSpan = this.displayR * 0.095;
      if (Math.abs(altKm) < 900 && maxTrueSpan < minLocalSpan) {
        const localFade = smoothstep(minLocalSpan, minLocalSpan * 0.18, maxTrueSpan) * smoothstep(900.0, 200.0, Math.abs(altKm));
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
    // 4. Radial Altitude / Depth Plumb-Line, 1.0 R Piercing Tick & Active Radius Latitude Ring
    // -------------------------------------------------------------------------
    if (craftDistKm > 10.0) {
      const radDir: Vec3 = [0, 0, 0];
      this.transformMapDir(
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

      // Crisp thin radial plumb-line connecting Jupiter's center straight to craft pinpoint
      const plumbCol: Vec3 = calmPocket > 0.5
        ? COL_CALM_POCKET
        : [
            lerp(COL_PHOSPHOR_MID[0], COL_CRIMSON_WARN[0], warnActive * warning * 0.75),
            lerp(COL_PHOSPHOR_MID[1], COL_CRIMSON_WARN[1], warnActive * warning * 0.75),
            lerp(COL_PHOSPHOR_MID[2], COL_CRIMSON_WARN[2], warnActive * warning * 0.75),
          ];

      if (craftRatio < 0.999) {
        // Inside Jupiter: dim guide center -> craft, bright immersion shaft surface -> craft!
        this.pushDynLine(pcx, pcy, pcz, craftHolo[0], craftHolo[1], craftHolo[2], plumbCol[0], plumbCol[1], plumbCol[2], 0.22, 0.56, 5.0);
        const diveCol: Vec3 = calmPocket > 0.5
          ? COL_CALM_POCKET
          : [
              lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warning),
            ];
        this.pushDynLine(surfX, surfY, surfZ, craftHolo[0], craftHolo[1], craftHolo[2], diveCol[0], diveCol[1], diveCol[2], 0.48, 0.88, 5.0);
      } else {
        // Above cloud-tops: thin radial center -> 1.0 R surface, crisp altitude drop 1.0 R -> craft
        this.pushDynLine(pcx, pcy, pcz, surfX, surfY, surfZ, COL_PHOSPHOR_DIM[0], COL_PHOSPHOR_DIM[1], COL_PHOSPHOR_DIM[2], 0.16, 0.34, 5.0);
        this.pushDynLine(surfX, surfY, surfZ, craftHolo[0], craftHolo[1], craftHolo[2], COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.52, 0.68, 5.0);
      }

      // Sharp tick mark + tiny collar right where the radial plumb-line pierces 70,000 km (1.0 R)
      const pierceTick = this.displayR * 0.036;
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

      // Active subtle latitude ring at the craft's exact current spherical radius around planetary +Y axis
      // (lets pilot read exact immersion depth / orbital shell altitude at a single glance!).
      const latRingVis = smoothstep(32000.0, 2800.0, altKm);
      if (latRingVis > 0.01 && craftRatio > 0.05) {
        // Equatorial circle at craft's current radius R_craft in planet-north-up (world XZ) plane,
        // plus subtle parallel circle passing right through craft's current height!
        const mapX: Vec3 = [this.mapMat[0], this.mapMat[3], this.mapMat[6]];
        const mapY: Vec3 = [this.mapMat[1], this.mapMat[4], this.mapMat[7]];
        const mapZ: Vec3 = [this.mapMat[2], this.mapMat[5], this.mapMat[8]];

        const craftR_m = craftRatio * R;
        const activeRingCol: Vec3 = calmPocket > 0.5
          ? COL_CALM_POCKET
          : [
              lerp(COL_PHOSPHOR_HI[0], COL_CRIMSON_WARN[0], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[1], COL_CRIMSON_WARN[1], warnActive * warning),
              lerp(COL_PHOSPHOR_HI[2], COL_CRIMSON_WARN[2], warnActive * warning),
            ];
        const ringAlpha = lerp(0.36, 0.78 * warnPulse, warnActive * warning) * latRingVis;

        // Equatorial shell indicator ring at exact radius = craftRatio * R
        this.pushRing3D(pcx, pcy, pcz, mapX, mapZ, craftR_m, 64, activeRingCol, ringAlpha * 0.72, 5.0, true);

        // Local horizontal latitude collar around craft's immersion sphere if inside Jupiter
        if (craftRatio < 0.985) {
          this.pushRing3D(
            craftHolo[0], craftHolo[1], craftHolo[2],
            tanA, tanB,
            this.displayR * (0.065 + 0.025 * warnActive * warning * warnPulse),
            28, activeRingCol, ringAlpha * 0.95, 6.0
          );
        } else {
          // Subtle meridian cross-tick on the 1.0 R skin showing craft immersion datum
          this.pushRing3D(pcx + mapY[0] * (craftRelY * this.kmToMeters), pcy + mapY[1] * (craftRelY * this.kmToMeters), pcz + mapY[2] * (craftRelY * this.kmToMeters), mapX, mapZ, Math.max(this.displayR * 0.028, Math.hypot(telemetry.pos[0], telemetry.pos[2]) * this.kmToMeters), 32, COL_PHOSPHOR_MID, 0.34 * latRingVis, 5.0, true);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 5. Surgical Pinpoint Craft Marker + True 3D Inertial Velocity Arrow + Nose Heading Tick
    // -------------------------------------------------------------------------
    const craftCol: Vec3 = calmPocket > 0.5 ? COL_CALM_POCKET : COL_PHOSPHOR_HI;

    // Razor-sharp tiny pinpoint core (~1/4 previous visual bloat: 0.0016m compact / 0.0032m zoomed)
    const pinpointR = lerp(0.0016, 0.0032, mapZoom);
    this.pushPinpointOctahedron(craftHolo[0], craftHolo[1], craftHolo[2], pinpointR, craftCol, 0.96, 6.0);

    // Delicate crisp gapped 3D orthogonal tick-crosshair surrounding the pinpoint
    const gapIn = lerp(0.0044, 0.0092, mapZoom);
    const gapOut = lerp(0.0080, 0.0175, mapZoom);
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
    // Tiny perpendicular T-bar at nose tip (cleanly differentiates Heading Tick from Velocity Arrow)
    const noseUpRef: Vec3 = Math.abs(noseN[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const noseSide = normalize3(cross3(noseN, noseUpRef));
    const noseCap = this.displayR * 0.018;
    this.pushDynLine(
      nTipX - noseSide[0] * noseCap, nTipY - noseSide[1] * noseCap, nTipZ - noseSide[2] * noseCap,
      nTipX + noseSide[0] * noseCap, nTipY + noseSide[1] * noseCap, nTipZ + noseSide[2] * noseCap,
      COL_PHOSPHOR_MID[0], COL_PHOSPHOR_MID[1], COL_PHOSPHOR_MID[2], 0.75, 0.75, 6.0
    );

    // B) True 3D Inertial Velocity Vector Arrow (logarithmic scale along telemetry.vel; shrinks to 0 on brake)
    const spd = telemetry.speedKmS;
    const velVis = smoothstep(0.0012, 0.010, spd);
    if (velVis > 0.005) {
      const velMap: Vec3 = [0, 0, 0];
      this.transformMapDir(telemetry.vel[0], telemetry.vel[1], telemetry.vel[2], velMap);
      const vLen3 = Math.hypot(velMap[0], velMap[1], velMap[2]);
      if (vLen3 > 1e-6) {
        const vx = velMap[0] / vLen3;
        const vy = velMap[1] / vLen3;
        const vz = velMap[2] / vLen3;
        const vDir: Vec3 = [vx, vy, vz];

        // Smooth logarithmic velocity scaling from 5 m/s -> 500 m/s -> 15,000+ km/s
        const logNorm = clamp(Math.log10(1.0 + spd * 18.0) / 4.8, 0.0, 1.0);
        const arrowLen = this.displayR * (0.085 + 0.255 * logNorm) * velVis;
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

          // Crisp 3D orthogonal arrowhead wings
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

          // Active Match-Velocity / Retro-Brake (X) counter-tick indicator on velocity shaft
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
    // 6. Mysterious Signal Target Crosshair / Diamond Bracket (Pure Radar Green)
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

    // Keep clean readable offset in thin atmospheric crust until arrival (< 20 km -> 2 km).
    const trueSep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    const desiredMinSep = this.displayR * 0.145 * smoothstep(2.0, 24.0, telemetry.signalDistanceKm);
    if (trueSep < desiredMinSep) {
      sigHolo[0] = craftHolo[0] + sigDirN[0] * desiredMinSep;
      sigHolo[1] = craftHolo[1] + sigDirN[1] * desiredMinSep;
      sigHolo[2] = craftHolo[2] + sigDirN[2] * desiredMinSep;
    }

    const pulse = clamp(telemetry.signalPulse, 0, 1);
    const sigPipR = lerp(0.0014, 0.0028, mapZoom) * (0.85 + 0.35 * pulse);
    const sigCol: Vec3 = [
      COL_PHOSPHOR_HI[0] * (0.76 + 0.36 * pulse),
      COL_PHOSPHOR_HI[1] * (0.76 + 0.36 * pulse),
      COL_PHOSPHOR_HI[2] * (0.76 + 0.36 * pulse),
    ];
    this.pushPinpointOctahedron(sigHolo[0], sigHolo[1], sigHolo[2], sigPipR, sigCol, 0.92, 6.0);

    // Build orthonormal plane facing craft-signal axis for crisp pulsing radar target diamond & ring
    const sigRef: Vec3 = Math.abs(sigDirN[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const sigU = normalize3(cross3(sigDirN, sigRef));
    const sigV = normalize3(cross3(sigDirN, sigU));

    const diaR = lerp(0.0056, 0.0118, mapZoom);
    const d0x = sigU[0] * diaR, d0y = sigU[1] * diaR, d0z = sigU[2] * diaR;
    const d1x = sigV[0] * diaR, d1y = sigV[1] * diaR, d1z = sigV[2] * diaR;
    const diaA = 0.50 + 0.45 * pulse;
    this.pushDynLine(sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] + d1x, sigHolo[1] + d1y, sigHolo[2] + d1z, sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] - d0x, sigHolo[1] - d0y, sigHolo[2] - d0z, sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);
    this.pushDynLine(sigHolo[0] - d1x, sigHolo[1] - d1y, sigHolo[2] - d1z, sigHolo[0] + d0x, sigHolo[1] + d0y, sigHolo[2] + d0z, COL_PHOSPHOR_HI[0], COL_PHOSPHOR_HI[1], COL_PHOSPHOR_HI[2], diaA, diaA, 6.0);

    // Thin pulsing radar ping ring expanding cleanly with signalPulse
    const pulseR = lerp(0.0068, 0.0145, mapZoom) * (1.0 + 1.15 * pulse);
    const pulseA = (0.16 + 0.64 * pulse) * (1.0 - 0.38 * pulse);
    this.pushRing3D(sigHolo[0], sigHolo[1], sigHolo[2], sigU, sigV, pulseR, 28, COL_PHOSPHOR_HI, pulseA, 6.0);

    // Whisper-thin dashed bearing sightline connecting craft pinpoint -> signal target
    const displaySep = Math.hypot(
      sigHolo[0] - craftHolo[0],
      sigHolo[1] - craftHolo[1],
      sigHolo[2] - craftHolo[2]
    );
    if (displaySep > this.displayR * 0.09) {
      const dashes = 6;
      const sightA = (0.14 + 0.22 * pulse) * smoothstep(this.displayR * 0.09, this.displayR * 0.18, displaySep);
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
  }

  render(params: HoloGlobeRenderParams): void {
    const { telemetry } = params;
    const t = telemetry.time;

    // Power blackout & hull implosion reactivity.
    let power = clamp(telemetry.gravityCorePower, 0, 1);
    if (telemetry.pressure.imploded) {
      const it = telemetry.pressure.implosionTimer;
      power *= it < 0.16 ? 1.0 + (1.0 - it / 0.16) * 0.65 : Math.max(0, 1.0 - (it - 0.16) / 0.14);
    } else if (power < 0.96 && power > 0.002) {
      const stutter = 0.72 + 0.28 * Math.sin(t * 71.0) * Math.sin(t * 29.0);
      power *= lerp(stutter, 1.0, smoothstep(0.05, 0.85, power));
    }
    if (power <= 0.002) return;

    // Interpolated compact <-> expanded inspection layout.
    const mapZoom = clamp(telemetry.mapZoom, 0, 1);
    this.holoCenter[0] = lerp(COMPACT_CENTER_X, ZOOM_CENTER_X, mapZoom);
    this.holoCenter[1] = lerp(COMPACT_CENTER_Y, ZOOM_CENTER_Y, mapZoom);
    this.holoCenter[2] = lerp(COMPACT_CENTER_Z, ZOOM_CENTER_Z, mapZoom);
    this.displayR = lerp(COMPACT_DISPLAY_R, ZOOM_DISPLAY_R, mapZoom);

    // Fast frustum culling if pilot is looking completely behind the hologram.
    const toHoloLen = Math.hypot(this.holoCenter[0], this.holoCenter[1], this.holoCenter[2]);
    const cosAim =
      (this.holoCenter[0] * params.camLookForward[0] +
        this.holoCenter[1] * params.camLookForward[1] +
        this.holoCenter[2] * params.camLookForward[2]) /
      Math.max(toHoloLen, 1e-4);
    if (cosAim < -0.35) return;

    // Exact craft-local perspective * look view matrix (eye = 0, 0, 0).
    writePerspective(this.projMat, params.tanHalfFov, params.aspect, 0.04, 6.0);
    writeOriginView(this.viewMat, params.camLookRight, params.camLookUp, params.camLookForward);
    mulMat4Into(this.viewProjMat, this.projMat, this.viewMat);

    // Update orthogonal planetary-north-up tactical yaw + interactive inspection orbit rotation.
    this.updateMapRotationMatrix(telemetry, mapZoom);

    // Adaptive multi-scale planetary framing scaled cleanly to current displayR.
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

    const nearPlanetR = this.displayR * 0.72;
    const deepShiftFactor = smoothstep(3000.0, 140000.0, altKm);
    const shiftMeters = this.displayR * 0.30 * deepShiftFactor;
    const deepBlend = smoothstep(3000.0, 28000.0, altKm);
    const craftFitR = (this.displayR * 0.90 + shiftMeters) / Math.max(1.0, rRatio);
    const ringFitR = (this.displayR * 0.96 - shiftMeters) / RING_OUTER_R;
    const deepTargetR = lerp(nearPlanetR, Math.min(craftFitR, ringFitR), deepBlend);

    this.planetRadiusM = clamp(
      Math.min(nearPlanetR, craftFitR, deepTargetR),
      this.displayR * 0.14,
      nearPlanetR
    );
    this.kmToMeters = this.planetRadiusM / PLANET_RADIUS_KM;
    this.planetCenterHolo[0] = this.holoCenter[0] - craftDirHolo[0] * shiftMeters;
    this.planetCenterHolo[1] = this.holoCenter[1] - craftDirHolo[1] * shiftMeters;
    this.planetCenterHolo[2] = this.holoCenter[2] - craftDirHolo[2] * shiftMeters;

    // Planet orthonormal spin/ring basis matching skyPass.ts PLANET_RING_NORMAL + gentle meridian spin.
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

    // Scope disc orthonormal basis facing the pilot eye (0, 0, 0) at holoCenter.
    const toEye = normalize3([-this.holoCenter[0], -this.holoCenter[1], -this.holoCenter[2]]);
    const scopeRight = normalize3(cross3([0, 1, 0], toEye));
    const scopeUp = normalize3(cross3(toEye, scopeRight));

    const warning = clamp(telemetry.pressure.warningLevel, 0, 1);
    const calmPocket = telemetry.pressure.inCalmAnomalyPocket ? 1.0 : 0.0;
    const depthFactor = smoothstep(500.0, -42000.0, altKm);

    // Clip containment radius tightens cleanly to scope bezel when zoomed; floor clip vanishes when zoomed.
    const clipOuterR = this.displayR * lerp(1.36, 1.00, mapZoom);
    const floorY = lerp(this.holoCenter[1] - 0.125, -2.0, smoothstep(0.05, 0.35, mapZoom));

    // Populate dynamic spatial lines & pinpoint beacons into preallocated Float32Arrays.
    this.buildDynamicGeometry(telemetry, mapZoom, warning, calmPocket, scopeRight, scopeUp, clipOuterR);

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
      gl.uniform1f(this.uBackdrop.loc('uZoomAlpha'), 0.78 * mapZoom * power);
      gl.uniform1f(this.uBackdrop.loc('uWarning'), smoothstep(0.05, 0.22, warning) * warning);
      gl.uniform1f(this.uBackdrop.loc('uCalmPocket'), calmPocket);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // Switch to additive phosphor-green HDR blending for all holographic radar geometry.
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // --- Pass 1: Translucent Monochrome Radar-Green Spherical Shells ---
    gl.useProgram(this.shellProg);
    gl.bindVertexArray(this.shellVao);
    gl.uniformMatrix4fv(this.uShell.loc('uViewProj'), false, this.viewProjMat);
    gl.uniform3fv(this.uShell.loc('uHoloCenter'), this.holoCenter);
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
    gl.uniform1f(this.uShell.loc('uClipOuterR'), clipOuterR);
    gl.uniform1f(this.uShell.loc('uFloorY'), floorY);
    gl.drawArrays(gl.TRIANGLES, 0, this.shellVertCount);

    // --- Pass 2: Static Graticule, Dashed Rings, Interior Shells & Spin-Axis Ruler ---
    gl.useProgram(this.lineProg);
    gl.uniformMatrix4fv(this.uLine.loc('uViewProj'), false, this.viewProjMat);
    gl.uniform3fv(this.uLine.loc('uHoloCenter'), this.holoCenter);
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
    gl.uniform1f(this.uLine.loc('uClipOuterR'), clipOuterR);
    gl.uniform1f(this.uLine.loc('uFloorY'), floorY);

    gl.uniform1f(this.uLine.loc('uUsePlanetModel'), 1.0);
    gl.bindVertexArray(this.staticWireVao);
    gl.drawArrays(gl.LINES, 0, this.staticWireVertCount);

    // --- Pass 3: Dynamic Navigation Vectors, Plumb-Line, Active Ring, Route, Trail & Beacons ---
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
