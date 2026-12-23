// Below the last clouds: hydrogen, and nothing else, for forty thousand kilometres. First it is only dark.
// Then it is hot enough to glow, a dull red from far below, between masses that rise and hide it. Then it
// is a metal, and what light there is runs along currents in it.
//
// The masses have no size of their own. The faster the craft goes, the larger are those it meets, so that
// each takes some seconds to pass: a few hundred kilometres at first, thousands later. Two neighbouring
// sizes are always blended, and a size is faded out before it could be seen to change.
//
// Around the source is a still place, a hollow 1,400 km across, that the fluid does not enter.
//
// Soft everywhere, so it is drawn at half the resolution, and each picture is laid over the last ones.

import { FULLSCREEN_VERT, RenderTarget, UniformCache, createProgram, createRenderTarget, destroyRenderTarget, early } from '../core/gl';
import { Vec3, clamp, len3, scale3 } from '../core/math';
import { LANDMARKS, PLANET_CENTER, getSphericalAltKm } from '../world/atmosphereConfig';
import { Turn, chart, turnPlace } from '../world/chart';

/** The still place around the source, km. */
export const CALM_RADIUS_KM = 700;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler3D uShapeTex;
uniform sampler2D uBlueNoise;
uniform vec3 uCamRight, uCamUp, uCamForward;
uniform float uTanHalfFov, uAspect;
uniform vec3 uUpwards;          // away from the planet's middle
uniform float uDepth;           // km below the clouds
uniform vec4 uFine;             // the smaller of the two sizes: where the craft is in its tile, 1 / tile (km)
uniform vec4 uBroad;            // the larger, twice as large
uniform float uBetween;         // 0: the smaller .. 1: the larger
uniform vec4 uCalm;             // the source, from the craft; the still place's radius
uniform float uSize;            // of a mass, km
uniform float uAbove;           // lightning still seen overhead
uniform sampler2D uLast;        // the last picture
uniform mat3 uLastView;         // directions as the last picture's camera had them
uniform vec3 uMoved;            // how far the craft has come since, km
uniform float uKeep;            // how much of it to keep
uniform float uFrame;

vec2 grain(vec3 p) { return textureLod(uShapeTex, p, 0.0).rg; }

// Drawn out along the plumb line: masses that rise, and in the metal columns.
float slack;
vec3 drawnOut(vec3 p) { return p - uUpwards * dot(p, uUpwards) * slack; }

float mass(vec3 p) {
  vec3 q = drawnOut(p);
  vec3 a = uFine.xyz + q * uFine.w, b = uBroad.xyz + q * uBroad.w;
  vec2 a1 = grain(a), b1 = grain(b);
  float fa = a1.x * 0.60 + a1.y * 0.12 + grain(a * 3.0 + 0.37).x * 0.28;
  float fb = b1.x * 0.60 + b1.y * 0.12 + grain(b * 3.0 + 0.37).x * 0.28;
  return mix(fa, fb, uBetween);
}
float broadly(vec3 p) {
  vec3 q = drawnOut(p);
  return mix(grain(uFine.xyz + q * uFine.w).x, grain(uBroad.xyz + q * uBroad.w).x, uBetween) * 0.72 + 0.14;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uCamForward + uCamRight * (ndc.x * uAspect * uTanHalfFov) + uCamUp * (ndc.y * uTanHalfFov));
  float up = dot(uUpwards, rd);

  // How hot it is, as light: nothing, dull red, a dark orange, old gold, then white, and in the metal at last the
  // blue-white of ten thousand degrees. Never darker again on the way down, nor colder.
  float glow = smoothstep(300.0, 4800.0, uDepth);
  float metal = smoothstep(11000.0, 29000.0, uDepth);
  vec3 heat = mix(vec3(0.120, 0.0125, 0.0045), vec3(0.215, 0.058, 0.0165), smoothstep(1800.0, 9000.0, uDepth));
  heat = mix(heat, vec3(0.225, 0.112, 0.046), smoothstep(8000.0, 16000.0, uDepth));
  heat = mix(heat, vec3(0.172, 0.142, 0.120), smoothstep(14000.0, 25000.0, uDepth));
  heat = mix(heat, vec3(0.128, 0.142, 0.196), smoothstep(23000.0, 37000.0, uDepth));
  heat = mix(heat, vec3(0.215, 0.245, 0.330), smoothstep(42500.0, 52000.0, uDepth)) * glow;
  slack = mix(0.45, 0.68, metal);

  float below = 0.5 - 0.5 * up;
  // The light comes up from below. Overhead there is nothing hot enough to shine.
  float side = smoothstep(-0.55, 0.80, -up);
  // What shows where nothing stands before it.
  vec3 back = heat * (0.10 + 1.55 * below * below * below) + vec3(0.0011, 0.0016, 0.0026);
  back += vec3(0.020, 0.030, 0.052) * uAbove * smoothstep(-0.2, 0.9, up);

  vec3 sum = vec3(0.0);
  float through = 1.0;
  float jitter = fract(texelFetch(uBlueNoise, ivec2(gl_FragCoord.xy) & 127, 0).r + uFrame * 0.61803399);
  float t = uSize * 0.10;
  float away = 0.0, weight = 1e-4;
  for (int i = 0; i < 20; i++) {
    float ds = uSize * (0.17 + 0.030 * float(i));
    vec3 p = rd * (t + ds * jitter);
    t += ds;
    // The still place is empty, and has a wall.
    float r = length(p - uCalm.xyz) / max(uCalm.w, 1.0);
    float outside = uCalm.w > 0.0 ? smoothstep(0.90, 1.35, r) : 1.0;
    if (outside <= 0.0) continue;
    float n = mass(p);
    float m = smoothstep(0.47, 0.66, n) * outside;
    // Thin currents where the metal shears.
    float thread = metal > 0.0 ? pow(1.0 - min(abs(n - 0.50) * 9.0, 1.0), 5.0) * metal * outside : 0.0;
    if (m + thread < 0.004) continue;
    // Lit from under itself: by how much less of it there is below.
    float lean = broadly(p) - broadly(p - uUpwards * uSize * 0.42);
    float lit = clamp(0.26 + lean * 3.1, 0.0, 1.0);
    float k = exp(-m * ds / uSize * 3.4);
    vec3 e = heat * (0.018 + 1.30 * lit * lit * lit * mix(0.13, 1.0, side) + 0.07 * side * side);
    sum += through * ((1.0 - k) * e + thread * heat * vec3(1.10, 1.10, 1.30) * mix(0.10, 0.92, side) * (ds / uSize));
    away += through * (1.0 - k) * (t - ds * 0.5);
    weight += through * (1.0 - k);
    through *= k;
    if (through < 0.02) break;
  }
  // In the still place one is out of its light: the wall is far, and dim.
  float still = uCalm.w > 0.0 ? smoothstep(0.35, 1.5, length(uCalm.xyz) / uCalm.w) : 1.0;
  vec3 col = (sum + through * back) * mix(0.066, 1.0, still);

  float far = (away + 6.0 * uSize * through) / (weight + through);
  if (uKeep > 0.0) {
    vec3 q = (rd * far + uMoved) * uLastView;     // right, up, ahead
    vec2 at = q.xy / max(q.z, 1e-3) / vec2(uAspect * uTanHalfFov, uTanHalfFov) * 0.5 + 0.5;
    if (q.z > 0.0 && all(greaterThan(at, vec2(0.0))) && all(lessThan(at, vec2(1.0)))) col = mix(col, texture(uLast, at).rgb, uKeep);
  }
  fragColor = vec4(col, 1.0);
}
`;

export interface AbyssView {
  shapeTex: WebGLTexture;
  blueNoiseTex: WebGLTexture;
  camPos: Vec3;
  right: Vec3;
  up: Vec3;
  forward: Vec3;
  tanHalfFov: number;
  aspect: number;
  speedKmS: number;
  flash: number;
}

export class AbyssPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private targets: RenderTarget[] = [];
  private frame = 0;
  private last: { eye: Vec3; right: Vec3; up: Vec3; forward: Vec3 } | null = null;
  /** Follows the speed, a little behind it, in powers of two. */
  private size = -1;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, FULLSCREEN_VERT, FRAG, 'abyss');
    this.u = new UniformCache(gl, this.program);
  }

  resize(width: number, height: number): void {
    const gl = this.gl;
    for (const t of this.targets) destroyRenderTarget(gl, t);
    this.targets = [0, 1].map(() =>
      createRenderTarget(gl, Math.max(2, width >> 1), Math.max(2, height >> 1), [
        { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT },
      ])
    );
    this.last = null;
  }

  get texture(): WebGLTexture {
    return this.targets[this.frame & 1].textures[0];
  }

  /** Whether there is anything of it to see from a place. */
  static reaches(camPos: Vec3): boolean {
    return getSphericalAltKm(camPos) < -134;
  }

  turnMap(turn: Turn): void {
    const l = this.last;
    if (l) this.last = { eye: turnPlace(turn, l.eye), right: turn(l.right), up: turn(l.up), forward: turn(l.forward) };
  }

  invalidate(): void {
    this.size = -1;
    this.last = null;
  }

  render(v: AbyssView, dt: number): void {
    const gl = this.gl;
    const wanted = Math.log2(clamp(v.speedKmS * 3.4, 260, 9000));
    this.size = this.size < 0 ? wanted : this.size + (wanted - this.size) * (1 - Math.exp(-0.9 * dt));
    const before = this.targets[this.frame & 1];
    const now = this.targets[++this.frame & 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, now.fbo);
    gl.viewport(0, 0, now.width, now.height);
    const l = this.last;
    const { u } = this;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, before.textures[0]);
    if (l) {
      gl.uniformMatrix3fv(u.loc('uLastView'), false, [...l.right, ...l.up, ...l.forward]);
      gl.uniform3f(u.loc('uMoved'), v.camPos[0] - l.eye[0], v.camPos[1] - l.eye[1], v.camPos[2] - l.eye[2]);
    }
    this.draw(v, this.size, l ? 0.86 : 0);
    this.last = { eye: [...v.camPos], right: [...v.right], up: [...v.up], forward: [...v.forward] };
  }

  /** Into whatever is bound. "size": of a mass, as a power of two (km). */
  draw(v: AbyssView, size: number, keep = 0): void {
    const gl = this.gl;
    const { u } = this;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, v.shapeTex);
    gl.uniform1i(u.loc('uShapeTex'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, v.blueNoiseTex);
    gl.uniform1i(u.loc('uBlueNoise'), 1);
    gl.uniform1i(u.loc('uLast'), 2);
    gl.uniform1f(u.loc('uKeep'), keep);
    gl.uniform1f(u.loc('uFrame'), this.frame % 1024);
    gl.uniform3fv(u.loc('uCamRight'), v.right);
    gl.uniform3fv(u.loc('uCamUp'), v.up);
    gl.uniform3fv(u.loc('uCamForward'), v.forward);
    gl.uniform1f(u.loc('uTanHalfFov'), v.tanHalfFov);
    gl.uniform1f(u.loc('uAspect'), v.aspect);
    const p = v.camPos;
    const oc: Vec3 = [p[0] - PLANET_CENTER[0], p[1] - PLANET_CENTER[1], p[2] - PLANET_CENTER[2]];
    gl.uniform3fv(u.loc('uUpwards'), scale3(oc, 1 / Math.max(len3(oc), 1)));
    const depth = -140 - getSphericalAltKm(p);
    gl.uniform1f(u.loc('uDepth'), Math.max(depth, 0));

    // Two tiles of the noise, one twice the other; where the craft is in each is worked out exactly here.
    const step = Math.floor(size);
    const tile = (power: number) => {
      const km = 2 ** power * 5.2;
      const part = (x: number) => x / km - Math.floor(x / km);
      return [part(p[0]), part(p[1] * 0.55), part(p[2]), 1 / km] as const;
    };
    gl.uniform4f(u.loc('uFine'), ...tile(step));
    gl.uniform4f(u.loc('uBroad'), ...tile(step + 1));
    const f = size - step;
    gl.uniform1f(u.loc('uBetween'), f * f * (3 - 2 * f));
    gl.uniform1f(u.loc('uSize'), 2 ** size);

    const o = chart.site(LANDMARKS.abyssOriginPos);
    const calm: Vec3 = [o[0] - p[0], o[1] - p[1], o[2] - p[2]];
    gl.uniform4f(u.loc('uCalm'), calm[0], calm[1], calm[2], len3(calm) < 30000 ? CALM_RADIUS_KM : 0);
    gl.uniform1f(u.loc('uAbove'), Math.min(1, v.flash * 0.3) * Math.exp(-Math.max(depth, 0) / 160));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    for (const t of this.targets) destroyRenderTarget(this.gl, t);
    this.gl.deleteProgram(this.program);
  }
}

early(FULLSCREEN_VERT, FRAG);
