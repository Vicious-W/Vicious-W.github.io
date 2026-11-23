// True Real-Jupiter (R = 70,000 km) Volumetric Raymarched Atmosphere + Temporal Reprojection:
// - Uses exact float64 ray-ceiling intersection (`uCVolCeiling`) & cancellation-free altitude
// - Multiple diverse Jovian storm architectures with distinct sizes, spin speeds, directions & chemistry tints:
//   1. Fast tight ammonia whirlwind (port canyon flank, r~24 km, brisk clockwise spin)
//   2. Colossal slow Jovian Mega-Cyclone (r~115 km, rusty-ochre & slate-indigo wall towering 78 km)
//   3. Counter-rotating distant dark-violet Twin Storm (r~72 km across western hazy chasm)
//   4. Mineral-tinted dark cloud bands (ammonia-slate, smoked terracotta-rust NH4SH belts, abyssal indigo-cyan)

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { LANDMARKS, PLANET_CENTER, PLANET_RADIUS_KM } from '../world/atmosphereConfig';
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
uniform vec3 uCamRelCenter;
uniform float uCVolCeiling;
uniform float uCamAltKm;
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
const vec3 P_CENTER = vec3(${PLANET_CENTER[0].toFixed(1)}, ${PLANET_CENTER[1].toFixed(1)}, ${PLANET_CENTER[2].toFixed(1)});
const float CLOUD_CEILING = 108.0;
const float CLOUD_FLOOR = -130.0;

const vec2 SUPERCELL_XZ  = vec2(${LANDMARKS.supercellCenter[0].toFixed(2)}, ${LANDMARKS.supercellCenter[2].toFixed(2)});
const vec2 FAST_VORTEX   = vec2(${LANDMARKS.fastVortexCenter[0].toFixed(2)}, ${LANDMARKS.fastVortexCenter[2].toFixed(2)});
const vec2 MEGA_VORTEX   = vec2(${LANDMARKS.vortexCenter[0].toFixed(2)}, ${LANDMARKS.vortexCenter[2].toFixed(2)});
const vec2 TWIN_STORM    = vec2(${LANDMARKS.twinStormCenter[0].toFixed(2)}, ${LANDMARKS.twinStormCenter[2].toFixed(2)});

float hg(float cosTheta, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.06, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
}

// Cancellation-free spherical altitude at true Jupiter R = 70,000 km!
// Near local dive zone (|p.xz| < 600 km), curvature drop is dot(p.xz)/(2*R) with sub-meter precision!
float getAlt(vec3 p) {
  vec2 dh = p.xz;
  return p.y - dot(dh, dh) / (2.0 * PLANET_R);
}

vec2 intersectSphereExact(vec3 oc, vec3 rd, float cExact) {
  float b = dot(oc, rd);
  float h = b * b - cExact;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

vec3 closestPointOnSegment(vec3 p, vec3 a, vec3 b) {
  vec3 ab = b - a;
  float denom = dot(ab, ab);
  if (denom < 1e-4) return a;
  float t = clamp(dot(p - a, ab) / denom, 0.0, 1.0);
  return a + ab * t;
}

// Lightweight shadow density proxy (tiny register footprint -> zero GPU register spilling!).
float sampleLightDensity(vec3 p) {
  float alt = getAlt(p);
  if (alt > CLOUD_CEILING || alt < CLOUD_FLOOR) return 0.0;
  vec2 windXZ = vec2(uTime * 0.22, uTime * 0.06);
  vec4 w = texture(uWeatherTex, (p.xz + windXZ * 1.4) / 860.0);
  float s = texture(uShapeTex, (p + vec3(windXZ.x * 1.6, 0.0, windXZ.y * 1.6)) * vec3(0.0078, 0.017, 0.0078)).r;
  float d = 0.0;
  if (alt > 32.0 && alt < 96.0) {
    float h = clamp((alt - 34.0) / mix(28.0, 58.0, w.g), 0.0, 1.0);
    float prof = smoothstep(0.0, 0.16, h) * smoothstep(1.0, 0.58, h);
    d = smoothstep(0.02, 0.36, s * prof - (1.0 - w.r) * 0.56) * 0.32;
  } else if (alt < -24.0) {
    float topFade = smoothstep(0.0, 12.0, -25.0 - alt);
    d = smoothstep(0.02, 0.36, s * topFade - (1.0 - w.b) * 0.26) * 0.28;
  }
  return d;
}

// Multi-storm, mineral-varied Jovian volumetric cloud field across 238 km vertical span!
// Outputs stormPot, heightFrac, layerMask, and regional chemistry tint chemTint (rust/ochre vs slate-ammonia vs deep indigo).
float sampleCloud(
  vec3 p, float alt, float distKm,
  out float stormPot, out float heightFrac, out float layerMask, out vec3 chemTint
) {
  stormPot = 0.0;
  heightFrac = 0.5;
  layerMask = 0.0;
  chemTint = vec3(1.0);

  if (alt > CLOUD_CEILING || alt < CLOUD_FLOOR) return 0.0;

  // Counter-flowing Jovian zonal jets: alternating wind speeds & directions by altitude & latitude band!
  float bandSign = sin(p.z * 0.011 + alt * 0.035);
  vec2 windXZ = vec2(uTime * (0.28 * bandSign + 0.14), uTime * 0.055);

  vec3 pWorld = p;

  // Swirl #1: Fast Tight Ammonia Whirlwind (brisk clockwise spin!)
  vec2 dvFast = p.xz - FAST_VORTEX;
  float rFast = length(dvFast);
  if (rFast < 42.0 && alt > 18.0 && alt < 88.0) {
    float sw = -(4.6 * exp(-rFast * 0.055) + uTime * 0.38);
    float cs = cos(sw), sn = sin(sw);
    pWorld.xz = FAST_VORTEX + mat2(cs, -sn, sn, cs) * dvFast;
  }

  // Swirl #2: Colossal 115 km Slow Jovian Mega-Cyclone (ponderous counter-clockwise rotation!)
  vec2 dvMega = p.xz - MEGA_VORTEX;
  float rMega = length(dvMega);
  if (rMega < 150.0 && alt < 65.0) {
    float sw = (4.2 * exp(-rMega * 0.015) + uTime * 0.026) * smoothstep(65.0, 26.0, alt);
    float cs = cos(sw), sn = sin(sw);
    pWorld.xz = MEGA_VORTEX + mat2(cs, -sn, sn, cs) * dvMega;
  }

  // Swirl #3: Counter-Rotating Distant Dark-Violet Twin Storm across western chasm!
  vec2 dvTwin = p.xz - TWIN_STORM;
  float rTwin = length(dvTwin);
  if (rTwin < 95.0 && alt < 52.0) {
    float sw = -(3.6 * exp(-rTwin * 0.024) + uTime * 0.065) * smoothstep(52.0, 20.0, alt);
    float cs = cos(sw), sn = sin(sw);
    pWorld.xz = TWIN_STORM + mat2(cs, -sn, sn, cs) * dvTwin;
  }

  vec2 wUv = (pWorld.xz + windXZ * 1.4) / 860.0;
  vec4 weather = texture(uWeatherTex, wUv);
  float baseCov = weather.r;
  float anvilH = weather.g;
  float lowerWave = weather.b;
  stormPot = weather.a;

  // Regional Jovian atmospheric chemistry tint (subtle dark terracotta-rust NH4SH belts vs cool ammonia-slate!)
  float rustBand = smoothstep(0.32, 0.78, sin(p.z * 0.0095 + weather.g * 2.8) * 0.5 + 0.5);
  chemTint = mix(vec3(0.88, 0.94, 1.06), vec3(1.24, 0.92, 0.80), rustBand * 0.68);

  vec3 cCoord = (pWorld + vec3(windXZ.x, 0.0, windXZ.y)) * vec3(0.0085, 0.016, 0.0085);
  vec3 curlVec = (texture(uCurlTex, cCoord).rgb * 2.0 - 1.0) * 7.5;
  vec3 pFlow = pWorld + curlVec + vec3(windXZ.x * 1.6, 0.0, windXZ.y * 1.6);

  vec4 shapeMacro = texture(uShapeTex, pFlow * vec3(0.0078, 0.017, 0.0078));
  vec4 shapeDetail = vec4(0.5);
  float detailWeight = smoothstep(230.0, 32.0, distKm);
  if (detailWeight > 0.01) {
    vec3 pFine = pWorld + curlVec * 0.65 + vec3(windXZ.x * 2.1, uTime * 0.04, windXZ.y * 2.1);
    shapeDetail = texture(uShapeTex, pFine * vec3(0.036, 0.056, 0.036));
  }

  float distSuper = length(p.xz - SUPERCELL_XZ);
  float superWall = smoothstep(210.0, 55.0, distSuper);
  float valleyCurve = 14.0 + 28.0 * sin(p.z * 0.012 + 0.85) + (shapeMacro.r - 0.5) * 42.0;
  float valleyGap = smoothstep(9.0, 46.0, abs(p.x - valleyCurve));
  float valleyZ = smoothstep(-35.0, -110.0, p.z) * smoothstep(-310.0, -210.0, p.z);

  float upperCov = clamp(mix(baseCov, max(baseCov, 0.90), superWall * 0.65), 0.0, 1.0);
  upperCov *= mix(1.0, clamp(valleyGap, 0.22, 1.0), valleyZ * 0.66);
  anvilH = clamp(max(anvilH, superWall * 0.80) + (shapeMacro.r - 0.5) * 0.34, 0.0, 1.0);

  float totalDensity = 0.0;

  // STRATUM A: High Stratospheric Ammonia Cirrus Veil (+90 .. +108 km)
  if (alt > 89.0 && alt < 108.0) {
    float cFrac = (alt - 89.0) / 19.0;
    float cProf = smoothstep(0.0, 0.42, cFrac) * smoothstep(1.0, 0.22, cFrac);
    float cMask = smoothstep(0.55, 0.88, shapeMacro.g * 0.72 + shapeDetail.g * 0.28);
    totalDensity += cProf * cMask * 0.016;
    heightFrac = max(heightFrac, 0.96);
  }

  // STRATUM B: Layer 1 Colossal Ammonia-Rust Supercell Deck (+32 .. +95 km, 60 km thick!)
  if (alt > 31.0 && alt < 96.0) {
    float domeBoost = shapeMacro.r * 13.0 + (shapeDetail.r - 0.5) * 6.5 * detailWeight;
    float topAlt = mix(62.0, 88.0, anvilH) + domeBoost;
    float baseAlt = 32.5 + 7.5 * (1.0 - upperCov) + (shapeMacro.b - 0.5) * 6.0;
    float h = clamp((alt - baseAlt) / max(topAlt - baseAlt, 6.0), 0.0, 1.0);

    if (h > 0.0 && h < 1.0) {
      float baseRamp = smoothstep(0.0, 0.16, h);
      float topRamp = smoothstep(1.0, 0.56, h);
      float anvilFlare = smoothstep(0.62, 0.88, h) * smoothstep(1.0, 0.82, h) * anvilH * 0.34;
      float vertProfile = baseRamp * topRamp;

      float laminarBlend = clamp(smoothstep(0.58, 0.92, h) * 0.62 + smoothstep(0.22, 0.0, h) * 0.46, 0.0, 0.80);
      float macroField = mix(shapeMacro.r, shapeMacro.g, laminarBlend);

      float covHere = clamp(upperCov + anvilFlare, 0.0, 1.0);
      float raw = macroField * vertProfile - (1.0 - covHere) * 0.64;

      if (detailWeight > 0.01 && raw > -0.20) {
        float erodeAmt = smoothstep(0.55, -0.05, raw) * detailWeight;
        float fineBillow = mix(shapeDetail.r, shapeDetail.g, laminarBlend * 0.65);
        float fineWisp = shapeDetail.b * 0.62 + shapeDetail.a * 0.38;
        raw -= (1.0 - fineBillow) * 0.32 * erodeAmt;
        raw -= (1.0 - fineWisp) * 0.16 * erodeAmt;
      }

      float dDeck = smoothstep(0.01, 0.34, raw) * 0.34;
      if (dDeck > totalDensity) {
        totalDensity = dDeck;
        heightFrac = h;
        layerMask = 0.0;
      }
      stormPot = max(stormPot, superWall * 0.82);
    }
  }

  // STRATUM C: Layer 2 Multi-Tiered Floating Cloud Shelves (-24 .. +34 km)
  if (alt > -25.0 && alt < 35.0) {
    float tierWave = sin(alt * 0.145 + shapeMacro.r * 3.2) * 0.5 + 0.5;
    float shelfCov = smoothstep(0.54, 0.88, shapeMacro.g * 0.58 + weather.r * 0.42);
    float rawShelf = tierWave * shelfCov - 0.34;
    if (detailWeight > 0.01 && rawShelf > -0.15) {
      rawShelf -= (1.0 - shapeDetail.g) * 0.24 * detailWeight;
    }
    float dShelf = smoothstep(0.02, 0.38, rawShelf) * 0.16;
    if (dShelf > totalDensity) {
      totalDensity = dShelf;
      heightFrac = clamp((alt + 24.0) / 58.0, 0.0, 1.0);
      layerMask = 0.35;
      stormPot = max(stormPot, 0.55);
    }
  }

  // STRATUM D1: Fast Tight Ammonia Whirlwind (+20 .. +84 km, brisk spinning silver-blue funnel!)
  if (alt > 20.0 && alt < 84.0 && rFast < 52.0) {
    float fH = clamp((alt - 20.0) / 64.0, 0.0, 1.0);
    float wRad = mix(9.0, 24.0, pow(fH, 1.2));
    float ringBand = exp(-pow((rFast - wRad) / mix(5.0, 9.5, fH), 2.0)) * smoothstep(52.0, 34.0, rFast);
    float ang = atan(dvFast.y, dvFast.x);
    float rib = 0.5 + 0.5 * sin(ang * 4.0 - rFast * 0.22 + fH * 6.5 + uTime * 0.55);
    float dFast = ringBand * rib * smoothstep(0.20, 0.75, shapeMacro.g) * 0.34;
    if (dFast > totalDensity) {
      totalDensity = dFast;
      heightFrac = fH * 0.85;
      layerMask = 0.25;
      chemTint = vec3(0.95, 1.02, 1.15); // Crisp icy-ammonia pale tone
      stormPot = max(stormPot, 0.90);
    }
  }

  // STRATUM D2: Colossal 115 km Slow Jovian Mega-Cyclone (-34 .. +44 km, rusty-ochre & slate wall!)
  if (alt > -35.0 && alt < 46.0 && rMega < 138.0) {
    float vH = clamp((alt + 32.0) / 76.0, 0.0, 1.0);
    float wallRadius = mix(18.0, 58.0, pow(vH, 1.25));
    float ringBand = exp(-pow((rMega - wallRadius) / mix(12.0, 26.0, vH), 2.0)) * smoothstep(138.0, 102.0, rMega);
    float angle = atan(dvMega.y, dvMega.x);
    float spiralRibbon = 0.50 + 0.50 * sin(angle * 3.0 + rMega * 0.12 - vH * 5.8 - uTime * 0.12);
    float vNoise = mix(shapeMacro.g, shapeMacro.r, 0.32);
    if (detailWeight > 0.01) {
      vNoise *= mix(1.0, 0.62 + 0.65 * shapeDetail.g, detailWeight * 0.72);
    }
    float dVortex = ringBand * spiralRibbon * smoothstep(0.18, 0.72, vNoise) * 0.33;
    if (dVortex > totalDensity) {
      totalDensity = dVortex;
      heightFrac = vH * 0.72;
      layerMask = 0.52;
      chemTint = mix(vec3(1.28, 0.86, 0.72), vec3(0.85, 0.92, 1.08), spiralRibbon); // Rust-ochre coiled ribbons!
      stormPot = max(stormPot, 0.95);
    }
  }

  // STRATUM D3: Counter-Rotating Distant Dark-Violet Twin Storm (-28 .. +46 km, western horizon!)
  if (alt > -28.0 && alt < 46.0 && rTwin < 104.0) {
    float tH = clamp((alt + 28.0) / 74.0, 0.0, 1.0);
    float wRad = mix(14.0, 40.0, pow(tH, 1.2));
    float ringBand = exp(-pow((rTwin - wRad) / mix(10.0, 20.0, tH), 2.0)) * smoothstep(104.0, 76.0, rTwin);
    float ang = atan(dvTwin.y, dvTwin.x);
    float rib = 0.5 + 0.5 * sin(ang * 3.0 - rTwin * 0.14 + tH * 4.8 + uTime * 0.24);
    float dTwin = ringBand * rib * smoothstep(0.20, 0.74, mix(shapeMacro.g, shapeMacro.r, 0.4)) * 0.31;
    if (dTwin > totalDensity) {
      totalDensity = dTwin;
      heightFrac = tH * 0.65;
      layerMask = 0.65;
      chemTint = vec3(1.05, 0.88, 1.18); // Brooding dark plum-indigo storm wall!
      stormPot = max(stormPot, 0.88);
    }
  }

  // STRATUM E: Layer 3 Deep Water-Storm Ocean & Towering Abyssal Chasms (-130 .. -24 km)
  if (alt < -22.0) {
    float oceanTop = -28.0 + 12.0 * lowerWave + (shapeMacro.r - 0.5) * 11.0;
    float depthBelow = oceanTop - alt;
    if (depthBelow > 0.0) {
      float topFade = smoothstep(0.0, 14.0, depthBelow);
      float canyonWave = 0.5 + 0.5 * sin(p.x * 0.022 + shapeMacro.r * 3.4) * cos(p.z * 0.019 - shapeMacro.g * 2.8);
      float deepStrata = 0.46 + 0.54 * sin(alt * 0.11 + shapeMacro.r * 2.6);
      float oceanNoise = mix(shapeMacro.g, shapeMacro.r, 0.45) * (0.55 + 0.65 * canyonWave);
      float rawOcean = oceanNoise * topFade * deepStrata - (1.0 - lowerWave) * 0.28;
      if (detailWeight > 0.01 && rawOcean > -0.15) {
        float ew = smoothstep(0.46, -0.02, rawOcean) * detailWeight;
        rawOcean -= (1.0 - shapeDetail.g) * 0.26 * ew;
        rawOcean -= (1.0 - shapeDetail.b) * 0.14 * ew;
      }
      float dOcean = smoothstep(0.02, 0.34, rawOcean) * 0.32;
      if (dOcean > totalDensity) {
        totalDensity = dOcean;
        heightFrac = clamp((alt + 110.0) / 85.0, 0.0, 1.0);
        layerMask = 1.0;
        chemTint = vec3(0.80, 0.98, 1.12); // Cold pressurized deep water-storm tint
        stormPot = max(stormPot, 0.72);
      }
    }
  }

  return totalDensity;
}

void main() {
  float volBlend = smoothstep(260.0, 128.0, uCamAltKm);
  if (volBlend <= 0.002) {
    outCloud = vec4(0.0, 0.0, 0.0, 1.0);
    outDepth = vec4(440.0, 0.0, 0.0, 1.0);
    return;
  }

  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  vec2 bnUv = gl_FragCoord.xy / 128.0;
  float blue = texture(uBlueNoiseTex, bnUv).r;
  float jitter = fract(blue + float(uFrame % 64) * 0.61803398875);

  float tStart = 0.25;
  float tMax = 440.0;

  if (uCamAltKm > CLOUD_CEILING) {
    vec2 hitTop = intersectSphereExact(uCamRelCenter, rd, uCVolCeiling);
    if (hitTop.y <= 0.0) {
      outCloud = vec4(0.0, 0.0, 0.0, 1.0);
      outDepth = vec4(tMax, 0.0, 0.0, 1.0);
      return;
    }
    tStart = max(0.25, hitTop.x);
    if (tStart > tMax) {
      outCloud = vec4(0.0, 0.0, 0.0, 1.0);
      outDepth = vec4(tMax, 0.0, 0.0, 1.0);
      return;
    }
  }

  vec3 accumLight = vec3(0.0);
  float transmittance = 1.0;
  float depthNum = 0.0;
  float depthDen = 0.0;

  vec3 ringLightDir = normalize(vec3(-0.62, 0.56, -0.55));
  float cosRing = dot(rd, ringLightDir);
  float ringPhase = mix(hg(cosRing, 0.42), hg(cosRing, -0.15), 0.35);

  float t = tStart;
  float baseStep = (uCamAltKm > CLOUD_CEILING) ? 1.15 : 0.65;
  t += baseStep * jitter;

  const int MAX_STEPS = 68;
  int emptyStreak = 0;

  for (int i = 0; i < MAX_STEPS; i++) {
    if (t > tMax || transmittance < 0.015) break;

    vec3 p = uCamPos + rd * t;
    float alt = getAlt(p);

    if (alt > CLOUD_CEILING + 2.0 && rd.y > 0.02) break;
    if (alt < CLOUD_FLOOR) break;

    float ds = baseStep * (1.0 + t * 0.044);

    float stormPot, hFrac, layerMask;
    vec3 chemTint;
    float density = sampleCloud(p, alt, t, stormPot, hFrac, layerMask, chemTint);
    density *= smoothstep(tMax, tMax - 85.0, t) * volBlend;

    if (density > 0.00025) {
      emptyStreak = 0;

      // 1. Dark Obsidian Base + Mineral-Tinted Starlight/Ringlight Top Relief
      float upTap = (t < 240.0) ? sampleLightDensity(p + ringLightDir * 6.5) : density * 0.55;
      float upSample = mix(upTap, density * 0.55, smoothstep(165.0, 240.0, t));
      float upVis = exp(-upSample * 9.5);
      float upperAtmExposure = smoothstep(28.0, 88.0, alt);
      vec3 topRelief = vec3(0.082, 0.090, 0.114) * chemTint * upVis
                     * (0.25 + 0.75 * hFrac) * (0.65 + 0.95 * ringPhase) * mix(0.20, 1.0, upperAtmExposure);

      vec3 darkAmbient = mix(
        vec3(0.0065, 0.0082, 0.0145),
        vec3(0.0042, 0.0095, 0.0165),
        layerMask
      ) * chemTint * (0.35 + 0.65 * hFrac);

      // 2. Haunting Distant Deep-Storm Sheet Luminescence & Abyssal Under-Glow
      float slowPulse = 0.5 + 0.5 * sin(uTime * 0.55 + p.x * 0.016 + p.z * 0.013);
      float sheetCell = smoothstep(0.58, 0.94, sin(p.x * 0.019 + uTime * 0.12) * cos(p.z * 0.017 - uTime * 0.09) * 0.5 + 0.5);
      float abyssHint = smoothstep(42.0, 18.0, alt) * 0.34 + layerMask * smoothstep(-10.0, -58.0, alt) * 0.72;
      vec3 deepUnderGlow = mix(vec3(0.010, 0.024, 0.056), vec3(0.008, 0.032, 0.052), layerMask)
                         * (abyssHint + sheetCell * 0.38) * (0.45 + 0.55 * stormPot) * (0.55 + 0.45 * slowPulse);

      vec3 scatterLight = topRelief + darkAmbient + deepUnderGlow;

      // 3. Sculptural Multi-Scattering Jovian Superbolt Illumination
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

        float occl = 0.0;
        if (dist > 1.5) {
          float midD = sampleLightDensity(p + lDir * (dist * 0.42));
          occl = midD * min(dist, 65.0) * 0.92;
        }

        float m0 = exp(-occl * 1.35) * (0.35 + 1.55 * hg(cosL, 0.56));
        float m1 = exp(-occl * 0.48) * (0.38 + 0.52 * hg(cosL, 0.22)) * 0.52;
        float m2 = exp(-occl * 0.16) * 0.18;
        float multiScatter = m0 + m1 + m2;

        float win = max(0.0, 1.0 - dist2 / maxRange2);
        win *= win;
        float powder = 1.0 - 0.65 * exp(-density * 12.0);
        float atten = win / (1.0 + dist2 / (rad * rad * 0.26));

        vec3 deepScatterTint = mix(cp.rgb * vec3(0.42, 0.62, 1.05), cp.rgb, clamp(m0 / max(multiScatter, 0.001), 0.0, 1.0));
        // Cloud mineral tint subtly colors the scattered storm glow (rust clouds scatter slightly warmer slate-violet!)
        scatterLight += deepScatterTint * mix(vec3(1.0), chemTint, 0.32) * (power * atten * multiScatter * powder);
      }

      // 4. Craft Crimson Anti-Collision Beacon Scatter
      if (uBeaconIntensity > 0.01 && t < 1.4) {
        float bWin = max(0.0, 1.0 - (t / 1.4) * (t / 1.4));
        float bAtten = (bWin * bWin) / (1.0 + (t * t) / 0.12);
        scatterLight += vec3(1.65, 0.06, 0.04) * (uBeaconIntensity * bAtten * 0.55);
      }

      float aerial = 1.0 - exp(-t / 235.0);
      vec3 horizonMist = mix(vec3(0.006, 0.010, 0.020), vec3(0.004, 0.011, 0.020), layerMask);
      scatterLight = mix(scatterLight, horizonMist, aerial * 0.78);

      float sigmaT = density * 0.96;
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
        ds *= 1.32;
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
  vec3 worldPos = uCamPos + rd * min(depth, 420.0);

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
    camRelCenter: Vec3;
    cVolCeiling: number;
    camAltKm: number;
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
    gl.uniform3fv(this.uRay.loc('uCamRelCenter'), params.camRelCenter);
    gl.uniform1f(this.uRay.loc('uCVolCeiling'), params.cVolCeiling);
    gl.uniform1f(this.uRay.loc('uCamAltKm'), params.camAltKm);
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
