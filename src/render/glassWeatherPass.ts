// 3D craft-local spherical glass surface weather & hull-stress renderer.
// Renders into Linear HDR RGBA16F (pre-bloom & ACES tonemap) right BEFORE CockpitPass,
// so opaque interior geometry cleanly occludes glass weather behind the floor pedestal.
// All phenomena are anchored in 3D spherical dome coordinates matching CockpitPass so
// looking 360 degrees keeps rain streaks, St. Elmo's fire, and fractures locked to the glass:
// - Ammonia/water rain rivulets & transient ice hail impacts (zero in deep space)
// - Razor-thin, high-frequency branching electric lavender/violet-blue St. Elmo's Fire tendrils
// - Overpressure optical stress birefringence & rim-creeping hairline glass fractures -> shatter

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { clamp } from '../core/math';
import { CockpitRenderParams, GLASS_SPHERE_CENTER, GLASS_SPHERE_RADIUS } from './cockpitPass';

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
uniform float uStElmoIntensity;
uniform float uBeaconIntensity;
uniform float uNearFlash;
uniform float uTotalFlash;
uniform vec3 uFlashColor;
uniform float uGravityCorePower;

uniform float uWarningLevel;
uniform float uIntegrity;
uniform float uImploded;
uniform float uImplosionTimer;
uniform float uCalmPocket;

const vec3 SPHERE_CENTER = vec3(${GLASS_SPHERE_CENTER[0].toFixed(3)}, ${GLASS_SPHERE_CENTER[1].toFixed(3)}, ${GLASS_SPHERE_CENTER[2].toFixed(3)});
const float SPHERE_R = ${GLASS_SPHERE_RADIUS.toFixed(3)};

const float PI = 3.14159265;
const float TAU = 6.28318530;

const vec3 COL_AMBER = vec3(0.82, 0.28, 0.036);
const vec3 COL_CRIMSON = vec3(1.45, 0.045, 0.025);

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

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

// Sharp triangular wave for jagged electrostatic & glass-cleavage paths
float triWave(float x) {
  return abs(fract(x) - 0.5) * 4.0 - 1.0;
}

float safeAtan(float y, float x) {
  return (abs(x) + abs(y) < 1e-6) ? 0.0 : atan(y, x);
}

float intersectGlassSphere(vec3 rd) {
  vec3 oc = -SPHERE_CENTER;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - SPHERE_R * SPHERE_R;
  float disc = max(0.0, b * b - c);
  return -b + sqrt(disc);
}

// ---------------------------------------------------------------------------
// 1. Ammonia / Water Rain Rivulets & Ice Hail Streaks locked to 3D Glass Sphere
// ---------------------------------------------------------------------------

// Seamless meridian airflow streak sheet wrapping cleanly around azim in [-PI, PI]
// Uses sin(beta) physical-width correction so rivulets stay crisp millimeter-scale everywhere on the 1.56m dome!
vec2 evalMeridianRainLayer(
  float azim,
  float beta,
  float sinB,
  float cols,
  float rowScale,
  float speed,
  float seedOffset,
  float rainDens
) {
  // Seamless wrap across [-PI, PI] using exact integer column count
  float uWrap = (azim / TAU + 0.5) * cols;
  float colId = mod(floor(uWrap), cols);
  float cellX = fract(uWrap) - 0.5;

  float colRnd = hash21(vec2(colId, seedOffset));
  float colRnd2 = hash21(vec2(colId + 17.3, seedOffset * 1.7));

  // Sparse activation scaled smoothly by rainIntensity so light rain stays delicate & sparse
  if (colRnd > clamp(0.14 + rainDens * 0.78, 0.0, 0.94)) {
    return vec2(0.0);
  }

  // Subtle organic wind meander along each meridian
  float meander = sin(beta * 13.0 + colRnd * TAU + uTime * 0.65) * 0.13 +
                  sin(beta * 29.0 + colRnd2 * TAU) * 0.045;
  float xLocal = cellX - (colRnd2 - 0.5) * 0.44 - meander;
  // Convert column-fraction into true physical angular distance across the glass sphere
  float xPhys = xLocal * (TAU / cols) * sinB;

  // Sweep rearward along increasing beta (nose beta=0 -> sides beta=PI/2 -> rear beta=PI)
  float flowRate = speed * (0.68 + 0.64 * colRnd2);
  float vCoord = beta * rowScale - uTime * flowRate + colRnd * 19.7;
  float rowId = floor(vCoord);
  float cellY = fract(vCoord); // 0 = rear of cell, 1 = leading front of cell

  float dropRnd = hash21(vec2(colId + rowId * 31.7, seedOffset + 5.1));
  if (dropRnd > clamp(0.10 + rainDens * 0.78, 0.0, 0.90)) {
    return vec2(0.0);
  }

  // Droplet head sits near leading edge with organic slip-stick variation (~4mm wide x ~8mm long)
  float headPos = 0.80 + 0.07 * sin(uTime * 2.4 + dropRnd * TAU);
  float dyPhys = (cellY - headPos) / rowScale;
  float headRadX = 0.0029 + dropRnd * 0.0012;
  float headRadY = headRadX * 2.0;
  vec2 headNorm = vec2(xPhys / headRadX, dyPhys / headRadY);
  float rHead = length(headNorm);

  // Translucent glassy teardrop rim + pinpoint refractive highlight
  float headDrop = smoothstep(1.0, 0.24, rHead);
  float headRim = smoothstep(1.0, 0.72, rHead) * smoothstep(0.32, 0.78, rHead);
  vec2 glintOff = headNorm - vec2(0.24, 0.28);
  float headGlint = exp(-dot(glintOff, glintOff) * 9.5);

  // Delicate translucent wet trail tapering smoothly rearward behind the droplet head
  float behind = clamp((headPos - cellY) / 0.74, 0.0, 1.0);
  float isBehind = step(cellY, headPos);
  float trailW = mix(0.0018, 0.00055, behind);
  float trailRibbon = smoothstep(trailW, trailW * 0.20, abs(xPhys)) *
                      pow(1.0 - behind, 2.2) * isBehind;

  // Tiny leftover micro-beads clinging to the wet wake
  float wakePhase = fract(cellY * 8.0 + dropRnd * 11.0) - 0.5;
  float wakeDist = length(vec2(xPhys / 0.0017, wakePhase / 0.16));
  float wakeBead = smoothstep(1.0, 0.28, wakeDist) * (1.0 - behind) * isBehind * 0.36;

  float spec = headGlint * 1.45 + headRim * 0.42 + headDrop * 0.16 + trailRibbon * 0.26 + wakeBead * 0.38;
  float body = clamp(headDrop * 0.55 + trailRibbon * 0.22 + wakeBead * 0.20, 0.0, 1.0);
  return vec2(spec, body);
}

// Forward stagnation nose beaded droplets & crisp transient ice-hail impacts
vec2 evalNoseRainAndHail(vec3 sDir, float beta, float rainDens) {
  float noseMask = smoothstep(0.68, 0.18, beta);
  if (noseMask < 0.002) return vec2(0.0);

  // Smooth tangent projection around forward nose (-Z)
  vec2 uv = sDir.xy / (0.42 + max(0.0, -sDir.z));
  float rNose = length(uv);

  // Radially creeping beaded droplets impacted near the nose (~3-6mm physical droplets)
  vec2 radialDir = (rNose > 1e-4) ? (uv / rNose) : vec2(1.0, 0.0);
  vec2 pBead = uv * 28.0 - radialDir * (uTime * (0.36 + uSpeedKmS * 0.55));
  vec2 id = floor(pBead);
  vec2 f = fract(pBead) - 0.5;
  vec2 rnd = hash22(id);

  float beadSpec = 0.0;
  float beadBody = 0.0;
  if (rnd.x < 0.16 + rainDens * 0.56) {
    vec2 center = (rnd - 0.5) * 0.62;
    float d = length(f - center);
    float rad = mix(0.040, 0.085, rnd.y);
    float drop = smoothstep(rad, rad * 0.26, d);
    float rim = smoothstep(rad, rad * 0.68, d) * smoothstep(rad * 0.30, rad * 0.72, d);
    vec2 gOff = (f - center) / max(rad, 0.01) - vec2(0.24, 0.28);
    float glint = exp(-dot(gOff, gOff) * 9.5);
    beadSpec += (drop * 0.18 + rim * 0.38 + glint * 1.25) * noseMask;
    beadBody += drop * 0.45 * noseMask;
  }

  // Transient crystalline ice-hail impacts (sharp fleeting pings at moderate-high storm density!)
  float hailAmt = smoothstep(0.24, 0.85, rainDens) * (0.45 + 0.55 * uTurbulence);
  if (hailAmt > 0.02) {
    vec2 pHail = uv * 13.5;
    vec2 hid = floor(pHail);
    vec2 hf = fract(pHail) - 0.5;
    float tBucket = floor(uTime * 3.8 + hash21(hid) * 7.0);
    float tFrac = fract(uTime * 3.8 + hash21(hid) * 7.0);
    vec2 hrnd = hash22(hid + vec2(tBucket * 13.7, tBucket * 5.3));

    if (hrnd.x < hailAmt * 0.22 && tFrac < 0.45) {
      float life = 1.0 - tFrac / 0.45;
      vec2 hc = (hrnd - 0.5) * 0.68;
      vec2 dp = hf - hc;
      float hd = length(dp);
      // Tiny ice crystal impact core + subtle expanding splash ring
      float iceDot = smoothstep(0.032, 0.005, hd) * life;
      float ringR = 0.016 + (1.0 - life) * 0.10;
      float splashRing = smoothstep(0.012, 0.002, abs(hd - ringR)) * life * life * 0.72;
      beadSpec += (iceDot * 1.75 + splashRing * 0.85) * noseMask;
      beadBody += iceDot * 0.35 * noseMask;
    }
  }

  return vec2(beadSpec, beadBody);
}

vec4 evalRainAndHail(vec3 sDir) {
  float rain = clamp(uRainIntensity, 0.0, 1.0);
  if (rain < 0.005) return vec4(0.0);

  float beta = acos(clamp(-sDir.z, -1.0, 1.0)); // 0 at nose (-Z), PI at rear (+Z)
  float sinB = max(sin(beta), 0.25);
  float azim = safeAtan(sDir.y, sDir.x);

  // Airflow shear sweeps droplets rearward around the curved dome
  float speedFactor = clamp(0.55 + uSpeedKmS * 1.65 + uTurbulence * 0.45, 0.45, 2.8);
  float streakMask = smoothstep(0.08, 0.36, beta) * smoothstep(3.04, 2.66, beta);

  vec2 m1 = vec2(0.0);
  vec2 m2 = vec2(0.0);
  if (streakMask > 0.002) {
    m1 = evalMeridianRainLayer(azim, beta, sinB, 34.0, 3.8, 1.35 * speedFactor, 1.3, rain);
    m2 = evalMeridianRainLayer(azim + 0.09, beta, sinB, 58.0, 5.6, 1.85 * speedFactor, 9.7, rain * 0.85);
  }
  vec2 nose = evalNoseRainAndHail(sDir, beta, rain);

  // Scale rain visibility progressively across 0..1 so light drizzle (0.3) stays delicate & glassy
  float rainGain = smoothstep(0.005, 0.12, rain) * mix(0.32, 1.0, pow(rain, 0.85));
  float totalSpec = ((m1.x * 0.95 + m2.x * 0.62) * streakMask + nose.x) * rainGain;
  float totalBody = clamp(((m1.y * 0.72 + m2.y * 0.44) * streakMask + nose.y) * rain, 0.0, 0.55);

  if (totalSpec < 0.001 && totalBody < 0.001) return vec4(0.0);

  // Physical light-reactive wet glass: whisper-subtle in darkness, gleaming crisply on lightning & beacon!
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.85 * uCalmPocket);
  vec3 ambientWet = vec3(0.013, 0.020, 0.034);
  vec3 flashCatch = uFlashColor * clamp(uNearFlash * 2.25 + uTotalFlash * 0.20, 0.0, 2.8);
  vec3 beaconCatch = COL_CRIMSON * (uBeaconIntensity * 0.65);
  float lowerMask = smoothstep(0.24, -0.48, sDir.y) * smoothstep(0.28, -0.38, sDir.z);
  vec3 cockpitBounce = mix(COL_AMBER, COL_CRIMSON, warn) * (0.20 * lowerMask * clamp(uGravityCorePower, 0.0, 1.0));

  vec3 lightCol = ambientWet + flashCatch + beaconCatch + cockpitBounce;
  vec3 rgb = lightCol * totalSpec * 0.58;
  // Translucent clear-liquid refraction contrast (never chalky opaque streaks)
  float alpha = clamp(totalBody * 0.062, 0.0, 0.095);

  return vec4(rgb, alpha);
}

// ---------------------------------------------------------------------------
// 2. St. Elmo's Fire: Sporadic, Asymmetric, Gossamer-Thin Branching Corona Tendrils
// ---------------------------------------------------------------------------

// Crooked jagged trunk deflection along local crawl axis x (zero-pinned at x = 0)
float stElmoTrunkY(float x, float macroBend, float seed, float jitterSeed) {
  float envX = smoothstep(0.0, 0.032, x);
  return macroBend * x * x
       + triWave(x * 11.5 + seed) * 0.024 * envX
       + triWave(x * 29.0 - seed * 1.6) * 0.010 * envX
       + triWave(x * 70.0 + jitterSeed) * 0.0036 * envX;
}

// Single sporadic asynchronous discharge channel: darts & forks briefly across an
// irregular glass curve (~0.24-0.88s), then extinguishes for a beat before hopping elsewhere!
vec3 evalStElmoChannel(vec3 sDir, float chIdx, float intensity) {
  float period = 2.65 + chIdx * 0.87;
  float tShift = uTime + chIdx * 13.41;
  float cycleId = floor(tShift / period);
  float cycleT = fract(tShift / period);

  float r0 = hash11(cycleId * 17.3 + chIdx * 43.1);
  float r1 = hash11(cycleId * 29.1 + chIdx * 71.7);
  float r2 = hash11(cycleId * 41.9 + chIdx * 19.3);

  // Only fire on a fraction of cycles -> typically only 1-2 sporadic tendrils active at once!
  float fireProb = clamp(0.24 + intensity * 0.62 + uNearFlash * 0.25, 0.0, 0.94);
  if (r1 > fireProb) return vec3(0.0);

  // Brief ~0.24..0.88s crackling window within each multi-second cycle
  float durSec = mix(0.24, 0.88, r0) * mix(0.82, 1.12, intensity);
  float durFrac = clamp(durSec / period, 0.05, 0.36);
  if (cycleT > durFrac) return vec3(0.0);

  float burstU = cycleT / durFrac;
  float env = smoothstep(0.0, 0.09, burstU) * smoothstep(1.0, 0.58, burstU);

  // Erratic staccato 20-28 Hz electrostatic crackle flicker
  float snapF = floor(uTime * (20.0 + chIdx * 2.9) + chIdx * 17.3);
  float snapRnd = hash11(snapF + cycleId * 37.1);
  float staccato = mix(0.14, 1.0, smoothstep(0.18, 0.52, snapRnd));
  float activeAmt = intensity * env * staccato;
  if (activeAmt < 0.012) return vec3(0.0);

  // Fresh asymmetric origin per burst on upper/outer-mid curved glass (avoiding center bullseye & symmetry!)
  float angAround = hash11(cycleId * 31.7 + chIdx * 53.9) * TAU;
  float radOff = mix(0.34, 0.98, hash11(cycleId * 23.3 + chIdx * 89.1));
  float sinR = sin(radOff);
  float ax = cos(angAround) * sinR;
  float ay = sin(angAround) * sinR * 0.72 + 0.20;
  float az = -cos(radOff);
  vec3 anchorDir = normalize(vec3(ax, ay, az));

  float cosA = dot(sDir, anchorDir);
  if (cosA < 0.74) return vec3(0.0);

  // Local tangent orthonormal frame at the discharge origin
  vec3 upRef = (abs(anchorDir.y) < 0.92) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tang = normalize(cross(upRef, anchorDir));
  vec3 bitang = cross(anchorDir, tang);

  vec3 dVec = sDir - anchorDir * cosA;
  vec2 uv0 = vec2(dot(dVec, tang), dot(dVec, bitang));

  // Rotate tangent plane into this burst's unique asymmetric crawl direction
  float crawlAng = hash11(cycleId * 47.3 + chIdx * 29.7) * TAU;
  float ca = cos(crawlAng);
  float sa = sin(crawlAng);
  vec2 uv = vec2(uv0.x * ca + uv0.y * sa, -uv0.x * sa + uv0.y * ca);

  // Tendril darts swiftly outward along +x across 30-68 cm of curved glass
  float maxLen = mix(0.22, 0.44, r2) * mix(0.75, 1.05, intensity);
  float curLen = maxLen * smoothstep(0.0, 0.20, burstU);
  if (uv.x < -0.018 || uv.x > curLen + 0.018 || abs(uv.y) > 0.24) return vec3(0.0);

  float x = uv.x;
  float y = uv.y;

  // Macro curve fixed for the burst; fine high-frequency kinks skitter at ~10 Hz
  float macroBend = (r0 - 0.5) * 1.15;
  float pathStep = floor(uTime * (8.5 + chIdx * 1.4) + cycleId * 7.3);
  float seed = hash11(cycleId * 19.7 + chIdx * 67.1) * 35.0;
  float jSeed = hash11(pathStep + chIdx * 23.9) * 40.0;

  // 1. Main gossamer crooked trunk
  float yM = stElmoTrunkY(x, macroBend, seed, jSeed);
  float dMain = abs(y - yM);
  float mainMask = smoothstep(-0.004, 0.014, x) * smoothstep(curLen, curLen * 0.55, x);

  float wMain = mix(0.00108, 0.00058, clamp(x / max(curLen, 0.01), 0.0, 1.0));
  float coreSum = exp(-(dMain * dMain) / max(wMain * wMain, 1e-8)) * mainMask;
  float sheathSum = exp(-(dMain * dMain) / (0.0046 * 0.0046)) * mainMask * 0.26;

  // 2. Asymmetric connected Fork #1 splitting off the main trunk once the darting tip passes x1
  float x1 = maxLen * mix(0.20, 0.42, r1);
  float dir1 = (r1 > 0.5) ? 1.0 : -1.0;
  float xb1 = x - x1;
  float len1 = max(0.0, curLen - x1) * mix(0.55, 0.92, r2);
  if (len1 > 0.012 && xb1 > -0.004 && xb1 < len1) {
    float slope1 = dir1 * mix(0.36, 0.66, r0);
    float y1Start = stElmoTrunkY(x1, macroBend, seed, jSeed);
    float yF1 = y1Start + slope1 * xb1
              + triWave(xb1 * 24.0 + seed * 2.1) * 0.012 * smoothstep(0.0, 0.028, xb1)
              + triWave(xb1 * 62.0 + jSeed * 1.4) * 0.0038 * smoothstep(0.0, 0.018, xb1);
    float dF1 = abs(y - yF1) / sqrt(1.0 + slope1 * slope1);
    float f1Mask = smoothstep(-0.002, 0.008, xb1) * smoothstep(len1, len1 * 0.34, xb1);
    coreSum += exp(-(dF1 * dF1) / (0.00076 * 0.00076)) * f1Mask * 0.78;
    sheathSum += exp(-(dF1 * dF1) / (0.0034 * 0.0034)) * f1Mask * 0.18;

    // 2b. Delicate fine Twig #3 splitting off Fork #1 for natural dendritic structure
    float x3 = len1 * 0.44;
    float xb3 = xb1 - x3;
    float len3 = len1 * 0.46;
    if (len3 > 0.010 && xb3 > -0.003 && xb3 < len3) {
      float slope3 = slope1 - dir1 * 0.58;
      float y3Start = y1Start + slope1 * x3
                    + triWave(x3 * 24.0 + seed * 2.1) * 0.012 * smoothstep(0.0, 0.028, x3)
                    + triWave(x3 * 62.0 + jSeed * 1.4) * 0.0038 * smoothstep(0.0, 0.018, x3);
      float yF3 = y3Start + slope3 * xb3 + triWave(xb3 * 46.0 + jSeed) * 0.006 * smoothstep(0.0, 0.02, xb3);
      float dF3 = abs(y - yF3) / sqrt(1.0 + slope3 * slope3);
      float f3Mask = smoothstep(-0.002, 0.007, xb3) * smoothstep(len3, len3 * 0.25, xb3);
      coreSum += exp(-(dF3 * dF3) / (0.00058 * 0.00058)) * f3Mask * 0.54;
      sheathSum += exp(-(dF3 * dF3) / (0.0026 * 0.0026)) * f3Mask * 0.10;
    }
  }

  // 3. Asymmetric connected Fork #2 splitting off further along on the opposite side
  float x2 = maxLen * mix(0.46, 0.68, r2);
  float xb2 = x - x2;
  float len2 = max(0.0, curLen - x2) * mix(0.55, 0.90, r0);
  if (len2 > 0.012 && xb2 > -0.004 && xb2 < len2) {
    float slope2 = -dir1 * mix(0.32, 0.58, r2);
    float y2Start = stElmoTrunkY(x2, macroBend, seed, jSeed);
    float yF2 = y2Start + slope2 * xb2
              + triWave(xb2 * 28.0 - seed * 1.8) * 0.011 * smoothstep(0.0, 0.025, xb2)
              + triWave(xb2 * 64.0 + jSeed * 0.9) * 0.0035 * smoothstep(0.0, 0.018, xb2);
    float dF2 = abs(y - yF2) / sqrt(1.0 + slope2 * slope2);
    float f2Mask = smoothstep(-0.002, 0.008, xb2) * smoothstep(len2, len2 * 0.30, xb2);
    coreSum += exp(-(dF2 * dF2) / (0.00070 * 0.00070)) * f2Mask * 0.70;
    sheathSum += exp(-(dF2 * dF2) / (0.0032 * 0.0032)) * f2Mask * 0.15;
  }

  // Ultra-subtle pinpoint static contact needle (ZERO big round glowing orb!)
  float pinPrick = exp(-dot(uv, uv) * 32000.0) * 0.24 * smoothstep(0.0, 0.06, burstU);

  // Restrained eerie lavender-white gossamer core + delicate violet-blue corona (~0.55x brightness)
  vec3 coreCol = vec3(1.18, 0.96, 1.92);
  vec3 sheathCol = mix(vec3(0.24, 0.13, 1.05), uFlashColor * 0.65, 0.16);

  return (coreCol * (coreSum + pinPrick) + sheathCol * sheathSum) * activeAmt;
}

vec3 evalStElmoFire(vec3 sDir) {
  float inten = clamp(uStElmoIntensity, 0.0, 1.0);
  if (inten < 0.005) return vec3(0.0);

  // 5 asynchronous sporadic channels -> typically only 1-2 gossamer tendrils darting at any instant
  vec3 sum = vec3(0.0);
  sum += evalStElmoChannel(sDir, 0.0, inten);
  sum += evalStElmoChannel(sDir, 1.0, inten);
  sum += evalStElmoChannel(sDir, 2.0, inten);
  sum += evalStElmoChannel(sDir, 3.0, inten);
  sum += evalStElmoChannel(sDir, 4.0, inten);
  return sum;
}

// ---------------------------------------------------------------------------
// 3. Overpressure Optical Stress Birefringence & Rim-Creeping Glass Fractures
// ---------------------------------------------------------------------------

// Fast single-pass 3D Voronoi returning organic fracture edge distance (sqrt(d2) - sqrt(d1))
// Seamlessly locked to the 3D glass sphere with zero UV seams and fast ANGLE compilation!
float voronoiEdge3D(vec3 p) {
  vec3 n = floor(p);
  vec3 f = fract(p);

  float d1 = 8.0;
  float d2 = 8.0;

  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 o = hash33(n + g) * 0.82 + 0.09;
        vec3 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
  }
  return max(sqrt(d2) - sqrt(d1), 0.0);
}

vec4 evalPressureStressAndCracks(vec3 sDir) {
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);
  float damage = clamp(1.0 - uIntegrity, 0.0, 1.0);
  float implFlash = (uImploded > 0.5) ? smoothstep(0.40, 0.0, uImplosionTimer) : 0.0;

  float totalStress = max(max(warn, damage), implFlash);
  if (totalStress < 0.005) return vec4(0.0);

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // Rim distance metric: 0 at forward visual center, 1 near lower floor collar & outer viewing rim
  float fwdAlign = clamp(-sDir.z, -1.0, 1.0);
  float lowerRim = smoothstep(-0.08, -0.58, sDir.y);
  float periphRim = smoothstep(0.96, 0.56, fwdAlign);
  float rimFactor = clamp(max(lowerRim * 1.15, periphRim * 0.96), 0.0, 1.0);

  // 1. Subtle Photoelastic Stress Birefringence bands creeping inward from the dome rim
  if (warn > 0.01 || damage > 0.01) {
    float beat = 0.65 + 0.35 * sin(uTime * mix(3.8, 7.6, warn));
    float bandPhase = rimFactor * 14.0 + sin(safeAtan(sDir.y, sDir.x) * 4.0 + sDir.z * 5.0) * 1.4 - uTime * 0.35;
    float fringe = 0.5 + 0.5 * sin(bandPhase);
    vec3 birefCol = mix(vec3(0.32, 0.04, 0.14), vec3(0.75, 0.16, 0.05), fringe);
    birefCol = mix(birefCol, vec3(0.18, 0.14, 0.48), pow(1.0 - fringe, 3.0) * 0.45);
    float birefMask = smoothstep(0.28, 0.95, rimFactor + damage * 0.55) * (warn * 0.55 + damage * 0.75);
    col += birefCol * birefMask * beat * 0.16;
  }

  // 2. Hairline Glass Micro-Fractures creeping inward from rim -> full catastrophic shatter
  float crackDrive = clamp(warn * 0.42 + damage * 1.18 + implFlash * 1.5, 0.0, 1.5);
  // Threshold determines how far inward from the dome rim cracks have propagated
  float reachMask = smoothstep(1.08 - crackDrive * 1.02, 1.24 - crackDrive * 1.02, rimFactor + 0.24 * damage + implFlash);

  if (reachMask > 0.005) {
    // Jagged cleavage domain warp so fractures snap sharply like stressed sapphire glass
    vec3 warp = vec3(
      triWave(sDir.y * 9.5 + sDir.z * 7.2),
      triWave(sDir.z * 10.3 - sDir.x * 8.1),
      triWave(sDir.x * 8.7 + sDir.y * 9.1)
    ) * 0.075;

    float ePrimary = voronoiEdge3D(sDir * 4.4 + warp);
    float crackW1 = mix(0.0085, 0.022, clamp(damage + implFlash * 0.8, 0.0, 1.0));
    float linePrimary = smoothstep(crackW1, crackW1 * 0.18, ePrimary);
    // Razor-sharp inner specular bevel catching total internal reflection
    float glintPrimary = smoothstep(crackW1 * 0.55, 0.0, ePrimary);

    // Secondary fine spiderweb micro-shards erupting as integrity drops below 0.88!
    float subAmt = smoothstep(0.12, 0.82, damage + implFlash);
    float lineSub = 0.0;
    float glintSub = 0.0;
    if (subAmt > 0.01) {
      float eSub = voronoiEdge3D(sDir * 10.8 - warp * 1.4);
      float crackW2 = mix(0.0065, 0.018, subAmt);
      lineSub = smoothstep(crackW2, crackW2 * 0.15, eSub) * subAmt * 0.82;
      glintSub = smoothstep(crackW2 * 0.5, 0.0, eSub) * subAmt;
    }

    float crackMask = clamp((linePrimary + lineSub) * reachMask, 0.0, 1.0);
    float facetGlint = clamp((glintPrimary + glintSub) * reachMask, 0.0, 1.0);

    // Physical internal reflection along glass cleavage plane: crimson warning light + icy crystal glint
    float stressPulse = 0.55 + 0.45 * sin(uTime * mix(4.5, 9.0, warn));
    vec3 crackLit = mix(vec3(0.45, 0.52, 0.62), COL_CRIMSON * (0.75 + 0.65 * stressPulse), clamp(warn * 0.85 + damage * 0.5, 0.0, 1.0));
    crackLit += uFlashColor * (uNearFlash * 1.25 + uTotalFlash * 0.12);
    // Intense blinding crystalline white-crimson shatter burst at exact implosion instant!
    crackLit = mix(crackLit, vec3(2.8, 2.2, 2.3), implFlash * 0.85);

    col += crackLit * (crackMask * 0.55 + facetGlint * 1.15);
    // Crisp refractive cleavage darkening line along the fracture plane
    alpha = clamp(crackMask * (0.38 + 0.35 * damage + 0.25 * implFlash), 0.0, 0.82);
  }

  return vec4(col, alpha);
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

  vec4 rain = evalRainAndHail(sDir);
  vec3 stElmo = evalStElmoFire(sDir);
  vec4 cracks = evalPressureStressAndCracks(sDir);

  // Premultiplied alpha composite of all 3 physical surface phenomena
  vec3 outRgb = rain.rgb + stElmo + cracks.rgb;
  float outAlpha = clamp(rain.a + cracks.a * (1.0 - rain.a), 0.0, 0.88);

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

  render(params: CockpitRenderParams): void {
    const tel = params.telemetry;
    const hasRain = tel.rainIntensity > 0.005;
    const hasStElmo = tel.stElmoIntensity > 0.005;
    const hasStress =
      tel.pressure.warningLevel > 0.005 ||
      tel.pressure.integrity < 0.995 ||
      tel.pressure.imploded;

    // Zero GPU cost in clean outer space vacuum!
    if (!hasRain && !hasStElmo && !hasStress) {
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
    gl.uniform1f(this.u.loc('uStElmoIntensity'), clamp(tel.stElmoIntensity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uBeaconIntensity'), tel.beaconIntensity);
    gl.uniform1f(this.u.loc('uNearFlash'), tel.nearFlashStrength);
    gl.uniform1f(this.u.loc('uTotalFlash'), tel.totalFlashEnergy);
    gl.uniform3fv(this.u.loc('uFlashColor'), tel.flashColor);
    gl.uniform1f(
      this.u.loc('uGravityCorePower'),
      tel.pressure.imploded ? 0.0 : clamp(tel.gravityCorePower, 0.0, 1.0)
    );

    gl.uniform1f(this.u.loc('uWarningLevel'), clamp(tel.pressure.warningLevel, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uIntegrity'), clamp(tel.pressure.integrity, 0.0, 1.0));
    gl.uniform1f(this.u.loc('uImploded'), tel.pressure.imploded ? 1.0 : 0.0);
    gl.uniform1f(this.u.loc('uImplosionTimer'), tel.pressure.implosionTimer);
    gl.uniform1f(this.u.loc('uCalmPocket'), tel.pressure.inCalmAnomalyPocket ? 1.0 : 0.0);

    // Premultiplied alpha: St. Elmo is pure additive HDR (a=0), rain/cracks blend cleanly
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
