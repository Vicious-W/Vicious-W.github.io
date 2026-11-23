// Full-resolution (2560x1600) Star System A Deep Space & Orbital Gas Giant Renderer:
// - Crisp multi-magnitude starfield, faint galactic dust lane, and distant terrestrial outpost planet
// - Exact analytic 3D Gas Giant Sphere (R = 6,000 km) with swirling Jupiter zonal bands (via 3D volume texture),
//   great dark cyclone at the dive target, grazing sunlit crescent & thin Rayleigh atmospheric limb,
//   and continent-sized silent blue-white lightning cells flickering across the dark night-side hemisphere!
// - True 3D depth-ordered Cassini planetary rings (front arc passes across dark planet, back arc occluded,
//   planetary umbra shadow cuts cleanly across the ring sweep!)
// - Seamless transition down into the 3D volumetric Jovian cloud interior (alt < 120 km).

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Vec3 } from '../core/math';
import { PLANET_CENTER, PLANET_RADIUS_KM, PLANET_RING_NORMAL } from '../world/atmosphereConfig';

const SKY_FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler3D uShapeTex;
uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uGlobalFlash;
uniform float uCamAltKm;

const float PLANET_R = ${PLANET_RADIUS_KM.toFixed(1)};
const float CLOUD_TOP_R = ${(PLANET_RADIUS_KM + 86.0).toFixed(1)};
const float ATMO_OUTER_R = ${(PLANET_RADIUS_KM + 275.0).toFixed(1)};
const vec3 P_CENTER = vec3(${PLANET_CENTER[0].toFixed(1)}, ${PLANET_CENTER[1].toFixed(1)}, ${PLANET_CENTER[2].toFixed(1)});
const vec3 RING_N = vec3(${PLANET_RING_NORMAL[0].toFixed(5)}, ${PLANET_RING_NORMAL[1].toFixed(5)}, ${PLANET_RING_NORMAL[2].toFixed(5)});

// Star System A distant sun behind-left of the planet:
// Keeps the entire dive hemisphere in TRUE BROODING NIGHT while sculpting a haunting thin sunlit crescent limb!
const vec3 SUN_DIR = normalize(vec3(-0.74, -0.44, -0.51));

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

// Analytic ray-sphere intersection relative to sphere center (oc = ro - center).
// Returns vec2(tNear, tFar); returns vec2(-1.0) on miss.
vec2 intersectSphere(vec3 oc, vec3 rd, float r) {
  float b = dot(oc, rd);
  float c = dot(oc, oc) - r * r;
  float h = b * b - c;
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

  vec3 hit = oc + rd * tRing; // Planet-centered ring hit point
  float rDist = length(hit);
  float rInner = PLANET_R * 1.26;
  float rOuter = PLANET_R * 2.22;
  if (rDist <= rInner || rDist >= rOuter) return vec4(0.0);

  tRingOut = tRing;
  float u = (rDist - rInner) / (rOuter - rInner);

  // Ethereal asymmetric Cassini-style ring bands (C, B, Cassini Division, A, Encke Gap)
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

  // Cast crisp cylindrical planetary umbra shadow across the night-side ring sweep!
  float proj = dot(hit, SUN_DIR);
  float perpDist = length(hit - SUN_DIR * proj);
  float inShadow = (proj < 0.0) ? smoothstep(CLOUD_TOP_R * 0.97, CLOUD_TOP_R * 1.045, perpDist) : 1.0;

  // Subtle forward/grazing ice-dust illumination (pale silver-taupe, cool dark shadow)
  vec3 ringCol = mix(vec3(0.24, 0.25, 0.30), vec3(0.46, 0.44, 0.46), n1);
  vec3 radiance = ringCol * density * mix(0.014, 0.52, inShadow);
  float alpha = clamp(density * 0.78, 0.0, 0.85);
  return vec4(radiance, alpha);
}

// Render the colossal Jupiter-scale planet sphere when viewed from deep space / high orbit.
vec3 shadeOrbitalPlanet(vec3 surfN, vec3 rd) {
  // Build equatorial orthonormal basis aligned with RING_N so Jupiter belts wrap parallel to the rings!
  vec3 axisY = RING_N;
  vec3 axisX = normalize(cross(vec3(0.0, 1.0, 0.0), axisY));
  vec3 axisZ = cross(axisX, axisY);

  vec3 eqP = vec3(dot(surfN, axisX), dot(surfN, axisY), dot(surfN, axisZ));
  float lat = asin(clamp(eqP.y, -1.0, 1.0));
  float lon = atan(eqP.z, eqP.x);

  // Subtle differential planetary rotation & Kelvin-Helmholtz fluid shear!
  float drift = uTime * 0.0006;
  vec3 n3 = surfN * 2.8 + vec3(drift, 0.0, -drift * 0.6);
  vec4 f1 = texture(uShapeTex, fract(n3));
  vec4 f2 = texture(uShapeTex, fract(surfN * 7.5 + (f1.rgb - 0.5) * 0.35 + vec3(drift * 1.8, 0.0, 0.0)));

  // Swirl-warped zonal storm belts (classic brooding Jovian bands + eddies!)
  float shearLat = lat + (f1.r - 0.5) * 0.14 + (f2.g - 0.5) * 0.055;
  float belt1 = sin(shearLat * 18.0 + f1.g * 1.6) * 0.5 + 0.5;
  float belt2 = sin(shearLat * 42.0 - f2.r * 2.1 + 0.8) * 0.5 + 0.5;
  float festoon = smoothstep(0.32, 0.78, f2.b * 0.6 + f1.r * 0.4);

  // Colossal Great Dark Entry Cyclone centered right at the dive pole (0, +1, 0) — smooth eye with zero pinch!
  float poleDist = acos(clamp(surfN.y, -1.0, 1.0));
  float cycloneMask = smoothstep(0.26, 0.035, poleDist);
  float eyeSmooth = smoothstep(0.0, 0.032, poleDist);
  float swirlAng = atan(surfN.z, surfN.x) + 4.4 * exp(-poleDist * 9.0) + uTime * 0.015;
  float cycloneArms = mix(0.5, 0.5 + 0.5 * sin(swirlAng * 3.0 + f2.r * 3.2), eyeSmooth);
  float cycloneEye = smoothstep(0.05, 0.008, poleDist);

  // Brooding, low-key dark gas giant albedo (muted charcoal-slate, pale cold ochre-gray belts, dark storm eye)
  vec3 darkBelt = vec3(0.055, 0.062, 0.085);
  vec3 midZone = vec3(0.16, 0.165, 0.19);
  vec3 paleBand = vec3(0.28, 0.26, 0.26);
  vec3 albedo = mix(darkBelt, midZone, belt1);
  albedo = mix(albedo, paleBand, belt2 * festoon * 0.58);
  albedo = mix(albedo, vec3(0.035, 0.046, 0.075) * (0.55 + 0.75 * cycloneArms), cycloneMask * 0.80);
  albedo *= (1.0 - cycloneEye * 0.45);

  // Haunting grazing crescent sunlight + dramatic nightside darkness with subtle ring-shine relief
  float ndl = dot(surfN, SUN_DIR);
  float sunWrap = smoothstep(-0.10, 0.55, ndl);
  float terminatorWarm = exp(-pow((ndl - 0.02) / 0.12, 2.0)) * 0.32;

  // Subtle silvery ring-shine illuminates the dark nightside bands just enough to feel colossal & textured!
  float ndv = max(0.0, dot(surfN, -rd));
  float ringShine = (0.075 + 0.045 * abs(eqP.y)) * (0.45 + 0.55 * belt1);

  float limb = pow(1.0 - ndv, 3.4);
  vec3 dayCol = albedo * (sunWrap * 1.25) + vec3(0.28, 0.22, 0.19) * terminatorWarm * albedo;
  vec3 nightCol = albedo * ringShine * vec3(0.70, 0.82, 1.05);
  vec3 limbScatter = vec3(0.18, 0.28, 0.46) * limb * smoothstep(-0.32, 0.28, ndl) * 0.90
                   + vec3(0.022, 0.034, 0.058) * limb; // eerie faint airglow outlining the pitch-black night sphere!

  vec3 col = dayCol + nightCol + limbScatter;

  // Cast crisp ring shadow onto the sunlit side of the planet!
  float denomR = dot(SUN_DIR, RING_N);
  if (ndl > -0.05 && abs(denomR) > 1e-4) {
    vec3 surfP = surfN * CLOUD_TOP_R;
    float tRS = -dot(surfP, RING_N) / denomR;
    if (tRS > 0.0) {
      vec3 rHit = surfP + SUN_DIR * tRS;
      float rD = length(rHit);
      if (rD > PLANET_R * 1.26 && rD < PLANET_R * 2.22) {
        float ru = (rD - PLANET_R * 1.26) / (PLANET_R * 0.96);
        float rMask = smoothstep(0.0, 0.15, ru) * smoothstep(1.0, 0.85, ru)
                    * (1.0 - 0.85 * exp(-pow((ru - 0.585) / 0.028, 2.0)));
        col *= (1.0 - rMask * 0.58 * sunWrap);
      }
    }
  }

  // Continent-sized silent blue-white storm lightning flickering deep inside the dark night-side cloud bands!
  float nightMask = smoothstep(0.18, -0.08, ndl);
  if (nightMask > 0.01) {
    // Tiled spherical storm cells around the planet + extra activity inside the entry cyclone!
    vec3 cellCoord = surfN * 26.0;
    vec3 cellId = floor(cellCoord);
    vec3 cellLocal = fract(cellCoord) - 0.5;
    vec3 rnd = hash33(cellId);
    // Concentrate storms along active belts & around the Great Entry Cyclone
    float stormActive = step(0.84 - cycloneMask * 0.28, rnd.x);
    if (stormActive > 0.5) {
      float period = 2.6 + rnd.y * 5.2;
      float phase = mod(uTime + rnd.z * 37.0, period);
      float s0 = exp(-phase * 14.0) * step(0.0, phase);
      float s1 = exp(-(phase - 0.11) * 16.0) * step(0.11, phase) * 0.78;
      float s2 = exp(-(phase - 0.24) * 18.0) * step(0.24, phase) * 0.52;
      float pulse = max(s0, max(s1, s2));
      if (pulse > 0.01) {
        vec3 centerOff = (rnd - 0.5) * 0.34;
        float distCell = length(cellLocal - centerOff);
        // Smooth circular window hits 0.0 at r = 0.32 (strictly inside cube face at 0.5 - 0.17 = 0.33 -> ZERO square borders!)
        float cellWin = smoothstep(0.32, 0.05, distCell);
        if (cellWin > 0.001) {
          float coreGlow = exp(-distCell * distCell * 52.0);
          float wideHalo = exp(-distCell * distCell * 12.0) * 0.42;
          float cloudDiffuse = 0.60 + 0.40 * f2.r;
          vec3 boltCol = mix(vec3(0.30, 0.62, 1.0), vec3(0.74, 0.88, 1.0), coreGlow);
          col += boltCol * (coreGlow * 1.35 + wideHalo) * cellWin * cloudDiffuse * pulse * nightMask * (0.75 + 0.55 * cycloneMask);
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

  vec3 oc = uCamPos - P_CENTER;
  float camAlt = uCamAltKm;

  // Exterior space visibility fades smoothly out as you descend beneath the 96km cloud ceiling!
  float upperAtmClear = smoothstep(78.0, 122.0, camAlt);

  // 1. Deep starry space background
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

    // 2. Analytic 3D Planet Sphere, Outer Atmospheric Halo & Planetary Rings (exact depth sorting!)
    vec2 hitPlanet = intersectSphere(oc, rd, CLOUD_TOP_R);
    vec2 hitAtmo = intersectSphere(oc, rd, ATMO_OUTER_R);

    float tPlanet = (hitPlanet.x > 0.0) ? hitPlanet.x : -1.0;
    float tRing = -1.0;
    vec4 ringEval = evalRings(oc, rd, tRing);

    // 2a. Rear ring arc (behind planet or missing planet)
    if (tRing > 0.0 && (tPlanet < 0.0 || tRing > tPlanet)) {
      if (tPlanet < 0.0) {
        // Unoccluded ring sweeping through starry space
        col = col * (1.0 - ringEval.a * 0.65 * upperAtmClear) + ringEval.rgb * upperAtmClear;
      }
    }

    // 2b. Outer atmospheric limb halo (stays razor-thin & dark-night authentic even at alt = 140 km entry!)
    if (hitAtmo.y > 0.0) {
      float t0 = max(0.0, hitAtmo.x);
      float t1 = (tPlanet > 0.0) ? min(tPlanet, hitAtmo.y) : hitAtmo.y;
      if (t1 > t0) {
        // Compute ray's closest tangent approach to planet center; fade out steeply for overhead sky rays!
        vec3 closestP = oc + rd * clamp(-dot(oc, rd), t0, t1);
        float minR = length(closestP);
        float hNorm = clamp((minR - CLOUD_TOP_R) / (ATMO_OUTER_R - CLOUD_TOP_R), 0.0, 1.0);
        // Grazing limb factor: bright ONLY when skimming near the curved horizon, zero straight overhead!
        float grazing = smoothstep(0.55, 0.0, max(0.0, dot(normalize(oc), rd)));
        float pathFactor = clamp((t1 - t0) / 1400.0, 0.0, 1.0);
        float haloExp = exp(-hNorm * 6.5) * pathFactor * mix(grazing, 1.0, smoothstep(260.0, 750.0, camAlt));

        vec3 limbN = normalize(oc + rd * (0.5 * (t0 + t1)));
        float sunSide = smoothstep(-0.28, 0.35, dot(limbN, SUN_DIR));
        // Dark starry night airglow on nightside + sharp silvery-blue crescent on sunlit rim!
        vec3 limbCol = mix(vec3(0.018, 0.032, 0.058), vec3(0.24, 0.38, 0.62), sunSide);
        limbCol += vec3(0.014, 0.030, 0.065) * clamp(uGlobalFlash * 0.05, 0.0, 0.40);
        col += limbCol * haloExp * 1.15 * upperAtmClear;
      }
    }

    // 2c. Solid orbital gas giant cloud sphere (fades smoothly into interior darkness below 130km as 3D clouds take over!)
    if (tPlanet > 0.0) {
      vec3 hitP = oc + rd * tPlanet;
      vec3 surfN = normalize(hitP);
      vec3 planetCol = shadeOrbitalPlanet(surfN, rd);
      // Smoothly darken orbital surface below 145km so 3D volumetric clouds seamlessly take over
      float orbitalShellVis = smoothstep(95.0, 175.0, camAlt);
      vec3 interiorDark = vec3(0.0035, 0.006, 0.012);
      col = mix(interiorDark, planetCol, orbitalShellVis);
    }

    // 2d. Front ring arc (passes IN FRONT of the planet sphere!)
    if (tRing > 0.0 && tPlanet > 0.0 && tRing < tPlanet) {
      col = col * (1.0 - ringEval.a * 0.72 * upperAtmClear) + ringEval.rgb * upperAtmClear;
    }
  }

  // 3. Deep interior atmospheric backdrop once submerged beneath the upper cloud ceiling (alt < 100 km)
  float deepFactor = smoothstep(35.0, -45.0, camAlt);
  vec3 deepInterior = mix(
    vec3(0.0035, 0.0055, 0.011),
    vec3(0.0022, 0.0062, 0.012),
    deepFactor
  );
  vec3 flashAir = mix(vec3(0.007, 0.015, 0.034), vec3(0.005, 0.020, 0.032), deepFactor)
                * clamp(uGlobalFlash * 0.05, 0.0, 0.38);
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
    camPos: Vec3;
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

    gl.uniform3fv(this.u.loc('uCamPos'), params.camPos);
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
