// Full-resolution Star System A night sky:
// - Crisp high-contrast procedural starfield & faint galactic dust lane
// - Distant terrestrial outpost planet (smooth halo, zero circular cutoff)
// - Delicate, ethereal sweeping planetary rings with planet umbra shadow (strictly Layer 0/upper sky!)
// - Deep obsidian planetary limb & abyssal backdrop

import { FULLSCREEN_VERT, UniformCache, createProgram } from '../core/gl';
import { Vec3 } from '../core/math';
import { PLANET_RADIUS_KM } from '../world/atmosphereConfig';

const SKY_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec3 uCamPos;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uTime;
uniform float uGlobalFlash;

const float PLANET_R = ${PLANET_RADIUS_KM.toFixed(1)};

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

// Crisp anti-aliased pinpoint star layer
vec3 starLayer(vec3 dir, float scale, float density, float brightness) {
  vec3 p = dir * scale;
  vec3 id = floor(p);
  vec3 f = fract(p) - 0.5;
  vec3 rnd = hash33(id);
  if (rnd.x > density) return vec3(0.0);

  vec3 jitter = (rnd - 0.5) * 0.72;
  float d = length(f - jitter);
  float size = mix(0.026, 0.068, pow(rnd.y, 3.5));
  float core = smoothstep(size, 0.0, d);
  core = core * core;

  // Natural restrained stellar tints (silver-white, faint ice-white, warm ivory)
  vec3 col = mix(vec3(0.84, 0.90, 1.0), vec3(1.0, 0.93, 0.82), rnd.z);
  float twinkle = 0.88 + 0.12 * sin(uTime * (1.1 + rnd.z * 2.2) + rnd.x * 62.8);
  return col * core * brightness * (0.28 + 0.72 * pow(rnd.y, 1.8)) * twinkle;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(
    uCamForward +
    uCamRight * (ndc.x * uAspect * uTanHalfFov) +
    uCamUp * (ndc.y * uTanHalfFov)
  );

  float alt = max(uCamPos.y, -12.0);
  float rCam = PLANET_R + max(alt, 0.0);
  float sinHorizon = -sqrt(max(0.0, 1.0 - (PLANET_R * PLANET_R) / (rCam * rCam)));
  float elevAboveHorizon = rd.y - sinHorizon;

  // CRITICAL: Outer space sky, stars, and planetary rings vanish completely once below
  // the upper supercell cloud ceiling (alt < 9.5 km) so rings NEVER bleed through dense storms!
  float upperAtmClear = smoothstep(9.2, 13.8, alt);
  float horizonMask = smoothstep(-0.015, 0.06, elevAboveHorizon);
  float skyVis = horizonMask * upperAtmClear;

  // Deep obsidian void backdrop
  vec3 col = vec3(0.0012, 0.0016, 0.0030);

  if (skyVis > 0.002) {
    // Subtle tilted galactic dust band
    vec3 galDir = normalize(vec3(rd.x * 0.76 - rd.y * 0.65, rd.x * 0.65 + rd.y * 0.76, rd.z));
    float band = exp(-abs(galDir.y) * 5.8);
    float dust = noise3(galDir * 4.5) * 0.6 + noise3(galDir * 11.0) * 0.4;
    float rift = smoothstep(0.30, 0.72, noise3(galDir * 8.5 + vec3(2.1, 0.4, 5.7)));
    vec3 nebula = vec3(0.018, 0.022, 0.034) * band * dust * (0.4 + 0.6 * rift);

    // Crisp multi-magnitude starfield (piercing navigation stars + delicate fine dust stars)
    vec3 stars = vec3(0.0);
    stars += starLayer(rd, 85.0,  0.08, 3.8);
    stars += starLayer(rd, 175.0, 0.14, 1.9);
    stars += starLayer(rd, 320.0, 0.22, 0.85);
    stars += starLayer(rd, 540.0, 0.28, 0.36);

    col += (nebula + stars) * skyVis;

    // Distant Star System A terrestrial outpost planet (behind & above-right of initial flight)
    vec3 outpostDir = normalize(vec3(0.30, 0.26, 0.91));
    float cosOut = dot(rd, outpostDir);
    float angularRad = 0.0145;
    if (cosOut > cos(angularRad * 4.5)) {
      float angDist = acos(clamp(cosOut, -1.0, 1.0));
      float disc = smoothstep(angularRad, angularRad * 0.92, angDist);
      if (disc > 0.001) {
        vec3 upRef = vec3(0.0, 1.0, 0.0);
        vec3 oRight = normalize(cross(outpostDir, upRef));
        vec3 oUp = cross(oRight, outpostDir);
        vec2 local = vec2(dot(rd - outpostDir, oRight), dot(rd - outpostDir, oUp)) / angularRad;
        float z2 = max(0.0, 1.0 - dot(local, local));
        vec3 surfN = normalize(oRight * local.x + oUp * local.y - outpostDir * sqrt(z2));
        vec3 sunDir = normalize(vec3(-0.78, 0.35, -0.52));
        float lit = smoothstep(-0.06, 0.52, dot(surfN, sunDir));
        float atmRim = pow(1.0 - sqrt(z2), 3.0) * smoothstep(-0.2, 0.35, dot(surfN, sunDir));
        float tex = noise3(surfN * 5.0) * 0.65 + noise3(surfN * 12.0) * 0.35;
        vec3 surfCol = mix(vec3(0.14, 0.18, 0.24), vec3(0.42, 0.45, 0.48), tex);
        vec3 planetLight = surfCol * lit * 0.62 + vec3(0.34, 0.48, 0.64) * atmRim * 0.65;
        col = mix(col, planetLight, disc * skyVis);
      }
      // Smooth halo fading completely to 0 well before cutoff (zero hard halo circle!)
      float haloFade = smoothstep(angularRad * 4.2, angularRad * 1.0, angDist);
      float halo = exp(-angDist / (angularRad * 0.95)) * haloFade * 0.045;
      col += vec3(0.24, 0.31, 0.42) * halo * skyVis;
    }

    // Colossal delicate planetary rings sweeping gracefully HIGH across the night sky!
    float ringHorizonFade = smoothstep(0.01, 0.12, elevAboveHorizon);
    if (ringHorizonFade > 0.001) {
      vec3 ringCenter = vec3(0.0, -(PLANET_R + max(alt, 0.0)), 0.0);
      // Mathematically placed to arch diagonally across the forward starry sky above the cloud deck!
      vec3 ringN = normalize(vec3(0.32, 0.56, 0.76));
      float denom = dot(rd, ringN);
      if (abs(denom) > 1e-4) {
        float tRing = dot(ringCenter, ringN) / denom;
        if (tRing > 0.0) {
          vec3 hit = rd * tRing - ringCenter;
          float rDist = length(hit);
          float rInner = PLANET_R * 1.40;
          float rOuter = PLANET_R * 2.45;
          if (rDist > rInner && rDist < rOuter) {
            float u = (rDist - rInner) / (rOuter - rInner);
            // Ethereal asymmetric Cassini-style dust/ice rings (organic 1D noise bands, zero uniform stripes!)
            float n0 = noise3(vec3(u * 14.0, 1.7, 3.2));
            float n1 = noise3(vec3(u * 42.0, 5.1, 2.3));
            float n2 = noise3(vec3(u * 115.0, 8.4, 0.9));
            // Classic C (faint inner), B (broad soft luminous main), Cassini gap, A (delicate outer)
            float ringC = smoothstep(0.0, 0.18, u) * smoothstep(0.32, 0.18, u) * 0.28;
            float ringB = smoothstep(0.16, 0.30, u) * smoothstep(0.62, 0.54, u) * (0.58 + 0.42 * n0);
            float ringA = smoothstep(0.61, 0.67, u) * smoothstep(1.0, 0.84, u) * (0.42 + 0.38 * n0);
            float cassini = 1.0 - 0.92 * exp(-pow((u - 0.59) / 0.026, 2.0));
            float encke = 1.0 - 0.78 * exp(-pow((u - 0.86) / 0.008, 2.0));
            float micro = 0.72 + 0.20 * n1 + 0.08 * n2;
            float ringDensity = (ringC + ringB + ringA) * cassini * encke * micro;

            // Cast giant planetary umbra shadow cleanly slicing across one sweeping half!
            vec3 sunDir = normalize(vec3(-0.78, 0.24, -0.58));
            float proj = dot(hit, sunDir);
            float perpDist = length(hit - sunDir * proj);
            float inShadow = (proj < 0.0) ? smoothstep(PLANET_R * 0.94, PLANET_R * 1.12, perpDist) : 1.0;

            vec3 ringColor = mix(vec3(0.16, 0.18, 0.23), vec3(0.28, 0.31, 0.37), n1);
            float ringGlow = ringDensity * mix(0.014, 0.22, inShadow) * skyVis * ringHorizonFade;
            col *= (1.0 - clamp(ringDensity * 0.42, 0.0, 0.55) * skyVis * ringHorizonFade);
            col += ringColor * ringGlow;
          }
        }
      }
    }
  }

  // Subtle curved atmospheric limb scattering (grazing starlight + distant storm scatter)
  float limbGlow = exp(-abs(elevAboveHorizon - 0.01) * 28.0) * upperAtmClear;
  vec3 limbCol = vec3(0.022, 0.032, 0.052) + vec3(0.012, 0.026, 0.055) * clamp(uGlobalFlash * 0.06, 0.0, 0.6);
  col += limbCol * limbGlow;

  // Deep atmospheric darkness below horizon & inside dense layers (dark, rich, never flat white or neon)
  float belowMask = smoothstep(0.035, -0.06, elevAboveHorizon);
  float deepFactor = smoothstep(5.5, -3.5, alt);
  vec3 deepInterior = mix(
    vec3(0.004, 0.006, 0.012),
    vec3(0.0025, 0.0065, 0.013),
    deepFactor
  );
  // Subtle eerie distant flash scatter in the surrounding air when inside storms
  vec3 flashAir = mix(vec3(0.008, 0.016, 0.036), vec3(0.005, 0.022, 0.034), deepFactor) * clamp(uGlobalFlash * 0.055, 0.0, 0.45);
  col = mix(col, deepInterior + flashAir, max(belowMask, 1.0 - upperAtmClear));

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
    camPos: Vec3;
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
    gl.uniform3fv(this.u.loc('uCamPos'), params.camPos);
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
