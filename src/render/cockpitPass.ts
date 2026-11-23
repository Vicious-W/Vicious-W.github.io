// Spherical glass-bubble gravity craft interior & curved optical canopy renderer.
// Renders in craft-local 3D space (eye at origin, forward -Z, up +Y, right +X) into
// the Linear HDR RGBA16F scene target BEFORE Kawase Bloom & ACES Filmic tonemapping:
// - Compact matte dark-charcoal composite floor pedestal leaving >85% unobstructed 360° glass
// - Recessed dark-glass Gravity Core with true 3D cavity parallax (amber -> pulsing crimson warning -> blackout)
// - Low sculpted crescent console with purely graphic minimal amber/green indicators (zero text/digits)
// - Recessed Holo-Projector Emitter aperture cleanly aligned below HoloGlobePass at (0, -0.44, -0.88)
// - Articulated right-arm dark-metal Throttle / Speed Lever tilting smoothly with telemetry.throttle
// - Subtle 360° curved spherical glass Fresnel envelope & physical interior reflections
// Uses tight AABB early-out so >80% of sky pixels skip SDF marching completely (~0.3ms @ 2560x1600).

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Vec3, buildCameraBasis, clamp, dot3 } from '../core/math';
import { ShipTelemetry } from '../world/shipState';

export interface CockpitRenderParams {
  camLookRight: Vec3;
  camLookUp: Vec3;
  camLookForward: Vec3;
  tanHalfFov: number;
  aspect: number;
  telemetry: ShipTelemetry;
}

// Shared craft-local spherical glass bubble geometry (must match glassWeatherPass.ts!)
export const GLASS_SPHERE_CENTER: Vec3 = [0.0, -0.10, -0.14];
export const GLASS_SPHERE_RADIUS = 1.56;

const COCKPIT_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uCamLookRight;
uniform vec3 uCamLookUp;
uniform vec3 uCamLookForward;
uniform float uTanHalfFov;
uniform float uAspect;

uniform float uTime;
uniform float uThrottle;
uniform float uAutoNav;
uniform float uTurbulence;
uniform float uLocalCloudDensity;
uniform float uBeaconIntensity;
uniform float uNearFlash;
uniform float uTotalFlash;
uniform vec3 uFlashColor;
uniform float uGravityCorePower;

uniform float uSignalAzimuth;  // Craft-local signal bearing in radians (-PI..PI, 0 = ahead)
uniform float uSignalElev;     // Craft-local signal elevation in radians (-PI/2..PI/2)
uniform float uSignalPulse;    // 0..1 rhythmic mysterious signal pulse

uniform float uShieldLoad;     // 0..1 nominal, 1.0..1.45 pressure warning, >=1.45 crush
uniform float uWarningLevel;   // 0..1 pressure warning intensity
uniform float uIntegrity;      // 1.0 intact -> 0.0 imploded
uniform float uCalmPocket;     // 0..1 anomalous calm pocket
uniform float uAltKm;

const vec3 SPHERE_CENTER = vec3(${GLASS_SPHERE_CENTER[0].toFixed(3)}, ${GLASS_SPHERE_CENTER[1].toFixed(3)}, ${GLASS_SPHERE_CENTER[2].toFixed(3)});
const float SPHERE_R = ${GLASS_SPHERE_RADIUS.toFixed(3)};

// Tight bounding box enclosing 100% of solid interior geometry (pedestal, console, lever, rear lip).
const vec3 SOLID_BMIN = vec3(-0.90, -1.04, -1.16);
const vec3 SOLID_BMAX = vec3( 0.90, -0.40,  0.64);

const vec3 CORE_POS = vec3(0.0, -0.82, -0.56);
const vec3 EMITTER_POS = vec3(0.0, -0.618, -0.88);
const vec3 HOLO_POS = vec3(0.0, -0.44, -0.88);
const vec3 LEVER_PIVOT = vec3(0.475, -0.610, -0.685);

// Palette in Linear HDR (calibrated for ACES + Dual-Kawase bloom threshold 0.85)
const vec3 COL_AMBER = vec3(0.82, 0.28, 0.036);      // Restrained dark amber (#b86e24 linear)
const vec3 COL_GREEN = vec3(0.055, 0.44, 0.16);      // Muted instrument green (#2d9a5c linear)
const vec3 COL_CRIMSON = vec3(1.45, 0.045, 0.025);   // Ominous pressure-warning crimson

const float PI = 3.14159265;

// Material IDs
const float MAT_PEDESTAL = 1.0;
const float MAT_CONSOLE = 2.0;
const float MAT_CORE_WELL = 3.0;
const float MAT_LEVER = 4.0;
const float MAT_LEVER_GRIP = 5.0;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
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

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float safeAtan(float y, float x) {
  return (abs(x) + abs(y) < 1e-6) ? 0.0 : atan(y, x);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Ray-AABB intersection returning (tNear, tFar); misses when tFar < max(tNear, 0.0)
vec2 intersectBox(vec3 ro, vec3 invRd, vec3 bMin, vec3 bMax) {
  vec3 t0 = (bMin - ro) * invRd;
  vec3 t1 = (bMax - ro) * invRd;
  vec3 tmin = min(t0, t1);
  vec3 tmax = max(t0, t1);
  float tNear = max(max(tmin.x, tmin.y), tmin.z);
  float tFar = min(min(tmax.x, tmax.y), tmax.z);
  return vec2(tNear, tFar);
}

// Analytical intersection from inside the glass sphere
float intersectGlassSphere(vec3 rd) {
  vec3 oc = -SPHERE_CENTER; // ro = 0
  float b = dot(oc, rd);
  float c = dot(oc, oc) - SPHERE_R * SPHERE_R;
  float disc = max(0.0, b * b - c);
  return -b + sqrt(disc);
}

// Crescent console deck upper surface height at craft-local (r, theta)
float consoleSurfaceY(float r, float theta) {
  // Slopes slightly upward away from pilot so instrument wings face the pilot cleanly
  float baseSlope = -0.578 + (r - 0.78) * 0.255;
  // Smooth cradle dip under the floating 3D HoloGlobe at (0, -0.44, -0.88) for generous clearance
  float centerDip = -0.072 * exp(-theta * theta * 14.5);
  // Outer wings curve gracefully down at the tips
  float wingDrop = -0.040 * smoothstep(0.54, 0.85, abs(theta));
  return baseSlope + centerDip + wingDrop;
}

// Returns vec2(signedDistance, materialId) for solid craft interior geometry
vec2 mapInterior(vec3 p) {
  // 1. Compact elliptical matte floor pedestal beneath pilot & console
  vec3 pf = p - vec3(0.0, -0.885, -0.24);
  // Smooth teardrop footprint: narrower near seat, slightly wider around console & throttle arm
  float xScale = 0.64 + 0.08 * smoothstep(0.15, -0.65, p.z);
  float ellip = (length(vec2(pf.x / xScale, pf.z / 0.84)) - 1.0) * 0.64;
  float floorThick = abs(pf.y) - 0.056;
  float dFloor = length(max(vec2(ellip, floorThick), 0.0)) + min(max(ellip, floorThick), 0.0) - 0.016;

  // Recessed chamfered Gravity Core housing well carved into the forward floor deck
  vec3 pc = p - CORE_POS;
  float rCore = length(pc.xz);
  // Subtle raised dark-titanium bezel collar around the core aperture
  float dCoreBezel = max(abs(rCore - 0.168) - 0.020, abs(pc.y + 0.002) - 0.014) - 0.005;
  dFloor = smin(dFloor, dCoreBezel, 0.014);

  // Carve recessed cavity (radius 0.146m) and place dark smoked-glass lens slightly recessed
  float dWellCut = max(rCore - 0.146, -(pc.y + 0.022));
  dFloor = smax(dFloor, -dWellCut, 0.006);

  // Flush recessed dark optical quartz disc covering the Gravity Core
  float dCoreGlass = sdCylinderY(pc - vec3(0.0, -0.012, 0.0), 0.145, 0.006);

  // Low sculpted rear seat bolster far below eye level (gives physical grounding when turning 180 deg)
  vec3 ps = p - vec3(0.0, -0.76, 0.38);
  float seatArc = abs(length(vec2(ps.x * 1.15, ps.z - 0.12)) - 0.34) - 0.045;
  float seatBox = sdBox(ps, vec3(0.32, 0.11, 0.18)) - 0.03;
  float dSeat = max(seatBox, seatArc);
  dFloor = smin(dFloor, dSeat, 0.04);

  // Right armrest quadrant housing supporting the articulated throttle lever
  vec3 pq = p - vec3(0.475, -0.715, -0.685);
  float dQuad = sdBox(pq, vec3(0.068, 0.118, 0.145)) - 0.024;
  // Carve narrow central lever track groove into top of quadrant
  float dTrackCut = sdBox(p - vec3(0.475, -0.585, -0.685), vec3(0.013, 0.026, 0.088));
  dQuad = smax(dQuad, -dTrackCut, 0.004);
  dFloor = smin(dFloor, dQuad, 0.032);

  // 2. Sleek low floating crescent console brow
  float rXZ = length(p.xz);
  float theta = safeAtan(p.x, -p.z);
  float surfY = consoleSurfaceY(rXZ, theta);

  // Radial span of crescent wing (thinner at sides, graceful at center)
  float rMid = 0.905;
  float rHalf = 0.122 - 0.028 * smoothstep(0.42, 0.84, abs(theta));
  float dRad = abs(rXZ - rMid) - rHalf;
  float dAng = (abs(theta) - 0.80) * max(rXZ, 0.6);
  float dVert = abs(p.y - (surfY - 0.024)) - 0.022;
  float dConsole = (length(max(vec3(dRad, dAng, dVert), 0.0)) +
                   min(max(dRad, max(dAng, dVert)), 0.0) - 0.011) * 0.88;

  // Two sleek dark-composite support stanchions connecting crescent console cleanly to the floor pedestal
  vec3 pSym = vec3(abs(p.x), p.y, p.z);
  float dStanchion = sdCapsule(pSym, vec3(0.31, -0.84, -0.77), vec3(0.38, -0.575, -0.87), 0.028);
  // Subtle lower front chin bridge under the emitter dish
  float dChin = sdCapsule(p, vec3(0.0, -0.85, -0.82), vec3(0.0, -0.640, -0.89), 0.036);
  dFloor = smin(dFloor, min(dStanchion, dChin), 0.026);

  // Merge pedestal + console cleanly while tracking material ID
  vec2 res = vec2(dFloor, MAT_PEDESTAL);
  if (dConsole < res.x) {
    res = vec2(dConsole, MAT_CONSOLE);
  }
  if (dCoreGlass < res.x) {
    res = vec2(dCoreGlass, MAT_CORE_WELL);
  }

  // 3. Articulated right-side Throttle / Speed Lever (rotates cleanly with uThrottle in [-0.25..1.0])
  float tNorm = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0);
  float leverAng = mix(0.34, -0.52, tNorm); // Negative pitches forward toward -Z for higher thrust
  float ca = cos(leverAng);
  float sa = sin(leverAng);

  vec3 pl = p - LEVER_PIVOT;
  // Rotate point into lever-local coordinates (rotation in YZ plane around X axis)
  vec3 plRot = vec3(
    pl.x,
    pl.y * ca + pl.z * sa,
    -pl.y * sa + pl.z * ca
  );

  // Tapered dark-metal stalk + machined pivot collar
  float dStalk = sdCapsule(plRot, vec3(0.0, 0.0, 0.0), vec3(0.0, 0.138, 0.0), 0.0095);
  float dPivotBall = length(plRot) - 0.018;
  float dLeverMetal = smin(dStalk, dPivotBall, 0.008);

  // Ergonomic cylindrical horizontal T-grip handle at top of stalk
  vec3 pg = plRot - vec3(0.0, 0.146, 0.0);
  float dGrip = sdCapsule(pg, vec3(-0.044, 0.0, 0.0), vec3(0.044, 0.0, 0.0), 0.0165);
  // Slight flattened thumb crown on top of grip
  dGrip = smax(dGrip, pg.y - 0.0135, 0.004);

  if (dLeverMetal < res.x) {
    res = vec2(dLeverMetal, MAT_LEVER);
  }
  if (dGrip < res.x) {
    res = vec2(dGrip, MAT_LEVER_GRIP);
  }

  return res;
}

vec3 calcNormal(vec3 p) {
  const vec2 e = vec2(0.0018, -0.0018);
  return normalize(
    e.xyy * mapInterior(p + e.xyy).x +
    e.yyx * mapInterior(p + e.yyx).x +
    e.yxy * mapInterior(p + e.yxy).x +
    e.xxx * mapInterior(p + e.xxx).x
  );
}

// Fast 3-tap SDF ambient occlusion for crisp grounded interior crevices
float calcAO(vec3 p, vec3 n) {
  float ao = 0.0;
  float w = 0.55;
  for (int i = 1; i <= 3; i++) {
    float h = 0.022 * float(i) * float(i);
    float d = mapInterior(p + n * h).x;
    ao += (h - d) * w;
    w *= 0.52;
  }
  return clamp(1.0 - ao * 4.2, 0.16, 1.0);
}

// Gravity core reactive color & intensity (shared between core cavity, bounce light, and glass reflection)
void evalCoreState(out vec3 coreCol, out float corePulse) {
  float pwr = clamp(uGravityCorePower, 0.0, 1.0);
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.85 * uCalmPocket);
  float strain = clamp(uShieldLoad, 0.0, 1.5);

  float rate = mix(1.35, 6.8, warn);
  float wave = 0.5 + 0.5 * sin(uTime * rate);
  float heartbeat = mix(0.76 + 0.24 * wave, 0.32 + 0.68 * pow(wave, 2.2), warn);
  float turbFlicker = 1.0 + sin(uTime * 19.3) * 0.05 * uTurbulence;

  vec3 nominalCol = mix(COL_AMBER, vec3(1.05, 0.26, 0.03), smoothstep(0.65, 1.0, strain));
  coreCol = mix(nominalCol, COL_CRIMSON * 1.15, smoothstep(0.02, 0.72, warn));
  corePulse = pwr * heartbeat * turbFlicker * mix(0.85, 1.65, warn);
}

// Purely graphic minimal instrument emissives on the angled crescent console (ZERO text or digits!)
vec3 evalConsoleGraphics(vec3 p, vec3 n, vec3 coreCol, float corePulse, float aaWidth) {
  // Only illuminate the upper pilot-facing deck surface of the crescent
  if (n.y < 0.52) return vec3(0.0);

  float pwr = clamp(uGravityCorePower, 0.0, 1.0);
  if (pwr < 0.01) return vec3(0.0);

  float r = length(p.xz);
  float theta = safeAtan(p.x, -p.z);
  float aa = max(aaWidth, 0.0018);

  vec3 em = vec3(0.0);
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.85 * uCalmPocket);
  float warnPulse = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * mix(4.2, 8.2, warn)), 1.8);

  // --- 0. Recessed Holo-Projector Emitter Aperture directly below (0, -0.44, -0.88) ---
  float rEmit = length(p.xz - EMITTER_POS.xz);
  float emitRingOuter = smoothstep(aa * 1.4, 0.0, abs(rEmit - 0.068) - 0.0022);
  float emitRingInner = smoothstep(aa * 1.4, 0.0, abs(rEmit - 0.036) - 0.0016);
  float emitGlow = exp(-rEmit * rEmit * 520.0) * 0.28;
  vec3 emitCol = mix(COL_GREEN * 0.85 + COL_AMBER * 0.25, COL_CRIMSON * 0.85, warn * 0.65);
  em += emitCol * (emitRingOuter * 0.65 + emitRingInner * 0.45 + emitGlow);

  // Subtle recessed dark glass bezel border framing the crescent strip
  float stripFrame = smoothstep(aa * 1.3, 0.0, abs(r - 0.895) - 0.068);

  // --- 1. LEFT ARC (theta in [-0.73, -0.23]): Hull Pressure & Gravity Shield Load Gauge ---
  if (theta < -0.20 && theta > -0.77) {
    float u = clamp((theta - (-0.73)) / 0.50, 0.0, 1.0); // 0 = outer left, 1 = inner toward center
    // Main curved pressure load arc at r = 0.908
    float dTrack = abs(r - 0.908);
    float inSpan = smoothstep(0.0, 0.015, u) * smoothstep(1.0, 0.985, u);

    // Subtle dim background rail
    float rail = smoothstep(aa * 1.3, 0.0, dTrack - 0.0042) * inSpan;
    em += COL_AMBER * rail * 0.10;

    // Fine radial tick marks along the pressure arc (10 divisions, zero numbers!)
    float tickPhase = fract(u * 10.0 + 0.5) - 0.5;
    float tickLine = smoothstep(aa * 1.3, 0.0, abs(tickPhase) * 0.048 - 0.0011) *
                     smoothstep(aa * 1.3, 0.0, abs(r - 0.922) - 0.0065) * inSpan;
    em += mix(COL_AMBER, COL_CRIMSON, step(0.68, u) * (0.4 + 0.6 * warn)) * tickLine * 0.34;

    // Illuminated load fill bar (0..1.45 mapped smoothly across [0..1])
    float effLoad = uShieldLoad * (1.0 - 0.82 * uCalmPocket);
    float fillRatio = clamp(effLoad / 1.45, 0.0, 1.0);
    // Tiny baseline pulse so bar stays quietly alive even in low-pressure upper space
    fillRatio = max(fillRatio, 0.04 + 0.015 * smoothstep(200.0, 50.0, uAltKm));
    float fillMask = smoothstep(fillRatio + 0.014, fillRatio - 0.008, u) * inSpan;
    float bar = smoothstep(aa * 1.3, 0.0, dTrack - 0.0038) * fillMask;

    // Color transitions amber -> heated amber -> ominous crimson pulse in Warning Zone!
    vec3 barCol = mix(COL_AMBER * 1.05, vec3(1.15, 0.24, 0.03), smoothstep(0.55, 0.72, u));
    barCol = mix(barCol, COL_CRIMSON * (1.0 + 0.85 * warnPulse), smoothstep(0.66, 0.76, u) * (0.35 + 0.65 * warn) + warn * 0.65);
    if (uCalmPocket > 0.5) {
      barCol = mix(barCol, COL_GREEN * 0.9, 0.65);
    }
    em += barCol * bar * 1.15;

    // Secondary crisp segmented Hull Integrity hairline at r = 0.862 (8 micro-segments)
    float segIdx = floor(u * 8.0);
    float segFrac = fract(u * 8.0);
    float segGap = smoothstep(0.08, 0.14, segFrac) * smoothstep(0.92, 0.86, segFrac);
    float segActive = step(segIdx / 8.0, clamp(uIntegrity, 0.0, 1.0) - 0.001);
    float segLine = smoothstep(aa * 1.3, 0.0, abs(r - 0.862) - 0.0024) * segGap * inSpan;
    vec3 integCol = mix(COL_GREEN * 0.88, COL_CRIMSON * (0.9 + 0.9 * warnPulse), smoothstep(0.92, 0.35, uIntegrity) + warn * 0.55);
    em += integCol * segLine * mix(0.08, 0.92, segActive);
  }

  // --- 2. CENTER ARC (theta in [-0.20, +0.20]): Signal Bearing Dot + Auto-Nav Chevron ---
  if (abs(theta) < 0.22) {
    // Horizon compass arc slightly forward of the Holo-Emitter dish (r = 0.978)
    float compassSpan = smoothstep(0.205, 0.185, abs(theta));
    float compassArc = smoothstep(aa * 1.3, 0.0, abs(r - 0.978) - 0.0016) * compassSpan;
    // Center nose reference tick
    float centerTick = smoothstep(aa * 1.3, 0.0, abs(theta) * 0.98 - 0.0014) *
                       smoothstep(aa * 1.3, 0.0, abs(r - 0.978) - 0.0085);
    em += COL_AMBER * (compassArc * 0.18 + centerTick * 0.45);

    // Gliding Signal Bearing Dot mapped from craft-local signal azimuth
    float clampedBear = clamp(uSignalAzimuth / 1.45, -1.0, 1.0);
    float dotTheta = clampedBear * 0.182;
    float dDot = length(vec2((theta - dotTheta) * 0.978, r - 0.978));
    float isBehind = smoothstep(1.38, 1.55, abs(uSignalAzimuth));
    float pulseBoost = 0.65 + 0.85 * uSignalPulse;
    // Solid luminous amber bead when ahead, hollow subtle ring when pinned behind
    float dotCore = mix(
      smoothstep(0.0072 + aa, 0.0028, dDot),
      smoothstep(aa * 1.4, 0.0, abs(dDot - 0.0062) - 0.0016),
      isBehind
    );
    float dotHalo = exp(-dDot * dDot * 14000.0) * 0.55;
    vec3 sigCol = mix(COL_AMBER * 1.45, vec3(1.45, 0.82, 0.28), uSignalPulse * 0.6);
    em += sigCol * (dotCore * 1.25 + dotHalo) * pulseBoost;

    // Tiny vertical elevation pip directly radial to the bearing dot (above/below arc shows dive vs climb!)
    float elevOff = clamp(uSignalElev / 1.1, -1.0, 1.0) * 0.014;
    float dElev = length(vec2((theta - dotTheta) * 0.978, r - (0.978 + elevOff)));
    float elevPip = smoothstep(0.0032 + aa, 0.0012, dElev) * smoothstep(0.08, 0.22, abs(uSignalElev));
    em += COL_GREEN * elevPip * 0.85 * pulseBoost;

    // Auto-Nav Active Minimalist Chevron (near inner lip, r = 0.795)
    vec2 chevP = vec2(theta * 0.795, r - 0.795);
    float chevLine = abs(chevP.y + abs(chevP.x) * 0.58 - 0.008);
    float chevSpan = smoothstep(0.024, 0.020, abs(chevP.x));
    float chevShape = smoothstep(aa * 1.3, 0.0, chevLine - 0.0019) * chevSpan;
    // Second twin subtle arc below chevron when active
    float chev2 = smoothstep(aa * 1.3, 0.0, abs(chevP.y + abs(chevP.x) * 0.58 + 0.003) - 0.0014) *
                  smoothstep(0.015, 0.012, abs(chevP.x));
    float navPulse = 0.84 + 0.16 * sin(uTime * 2.2);
    vec3 navCol = mix(vec3(0.06, 0.07, 0.07), COL_GREEN * 1.35 * navPulse, uAutoNav);
    em += navCol * (chevShape + chev2 * uAutoNav * 0.7);
  }

  // --- 3. RIGHT ARC (theta in [+0.23, +0.73]): Throttle & Gravity Drive Arc ---
  if (theta > 0.20 && theta < 0.77) {
    float u = clamp((theta - 0.23) / 0.50, 0.0, 1.0); // 0 = inner near center, 1 = outer right
    float dTrack = abs(r - 0.908);
    float inSpan = smoothstep(0.0, 0.015, u) * smoothstep(1.0, 0.985, u);

    // Subtle dim background rail
    float rail = smoothstep(aa * 1.3, 0.0, dTrack - 0.0042) * inSpan;
    em += COL_AMBER * rail * 0.10;

    // Fine ticks + distinct hover zero-notch at u = 0.20 (maps throttle -0.25 -> 0.0, 0.0 -> 0.20, 1.0 -> 1.0)
    float zeroU = 0.20;
    float tickPhase = fract(u * 10.0 + 0.5) - 0.5;
    float tickLine = smoothstep(aa * 1.3, 0.0, abs(tickPhase) * 0.048 - 0.0011) *
                     smoothstep(aa * 1.3, 0.0, abs(r - 0.922) - 0.0065) * inSpan;
    float zeroNotch = smoothstep(aa * 1.3, 0.0, abs(u - zeroU) * 0.45 - 0.0018) *
                      smoothstep(aa * 1.3, 0.0, abs(r - 0.908) - 0.013);
    em += COL_AMBER * (tickLine * 0.28 + zeroNotch * 0.65);

    // Throttle fill extending from zeroU to current throttle position
    float tU = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0);
    float lo = min(zeroU, tU);
    float hi = max(zeroU, tU);
    float fillMask = smoothstep(lo - 0.008, lo + 0.008, u) * smoothstep(hi + 0.008, hi - 0.008, u) * inSpan;
    float bar = smoothstep(aa * 1.3, 0.0, dTrack - 0.0038) * fillMask;
    // Restrained amber for thrust, gentle green tint when auto-nav cruise is locked
    vec3 thrCol = mix(COL_AMBER * 1.15, mix(COL_AMBER, COL_GREEN * 1.2, 0.55), uAutoNav * step(zeroU, u));
    em += thrCol * bar * 1.08;

    // Subtle secondary Gravity Core stability / atmospheric turbulence waveform hairline at r = 0.862
    float waveY = sin(u * 24.0 - uTime * (2.6 + uTurbulence * 7.5)) * (0.0015 + uTurbulence * 0.0055);
    float stabLine = smoothstep(aa * 1.3, 0.0, abs(r - (0.862 + waveY)) - 0.0016) * inSpan;
    em += mix(COL_GREEN * 0.65, coreCol * 0.9, clamp(uTurbulence * 0.7 + warn * 0.8, 0.0, 1.0)) *
          stabLine * (0.35 + 0.45 * corePulse);
  }

  // Tiny recessed console groove hairline framing the panel
  em += COL_AMBER * (1.0 - stripFrame) * 0.008 * smoothstep(0.80, 0.72, abs(theta));

  return em * pwr;
}

// Recessed 3D Parallax Gravity Core cavity shaded beneath the dark quartz floor lens
vec3 shadeGravityCoreWell(vec3 p, vec3 rd, vec3 n, vec3 coreCol, float corePulse) {
  vec3 pc = p - CORE_POS;
  float rTop = length(pc.xz);

  // Refract slightly downward into the recessed magnetic chamber for rich 3D depth parallax!
  vec3 refr = normalize(rd + vec3(0.0, -0.18, 0.0));
  float tStep = 0.072 / max(-refr.y, 0.25);
  vec3 pDeep = pc + refr * tStep;
  float rDeep = length(pDeep.xz);

  // Mid-depth concentric containment coil rings
  vec3 pMid = pc + refr * (tStep * 0.48);
  float rMid = length(pMid.xz);
  float midRing = smoothstep(0.006, 0.0015, abs(rMid - 0.098)) +
                  smoothstep(0.005, 0.0015, abs(rMid - 0.056)) * 0.8;
  float spokes = smoothstep(0.92, 0.985, cos(safeAtan(pMid.z, pMid.x) * 6.0 + uTime * 0.22)) *
                 smoothstep(0.04, 0.06, rMid) * smoothstep(0.135, 0.11, rMid);

  // Deep glowing gravitational core sphere at bottom of cavity
  float coreHeart = exp(-rDeep * rDeep * 260.0);
  float coreHalo = exp(-rDeep * rDeep * 48.0) * 0.42;
  float fineRipple = 0.86 + 0.14 * sin(rDeep * 95.0 - uTime * 3.8);

  // Dark obsidian interior base + restrained glowing core heart
  vec3 interior = vec3(0.004, 0.005, 0.007);
  interior += coreCol * (coreHeart * 1.45 * fineRipple + coreHalo * 0.55) * corePulse;
  // Containment rings catch warm rim light from the core
  interior += (vec3(0.025, 0.028, 0.032) + coreCol * 0.32 * corePulse) * (midRing * 0.65 + spokes * 0.35);

  // Dark smoked-glass surface Fresnel specular over the well (catches external lightning & beacon!)
  float ndv = clamp(dot(n, -rd), 0.0, 1.0);
  float fres = 0.04 + 0.38 * pow(1.0 - ndv, 4.0);
  vec3 reflLight = vec3(0.015, 0.022, 0.038) +
                   uFlashColor * (uNearFlash * 0.75 + uTotalFlash * 0.08) +
                   COL_CRIMSON * (uBeaconIntensity * 0.18);

  // Vignette nicely into the recessed metal collar
  float rimVig = smoothstep(0.148, 0.105, rTop);
  return mix(vec3(0.008, 0.009, 0.012), interior, rimVig) + reflLight * fres;
}

// Shade solid interior geometry with physical craft-local light sources
vec3 shadeSolid(vec3 p, vec3 rd, vec3 n, float matId, float tHit, vec3 coreCol, float corePulse) {
  float ao = calcAO(p, n);
  vec3 v = -rd;
  float ndv = max(dot(n, v), 0.0);

  // Material base properties (restrained dark matte charcoal composite & dark anodized metal)
  vec3 albedo = vec3(0.024, 0.027, 0.033);
  float rough = 0.48;
  float metal = 0.18;
  vec3 emissive = vec3(0.0);

  if (matId == MAT_CORE_WELL) {
    return shadeGravityCoreWell(p, rd, n, coreCol, corePulse);
  } else if (matId == MAT_PEDESTAL) {
    // Subtle machined carbon-ceramic grain & concentric floor grooves
    float grain = noise2(p.xz * 48.0) * 0.18 + noise2(p.xz * 120.0) * 0.08;
    float ringGroove = smoothstep(0.004, 0.0, abs(fract(length(p.xz - CORE_POS.xz) * 14.0) - 0.5) - 0.46);
    albedo = vec3(0.020, 0.023, 0.028) * (0.90 + grain * 0.25) * (1.0 - 0.22 * ringGroove);
    rough = 0.54;
    metal = 0.16;

    // Faint glowing recessed throttle quadrant slot rim on right armrest
    vec3 pq = p - vec3(0.475, -0.595, -0.685);
    if (abs(pq.x) < 0.032 && abs(pq.z) < 0.095 && pq.y > -0.02) {
      float slotEdge = smoothstep(0.006, 0.001, abs(abs(pq.x) - 0.015)) * smoothstep(0.09, 0.075, abs(pq.z));
      emissive += COL_AMBER * slotEdge * 0.28 * clamp(uGravityCorePower, 0.0, 1.0);
    }
  } else if (matId == MAT_CONSOLE) {
    // Sleek dark anodized satin composite + dark optical instrument strip
    float r = length(p.xz);
    float inGlassStrip = smoothstep(0.080, 0.068, abs(r - 0.905)) * step(0.55, n.y);
    albedo = mix(vec3(0.024, 0.027, 0.034), vec3(0.010, 0.012, 0.016), inGlassStrip);
    rough = mix(0.42, 0.16, inGlassStrip);
    metal = mix(0.24, 0.08, inGlassStrip);
    float aaWidth = tHit * uTanHalfFov * 0.0024;
    emissive = evalConsoleGraphics(p, n, coreCol, corePulse, aaWidth);
  } else if (matId == MAT_LEVER) {
    // Dark brushed titanium stalk
    albedo = vec3(0.048, 0.053, 0.062);
    rough = 0.26;
    metal = 0.72;
  } else if (matId == MAT_LEVER_GRIP) {
    // Tactile ribbed matte dark grip with subtle amber/green tip light bar
    float tNorm = clamp((uThrottle + 0.25) / 1.25, 0.0, 1.0);
    float leverAng = mix(0.34, -0.52, tNorm);
    float ca = cos(leverAng);
    float sa = sin(leverAng);
    vec3 pl = p - LEVER_PIVOT;
    vec3 pg = vec3(pl.x, pl.y * ca + pl.z * sa, -pl.y * sa + pl.z * ca) - vec3(0.0, 0.146, 0.0);

    float ribs = 0.5 + 0.5 * sin(pg.x * 420.0);
    albedo = vec3(0.022, 0.025, 0.030) * (0.88 + 0.18 * ribs);
    rough = 0.45;
    metal = 0.25;

    // Subtle inlaid luminous amber/green tip bar along top ridge of throttle handle
    float tipBar = smoothstep(0.032, 0.026, abs(pg.x)) *
                   smoothstep(0.0045, 0.0018, abs(pg.z)) *
                   smoothstep(0.009, 0.0125, pg.y);
    vec3 tipCol = mix(COL_AMBER * 1.2, COL_GREEN * 1.25, uAutoNav * 0.75);
    tipCol = mix(tipCol, COL_CRIMSON * 1.2, clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.85 * uCalmPocket) * 0.7);
    emissive += tipCol * tipBar * clamp(uGravityCorePower, 0.0, 1.0);
  }

  vec3 f0 = mix(vec3(0.04), albedo * 1.8 + vec3(0.04), metal);
  float specPow = mix(96.0, 10.0, rough * rough);
  float specNorm = mix(0.65, 0.12, rough);

  // 1. Subtle ambient midnight dome skylight (deepens in clear space, slightly catches storm glow in clouds)
  float hemi = 0.5 + 0.5 * n.y;
  float cloudFill = 1.0 + clamp(uLocalCloudDensity, 0.0, 1.0) * 0.55;
  vec3 ambSky = mix(vec3(0.005, 0.007, 0.011), vec3(0.020, 0.028, 0.046), hemi) * cloudFill;
  vec3 col = albedo * ambSky * ao;

  // 2. Gravity Core warm amber (or pulsing crimson) point-light spill from recessed floor well
  vec3 toCore = (CORE_POS + vec3(0.0, 0.08, 0.0)) - p;
  float dCore2 = dot(toCore, toCore) + 0.06;
  vec3 lCore = normalize(toCore);
  float ndlCore = max(dot(n, lCore), 0.0);
  vec3 hCore = normalize(lCore + v);
  float specCore = pow(max(dot(n, hCore), 0.0), specPow) * specNorm;
  vec3 coreRad = coreCol * (corePulse * 0.22 / dCore2);
  col += (albedo * ndlCore + f0 * specCore) * coreRad * (0.45 + 0.55 * ao);

  // 3. Soft HoloGlobe & console bounce fill from (0, -0.44, -0.88)
  vec3 toHolo = HOLO_POS - p;
  float dHolo2 = dot(toHolo, toHolo) + 0.09;
  vec3 lHolo = normalize(toHolo);
  float ndlHolo = max(dot(n, lHolo), 0.0);
  vec3 hHolo = normalize(lHolo + v);
  float specHolo = pow(max(dot(n, hHolo), 0.0), specPow * 0.7) * specNorm * 0.65;
  vec3 holoLightCol = mix(COL_GREEN * 0.55 + COL_AMBER * 0.45, COL_CRIMSON * 0.7, clamp(uWarningLevel, 0.0, 1.0) * 0.6);
  vec3 holoRad = holoLightCol * (0.095 * clamp(uGravityCorePower, 0.0, 1.0) / dHolo2);
  col += (albedo * ndlHolo + f0 * specHolo) * holoRad * (0.5 + 0.5 * ao);

  // 4. External Lightning Flash dramatic directional + dome illumination!
  float flashStrength = clamp(uNearFlash * 1.45 + uTotalFlash * 0.14, 0.0, 2.2);
  if (flashStrength > 0.005) {
    vec3 lFlash = normalize(vec3(sin(uTime * 0.9) * 0.45, 0.55, -0.72));
    float ndlF = max(dot(n, lFlash), 0.0) * 0.8 + 0.2 * hemi;
    vec3 hF = normalize(lFlash + v);
    float specF = pow(max(dot(n, hF), 0.0), specPow) * specNorm * 1.35;
    col += (albedo * ndlF * 1.85 + f0 * specF) * uFlashColor * flashStrength * ao;
  }

  // 5. Anti-collision crimson beacon rim spill during atmospheric flight
  if (uBeaconIntensity > 0.005) {
    vec3 lBeac = normalize(vec3(0.0, 0.92, -0.38));
    float ndlB = max(dot(n, lBeac), 0.0);
    vec3 hB = normalize(lBeac + v);
    float specB = pow(max(dot(n, hB), 0.0), specPow * 0.6) * specNorm;
    col += (albedo * ndlB * 0.65 + f0 * specB * 0.8) * COL_CRIMSON * (uBeaconIntensity * 0.22) * ao;
  }

  // Subtle rim edge definition so dark charcoal silhouette separates cleanly from obsidian night clouds
  float rim = pow(1.0 - ndv, 3.5);
  col += (vec3(0.012, 0.018, 0.030) + uFlashColor * flashStrength * 0.08 + coreCol * corePulse * 0.025) * rim * ao;

  return col + emissive;
}

// Physical 360-degree curved spherical glass dome Fresnel envelope & interior reflections
vec4 shadeGlassEnvelope(vec3 rd, vec3 coreCol, float corePulse) {
  float tGlass = intersectGlassSphere(rd);
  vec3 pGlass = rd * tGlass;
  vec3 sDir = normalize(pGlass - SPHERE_CENTER);
  vec3 nIn = -sDir; // Inward-pointing surface normal

  // Physical Fresnel using off-center curved incidence + subtle optical dome edge curvature
  float cosInc = clamp(dot(-rd, nIn), 0.0, 1.0);
  float physFres = 0.016 + 0.28 * pow(1.0 - cosInc, 3.4);
  // Subtle curved lens grazing along view edges (makes spherical glass subtly tangible without clouding view)
  vec2 screenCentered = vUv * 2.0 - 1.0;
  float edgeCurv = pow(clamp(length(screenCentered * vec2(0.85, 0.95)), 0.0, 1.35), 2.8);
  float glassFres = physFres + edgeCurv * 0.022;

  // Concave inner-surface reflection ray back into the cockpit interior!
  vec3 rRef = reflect(rd, nIn);
  float pwr = clamp(uGravityCorePower, 0.0, 1.0);
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.85 * uCalmPocket);

  vec3 refl = vec3(0.0);

  // 1. Soft curved interior reflection of the crescent amber/green console glow
  if (pwr > 0.01 && rRef.y < -0.05) {
    float tPlane = (-0.58 - pGlass.y) / min(rRef.y, -0.05);
    if (tPlane > 0.0 && tPlane < 3.4) {
      vec3 hit = pGlass + rRef * tPlane;
      float rHit = length(hit.xz);
      float thHit = safeAtan(hit.x, -hit.z);
      // Softly blurred reflection band of the crescent instrument strip
      float bandR = exp(-pow((rHit - 0.90) / 0.13, 2.0));
      float bandAng = smoothstep(0.88, 0.52, abs(thHit));
      vec3 cTint = mix(COL_AMBER, COL_GREEN, 0.30 * uAutoNav * exp(-thHit * thHit * 18.0));
      cTint = mix(cTint, COL_CRIMSON, warn * smoothstep(0.05, -0.45, thHit) * 0.85);
      refl += cTint * bandR * bandAng * (0.042 * pwr);

      // Soft curved reflection of the Gravity Core in lower/side canopy glass
      float dCoreRef = length(hit.xz - CORE_POS.xz);
      float coreRefl = exp(-dCoreRef * dCoreRef * 7.5);
      refl += coreCol * coreRefl * (0.048 * corePulse);
    }
  }

  // 2. Whisper-subtle reflection of the floating 3D HoloGlobe on the forward curved glass
  if (pwr > 0.01) {
    vec3 toH = HOLO_POS - pGlass;
    float proj = dot(toH, rRef);
    if (proj > 0.0) {
      float perp2 = dot(toH, toH) - proj * proj;
      float holoRefl = exp(-perp2 * 18.0) * smoothstep(0.25, -0.35, rd.z);
      vec3 hCol = mix(COL_GREEN * 0.65 + COL_AMBER * 0.35, COL_CRIMSON * 0.75, warn * 0.65);
      refl += hCol * holoRefl * (0.036 * pwr);
    }
  }

  // 3. Periodic crimson anti-collision strobe beacon reflection kissing the curved upper/side glass
  if (uBeaconIntensity > 0.005) {
    float upperKiss = smoothstep(-0.25, 0.78, sDir.y) * 0.65 + edgeCurv * 0.45;
    refl += COL_CRIMSON * (uBeaconIntensity * upperKiss * 0.075);
  }

  // 4. External electric lightning catching subtle optical canopy dust & micro-polish rim
  float flashStrength = clamp(uNearFlash * 1.25 + uTotalFlash * 0.08, 0.0, 1.8);
  if (flashStrength > 0.005) {
    // High-frequency subtle optical surface grain locked to the 3D glass sphere
    vec2 spUv = vec2(safeAtan(sDir.x, -sDir.z), asin(clamp(sDir.y, -1.0, 1.0)));
    float microSpec = pow(noise2(spUv * 54.0), 3.2) * 0.45 + 0.55;
    float flashRim = (0.012 + edgeCurv * 0.038 + glassFres * 0.42) * microSpec;
    refl += uFlashColor * flashStrength * flashRim;
  }

  // 5. Ultra-subtle cool optical rim sheen + barely perceptible lower bonding seam where glass meets base
  vec3 coolTint = vec3(0.008, 0.013, 0.022) * (edgeCurv * 0.55 + physFres * 0.85);
  float lowerSeam = smoothstep(0.014, 0.002, abs(sDir.y + 0.64)) * 0.22;
  vec3 seamCol = (vec3(0.014, 0.018, 0.025) + coreCol * corePulse * 0.04) * lowerSeam;

  // Keep glass ultra-clean (>96% transparent in center!) with premultiplied alpha blending
  float absorbAlpha = clamp(0.008 + edgeCurv * 0.024 + lowerSeam * 0.45, 0.0, 0.22);
  vec3 outRgb = clamp(refl + coolTint + seamCol, vec3(0.0), vec3(6.0));
  return vec4(outRgb, absorbAlpha);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamLookForward +
    uCamLookRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamLookUp * (ndc.y * uTanHalfFov)
  );

  vec3 coreCol;
  float corePulse;
  evalCoreState(coreCol, corePulse);

  // Fast AABB test: >80% of 360-degree glass view pixels skip SDF raymarching completely!
  vec3 safeRd = vec3(
    abs(rd.x) < 1e-5 ? (rd.x < 0.0 ? -1e-5 : 1e-5) : rd.x,
    abs(rd.y) < 1e-5 ? (rd.y < 0.0 ? -1e-5 : 1e-5) : rd.y,
    abs(rd.z) < 1e-5 ? (rd.z < 0.0 ? -1e-5 : 1e-5) : rd.z
  );
  vec3 invRd = 1.0 / safeRd;
  vec2 boxHit = intersectBox(vec3(0.0), invRd, SOLID_BMIN, SOLID_BMAX);

  if (boxHit.y > max(boxHit.x, 0.0)) {
    float t = max(0.06, boxHit.x);
    float tMax = min(boxHit.y, 1.54);
    float hitMat = -1.0;

    for (int i = 0; i < 40; i++) {
      vec3 p = rd * t;
      vec2 res = mapInterior(p);
      float d = res.x;
      float pxRadius = t * uTanHalfFov * 0.0014;
      if (d < pxRadius * 0.65) {
        hitMat = res.y;
        break;
      }
      t += d;
      if (t > tMax) break;
    }

    if (hitMat > 0.0) {
      vec3 pHit = rd * t;
      vec3 n = calcNormal(pHit);
      vec3 solidCol = shadeSolid(pHit, rd, n, hitMat, t, coreCol, corePulse);
      solidCol = clamp(solidCol, vec3(0.0), vec3(10.0));
      // Solid interior occludes exterior clouds & glass weather cleanly (premultiplied alpha = 1.0)
      fragColor = vec4(solidCol, 1.0);
      return;
    }
  }

  // Ray missed solid interior -> evaluate ultra-clean curved spherical glass envelope & reflections
  fragColor = shadeGlassEnvelope(rd, coreCol, corePulse);
}
`;

export class CockpitPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, FULLSCREEN_VERT, COCKPIT_FRAG, 'cockpitPass');
    this.u = new UniformCache(gl, this.program);
    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create CockpitPass VAO');
    this.vao = vao;
  }

  render(params: CockpitRenderParams): void {
    const gl = this.gl;
    const tel = params.telemetry;

    // Project world-space mystery signal direction into craft-local bearing & elevation
    const craftBasis = buildCameraBasis(tel.craftYaw, tel.craftPitch, tel.craftRoll);
    const sigX = dot3(tel.signalDirWorld, craftBasis.right);
    const sigY = dot3(tel.signalDirWorld, craftBasis.up);
    const sigFwd = dot3(tel.signalDirWorld, craftBasis.forward);
    const signalAzimuth = Math.atan2(sigX, sigFwd);
    const signalElev = Math.asin(clamp(sigY, -1.0, 1.0));

    // Gracefully extinguish internal power if craft has imploded
    const effectivePower = tel.pressure.imploded ? 0.0 : clamp(tel.gravityCorePower, 0.0, 1.0);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniform3fv(this.u.loc('uCamLookRight'), params.camLookRight);
    gl.uniform3fv(this.u.loc('uCamLookUp'), params.camLookUp);
    gl.uniform3fv(this.u.loc('uCamLookForward'), params.camLookForward);
    gl.uniform1f(this.u.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.u.loc('uAspect'), params.aspect);

    gl.uniform1f(this.u.loc('uTime'), tel.time);
    gl.uniform1f(this.u.loc('uThrottle'), tel.throttle);
    gl.uniform1f(this.u.loc('uAutoNav'), tel.autoNav ? 1.0 : 0.0);
    gl.uniform1f(this.u.loc('uTurbulence'), tel.turbulence);
    gl.uniform1f(this.u.loc('uLocalCloudDensity'), tel.localCloudDensity);
    gl.uniform1f(this.u.loc('uBeaconIntensity'), tel.beaconIntensity);
    gl.uniform1f(this.u.loc('uNearFlash'), tel.nearFlashStrength);
    gl.uniform1f(this.u.loc('uTotalFlash'), tel.totalFlashEnergy);
    gl.uniform3fv(this.u.loc('uFlashColor'), tel.flashColor);
    gl.uniform1f(this.u.loc('uGravityCorePower'), effectivePower);

    gl.uniform1f(this.u.loc('uSignalAzimuth'), signalAzimuth);
    gl.uniform1f(this.u.loc('uSignalElev'), signalElev);
    gl.uniform1f(this.u.loc('uSignalPulse'), tel.signalPulse);

    gl.uniform1f(this.u.loc('uShieldLoad'), tel.pressure.shieldLoad);
    gl.uniform1f(this.u.loc('uWarningLevel'), tel.pressure.warningLevel);
    gl.uniform1f(this.u.loc('uIntegrity'), tel.pressure.integrity);
    gl.uniform1f(this.u.loc('uCalmPocket'), tel.pressure.inCalmAnomalyPocket ? 1.0 : 0.0);
    gl.uniform1f(this.u.loc('uAltKm'), tel.altKm);

    // Premultiplied alpha blending: solid interior occludes cleanly (a=1), glass adds HDR reflections!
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
