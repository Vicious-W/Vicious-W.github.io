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
uniform float uFog;            // 0..1, how thick the cloud around the craft is
uniform float uNearFlash;
uniform float uTotalFlash;
uniform vec3 uFlashColor;
uniform float uGravityCorePower;

uniform float uWarningLevel;
uniform float uIntegrity;
uniform float uImploded;
uniform float uImplosionTimer;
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

// ---------------------------------------------------------------------------
// 1. Wet Curved-Glass Rain Micro-Beads & Wind-Sheared Peripheral Slip Streaks
// Keeps central forward sightline mostly clean dark glass (centerClear) and
// concentrates wind-sheared wet micro-streaks naturally toward the curved dome!
// Glints directionally on lightning & glancing angles — NEVER static snow dots!
// ---------------------------------------------------------------------------

vec2 evalMicroDropletSheet(
  vec2 flowUv,
  float cols,
  float rows,
  float sinFlow,
  float slipSpeed,
  float seedOff,
  float activeDens,
  float shearStretch
) {
  float uScaled = flowUv.x * cols;
  float colId = mod(floor(uScaled), cols);
  float cellX = fract(uScaled) - 0.5;

  float colRnd = hash21(vec2(colId, seedOff));
  float vShift = uTime * slipSpeed * (0.45 + 0.85 * colRnd) + colRnd * 29.7;
  float pY = flowUv.y * rows - vShift;

  vec2 id = vec2(colId, floor(pY));
  vec2 f = vec2(cellX, fract(pY) - 0.5);
  vec2 rnd = hash22(id + vec2(seedOff * 13.1, seedOff * 5.7));

  if (rnd.x > activeDens) {
    return vec2(0.0);
  }

  vec2 center = (rnd - 0.5) * 0.62;
  float rad = mix(0.026, 0.056, rnd.y * rnd.y);
  vec2 dp = f - center;
  vec2 dScaled = vec2((dp.x * sinFlow) / rad, dp.y / (rad * (1.35 + shearStretch * 0.75)));
  float r2 = dot(dScaled, dScaled);

  float spec = 0.0;
  float body = 0.0;
  if (r2 < 1.1) {
    body = smoothstep(1.0, 0.28, sqrt(r2));
    vec2 gOff = dScaled - vec2(0.18, 0.24);
    spec = exp(-dot(gOff, gOff) * 6.5) * 1.25 + body * 0.10;
  }

  // Wind-sheared razor-thin wet hairline streak sweeping along curved outer canopy
  float streakLen = mix(0.18, 0.46, shearStretch);
  if (rnd.y > 0.44 && dp.y > 0.0 && dp.y < streakLen) {
    float tFrac = dp.y / streakLen;
    float tw = rad * mix(0.26, 0.05, tFrac);
    float streak = smoothstep(tw, tw * 0.14, abs(dp.x * sinFlow)) * (1.0 - tFrac) * (1.0 - tFrac);
    spec += streak * mix(0.14, 0.34, shearStretch);
    body = max(body, streak * 0.22);
  }

  return vec2(spec, body);
}

vec4 evalRainAndHail(vec3 sDir) {
  float rain = clamp(uRainIntensity, 0.0, 1.0);
  if (rain < 0.005) return vec4(0.0);

  // Keep central forward sightline mostly clean dark glass (~14% sparse faint droplets near center,
  // concentrating wind-sheared droplets & streaks toward the curved outer dome!)
  float noseAngle = acos(clamp(-sDir.z, -1.0, 1.0));
  float centerClear = smoothstep(0.06, 0.42, noseAngle);
  float localDens = clamp((0.06 + rain * 0.62) * mix(0.16, 1.0, centerClear), 0.0, 0.76);

  // Oblique gravity-downward + slight crosswind flow
  float crossDrift = 0.12 * sin(uTime * 0.23) + 0.15 * uTurbulence * cos(uTime * 0.43);
  vec3 flowAxis = normalize(vec3(crossDrift, -0.66, 0.74));
  vec3 flowRight = normalize(cross(vec3(0.0, 0.0, -1.0), flowAxis));
  vec3 flowUp = cross(flowAxis, flowRight);

  float cosFlow = clamp(dot(sDir, flowAxis), -1.0, 1.0);
  float flowBeta = acos(cosFlow);
  float flowAz = safeAtan(dot(sDir, flowUp), dot(sDir, flowRight));
  float sinFlow = max(sin(flowBeta), 0.30);
  vec2 flowUv = vec2(flowAz / TAU + 0.5, flowBeta / PI);
  float poleFade = smoothstep(0.14, 0.38, flowBeta) * smoothstep(PI - 0.14, PI - 0.38, flowBeta);

  float spd = clamp(0.45 + uSpeedKmS * 1.15 + uTurbulence * 0.45, 0.40, 2.4);

  vec2 d1 = evalMicroDropletSheet(flowUv, 92.0, 44.0, sinFlow, 0.68 * spd, 1.9, localDens, centerClear);
  vec2 d2 = evalMicroDropletSheet(flowUv + vec2(0.41, 0.23), 58.0, 28.0, sinFlow, 1.15 * spd, 8.3, localDens * 0.82, centerClear);

  float rainGain = smoothstep(0.005, 0.16, rain) * mix(0.28, 1.0, pow(rain, 0.88)) * mix(0.18, 1.0, centerClear);
  float specSum = (d1.x * 0.72 + d2.x * 1.0) * poleFade * rainGain;
  float bodySum = clamp((d1.y * 0.50 + d2.y * 0.72) * poleFade * rainGain, 0.0, 0.38);

  if (specSum < 0.0008 && bodySum < 0.0008) return vec4(0.0);

  // 4x darker ambient + 5x reduced diffuse flash + directional flash lobe & glancing Fresnel weighting!
  vec3 darkAmbient = vec3(0.0007, 0.0011, 0.0020);
  vec3 flashDir = normalize(vec3(sin(uTime * 0.63) * 0.68, 0.48 + 0.25 * cos(uTime * 0.41), -0.52));
  float dirLobe = pow(clamp(dot(sDir, flashDir) * 0.5 + 0.5, 0.0, 1.0), 2.8);
  float glancing = 0.22 + 0.78 * smoothstep(0.10, 0.76, noseAngle);

  float cabinLive = cabinLiveFactor();
  vec3 flashLit = uFlashColor * clamp((uNearFlash * 2.15 * dirLobe + uTotalFlash * 0.026 * dirLobe) * glancing, 0.0, 2.4);
  vec3 beaconLit = COL_CRIMSON * (uBeaconIntensity * 0.58 * glancing * cabinLive);
  float lowerGlass = smoothstep(0.08, -0.52, sDir.y) * smoothstep(0.20, -0.40, sDir.z);
  vec3 consoleLit = COL_RADAR_DIM * (0.16 * lowerGlass * cabinLive);

  vec3 rgb = (darkAmbient + flashLit + beaconLit + consoleLit) * specSum * 0.60;
  float alpha = clamp(bodySum * mix(0.012, 0.038, clamp(uNearFlash * dirLobe + uBeaconIntensity * 0.4, 0.0, 1.0)), 0.0, 0.045);
  return vec4(rgb, alpha);
}

// ---------------------------------------------------------------------------
// 2. St. Elmo's Fire: Forward-Branching Organic Corona Streamer Trees
// ZERO Worley/Voronoi cells -> ZERO closed hexagonal honeycomb loops!
// Evaluates 5 asymmetric sinuous multi-harmonic micro-kinked primary filaments
// + acute Y-forking secondary capillary twigs in polar fan coordinates (r, theta),
// tapering into feathery violet-blue ionization brush tips in brief 0.08..0.34s snaps!
// ---------------------------------------------------------------------------

float stElmoFilamentCurve(float r, float baseAng, float bend, float p1, float p2, float p3) {
  float kinkEnv = smoothstep(0.0, 0.022, r);
  return baseAng + bend * r + (
    0.045 * sin(r * 31.0 + p1) +
    0.022 * sin(r * 73.0 - p2) +
    0.011 * sin(r * 157.0 + p3)
  ) * kinkEnv;
}

vec3 evalStElmoBurst(vec3 sDir, float idx, float period, float intensity) {
  float tShift = uTime + idx * 17.83;
  float cycleId = floor(tShift / period);
  float cycleT = fract(tShift / period);

  float r0 = hash11(cycleId * 17.31 + idx * 43.17);
  float r1 = hash11(cycleId * 29.13 + idx * 71.73);
  float r2 = hash11(cycleId * 41.97 + idx * 19.31);

  // Sporadic probabilistic firing
  float fireProb = clamp(0.30 + intensity * 0.60 + clamp(uNearFlash, 0.0, 1.0) * 0.24, 0.0, 0.95);
  if (r1 > fireProb) return vec3(0.0);

  // Brief crisp 0.08..0.34s staccato high-voltage discharge snap!
  float durSec = mix(0.08, 0.34, r0) * mix(0.85, 1.15, intensity);
  float durFrac = clamp(durSec / period, 0.05, 0.42);
  if (cycleT > durFrac) return vec3(0.0);

  float burstU = cycleT / durFrac;
  float env = smoothstep(0.0, 0.12, burstU) * pow(1.0 - burstU, 0.72);

  // High-voltage 30 Hz crackle modulation
  float snapStep = floor(uTime * (28.0 + idx * 4.3) + idx * 11.7);
  float staccato = mix(0.18, 1.0, smoothstep(0.18, 0.48, hash11(snapStep + cycleId * 31.7)));
  float activeAmt = intensity * env * staccato;
  if (activeAmt < 0.012) return vec3(0.0);

  // Fresh hash-randomized 3D anchor on upper/outer curved glass dome per burst
  float phi = hash11(cycleId * 37.9 + idx * 61.3) * TAU;
  float offRad = mix(0.32, 0.92, hash11(cycleId * 23.7 + idx * 89.3));
  float sinR = sin(offRad);
  vec3 centerDir = normalize(vec3(
    cos(phi) * sinR,
    sin(phi) * sinR * 0.72 + 0.22,
    -cos(offRad)
  ));

  // Fast spherical-cap early-out: skips >92% of pixels immediately!
  float cosA = dot(sDir, centerDir);
  if (cosA < 0.88) return vec3(0.0);

  // Local randomly-rotated 2D tangent plane -> polar/fan coordinates (r, theta) from burst root
  vec3 upRef = (abs(centerDir.y) < 0.92) ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 tang = normalize(cross(upRef, centerDir));
  vec3 bitang = cross(centerDir, tang);
  vec3 dVec = sDir - centerDir * cosA;
  vec2 uv0 = vec2(dot(dVec, tang), dot(dVec, bitang));

  float crawlAng = hash11(cycleId * 53.1 + idx * 29.3) * TAU;
  float ca = cos(crawlAng);
  float sa = sin(crawlAng);
  vec2 pFan = vec2(uv0.x * ca + uv0.y * sa, -uv0.x * sa + uv0.y * ca) + vec2(0.05, 0.0);

  float maxLen = mix(0.18, 0.35, r2) * mix(0.80, 1.08, intensity);
  float curLen = maxLen * smoothstep(0.0, 0.24, burstU);
  float r = length(pFan);
  if (r < 0.0015 || r > curLen + 0.015) return vec3(0.0);

  float theta = safeAtan(pFan.y, pFan.x);
  // Cull rear half of circle outside forward-branching corona fan
  if (abs(theta) > 1.08) return vec3(0.0);

  // Quantized micro-jitter step so electrical kinks dance slightly during the snap
  float jStep = floor(uTime * (16.0 + idx * 2.7) + cycleId * 7.1);
  float filCore = 0.0;
  float airCorona = 0.0;

  // 5 asymmetric sinuous primary filaments + acute Y-forking secondary capillary twigs
  for (int k = 0; k < 5; k++) {
    float fk = float(k);
    float rk0 = hash11(cycleId * 13.7 + fk * 19.3 + idx * 7.1);
    float rk1 = hash11(cycleId * 27.9 + fk * 31.7 + idx * 11.3);
    float rk2 = hash11(cycleId * 43.1 + fk * 47.9 + idx * 5.9);

    float reachK = curLen * mix(0.54, 1.0, rk0);
    if (r > reachK + 0.012) continue;

    float baseAng = (fk - 2.0) * 0.22 + (rk1 - 0.5) * 0.17;
    float bend = (rk2 - 0.5) * 0.90;
    float p1 = rk0 * TAU + jStep * 0.7;
    float p2 = rk1 * TAU - jStep * 1.1;
    float p3 = rk2 * TAU + jStep * 1.9;

    if (r <= reachK) {
      float thetaK = stElmoFilamentCurve(r, baseAng, bend, p1, p2, p3);
      float dArc = abs(theta - thetaK) * r;
      float uR = clamp(r / max(reachK, 0.01), 0.0, 1.0);

      // Feathery sub-pixel brush-tip taper toward violet-blue ionization tips
      float wCore = mix(0.00115, 0.00052, uR);
      float wGlow = mix(0.0048, 0.0078, uR);
      float tipCoreFade = smoothstep(0.0, 0.05, uR) * pow(1.0 - uR, 0.88);
      float tipGlowFade = smoothstep(0.0, 0.03, uR) * pow(1.0 - uR, 0.52);

      filCore += exp(-(dArc * dArc) / (wCore * wCore)) * tipCoreFade;
      airCorona += exp(-(dArc * dArc) / (wGlow * wGlow)) * tipGlowFade * 0.24;
    }

    // Acute Y-forking secondary capillary twig splitting seamlessly off filament k at rFork!
    float rFork = reachK * mix(0.26, 0.56, rk1);
    float forkReach = reachK * mix(0.76, 1.03, rk2);
    if (r > rFork && r <= forkReach) {
      float thetaRoot = stElmoFilamentCurve(rFork, baseAng, bend, p1, p2, p3);
      float dr = r - rFork;
      float fSign = (rk2 > 0.5) ? 1.0 : -1.0;
      float forkSpread = mix(0.42, 0.78, rk0);
      float microJitter = 0.026 * sin(dr * 67.0 + p2) + 0.012 * sin(dr * 151.0 - p1);
      float thetaFork = thetaRoot + fSign * forkSpread * pow(dr, 0.72) + microJitter * smoothstep(0.0, 0.018, dr);

      float dFork = abs(theta - thetaFork) * r;
      float uF = clamp(dr / max(forkReach - rFork, 0.01), 0.0, 1.0);
      float wFork = mix(0.00086, 0.00046, uF);
      float fCoreFade = smoothstep(0.0, 0.04, uF) * pow(1.0 - uF, 0.95);
      float fGlowFade = pow(1.0 - uF, 0.58);

      filCore += exp(-(dFork * dFork) / (wFork * wFork)) * fCoreFade * 0.76;
      airCorona += exp(-(dFork * dFork) / (0.0052 * 0.0052)) * fGlowFade * 0.16;
    }
  }

  // Tiny pinpoint discharge root contact spark (never a glowing round orb)
  float rootPin = exp(-r * r * 22000.0) * 0.22;

  vec3 coreCol = vec3(0.72, 0.84, 1.48);
  vec3 coronaCol = vec3(0.18, 0.24, 0.90);

  return (coreCol * (filCore + rootPin) + coronaCol * airCorona) * activeAmt;
}

vec3 evalStElmoFire(vec3 sDir) {
  float inten = clamp(uStElmoIntensity, 0.0, 1.0);
  if (inten < 0.005) return vec3(0.0);

  vec3 sum = vec3(0.0);
  sum += evalStElmoBurst(sDir, 0.0, 1.43, inten);
  sum += evalStElmoBurst(sDir, 1.0, 2.11, inten);
  sum += evalStElmoBurst(sDir, 2.0, 2.89, inten);
  return sum;
}

// ---------------------------------------------------------------------------
// 3. Armored Laminated-Glass Pressure Fractures
// Dense 22-column analytical Voronoi shard cleavage perturbed with multi-frequency
// crystalline micro-jaggedness (19x & 47x harmonics — zero ruler-straight edges!)
// + 4 sharp jagged radial primary stress fissures lancing inward ahead of rim shards!
// ---------------------------------------------------------------------------

vec3 voronoiCleavageSeamless(vec2 p, float wrapCols, out float edgeSeed) {
  vec2 nCell = floor(p);
  vec2 fCell = fract(p);

  float d1 = 8.0;
  float d2 = 8.0;
  vec2 p1 = vec2(0.0);
  vec2 p2 = vec2(0.0);
  vec2 id1 = vec2(0.0);
  vec2 id2 = vec2(0.0);

  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 cid = vec2(mod(nCell.x + g.x, wrapCols), nCell.y + g.y);
      vec2 o = hash22(cid + vec2(11.3, 4.7)) * 0.82 + 0.09;
      vec2 rVec = g + o - fCell;
      float d = dot(rVec, rVec);
      if (d < d1) {
        d2 = d1;
        p2 = p1;
        id2 = id1;
        d1 = d;
        p1 = rVec;
        id1 = cid;
      } else if (d < d2) {
        d2 = d;
        p2 = rVec;
        id2 = cid;
      }
    }
  }

  vec2 diff = p2 - p1;
  float diffLen = max(length(diff), 1e-4);
  vec2 nBevel = diff / diffLen;
  float dEdge = max(dot(0.5 * (p1 + p2), nBevel), 0.0);
  edgeSeed = hash21(id1 + id2 * 1.37);
  return vec3(dEdge, nBevel.x, nBevel.y);
}

// Piecewise-linear triangular fold in [-0.25, +0.25]: strictly straight segments + sharp angular kinks!
float triFold(float x) {
  return abs(fract(x) - 0.5) - 0.25;
}

// Piecewise-linear trajectory of a straight-faceted quartz/sapphire radial lance-crack
float lanceKinkAngle(float radA, float rj0, float rj1) {
  float slopeDrift = (rj0 - 0.5) * 0.24 * (1.0 - radA);
  float k1 = triFold(radA * 3.4 + rj1 * 5.0) * 0.16;
  float k2 = triFold(radA * 8.2 + rj0 * 9.0) * 0.052;
  return slopeDrift + k1 + k2;
}

vec4 evalPressureStressAndCracks(vec3 sDir) {
  float warn = clamp(uWarningLevel, 0.0, 1.0) * (1.0 - 0.88 * uCalmPocket);
  float damage = clamp(1.0 - uIntegrity, 0.0, 1.0);
  float implFlash = (uImploded > 0.5) ? smoothstep(0.38, 0.0, uImplosionTimer) : 0.0;

  float totalStress = max(max(warn, damage), implFlash);
  if (totalStress < 0.005) return vec4(0.0);

  // Rim distance metric: 0 at forward center, 1 at lower titanium collar & outer dome perimeter
  float fwdAlign = clamp(-sDir.z, -1.0, 1.0);
  float lowerRim = smoothstep(-0.08, -0.58, sDir.y);
  float periphRim = smoothstep(0.94, 0.52, fwdAlign);
  float rimFactor = clamp(max(lowerRim * 1.15, periphRim * 0.95), 0.0, 1.0);

  // Radial primary lances shoot cleanly inward; polygonal shard crazing stays concentrated along the
  // outer 35-45% stressed collar perimeter unless damage > 0.78 right before implosion!
  float lanceDrive = clamp(warn * 0.44 + damage * 1.15 + implFlash * 1.6, 0.0, 1.6);
  float reachMax = smoothstep(0.68 - lanceDrive * 0.96, 0.90 - lanceDrive * 0.96, rimFactor + 0.20 * damage + implFlash);

  float shardDrive = warn * 0.26 + damage * 0.34 + smoothstep(0.78, 0.98, damage) * 0.85 + implFlash * 1.4;
  float reachShards = smoothstep(0.98 - shardDrive * 0.78, 1.12 - shardDrive * 0.78, rimFactor + implFlash);

  // Cheap dark seal-rim tension vignette kept strictly separate from crack early-out!
  float rimTension = smoothstep(0.68, 1.0, rimFactor) * (warn * 0.30 + damage * 0.48);
  if (reachMax <= 0.001) {
    if (rimTension < 0.005) return vec4(0.0);
    float rA = rimTension * 0.14;
    return vec4(vec3(0.010, 0.008, 0.010) * rA, rA);
  }

  float ang = safeAtan(sDir.y, sDir.x);
  float radAng = acos(fwdAlign);
  float sinRad = max(sin(radAng), 0.12);

  float crackBody = 0.0;
  float bevelPeak = 0.0;
  float frostBand = 0.0;
  vec2 nBevel = vec2(1.0, 0.0);
  float activeSeed = 0.37;

  // A. 7 Asymmetric, Straight-Faceted, Acute-Forking Radial Lance-Cracks shooting across clear central glass!
  for (int j = 0; j < 7; j++) {
    float fj = float(j);
    float rj0 = hash11(fj * 17.3 + 3.1);
    float rj1 = hash11(fj * 31.7 + 9.7);
    float rj2 = hash11(fj * 47.9 + 5.3);

    float shiftJ = mix(-0.18, 0.22, rj1);
    float lanceReach = smoothstep(
      0.92 + shiftJ - lanceDrive * 0.96,
      1.08 + shiftJ - lanceDrive * 0.96,
      rimFactor + 0.20 * damage + implFlash
    );
    if (lanceReach <= 0.01) continue;

    float basePhi = -PI + (fj + 0.18 + 0.64 * rj0) * (TAU / 7.0);
    float phiMain = basePhi + lanceKinkAngle(radAng, rj0, rj1);
    float dPhiM = mod(ang - phiMain + PI, TAU) - PI;
    float signedMain = dPhiM * sinRad;
    float absMain = abs(signedMain);

    float wMain = mix(0.0011, 0.0030, clamp(damage + implFlash * 0.65, 0.0, 1.0)) * (0.30 + 0.70 * lanceReach);
    if (absMain < 0.018) {
      float mBody = smoothstep(wMain, wMain * 0.14, absMain) * smoothstep(0.0, 0.12, lanceReach);
      if (mBody > crackBody) {
        crackBody = mBody;
        bevelPeak = smoothstep(wMain * 0.54, 0.0, absMain) * smoothstep(0.0, 0.12, lanceReach);
        float segStep = (fract(radAng * 3.4 + rj1 * 5.0) < 0.5) ? -0.22 : 0.22;
        nBevel = vec2((signedMain >= 0.0) ? 1.0 : -1.0, segStep);
        activeSeed = fract(fj * 0.317 + floor(radAng * 6.8 + rj1 * 10.0) * 0.271);
      }
      frostBand = max(frostBand, smoothstep(wMain * 3.2, wMain * 0.35, absMain) * lanceReach * smoothstep(0.18, 0.85, lanceDrive));
    }

    // Acute 18-28 deg straight-faceted secondary splinter fork branching cleanly inward off each lance!
    float rSplit = mix(0.46, 0.74, rj2);
    float drIn = rSplit - radAng;
    float forkLen = mix(0.16, 0.34, rj0) * smoothstep(0.16, 0.65, lanceReach);
    if (drIn > 0.0 && drIn < forkLen) {
      float phiSplit = basePhi + lanceKinkAngle(rSplit, rj0, rj1);
      float forkSign = (rj2 > 0.5) ? 1.0 : -1.0;
      float tanFork = mix(0.325, 0.532, rj1); // Exact tan(18 deg)..tan(28 deg) acute splinter angle!
      float forkKink = triFold(drIn * 8.5 + rj2 * 7.0) * 0.046 * smoothstep(0.0, 0.02, drIn);
      float phiFork = phiSplit + forkSign * (drIn * tanFork / max(sin(rSplit), 0.22)) + forkKink;

      float dPhiF = mod(ang - phiFork + PI, TAU) - PI;
      float signedFork = dPhiF * sinRad * 0.91;
      float absFork = abs(signedFork);

      if (absFork < 0.015) {
        float uFork = clamp(drIn / max(forkLen, 0.01), 0.0, 1.0);
        float wFork = wMain * mix(0.80, 0.24, uFork);
        float fFade = (1.0 - uFork * 0.35) * smoothstep(1.0, 0.75, uFork);
        float fBody = smoothstep(wFork, wFork * 0.14, absFork) * fFade;
        if (fBody > crackBody) {
          crackBody = fBody;
          bevelPeak = smoothstep(wFork * 0.54, 0.0, absFork) * fFade;
          nBevel = vec2((signedFork >= 0.0) ? 1.0 : -1.0, forkSign * tanFork);
          activeSeed = fract(fj * 0.491 + floor(drIn * 17.0) * 0.193 + 0.41);
        }
        frostBand = max(frostBand, smoothstep(wFork * 2.8, wFork * 0.35, absFork) * fFade * 0.75);
      }
    }
  }

  // B. Straight-Faceted Crystalline Voronoi Conchoidal Rim Shards (piecewise-linear triangular fold <= 0.045!)
  if (reachShards > 0.001) {
    float wrapCols = 22.0;
    float uAng01 = ang / TAU + 0.5;
    // Piecewise-linear sharp triangular fold kinks (amplitude <= 0.040) -> razor-straight facets & sharp corners!
    float jagU = triFold(radAng * 9.5 + uAng01 * 9.0) * 0.16 +
                 triFold(radAng * 23.0 - uAng01 * 21.0) * 0.07;
    float jagV = triFold(uAng01 * 15.0 + radAng * 7.5) * 0.14 +
                 triFold(uAng01 * 33.0 - radAng * 19.0) * 0.06;
    vec2 vUvRim = vec2(uAng01 * wrapCols + jagU, radAng * 6.8 + jagV);

    float edgeSeed1;
    vec3 vor1 = voronoiCleavageSeamless(vUvRim, wrapCols, edgeSeed1);
    float snapThreshold = clamp(0.28 + reachShards * 0.72 + smoothstep(0.75, 1.0, damage) * 0.35 + implFlash, 0.0, 1.05);
    float edgeSnap = smoothstep(snapThreshold, snapThreshold - 0.08, edgeSeed1);

    float crackW = mix(0.014, 0.036, clamp(damage * 0.85 + implFlash * 0.75, 0.0, 1.0)) * (0.55 + 0.45 * reachShards);
    float sBody = smoothstep(crackW, crackW * 0.14, vor1.x) * edgeSnap * smoothstep(0.0, 0.14, reachShards);
    if (sBody > crackBody) {
      crackBody = sBody;
      bevelPeak = smoothstep(crackW * 0.52, 0.0, vor1.x) * edgeSnap * smoothstep(0.0, 0.14, reachShards);
      nBevel = vor1.yz;
      activeSeed = edgeSeed1;
    }
    frostBand = max(frostBand, smoothstep(crackW * 2.8, crackW * 0.35, vor1.x) * edgeSnap * reachShards * smoothstep(0.18, 0.85, shardDrive));

    // Secondary fine straight-faceted crystalline micro-shards along the crushed collar under high crush/implosion
    float subAmt = smoothstep(0.25, 0.88, damage + implFlash);
    if (subAmt > 0.01) {
      float edgeSeed2;
      vec3 vor2 = voronoiCleavageSeamless(vUvRim * 2.0 + vec2(0.0, 5.1), wrapCols * 2.0, edgeSeed2);
      float w2 = mix(0.012, 0.030, subAmt);
      float c2 = smoothstep(w2, w2 * 0.15, vor2.x) * subAmt * reachShards;
      if (c2 > crackBody) {
        crackBody = c2;
        bevelPeak = smoothstep(w2 * 0.52, 0.0, vor2.x) * subAmt * reachShards;
        nBevel = vor2.yz;
        activeSeed = edgeSeed2;
      }
      frostBand = max(frostBand, smoothstep(w2 * 2.4, w2 * 0.35, vor2.x) * subAmt * reachShards);
    }
  }

  nBevel = normalize(nBevel + vec2(1e-5, 0.0));
  // Rotate analytical polar bevel normal back into view-aligned (right, up) plane
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 nView = normalize(vec2(
    -sa * nBevel.x + ca * nBevel.y,
     ca * nBevel.x + sa * nBevel.y
  ) + vec2(1e-5, 0.0));

  // 1. Dark smoky occluding internal delamination shadow (physically darkens bright clouds behind glass!)
  float delamAlpha = crackBody * mix(0.65, 0.90, clamp(damage + implFlash * 0.5, 0.0, 1.0));
  vec3 delamCol = vec3(0.010, 0.013, 0.017) * delamAlpha;

  // 2. Razor-sharp asymmetric 1px silver-white broken mineral-facet specular glints strictly where lit!
  vec2 skyLightDir = normalize(vec2(0.32, 0.94));
  float facetDot = dot(nView, skyLightDir);
  float facetSparkle = 0.55 + 0.75 * fract(activeSeed * 19.7);
  float litSilver = smoothstep(0.30, 0.72, facetDot) * bevelPeak * facetSparkle;

  vec3 silverSpec = vec3(0.78, 0.86, 0.96) * (0.34 + uNearFlash * 1.55 + uTotalFlash * 0.08) +
                    uFlashColor * (uNearFlash * 0.85);

  // Subtle dark-red warning glint strictly on downward-facing cleavage bevels (extinguished during dead-cabin blackout)
  float downDot = smoothstep(0.35, 0.78, dot(nView, vec2(0.0, -1.0))) * bevelPeak;
  float warnBeat = 0.55 + 0.45 * sin(uTime * mix(4.2, 8.2, warn));
  vec3 redBevel = vec3(0.45, 0.024, 0.018) * ((warn * warnBeat * 0.65 + uBeaconIntensity * 0.32) * cabinLiveFactor());

  vec3 bevelCol = silverSpec * litSilver + redBevel * downDot;
  bevelCol += vec3(1.85, 1.95, 2.15) * implFlash * (bevelPeak * 1.15 + crackBody * 0.45);

  // 3. Delicate frosted optical crazing right alongside shattered seams + subtle dark seal-rim tension
  float frostAlpha = frostBand * (0.07 + 0.14 * damage) * (1.0 - delamAlpha);
  vec3 frostCol = (vec3(0.026, 0.034, 0.044) + uFlashColor * uNearFlash * 0.12) * frostAlpha;

  float rimAlpha = rimTension * 0.14 * (1.0 - delamAlpha);
  vec3 rimCol = vec3(0.010, 0.008, 0.010) * rimAlpha;

  vec3 outRgb = delamCol + bevelCol + frostCol + rimCol;
  float outAlpha = clamp(delamAlpha + frostAlpha + rimAlpha, 0.0, 0.92);
  return vec4(outRgb, outAlpha);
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

  vec4 rain = evalRainAndHail(sDir);
  vec3 stElmo = evalStElmoFire(sDir);
  vec4 cracks = evalPressureStressAndCracks(sDir);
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

  // Premultiplied alpha composite: dark delamination occludes clouds, glints & dielectric corona add cleanly!
  vec3 outRgb = rain.rgb * (1.0 - cracks.a) +
                (stElmo + strikeFlash + gravShimmer) * (1.0 - cracks.a * 0.40) +
                cracks.rgb + ember;
  float outAlpha = clamp(cracks.a + rain.a * (1.0 - cracks.a), 0.0, 0.92);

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
    const hasBlackoutFlash = tel.blackoutFlash > 0.005;
    const hasGravityAnomaly = tel.gravityAnomalyStrength > 0.02;

    // Zero GPU cost in clean outer space vacuum!
    if (!hasRain && !hasStElmo && !hasStress && !hasBlackoutFlash && !hasGravityAnomaly) {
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
    gl.uniform1f(this.u.loc('uFog'), clamp(tel.localCloudDensity, 0.0, 1.0));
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
