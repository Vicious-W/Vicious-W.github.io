// What rushes past close by: ice and rain, seen the way an eye sees them at a kilometre a second, as
// short bright scratches that open out from where the craft is heading. They have no light of their
// own: they show when lightning, the craft's red beacon or its lamp catches them.

import { UniformCache, createProgram, early } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';

const COUNT = 1700;

const VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;   // x along the scratch 0..1, y across it -1..1
layout(location = 1) in vec4 aSeed;

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec3 uAway;            // the way the ice goes past while the eye takes it in (km)
uniform vec3 uPhase;           // where the craft is in the repeating box, exact
uniform vec3 uForward;
uniform float uDensity;
uniform float uPixel;          // the angle one pixel covers
uniform vec3 uAmbient;
uniform float uBeacon;
uniform float uCabin;          // the instruments' green light, which reaches a few metres out
uniform vec4 uLamp;            // xyz the lamp's direction, w its strength
uniform vec4 uGuest;           // a light close outside: where, from the craft (km), how strong
uniform vec4 uFlashPos[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashCol[${MAX_VOLUMETRIC_FLASHES}];

out float vAcross;
out float vAlong;
out vec3 vLight;

const float BOX = 0.130;       // km

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vAcross = aCorner.y;
  vAlong = aCorner.x;
  vLight = vec3(0.0);
  if (aSeed.w > uDensity) return;

  vec3 at = (fract(aSeed.xyz - uPhase) - 0.5) * BOX;
  float d = length(at);
  float shown = smoothstep(0.004, 0.012, d) * smoothstep(BOX * 0.5, BOX * 0.30, d);
  if (shown <= 0.0) return;

  vec3 a = at - uAway * 0.5, b = at + uAway * 0.5;
  vec3 p = mix(a, b, aCorner.x);
  vec3 side = cross(uAway, -p);
  float sl = length(side);
  if (sl < 1e-9 || dot(p, uForward) < 0.002) return;
  side /= sl;
  float size = 0.0000022 * (0.6 + 1.2 * fract(aSeed.w * 91.7));        // two to four millimetres
  float wide = max(size, length(p) * uPixel * 1.25);
  gl_Position = uViewProj * vec4(uCamPos + p + side * (aCorner.y * wide), 1.0);

  // One grain's light, spread over the length it runs in that instant.
  float len = length(uAway - normalize(p) * dot(uAway, normalize(p)));
  float spread = (size / wide) * min(1.0, size * 26.0 / max(len, 1e-7)) * 520.0;

  vec3 light = uAmbient;
  for (int i = 0; i < ${MAX_VOLUMETRIC_FLASHES}; i++) {
    if (uFlashCol[i].w <= 0.01) continue;
    vec3 to = uFlashPos[i].xyz - uCamPos;
    float r = uFlashPos[i].w;
    float mu = dot(normalize(to), normalize(p));
    light += uFlashCol[i].rgb * uFlashCol[i].w * (0.25 + 1.5 * pow(max(mu, 0.0), 4.0)) / (1.0 + dot(to, to) / (r * r * 0.10));
  }
  float near = d / 0.011;
  // The beacon reddens what passes close by it, no more: brighter, the rain was red tracers shot past the glass.
  light += vec3(1.0, 0.085, 0.050) * uBeacon * 0.34 / (1.0 + 3.0 * near * near);
  light += vec3(0.05, 0.42, 0.19) * uCabin / (1.0 + near * near * 0.55);
  if (uLamp.w > 0.0) {
    vec3 n = p / max(length(p), 1e-6);
    float c = dot(n, uLamp.xyz);
    light += vec3(1.0, 0.97, 0.90) * uLamp.w * smoothstep(0.966, 0.992, c) * 7.0 / (1.0 + 90.0 * d * 10.0);
  }
  if (uGuest.w > 0.0) {
    float off = length(p - uGuest.xyz) / 0.0050;
    light += vec3(1.0, 0.975, 0.93) * uGuest.w * 2.6 / (1.0 + off * off);
  }
  vLight = light * shown * spread;
}
`;

const FRAG = `#version 300 es
precision highp float;
in float vAcross;
in float vAlong;
in vec3 vLight;
out vec4 fragColor;
void main() {
  float a = exp(-vAcross * vAcross * 3.2) * smoothstep(0.0, 0.45, vAlong) * smoothstep(1.0, 0.55, vAlong);
  fragColor = vec4(vLight * a, 1.0);
}
`;

export class MistPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLBuffer;
  private seeds: WebGLBuffer;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, 'mist');
    this.u = new UniformCache(gl, this.program);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const seeds = new Float32Array(COUNT * 4);
    let s = 48271;
    for (let i = 0; i < seeds.length; i++) {
      s = (s * 16807) % 2147483647;
      seeds[i] = (s - 1) / 2147483646;
    }
    this.seeds = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.seeds);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  render(p: {
    viewProj: Mat4;
    camPos: Vec3;
    camVel: Vec3;
    forward: Vec3;
    pixel: number;
    time: number;
    /** 0..1: how thick the ice or rain is. */
    density: number;
    beacon: number;
    cabin: number;
    lamp: { dir: Vec3; level: number };
    /** Something that shines close outside, from the craft. */
    guest: { at: Vec3; level: number };
    lightning: LightningSystem;
  }): void {
    if (p.density < 0.02) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    const box = 0.13;
    // What falls has a speed of its own; an eye takes in about a sixtieth of a second.
    const fall: Vec3 = [0.006, -0.012, 0.004];
    const shutter = 1 / 110;
    const away: Vec3 = [(fall[0] - p.camVel[0]) * shutter, (fall[1] - p.camVel[1]) * shutter, (fall[2] - p.camVel[2]) * shutter];
    // Long scratches would only be a blur across the whole glass.
    const len = Math.hypot(...away);
    const keep = Math.min(1, 0.0085 / Math.max(len, 1e-9));
    const wrap = (v: number) => ((v / box) % 1 + 1) % 1;
    gl.uniformMatrix4fv(this.u.loc('uViewProj'), false, p.viewProj);
    gl.uniform3fv(this.u.loc('uCamPos'), p.camPos);
    gl.uniform3f(this.u.loc('uAway'), away[0] * keep, away[1] * keep, away[2] * keep);
    gl.uniform3f(this.u.loc('uPhase'), wrap(p.camPos[0] - fall[0] * p.time), wrap(p.camPos[1] - fall[1] * p.time), wrap(p.camPos[2] - fall[2] * p.time));
    gl.uniform3fv(this.u.loc('uForward'), p.forward);
    gl.uniform1f(this.u.loc('uDensity'), Math.min(1, p.density));
    gl.uniform1f(this.u.loc('uPixel'), p.pixel);
    gl.uniform3f(this.u.loc('uAmbient'), 0.030, 0.038, 0.052);
    gl.uniform1f(this.u.loc('uBeacon'), p.beacon);
    gl.uniform1f(this.u.loc('uCabin'), p.cabin);
    gl.uniform4f(this.u.loc('uLamp'), p.lamp.dir[0], p.lamp.dir[1], p.lamp.dir[2], p.lamp.level);
    gl.uniform4f(this.u.loc('uGuest'), p.guest.at[0], p.guest.at[1], p.guest.at[2], p.guest.level);
    gl.uniform4fv(this.u.loc('uFlashPos'), p.lightning.posRadiusData);
    gl.uniform4fv(this.u.loc('uFlashCol'), p.lightning.colorPowerData);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, COUNT);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.seeds);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

early(VERT, FRAG);
