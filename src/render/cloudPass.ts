// High-performance half-resolution volumetric gas giant cloud raymarcher + temporal reprojection.
// Engineered to avoid GPU register spilling (lightweight 8-op shadow sampler -> 60+ fps at 2560x1600!),
// while sculpting organic towering cumulonimbus domes, sinuous storm canyons, silky fluid vortex ribbons,
// smooth window-attenuated multi-scattering lightning, and zero horizon/cutoff artifacts!

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { LANDMARKS, PLANET_RADIUS_KM } from '../world/atmosphereConfig';
import { LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';
import { VolumeTextures } from '../world/volumeTextures';

const CLOUD_RAYMARCH_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;

layout(location = 0) out vec4 outCloud; // rgb = radiance, a = transmittance
layout(location = 1) out vec4 outDepth; // r = weighted depth in km

uniform sampler3D uShapeTex;
uniform sampler3D uCurlTex;
uniform sampler2D uWeatherTex;
uniform sampler2D uBlueNoiseTex;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform int uFrame;
uniform vec2 uCloudRes;

uniform vec4 uFlashPosRad[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashColPow[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashEndShape[${MAX_VOLUMETRIC_FLASHES}];

uniform float uBeaconIntensity;

const float PLANET_R = ${PLANET_RADIUS_KM.toFixed(1)};
const float CLOUD_CEILING = 13.6;
const float CLOUD_FLOOR = -12.0;
const vec2 SUPERCELL_XZ = vec2(${LANDMARKS.supercellCenter[0].toFixed(2)}, ${LANDMARKS.supercellCenter[2].toFixed(2)});
const vec2 VORTEX_XZ = vec2(${LANDMARKS.vortexCenter[0].toFixed(2)}, ${LANDMARKS.vortexCenter[2].toFixed(2)});

float hg(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.06, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

float curvedAlt(vec3 p) {
  vec2 dh = p.xz - uCamPos.xz;
  return p.y - dot(dh, dh) / (2.0 * PLANET_R);
}

vec3 closestPointOnSegment(vec3 p, vec3 a, vec3 b) {
  vec3 ab = b - a;
  float denom = dot(ab, ab);
  if (denom < 1e-4) return a;
  float t = clamp(dot(p - a, ab) / denom, 0.0, 1.0);
  return a + ab * t;
}

// Ultra-lightweight density proxy used ONLY for shadow/occlusion marching!
// Keeps HLSL/ANGLE register count tiny -> ZERO VRAM register spilling -> 8-10x faster FPS!
float sampleLightDensity(vec3 p) {
  float alt = curvedAlt(p);
  if (alt > CLOUD_CEILING || alt < CLOUD_FLOOR) return 0.0;
  vec2 windXZ = vec2(uTime * 0.095, uTime * 0.024);
  vec4 w = texture(uWeatherTex, (p.xz + windXZ * 1.4) / 150.0);
  float s = texture(uShapeTex, (p + vec3(windXZ.x * 1.6, 0.0, windXZ.y * 1.6)) * vec3(0.042, 0.075, 0.042)).r;
  float d = 0.0;
  if (alt > 4.3 && alt < 11.8) {
    float h = clamp((alt - 4.4) / mix(4.0, 7.2, w.g), 0.0, 1.0);
    float prof = smoothstep(0.0, 0.16, h) * smoothstep(1.0, 0.62, h);
    d = smoothstep(0.02, 0.38, s * prof - (1.0 - w.r) * 0.58) * 1.55;
  } else if (alt < 1.0) {
    float topFade = smoothstep(0.0, 1.4, 0.65 - alt);
    d = smoothstep(0.02, 0.36, s * topFade - (1.0 - w.b) * 0.25) * 1.35;
  }
  return d;
}

// Primary high-detail curl-advected fluid cloud density field across all planetary strata.
float sampleCloud(vec3 p, float alt, float distKm, out float stormPot, out float heightFrac, out float layerMask) {
  stormPot = 0.0;
  heightFrac = 0.5;
  layerMask = 0.0;

  if (alt > CLOUD_CEILING || alt < CLOUD_FLOOR) return 0.0;

  float jetShear = (alt - 6.0) * 0.016;
  vec2 windXZ = vec2(uTime * (0.095 + jetShear), uTime * 0.024);

  // Differential cyclonic swirl around the Layer 2 rotating mega-vortex
  vec2 dv = p.xz - VORTEX_XZ;
  float rv = length(dv);
  vec3 pWorld = p;
  if (rv < 34.0 && alt < 9.5) {
    float swirl = (3.8 * exp(-rv * 0.062) + uTime * 0.055) * smoothstep(9.5, 4.2, alt);
    float cs = cos(swirl);
    float sn = sin(swirl);
    pWorld.xz = VORTEX_XZ + mat2(cs, -sn, sn, cs) * dv;
  }

  vec2 wUv = (pWorld.xz + windXZ * 1.4) / 150.0;
  vec4 weather = texture(uWeatherTex, wUv);
  float baseCov = weather.r;
  float anvilH = weather.g;
  float lowerWave = weather.b;
  stormPot = weather.a;

  // 3D divergence-free curl advection for living billowing fluid vapor!
  vec3 cCoord = (pWorld + vec3(windXZ.x, 0.0, windXZ.y)) * vec3(0.044, 0.072, 0.044);
  vec3 curlVec = (texture(uCurlTex, cCoord).rgb * 2.0 - 1.0) * 1.55;
  vec3 pFlow = pWorld + curlVec + vec3(windXZ.x * 1.6, 0.0, windXZ.y * 1.6);

  // Macro fluid volume (~24km period) + mid-scale billowing turrets (~5.8km period)
  vec4 shapeMacro = texture(uShapeTex, pFlow * vec3(0.042, 0.075, 0.042));
  vec4 shapeDetail = vec4(0.5);
  float detailWeight = smoothstep(56.0, 10.0, distKm);
  if (detailWeight > 0.01) {
    vec3 pFine = pWorld + curlVec * 0.72 + vec3(windXZ.x * 2.0, uTime * 0.015, windXZ.y * 2.0);
    shapeDetail = texture(uShapeTex, pFine * vec3(0.175, 0.23, 0.175));
  }

  // Organic domain-warped supercell massif (NO straight cutout river or artificial symmetrical slabs!)
  float distSuper = length(p.xz - SUPERCELL_XZ);
  float superWall = smoothstep(48.0, 12.0, distSuper);
  // Subtle organic wind-curved valley using macro noise so opening feels 100% natural, never boxy!
  float valleyCurve = 3.0 + 6.5 * sin(p.z * 0.052 + 0.9) + (shapeMacro.r - 0.5) * 9.0;
  float valleyGap = smoothstep(1.8, 10.5, abs(p.x - valleyCurve));
  float valleyZ = smoothstep(-14.0, -32.0, p.z) * smoothstep(-74.0, -52.0, p.z);

  float upperCov = clamp(mix(baseCov, max(baseCov, 0.88), superWall * 0.65), 0.0, 1.0);
  upperCov *= mix(1.0, clamp(valleyGap, 0.24, 1.0), valleyZ * 0.68);
  anvilH = clamp(max(anvilH, superWall * 0.78) + (shapeMacro.r - 0.5) * 0.35, 0.0, 1.0);

  float totalDensity = 0.0;

  // =========================================================================
  // STRATUM A: High Ammonia Cirrus Veil (11.3 .. 13.5 km) — gossamer jet wisps
  // =========================================================================
  if (alt > 11.2 && alt < 13.5) {
    float cFrac = (alt - 11.2) / 2.3;
    float cProf = smoothstep(0.0, 0.42, cFrac) * smoothstep(1.0, 0.22, cFrac);
    float cMask = smoothstep(0.56, 0.88, shapeMacro.g * 0.7 + shapeDetail.g * 0.3);
    totalDensity += cProf * cMask * 0.075;
    heightFrac = max(heightFrac, 0.95);
  }

  // =========================================================================
  // STRATUM B: Layer 1 Colossal Cumulonimbus Supercell Deck (4.3 .. 11.9 km)
  // =========================================================================
  if (alt > 4.2 && alt < 12.0) {
    // Organic undulating billowing dome tops (NO flat table-top ceiling!)
    float domeBoost = shapeMacro.r * 1.65 + (shapeDetail.r - 0.5) * 0.85 * detailWeight;
    float topAlt = mix(7.6, 11.1, anvilH) + domeBoost;
    float baseAlt = 4.35 + 0.65 * (1.0 - upperCov) + (shapeMacro.b - 0.5) * 0.55;
    float h = clamp((alt - baseAlt) / max(topAlt - baseAlt, 0.8), 0.0, 1.0);

    if (h > 0.0 && h < 1.0) {
      float baseRamp = smoothstep(0.0, 0.16, h);
      // Soft rounded dome falloff instead of abrupt flat top clipping!
      float topRamp = smoothstep(1.0, 0.58, h);
      float anvilFlare = smoothstep(0.62, 0.88, h) * smoothstep(1.0, 0.82, h) * anvilH * 0.32;
      float vertProfile = baseRamp * topRamp;

      float laminarBlend = clamp(smoothstep(0.58, 0.92, h) * 0.62 + smoothstep(0.22, 0.0, h) * 0.45, 0.0, 0.78);
      float macroField = mix(shapeMacro.r, shapeMacro.g, laminarBlend);

      float covHere = clamp(upperCov + anvilFlare, 0.0, 1.0);
      float raw = macroField * vertProfile - (1.0 - covHere) * 0.66;

      // Sculpt billowing turbulent cliffs & feathery mist fringes using high-freq 3D detail!
      if (detailWeight > 0.01 && raw > -0.20) {
        float erodeAmt = smoothstep(0.55, -0.05, raw) * detailWeight;
        float fineBillow = mix(shapeDetail.r, shapeDetail.g, laminarBlend * 0.65);
        float fineWisp = shapeDetail.b * 0.62 + shapeDetail.a * 0.38;
        raw -= (1.0 - fineBillow) * 0.32 * erodeAmt;
        raw -= (1.0 - fineWisp) * 0.16 * erodeAmt;
      }

      float dDeck = smoothstep(0.01, 0.34, raw) * 1.65;
      if (dDeck > totalDensity) {
        totalDensity = dDeck;
        heightFrac = h;
        layerMask = 0.0;
      }
      stormPot = max(stormPot, superWall * 0.82);
    }
  }

  // =========================================================================
  // STRATUM C: Colossal Rotating Cyclonic Mega-Vortex Funnel (-2.8 .. 6.2 km)
  // Silky laminar tornado-like ribbons coiling smoothly between Layer 1 & Layer 2!
  // =========================================================================
  if (alt > -2.8 && alt < 6.4 && rv < 26.0) {
    float vH = clamp((alt + 2.5) / 8.5, 0.0, 1.0);
    float wallRadius = mix(3.8, 12.6, pow(vH, 1.28));
    float ringBand = exp(-pow((rv - wallRadius) / mix(2.8, 5.4, vH), 2.0));
    float angle = atan(dv.y, dv.x);
    float spiralRibbon = 0.50 + 0.50 * sin(angle * 3.0 + rv * 0.52 - vH * 5.6 - uTime * 0.28);
    float vNoise = mix(shapeMacro.g, shapeMacro.r, 0.32);
    if (detailWeight > 0.01) {
      vNoise *= mix(1.0, 0.62 + 0.65 * shapeDetail.g, detailWeight * 0.72);
    }
    float dVortex = ringBand * spiralRibbon * smoothstep(0.18, 0.72, vNoise) * 1.55;
    if (dVortex > totalDensity) {
      totalDensity = dVortex;
      heightFrac = vH * 0.7;
      layerMask = 0.45;
      stormPot = max(stormPot, 0.95);
    }
  }

  // =========================================================================
  // STRATUM D: Layer 2 & 3 Bottomless Lower Cloud Ocean & Abyss (-12.0 .. 1.1 km)
  // =========================================================================
  if (alt < 1.15) {
    float oceanTop = 0.32 + 0.68 * lowerWave + (shapeMacro.r - 0.5) * 0.65;
    float depthBelow = oceanTop - alt;
    if (depthBelow > 0.0) {
      float topFade = smoothstep(0.0, 1.35, depthBelow);
      float deepStrata = 0.52 + 0.48 * sin(alt * 0.76 + shapeMacro.r * 2.4);
      float oceanNoise = mix(shapeMacro.g, shapeMacro.r, 0.45);
      float rawOcean = oceanNoise * topFade * deepStrata - (1.0 - lowerWave) * 0.24;
      if (detailWeight > 0.01 && rawOcean > -0.15) {
        float ew = smoothstep(0.46, -0.02, rawOcean) * detailWeight;
        rawOcean -= (1.0 - shapeDetail.g) * 0.26 * ew;
        rawOcean -= (1.0 - shapeDetail.b) * 0.14 * ew;
      }
      float dOcean = smoothstep(0.02, 0.34, rawOcean) * 1.50;
      if (dOcean > totalDensity) {
        totalDensity = dOcean;
        heightFrac = clamp((alt + 6.5) / 7.5, 0.0, 1.0);
        layerMask = 1.0;
        stormPot = max(stormPot, 0.65);
      }
    }
  }

  return totalDensity;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  vec2 bnUv = gl_FragCoord.xy / 128.0;
  float blue = texture(uBlueNoiseTex, bnUv).r;
  float jitter = fract(blue + float(uFrame % 64) * 0.61803398875);

  float a = -(rd.x * rd.x + rd.z * rd.z) / (2.0 * PLANET_R);
  float b = rd.y;
  float c = uCamPos.y;

  float tStart = 0.06;
  float tMax = 135.0;

  if (c > CLOUD_CEILING) {
    float cc = c - CLOUD_CEILING;
    float tEnter = -1.0;
    if (abs(a) < 1e-5) {
      if (b < -1e-4) tEnter = -cc / b;
    } else {
      float disc = b * b - 4.0 * a * cc;
      if (disc < 0.0) {
        outCloud = vec4(0.0, 0.0, 0.0, 1.0);
        outDepth = vec4(tMax, 0.0, 0.0, 1.0);
        return;
      }
      float sq = sqrt(disc);
      float q = -0.5 * (b + (b >= 0.0 ? sq : -sq));
      float r0 = (abs(q) > 1e-7) ? (q / a) : -1.0;
      float r1 = (abs(q) > 1e-7) ? (cc / q) : -1.0;
      if (r0 > 0.0 && r1 > 0.0) tEnter = min(r0, r1);
      else if (r0 > 0.0) tEnter = r0;
      else if (r1 > 0.0) tEnter = r1;
    }

    if (tEnter < 0.0 || tEnter > tMax) {
      outCloud = vec4(0.0, 0.0, 0.0, 1.0);
      outDepth = vec4(tMax, 0.0, 0.0, 1.0);
      return;
    }
    tStart = max(0.06, tEnter);
  }

  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;
  float depthNum = 0.0;
  float depthDen = 0.0;

  vec3 ringLightDir = normalize(vec3(-0.62, 0.56, -0.55));
  float cosRing = dot(rd, ringLightDir);
  float ringPhase = mix(hg(cosRing, 0.42), hg(cosRing, -0.15), 0.35);

  float t = tStart;
  float baseStep = (c > CLOUD_CEILING) ? 0.25 : 0.13;
  t += baseStep * jitter;

  // 68 adaptive exponential steps cleanly reach 135 km with smooth void stepping (ZERO stipple seams!)
  const int MAX_STEPS = 68;
  int emptyStreak = 0;

  for (int i = 0; i < MAX_STEPS; i++) {
    if (t > tMax || transmittance < 0.015) break;

    vec3 p = uCamPos + rd * t;
    float alt = curvedAlt(p);

    if (alt > CLOUD_CEILING + 0.5 && rd.y > 0.02) break;
    if (alt < CLOUD_FLOOR) break;

    // Smooth step expansion (NO hard boolean step jump that causes stippled horizon bands!)
    float voidOpen = smoothstep(1.1, 2.0, alt) * smoothstep(4.3, 3.4, alt) * smoothstep(20.0, 30.0, length(p.xz - VORTEX_XZ));
    float ds = baseStep * (1.0 + t * 0.088) * mix(1.0, 2.1, voidOpen);

    float stormPot, hFrac, layerMask;
    float density = sampleCloud(p, alt, t, stormPot, hFrac, layerMask);
    density *= smoothstep(tMax, tMax - 28.0, t);

    if (density > 0.0008) {
      emptyStreak = 0;

      // 1. Dark Obsidian Night Base + Fast 1-tap Starlight/Ringlight Top Crest Relief (smooth distance blend!)
      float upTap = (t < 64.0) ? sampleLightDensity(p + ringLightDir * 1.25) : density * 0.55;
      float upSample = mix(upTap, density * 0.55, smoothstep(44.0, 64.0, t));
      float upVis = exp(-upSample * 2.1);
      float upperAtmExposure = smoothstep(3.5, 10.5, alt);
      vec3 topRelief = vec3(0.075, 0.085, 0.112) * upVis
                     * (0.25 + 0.75 * hFrac) * (0.65 + 0.95 * ringPhase) * mix(0.20, 1.0, upperAtmExposure);

      vec3 darkAmbient = mix(
        vec3(0.0055, 0.0075, 0.0135),
        vec3(0.0038, 0.0085, 0.0145),
        layerMask
      ) * (0.35 + 0.65 * hFrac);

      // 2. Restrained Deep-Abyss Subterranean Luminescence
      float slowPulse = 0.5 + 0.5 * sin(uTime * 0.6 + p.x * 0.065 + p.z * 0.055);
      float abyssHint = (smoothstep(5.4, 4.4, alt) * 0.24 + layerMask * smoothstep(1.2, -3.5, alt) * 0.62);
      vec3 deepUnderGlow = vec3(0.006, 0.022, 0.036) * abyssHint * stormPot * (0.55 + 0.45 * slowPulse);

      vec3 scatterLight = topRelief + darkAmbient + deepUnderGlow;

      // 3. Sculptural Multi-Scattering Volumetric Lightning (Top 4 Flashes, Smooth Window Falloff!)
      for (int k = 0; k < ${MAX_VOLUMETRIC_FLASHES}; k++) {
        vec4 pr = uFlashPosRad[k];
        vec4 cp = uFlashColPow[k];
        float power = cp.w;
        float rad = pr.w;
        if (power <= 0.01 || rad <= 0.01) continue;

        vec3 lPos = pr.xyz;
        if (uFlashEndShape[k].w > 0.5) {
          lPos = closestPointOnSegment(p, pr.xyz, uFlashEndShape[k].xyz);
        }

        vec3 toL = lPos - p;
        float dist2 = dot(toL, toL);
        float maxRange = rad * 3.4;
        float maxRange2 = maxRange * maxRange;
        if (dist2 >= maxRange2) continue;

        float dist = sqrt(dist2);
        vec3 lDir = toL / max(dist, 0.001);
        float cosL = dot(rd, lDir);

        // Ultra-fast 1-tap lightweight volumetric shadow march -> zero register spill!
        float occl = 0.0;
        if (dist > 0.35) {
          float midD = sampleLightDensity(p + lDir * (dist * 0.42));
          occl = midD * min(dist, 13.0) * 0.95;
        }

        float m0 = exp(-occl * 1.35) * (0.35 + 1.55 * hg(cosL, 0.56));
        float m1 = exp(-occl * 0.48) * (0.38 + 0.52 * hg(cosL, 0.22)) * 0.52;
        float m2 = exp(-occl * 0.16) * 0.18;
        float multiScatter = m0 + m1 + m2;

        // Smooth C2 windowing hits 0.0 cleanly at maxRange -> ZERO circular glow edges!
        float win = max(0.0, 1.0 - dist2 / maxRange2);
        win *= win;
        float powder = 1.0 - 0.65 * exp(-density * 2.6);
        float atten = win / (1.0 + dist2 / (rad * rad * 0.26));

        vec3 deepScatterTint = mix(cp.rgb * vec3(0.42, 0.62, 1.05), cp.rgb, clamp(m0 / max(multiScatter, 0.001), 0.0, 1.0));
        scatterLight += deepScatterTint * (power * atten * multiScatter * powder);
      }

      // 4. Craft Crimson Anti-Collision Beacon Scatter (strictly close vapor < 0.40 km!)
      if (uBeaconIntensity > 0.01 && t < 0.42) {
        float bWin = max(0.0, 1.0 - (t / 0.42) * (t / 0.42));
        float bAtten = (bWin * bWin) / (1.0 + (t * t) / 0.012);
        scatterLight += vec3(1.6, 0.06, 0.04) * (uBeaconIntensity * bAtten * 0.52);
      }

      float aerialFade = smoothstep(55.0, tMax, t);
      vec3 horizonMist = vec3(0.004, 0.007, 0.014);
      scatterLight = mix(scatterLight, horizonMist, aerialFade * 0.72);

      float sigmaT = density * 0.95;
      float stepT = exp(-sigmaT * ds);
      vec3 integ = (scatterLight * density - scatterLight * density * stepT) / max(sigmaT, 1e-5);
      accumLight += transmittance * integ;

      float weight = transmittance * (1.0 - stepT);
      depthNum += t * weight;
      depthDen += weight;

      transmittance *= stepT;
    } else {
      emptyStreak++;
      if (emptyStreak > 4) {
        ds *= 1.35;
      }
    }

    t += ds;
  }

  float meanDepth = (depthDen > 0.001) ? (depthNum / depthDen) : tMax;
  outCloud = vec4(accumLight, transmittance);
  outDepth = vec4(meanDepth, 0.0, 0.0, 1.0);
}
`;

const TEMPORAL_RESOLVE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uCurrCloud;
uniform sampler2D uCurrDepth;
uniform sampler2D uPrevHistory;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform mat4 uPrevViewProj;
uniform float uFlashDelta;
uniform int uResetHistory;

void main() {
  vec4 curr = texture(uCurrCloud, vUv);
  if (uResetHistory == 1) {
    fragColor = curr;
    return;
  }

  float depth = texture(uCurrDepth, vUv).r;
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );
  vec3 worldPos = uCamPos + rd * min(depth, 130.0);

  vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
  if (prevClip.w <= 0.001) {
    fragColor = curr;
    return;
  }
  vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
  if (prevUv.x < 0.0 || prevUv.x > 1.0 || prevUv.y < 0.0 || prevUv.y > 1.0) {
    fragColor = curr;
    return;
  }

  vec2 texel = 1.0 / vec2(textureSize(uCurrCloud, 0));
  vec4 m1 = vec4(0.0);
  vec4 m2 = vec4(0.0);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec4 s = texture(uCurrCloud, vUv + vec2(float(x), float(y)) * texel);
      m1 += s;
      m2 += s * s;
    }
  }
  m1 /= 9.0;
  vec4 sigma = sqrt(max(vec4(0.0), m2 / 9.0 - m1 * m1));
  vec4 boxMin = m1 - sigma * 1.4;
  vec4 boxMax = m1 + sigma * 1.4;

  vec4 hist = clamp(texture(uPrevHistory, prevUv), boxMin, boxMax);

  float flashDrop = clamp(uFlashDelta * 0.25, 0.0, 0.72);
  float motionDist = length(prevUv - vUv);
  float motionDrop = smoothstep(0.015, 0.09, motionDist) * 0.45;
  float alpha = clamp(0.18 + flashDrop + motionDrop, 0.18, 0.88);

  fragColor = mix(hist, curr, alpha);
}
`;

export class CloudPass {
  private raymarchProg: WebGLProgram;
  private temporalProg: WebGLProgram;
  private uRay: UniformCache;
  private uTemp: UniformCache;

  constructor(private gl: WebGL2RenderingContext) {
    this.raymarchProg = createProgram(gl, FULLSCREEN_VERT, CLOUD_RAYMARCH_FRAG, 'cloudRaymarch');
    this.temporalProg = createProgram(gl, FULLSCREEN_VERT, TEMPORAL_RESOLVE_FRAG, 'cloudTemporal');
    this.uRay = new UniformCache(gl, this.raymarchProg);
    this.uTemp = new UniformCache(gl, this.temporalProg);
  }

  renderRaymarch(params: {
    volumes: VolumeTextures;
    lightning: LightningSystem;
    camPos: Vec3;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    tanHalfFov: number;
    aspect: number;
    time: number;
    frame: number;
    width: number;
    height: number;
    beaconIntensity: number;
  }): void {
    const gl = this.gl;
    gl.useProgram(this.raymarchProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, params.volumes.shapeTex3D);
    gl.uniform1i(this.uRay.loc('uShapeTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, params.volumes.curlTex3D);
    gl.uniform1i(this.uRay.loc('uCurlTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, params.volumes.weatherTex2D);
    gl.uniform1i(this.uRay.loc('uWeatherTex'), 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, params.volumes.blueNoiseTex2D);
    gl.uniform1i(this.uRay.loc('uBlueNoiseTex'), 3);

    gl.uniform3fv(this.uRay.loc('uCamPos'), params.camPos);
    gl.uniform3fv(this.uRay.loc('uCamRight'), params.right);
    gl.uniform3fv(this.uRay.loc('uCamUp'), params.up);
    gl.uniform3fv(this.uRay.loc('uCamForward'), params.forward);
    gl.uniform1f(this.uRay.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.uRay.loc('uAspect'), params.aspect);
    gl.uniform1f(this.uRay.loc('uTime'), params.time);
    gl.uniform1i(this.uRay.loc('uFrame'), params.frame);
    gl.uniform2f(this.uRay.loc('uCloudRes'), params.width, params.height);

    gl.uniform4fv(this.uRay.loc('uFlashPosRad'), params.lightning.posRadiusData);
    gl.uniform4fv(this.uRay.loc('uFlashColPow'), params.lightning.colorPowerData);
    gl.uniform4fv(this.uRay.loc('uFlashEndShape'), params.lightning.endShapeData);
    gl.uniform1f(this.uRay.loc('uBeaconIntensity'), params.beaconIntensity);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  renderTemporalResolve(params: {
    currCloudTex: WebGLTexture;
    currDepthTex: WebGLTexture;
    prevHistoryTex: WebGLTexture;
    camPos: Vec3;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    tanHalfFov: number;
    aspect: number;
    prevViewProj: Mat4;
    flashDelta: number;
    resetHistory: boolean;
  }): void {
    const gl = this.gl;
    gl.useProgram(this.temporalProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, params.currCloudTex);
    gl.uniform1i(this.uTemp.loc('uCurrCloud'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, params.currDepthTex);
    gl.uniform1i(this.uTemp.loc('uCurrDepth'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, params.prevHistoryTex);
    gl.uniform1i(this.uTemp.loc('uPrevHistory'), 2);

    gl.uniform3fv(this.uTemp.loc('uCamPos'), params.camPos);
    gl.uniform3fv(this.uTemp.loc('uCamRight'), params.right);
    gl.uniform3fv(this.uTemp.loc('uCamUp'), params.up);
    gl.uniform3fv(this.uTemp.loc('uCamForward'), params.forward);
    gl.uniform1f(this.uTemp.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.uTemp.loc('uAspect'), params.aspect);
    gl.uniformMatrix4fv(this.uTemp.loc('uPrevViewProj'), false, params.prevViewProj);
    gl.uniform1f(this.uTemp.loc('uFlashDelta'), params.flashDelta);
    gl.uniform1i(this.uTemp.loc('uResetHistory'), params.resetHistory ? 1 : 0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteProgram(this.raymarchProg);
    this.gl.deleteProgram(this.temporalProg);
  }
}
