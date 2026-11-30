// Full-resolution (2560x1600) Real Jupiter-Scale (R = 70,000 km) Deep Space & Orbital Renderer:
// - Exact CPU float64 ray-sphere constants (zero precision shimmer from 230,000 km down to 1 meter!)
// - Rich, diverse living Jovian atmosphere:
//   * Counter-rotating multi-speed zonal jet streams & Kelvin-Helmholtz shear curls
//   * Mineral-rich dark nocturnal bands (burnt rust-terracotta, smoked cream-ochre, umber, Juno polar steel-indigo)
//   * 6 distinct Jovian storm systems of varied size, color, spin speed & direction:
//     (Great Crimson-Rust Anticyclone ~18,000 km, Great Dark Entry Cyclone ~14,000 km,
//      String of 3 Pearl-White Ovals, Amber-Ochre Turbulent Barge, Juno Polar Cyan-Slate Cyclones,
//      plus fast shear eddies & varied night-side storm lightning clusters!)
// - Exact 3D depth-sorted Cassini planetary rings with planet umbra shadow.

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Vec3 } from '../core/math';
import {
  PLANET_ATMO_OUTER_R,
  PLANET_CLOUD_TOP_R,
  PLANET_RADIUS_KM,
  PLANET_RING_NORMAL,
} from '../world/atmosphereConfig';

const SKY_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler3D uShapeTex;
uniform vec3 uCamRelCenter;   // Exact float64 (camPos - planetCenter)
uniform float uCCloudTop;     // Exact float64 (|oc|-R_cloud)*(|oc|+R_cloud)
uniform float uCAtmoOuter;    // Exact float64 (|oc|-R_atmo)*(|oc|+R_atmo)
uniform float uCamAltKm;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uGlobalFlash;

const float PLANET_R = ${PLANET_RADIUS_KM.toFixed(1)};
const float CLOUD_TOP_R = ${PLANET_CLOUD_TOP_R.toFixed(1)};
const float ATMO_OUTER_R = ${PLANET_ATMO_OUTER_R.toFixed(1)};
const vec3 RING_N = vec3(${PLANET_RING_NORMAL[0].toFixed(5)}, ${PLANET_RING_NORMAL[1].toFixed(5)}, ${PLANET_RING_NORMAL[2].toFixed(5)});

// Grazing back-left sun keeps the dive side in brooding night while lighting a haunting crescent terminator
// that reveals the Great Crimson Anticyclone, Pearl Ovals, and swirling Jovian bands!
const vec3 SUN_DIR = normalize(vec3(-0.74, -0.34, -0.58));

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0,0,0));
  float n100 = hash13(i + vec3(1,0,0));
  float n010 = hash13(i + vec3(0,1,0));
  float n110 = hash13(i + vec3(1,1,0));
  float n001 = hash13(i + vec3(0,0,1));
  float n101 = hash13(i + vec3(1,0,1));
  float n011 = hash13(i + vec3(0,1,1));
  float n111 = hash13(i + vec3(1,1,1));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

vec3 starLayer(vec3 dir, float scale, float density, float brightness) {
  vec3 p = dir * scale;
  vec3 id = floor(p);
  vec3 f = fract(p) - 0.5;
  vec3 rnd = hash33(id);
  if (rnd.x > density) return vec3(0.0);

  vec3 jitter = (rnd - 0.5) * 0.72;
  float d = length(f - jitter);
  float size = mix(0.025, 0.068, pow(rnd.y, 3.5));
  float core = smoothstep(size, 0.0, d);
  core = core * core;

  vec3 col = mix(vec3(0.84, 0.90, 1.0), vec3(1.0, 0.93, 0.82), rnd.z);
  float twinkle = 0.88 + 0.12 * sin(uTime * (1.1 + rnd.z * 2.2) + rnd.x * 62.8);
  return col * core * brightness * (0.28 + 0.72 * pow(rnd.y, 1.8)) * twinkle;
}

// Cancellation-free ray-sphere intersection using exact float64 cExact = (|oc|-R)*(|oc|+R).
vec2 intersectSphereExact(vec3 oc, vec3 rd, float cExact) {
  float b = dot(oc, rd);
  float h = b * b - cExact;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// Evaluate translucent Cassini-style dust rings at ray intersection (returns rgb + alpha).
vec4 evalRings(vec3 oc, vec3 rd, out float tRingOut) {
  tRingOut = -1.0;
  float denom = dot(rd, RING_N);
  if (abs(denom) < 1e-4) return vec4(0.0);
  float tRing = -dot(oc, RING_N) / denom;
  if (tRing <= 0.0) return vec4(0.0);

  vec3 hit = oc + rd * tRing;
  float rDist = length(hit);
  float rInner = PLANET_R * 1.28;
  float rOuter = PLANET_R * 2.26;
  if (rDist <= rInner || rDist >= rOuter) return vec4(0.0);

  tRingOut = tRing;
  float u = (rDist - rInner) / (rOuter - rInner);

  float n0 = noise3(vec3(u * 14.0, 1.7, 3.2));
  float n1 = noise3(vec3(u * 44.0, 5.1, 2.3));
  float n2 = noise3(vec3(u * 120.0, 8.4, 0.9));
  float ringC = smoothstep(0.0, 0.17, u) * smoothstep(0.32, 0.17, u) * 0.24;
  float ringB = smoothstep(0.15, 0.28, u) * smoothstep(0.61, 0.53, u) * (0.62 + 0.38 * n0);
  float ringA = smoothstep(0.60, 0.66, u) * smoothstep(1.0, 0.84, u) * (0.44 + 0.36 * n0);
  float cassini = 1.0 - 0.93 * exp(-pow((u - 0.585) / 0.025, 2.0));
  float encke = 1.0 - 0.78 * exp(-pow((u - 0.86) / 0.008, 2.0));
  float micro = 0.72 + 0.20 * n1 + 0.08 * n2;
  float density = (ringC + ringB + ringA) * cassini * encke * micro;

  float proj = dot(hit, SUN_DIR);
  float perpDist = length(hit - SUN_DIR * proj);
  float inShadow = (proj < 0.0) ? smoothstep(CLOUD_TOP_R * 0.97, CLOUD_TOP_R * 1.04, perpDist) : 1.0;

  vec3 ringCol = mix(vec3(0.24, 0.24, 0.28), vec3(0.48, 0.43, 0.41), n1);
  vec3 radiance = ringCol * density * mix(0.015, 0.50, inShadow);
  float alpha = clamp(density * 0.76, 0.0, 0.84);
  return vec4(radiance, alpha);
}

// Helper: evaluate an elliptical swirling Jovian storm vortex on the unit sphere!
// Returns vec2(stormMask, swirlPattern) with zero pole pinch!
vec2 evalJovianStorm(
  vec3 n, vec3 centerDir, vec3 axisY,
  float radZonal, float radMerid, float spinSpeed, float swirlTwist, float turbVal
) {
  // Local tangent basis aligned with zonal (east-west) & meridional (north-south) directions
  vec3 east = normalize(cross(axisY, centerDir));
  vec3 north = cross(centerDir, east);
  float ang = acos(clamp(dot(n, centerDir), -1.0, 1.0));
  if (ang > max(radZonal, radMerid) * 1.85) return vec2(0.0);

  vec3 d = n - centerDir * dot(n, centerDir);
  vec2 uv = vec2(dot(d, east) / radZonal, dot(d, north) / radMerid);
  float r = length(uv);
  float mask = smoothstep(1.35, 0.22, r);
  if (mask <= 0.001) return vec2(0.0);

  float eyeSmooth = smoothstep(0.0, 0.14, r);
  float theta = atan(uv.y, uv.x) + swirlTwist * exp(-r * 1.65) + uTime * spinSpeed;
  float arms = mix(0.5, 0.5 + 0.5 * sin(theta * 3.0 + turbVal * 3.4 - r * 3.8), eyeSmooth);
  // Subtle bright outer collar ring vs churning inner core
  float collar = smoothstep(0.55, 0.92, r) * smoothstep(1.32, 0.92, r);
  return vec2(mask, clamp(arms * 0.78 + collar * 0.35, 0.0, 1.0));
}

// Rich, multi-storm, counter-rotating NASA Juno-inspired nocturnal gas giant shader!
vec3 shadeOrbitalPlanet(vec3 surfN, vec3 rd) {
  vec3 axisY = RING_N;
  vec3 axisX = normalize(cross(vec3(0.0, 1.0, 0.0), axisY));
  vec3 axisZ = cross(axisX, axisY);

  vec3 eqP = vec3(dot(surfN, axisX), dot(surfN, axisY), dot(surfN, axisZ));
  float lat = asin(clamp(eqP.y, -1.0, 1.0));
  float lon = atan(eqP.z, eqP.x);

  // Counter-rotating multi-speed zonal jet streams! Different latitudes drift at opposite directions & speeds!
  float jetDir = sin(lat * 15.0 + 0.4) * 0.0085 + sin(lat * 29.0) * 0.0042;
  float shearLon = lon + uTime * jetDir;
  vec3 advN = axisX * (cos(lat) * cos(shearLon)) + axisY * sin(lat) + axisZ * (cos(lat) * sin(shearLon));

  // Multi-scale 3D seamless fluid eddies & Kelvin-Helmholtz wave curls along band boundaries
  vec4 fMacro = texture(uShapeTex, fract(advN * 2.6 + vec3(uTime * 0.0005, 0.0, 0.0)));
  vec4 fMid   = texture(uShapeTex, fract(advN * 7.2 + (fMacro.rgb - 0.5) * 0.42));
  vec4 fFine  = texture(uShapeTex, fract(advN * 18.0 + (fMid.rgb - 0.5) * 0.28));

  // Domain-warped latitude produces realistic sinuous Jovian belts, plumes & festoons
  float shearLat = lat + (fMacro.r - 0.5) * 0.13 + (fMid.g - 0.5) * 0.055 + (fFine.b - 0.5) * 0.018;
  float bMajor = sin(shearLat * 16.0 + fMacro.g * 1.5) * 0.5 + 0.5;
  float bSub   = sin(shearLat * 38.0 - fMid.r * 2.4 + 0.9) * 0.5 + 0.5;
  float bFine  = sin(shearLat * 76.0 + fFine.g * 3.1) * 0.5 + 0.5;
  float festoon = smoothstep(0.28, 0.78, fMid.b * 0.58 + fFine.r * 0.42);

  // Authentic brooding mineral Jovian band chemistry (terracotta-rust, cream-ochre, dark umber, Juno polar slate-indigo!)
  vec3 deepUmber   = vec3(0.075, 0.058, 0.062);
  vec3 rustBelt    = vec3(0.235, 0.115, 0.082);
  vec3 ochreZone   = vec3(0.325, 0.275, 0.228);
  vec3 creamPlume  = vec3(0.415, 0.375, 0.330);
  vec3 polarIndigo = vec3(0.065, 0.115, 0.205);
  vec3 polarCyan   = vec3(0.115, 0.195, 0.285);

  // Mix equatorial rusty/ochre belts with pale cream ammonia zones & dark umber lanes
  vec3 albedo = mix(deepUmber, rustBelt, smoothstep(0.20, 0.72, bMajor));
  albedo = mix(albedo, ochreZone, smoothstep(0.42, 0.85, bSub) * (0.55 + 0.45 * festoon));
  albedo = mix(albedo, creamPlume, smoothstep(0.66, 0.95, bMajor * 0.5 + bFine * 0.5) * festoon * 0.70);

  // Juno-inspired high-latitude cold slate-indigo & cyan-blue polar bands!
  float polarMask = smoothstep(0.42, 0.86, abs(eqP.y));
  vec3 polarCol = mix(polarIndigo, polarCyan, bSub * 0.6 + fMid.g * 0.4);
  albedo = mix(albedo, polarCol, polarMask * 0.78);

  // =========================================================================
  // DIVERSE NAMED JOVIAN STORM ECOSYSTEM (Different sizes, colors, speeds, directions!)
  // =========================================================================
  float stormElectricBoost = 0.0;

  // 1. THE GREAT CRIMSON-RUST ANTICYCLONE (~18,000 km across — Jupiter Great Red Spot scale!)
  // Positioned prominently on the mid-left hemisphere catching dramatic grazing terminator light!
  vec2 grs = evalJovianStorm(
    surfN, normalize(vec3(-0.34, 0.80, 0.49)), axisY,
    0.20, 0.125, -0.022, 4.6, fFine.r
  );
  if (grs.x > 0.001) {
    vec3 grsCore = mix(vec3(0.28, 0.085, 0.055), vec3(0.46, 0.165, 0.095), grs.y);
    vec3 grsRim = vec3(0.38, 0.30, 0.24);
    vec3 grsCol = mix(grsCore, grsRim, smoothstep(0.55, 0.98, grs.y) * 0.42);
    albedo = mix(albedo, grsCol, grs.x * 0.92);
    stormElectricBoost = max(stormElectricBoost, grs.x * 0.65);
  }

  // 2. THE GREAT DARK ENTRY SUPER-CYCLONE (~14,000 km deep obsidian-indigo maelstrom at dive target!)
  vec2 entryCyc = evalJovianStorm(
    surfN, normalize(vec3(0.02, 0.985, 0.14)), axisY,
    0.16, 0.145, 0.032, -4.4, fMid.g
  );
  if (entryCyc.x > 0.001) {
    vec3 cycCol = mix(vec3(0.028, 0.042, 0.078), vec3(0.11, 0.155, 0.24), entryCyc.y);
    albedo = mix(albedo, cycCol, entryCyc.x * 0.88);
    stormElectricBoost = max(stormElectricBoost, entryCyc.x * 0.95);
  }

  // 3. STRING OF 3 FAST-SPINNING PEARL-WHITE / IVORY OVALS (~4,500-6,500 km each!)
  vec2 p1 = evalJovianStorm(surfN, normalize(vec3(0.24, 0.86, 0.45)), axisY, 0.075, 0.058, 0.068, 3.8, fFine.g);
  vec2 p2 = evalJovianStorm(surfN, normalize(vec3(0.45, 0.77, 0.44)), axisY, 0.068, 0.052, 0.075, 4.1, fFine.b);
  vec2 p3 = evalJovianStorm(surfN, normalize(vec3(-0.06, 0.86, 0.50)), axisY, 0.062, 0.048, 0.082, 3.6, fFine.r);
  float pearlMask = max(p1.x, max(p2.x, p3.x));
  if (pearlMask > 0.001) {
    float pSwirl = max(p1.x * p1.y, max(p2.x * p2.y, p3.x * p3.y));
    vec3 pearlCol = mix(vec3(0.32, 0.30, 0.28), vec3(0.52, 0.48, 0.44), pSwirl);
    albedo = mix(albedo, pearlCol, pearlMask * 0.85);
    stormElectricBoost = max(stormElectricBoost, pearlMask * 0.55);
  }

  // 4. ELONGATED AMBER-OCHRE TURBULENT BARGE STORM (~11,500 km fast chaotic golden-umber wedge!)
  vec2 barge = evalJovianStorm(
    surfN, normalize(vec3(-0.46, 0.68, 0.56)), axisY,
    0.16, 0.068, 0.055, -5.2, fFine.b
  );
  if (barge.x > 0.001) {
    vec3 bargeCol = mix(vec3(0.18, 0.11, 0.055), vec3(0.42, 0.28, 0.14), barge.y);
    albedo = mix(albedo, bargeCol, barge.x * 0.86);
    stormElectricBoost = max(stormElectricBoost, barge.x * 0.60);
  }

  // 5. JUNO POLAR CYAN-SLATE CYCLONE CLUSTER (~8,500 km & ~6,500 km cool deep-teal storms on upper-right!)
  vec2 pol1 = evalJovianStorm(surfN, normalize(vec3(0.38, 0.84, -0.38)), axisY, 0.115, 0.10, -0.048, 4.9, fFine.r);
  vec2 pol2 = evalJovianStorm(surfN, normalize(vec3(0.16, 0.90, -0.40)), axisY, 0.085, 0.078, 0.058, -4.2, fMid.r);
  float polMask = max(pol1.x, pol2.x);
  if (polMask > 0.001) {
    float polSwirl = max(pol1.x * pol1.y, pol2.x * pol2.y);
    vec3 polStormCol = mix(vec3(0.045, 0.095, 0.165), vec3(0.16, 0.28, 0.38), polSwirl);
    albedo = mix(albedo, polStormCol, polMask * 0.86);
    stormElectricBoost = max(stormElectricBoost, polMask * 0.80);
  }

  // 6. SCATTERED SMALLER DARK VIOLET-UMBER SHEAR EDDIES across all band boundaries!
  float eddyMask = smoothstep(0.68, 0.92, fMid.a * 0.65 + fFine.r * 0.35) * (1.0 - polarMask * 0.5);
  albedo = mix(albedo, vec3(0.14, 0.095, 0.135), eddyMask * 0.45);

  // =========================================================================
  // BROODING NOCTURNAL LIGHTING: Grazing Crescent Terminator + Subtle Ring-Shine
  // =========================================================================
  float ndl = dot(surfN, SUN_DIR);
  float sunWrap = smoothstep(-0.12, 0.56, ndl);
  float terminatorWarm = exp(-pow((ndl - 0.02) / 0.13, 2.0)) * 0.35;

  // Ring-shine gently illuminates the dark nightside bands & storms so their varied colors remain ominously legible!
  float ndv = max(0.0, dot(surfN, -rd));
  float ringShine = (0.115 + 0.065 * abs(eqP.y)) * (0.50 + 0.50 * bMajor);

  float limb = pow(1.0 - ndv, 3.3);
  vec3 dayCol = albedo * (sunWrap * 1.32) + vec3(0.32, 0.22, 0.16) * terminatorWarm * albedo;
  vec3 nightCol = albedo * ringShine * vec3(0.84, 0.88, 1.04);
  vec3 limbScatter = vec3(0.20, 0.30, 0.48) * limb * smoothstep(-0.32, 0.28, ndl) * 0.88
                   + vec3(0.020, 0.032, 0.054) * limb;

  vec3 col = dayCol + nightCol + limbScatter;

  // Cast crisp ring shadow onto the sunlit crescent!
  float denomR = dot(SUN_DIR, RING_N);
  if (ndl > -0.05 && abs(denomR) > 1e-4) {
    vec3 surfP = surfN * CLOUD_TOP_R;
    float tRS = -dot(surfP, RING_N) / denomR;
    if (tRS > 0.0) {
      vec3 rHit = surfP + SUN_DIR * tRS;
      float rD = length(rHit);
      if (rD > PLANET_R * 1.28 && rD < PLANET_R * 2.26) {
        float ru = (rD - PLANET_R * 1.28) / (PLANET_R * 0.98);
        float rMask = smoothstep(0.0, 0.15, ru) * smoothstep(1.0, 0.85, ru)
                    * (1.0 - 0.85 * exp(-pow((ru - 0.585) / 0.028, 2.0)));
        col *= (1.0 - rMask * 0.58 * sunWrap);
      }
    }
  }

  // =========================================================================
  // DIVERSE CONTINENT-SIZED NIGHT-SIDE STORM LIGHTNING (Zero square borders!)
  // =========================================================================
  float nightMask = smoothstep(0.22, -0.06, ndl);
  if (nightMask > 0.01) {
    vec3 cellCoord = surfN * 28.0;
    vec3 cellId = floor(cellCoord);
    vec3 cellLocal = fract(cellCoord) - 0.5;
    vec3 rnd = hash33(cellId);
    // Concentrate electrical bursts inside active storm systems & shear belts
    float threshold = 0.82 - stormElectricBoost * 0.34;
    if (rnd.x > threshold) {
      // Varied cadence: fast crackling cells vs slow massive Jovian superbolts!
      float period = mix(1.8, 6.2, rnd.y);
      float phase = mod(uTime + rnd.z * 43.0, period);
      float s0 = exp(-phase * mix(16.0, 8.0, rnd.y)) * step(0.0, phase);
      float s1 = exp(-(phase - 0.11) * 15.0) * step(0.11, phase) * 0.78;
      float s2 = exp(-(phase - 0.24) * 17.0) * step(0.24, phase) * 0.52;
      float pulse = max(s0, max(s1, s2));
      if (pulse > 0.01) {
        vec3 centerOff = (rnd - 0.5) * 0.34;
        float distCell = length(cellLocal - centerOff);
        float cellWin = smoothstep(0.32, 0.05, distCell);
        if (cellWin > 0.001) {
          float coreGlow = exp(-distCell * distCell * 54.0);
          float wideHalo = exp(-distCell * distCell * 13.0) * 0.44;
          float cloudDiffuse = 0.58 + 0.42 * fFine.r;
          // Distinct electrical colors per storm type: classic blue-white, deep polar cyan, or subtle violet-blue!
          vec3 boltBase = mix(vec3(0.30, 0.62, 1.0), vec3(0.22, 0.80, 1.0), step(0.62, rnd.z));
          boltBase = mix(boltBase, vec3(0.56, 0.46, 1.0), step(0.84, rnd.z));
          vec3 boltCol = mix(boltBase, vec3(0.78, 0.90, 1.0), coreGlow);
          col += boltCol * (coreGlow * 1.45 + wideHalo) * cellWin * cloudDiffuse * pulse * nightMask * (0.72 + 0.62 * stormElectricBoost);
        }
      }
    }
  }

  return col;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  vec3 oc = uCamRelCenter;
  float camAlt = uCamAltKm;

  float upperAtmClear = smoothstep(78.0, 122.0, camAlt);

  vec3 col = vec3(0.0010, 0.0014, 0.0026);

  if (upperAtmClear > 0.002) {
    vec3 galDir = normalize(vec3(rd.x * 0.76 - rd.y * 0.65, rd.x * 0.65 + rd.y * 0.76, rd.z));
    float band = exp(-abs(galDir.y) * 5.8);
    float dust = noise3(galDir * 4.5) * 0.6 + noise3(galDir * 11.0) * 0.4;
    float rift = smoothstep(0.30, 0.72, noise3(galDir * 8.5 + vec3(2.1, 0.4, 5.7)));
    vec3 nebula = vec3(0.016, 0.020, 0.032) * band * dust * (0.4 + 0.6 * rift);

    vec3 stars = vec3(0.0);
    stars += starLayer(rd, 85.0,  0.08, 3.9);
    stars += starLayer(rd, 175.0, 0.14, 1.9);
    stars += starLayer(rd, 320.0, 0.22, 0.85);
    stars += starLayer(rd, 540.0, 0.28, 0.36);

    col += (nebula + stars) * upperAtmClear;

    // Distant Star System A terrestrial outpost planet (behind you in the starfield)
    vec3 outpostDir = normalize(vec3(0.30, 0.34, 0.89));
    float cosOut = dot(rd, outpostDir);
    float angularRad = 0.014;
    if (cosOut > cos(angularRad * 4.5)) {
      float angDist = acos(clamp(cosOut, -1.0, 1.0));
      float disc = smoothstep(angularRad, angularRad * 0.92, angDist);
      if (disc > 0.001) {
        vec3 oRight = normalize(cross(outpostDir, vec3(0.0, 1.0, 0.0)));
        vec3 oUp = cross(oRight, outpostDir);
        vec2 local = vec2(dot(rd - outpostDir, oRight), dot(rd - outpostDir, oUp)) / angularRad;
        float z2 = max(0.0, 1.0 - dot(local, local));
        vec3 surfN = normalize(oRight * local.x + oUp * local.y - outpostDir * sqrt(z2));
        float lit = smoothstep(-0.06, 0.52, dot(surfN, SUN_DIR));
        float atmRim = pow(1.0 - sqrt(z2), 3.0) * smoothstep(-0.2, 0.35, dot(surfN, SUN_DIR));
        float tex = noise3(surfN * 5.0) * 0.65 + noise3(surfN * 12.0) * 0.35;
        vec3 surfCol = mix(vec3(0.14, 0.18, 0.24), vec3(0.42, 0.45, 0.48), tex);
        vec3 planetLight = surfCol * lit * 0.62 + vec3(0.34, 0.48, 0.64) * atmRim * 0.65;
        col = mix(col, planetLight, disc * upperAtmClear);
      }
      float haloFade = smoothstep(angularRad * 4.2, angularRad * 1.0, angDist);
      float halo = exp(-angDist / (angularRad * 0.95)) * haloFade * 0.042;
      col += vec3(0.24, 0.31, 0.42) * halo * upperAtmClear;
    }

    // Exact float64-backed ray-sphere intersections at true Jupiter R = 70,000 km!
    vec2 hitPlanet = intersectSphereExact(oc, rd, uCCloudTop);
    vec2 hitAtmo = intersectSphereExact(oc, rd, uCAtmoOuter);

    float tPlanet = (hitPlanet.x > 0.0) ? hitPlanet.x : -1.0;
    float tRing = -1.0;
    vec4 ringEval = evalRings(oc, rd, tRing);

    // 2a. Rear ring arc (unoccluded by planet)
    if (tRing > 0.0 && tPlanet < 0.0) {
      col = col * (1.0 - ringEval.a * 0.65 * upperAtmClear) + ringEval.rgb * upperAtmClear;
    }

    // 2b. Solid 70,000 km orbital Jupiter sphere FIRST (before foreground Rayleigh limb haze so the
    //     foreground haze wraps seamlessly across the horizon with ZERO knife-edge cutoff at 150->95 km!)
    if (tPlanet > 0.0) {
      vec3 hitP = oc + rd * tPlanet;
      vec3 surfN = normalize(hitP);
      vec3 planetCol = shadeOrbitalPlanet(surfN, rd);
      float orbitalShellVis = smoothstep(95.0, 175.0, camAlt);
      vec3 interiorDark = vec3(0.0035, 0.006, 0.012);
      col = mix(interiorDark, planetCol, orbitalShellVis);
    }

    // 2c. Seamless Rayleigh/haze stratospheric limb scattering (drawn OVER both sky AND planetary horizon!)
    if (hitAtmo.y > 0.0) {
      float t0 = max(0.0, hitAtmo.x);
      float t1 = (tPlanet > 0.0) ? min(tPlanet, hitAtmo.y) : hitAtmo.y;
      if (t1 > t0) {
        vec3 closestP = oc + rd * clamp(-dot(oc, rd), t0, t1);
        float minR = length(closestP);
        float hNorm = clamp((minR - CLOUD_TOP_R) / (ATMO_OUTER_R - CLOUD_TOP_R), 0.0, 1.0);
        vec3 ocDir = normalize(oc);
        float radialCos = dot(ocDir, rd);
        float grazing = smoothstep(0.58, -0.02, radialCos);
        // Smoothly damp hard chord-length jump across the R+90 tangent when skimming low (< 380 km)
        float lowEntry = smoothstep(380.0, 110.0, camAlt);
        float rawPath = clamp((t1 - t0) / 14000.0, 0.0, 1.0);
        // Below 380 km, fade limb glow smoothly across the horizon band rather than snapping at tPlanet
        float horizBand = exp(-pow((radialCos + 0.035) / 0.145, 2.0));
        float smoothPath = mix(rawPath, max(rawPath * 0.55, horizBand * 0.42), lowEntry);
        float haloExp = exp(-hNorm * 6.8) * smoothPath * mix(grazing, 1.0, smoothstep(400.0, 2400.0, camAlt));

        vec3 limbN = normalize(oc + rd * (0.5 * (t0 + t1)));
        float sunSide = smoothstep(-0.28, 0.35, dot(limbN, SUN_DIR));
        vec3 limbCol = mix(vec3(0.016, 0.029, 0.054), vec3(0.24, 0.38, 0.62), sunSide);
        limbCol += vec3(0.014, 0.030, 0.065) * clamp(uGlobalFlash * 0.05, 0.0, 0.40);
        // On planet-hitting grazing rays, gently attenuate haze toward nadir so lower clouds stay deep dark
        float planetFade = (tPlanet > 0.0)
          ? smoothstep(-0.42, -0.02, radialCos)
          : 1.0;
        col += limbCol * haloExp * 1.12 * planetFade * upperAtmClear;
      }
    }

    // 2d. Front ring arc passing IN FRONT of the colossal dark planet!
    if (tRing > 0.0 && tPlanet > 0.0 && tRing < tPlanet) {
      col = col * (1.0 - ringEval.a * 0.72 * upperAtmClear) + ringEval.rgb * upperAtmClear;
    }
  }

  // 3. Deep interior atmospheric backdrop once inside the cloud layers -> supercritical H2 -> metallic H -> core edge!
  float deepFactor = smoothstep(35.0, -45.0, camAlt);
  vec3 deepInterior = mix(
    vec3(0.0035, 0.0055, 0.011),
    vec3(0.0022, 0.0062, 0.012),
    deepFactor
  );
  vec3 flashAir = mix(vec3(0.007, 0.015, 0.034), vec3(0.005, 0.020, 0.032), deepFactor)
                * clamp(uGlobalFlash * 0.05, 0.0, 0.38);

  // Below -140 km: Supercritical Fluid Hydrogen Ocean -> Liquid Metallic Hydrogen Dynamo -> Core Edge!
  float supercritBlend = smoothstep(-140.0, -1800.0, camAlt);
  if (supercritBlend > 0.002) {
    float metallicBlend = smoothstep(-10000.0, -32000.0, camAlt);
    float coreProx = smoothstep(-36000.0, -56000.0, camAlt);

    vec3 swirlCoord = rd * vec3(2.2, 3.8, 2.2) + vec3(uTime * 0.018, -uTime * 0.012, uTime * 0.014);
    float f1 = texture(uShapeTex, fract(swirlCoord * 0.25)).g;
    float f2 = texture(uShapeTex, fract(swirlCoord * 0.62 + vec3(f1 * 0.25))).r;

    // Dense pressurized supercritical fluid currents (deep dark indigo-teal)
    vec3 scCol = vec3(0.003, 0.011, 0.022) + vec3(0.008, 0.024, 0.042) * f1 * f2;

    // Liquid metallic hydrogen dynamo: slow undulating magnetic current filaments in deep violet/cyan-indigo
    float dynamoVein = smoothstep(0.58, 0.90, f1 * 0.55 + f2 * 0.45) * (0.55 + 0.45 * sin(uTime * 0.65 + rd.x * 4.0));
    vec3 metCol = vec3(0.004, 0.006, 0.018) + vec3(0.028, 0.045, 0.115) * dynamoVein;

    // Ominous deep thermal furnace nadir glow radiating from the unimaginable planetary core directly below!
    float nadir = pow(clamp(-rd.y * 0.85 + 0.15, 0.0, 1.0), 2.4);
    float thermalPulse = 0.78 + 0.22 * sin(uTime * 0.85 + f2 * 5.0);
    vec3 coreFurnace = vec3(0.24, 0.045, 0.018) * nadir * coreProx * thermalPulse * (0.45 + 0.55 * f1);

    vec3 abyssDeep = mix(scCol, metCol, metallicBlend) + coreFurnace;
    deepInterior = mix(deepInterior, abyssDeep, supercritBlend);
  }

  col = mix(deepInterior + flashAir, col, upperAtmClear);

  fragColor = vec4(col, 1.0);
}
`;

export class SkyPass {
  private program: WebGLProgram;
  private u: UniformCache;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, FULLSCREEN_VERT, SKY_FRAG, 'skyPass');
    this.u = new UniformCache(gl, this.program);
  }

  render(params: {
    shapeTex3D: WebGLTexture;
    camRelCenter: Vec3;
    cCloudTop: number;
    cAtmoOuter: number;
    camAltKm: number;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    tanHalfFov: number;
    aspect: number;
    time: number;
    globalFlash: number;
  }): void {
    const gl = this.gl;
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, params.shapeTex3D);
    gl.uniform1i(this.u.loc('uShapeTex'), 0);

    gl.uniform3fv(this.u.loc('uCamRelCenter'), params.camRelCenter);
    gl.uniform1f(this.u.loc('uCCloudTop'), params.cCloudTop);
    gl.uniform1f(this.u.loc('uCAtmoOuter'), params.cAtmoOuter);
    gl.uniform1f(this.u.loc('uCamAltKm'), params.camAltKm);
    gl.uniform3fv(this.u.loc('uCamRight'), params.right);
    gl.uniform3fv(this.u.loc('uCamUp'), params.up);
    gl.uniform3fv(this.u.loc('uCamForward'), params.forward);
    gl.uniform1f(this.u.loc('uTanHalfFov'), params.tanHalfFov);
    gl.uniform1f(this.u.loc('uAspect'), params.aspect);
    gl.uniform1f(this.u.loc('uTime'), params.time);
    gl.uniform1f(this.u.loc('uGlobalFlash'), params.globalFlash);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }
}
