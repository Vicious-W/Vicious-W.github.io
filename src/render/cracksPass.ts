// Draws the cracks in the glass (world/cracks.ts) as what they are: surfaces inside it, thin air between two
// faces. Seen steeply they are almost nothing; seen along, they are mirrors.

import { UniformCache, createProgram, early } from '../core/gl';
import { Vec3 } from '../core/math';
import { CRACK_WORDS, Cracks, MAX_CRACK_PIECES, STEP } from '../world/cracks';

const VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;    // x: 0 start, 1 end; y: 0 outside, 1 inside
layout(location = 1) in vec4 aOuter0;    // w: at what damage it is there
layout(location = 2) in vec4 aInner0;    // w: how far along the crack
layout(location = 3) in vec4 aOuter1;    // w: thins out towards its end
layout(location = 4) in vec4 aInner1;    // w: a trunk or a fork of a fork
layout(location = 5) in vec4 aFace0;     // w: how far along the crack this run of it stops
layout(location = 6) in vec4 aFace1;     // w: when it runs on from there; below zero: no more
uniform vec3 uRight, uUp, uForward;
uniform vec2 uLens;
uniform float uPixel, uLevel;
out vec3 vP;
out vec2 vAt;
out vec3 vFace;
flat out vec4 vMore;
out float vWide;
out float vOpen;

void main() {
  // Not there yet; or it reaches behind the eye: then it is left out whole, or it would be drawn out
  // right across the view.
  float nearest = min(min(dot(aOuter0.xyz, uForward), dot(aOuter1.xyz, uForward)), min(dot(aInner0.xyz, uForward), dot(aInner1.xyz, uForward)));
  if (aOuter0.w > uLevel || nearest < 0.08) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  vec3 outer = mix(aOuter0.xyz, aOuter1.xyz, aCorner.x), inner = mix(aInner0.xyz, aInner1.xyz, aCorner.x);
  // Where it has stopped for now it comes to a point: its front is round, deepest behind.
  float along = aInner0.w + aCorner.x * ${STEP.toFixed(4)};
  float open = aFace1.w >= 0.0 && aFace1.w > uLevel ? sqrt(clamp((aFace0.w - along) / 0.17, 0.0, 1.0)) : 1.0;
  inner = mix(outer, inner, open);
  vOpen = open;
  vec3 p = mix(outer, inner, aCorner.y);
  vec3 way = normalize(aOuter1.xyz - aOuter0.xyz);
  vec3 span = inner - outer + (aInner0.xyz - aOuter0.xyz) * 0.001;
  vFace = mix(aFace0.xyz, aFace1.xyz, aCorner.x);
  // Never thinner than a hair on the screen: pushed apart where the surface is seen edge on.
  vec3 eye = normalize(p);
  vec3 side = normalize(cross(way, eye));
  float across = dot(span - eye * dot(span, eye), side);
  float hair = uPixel * length(p) * 0.75;
  vWide = abs(across) / length(p);
  p += side * (aCorner.y - 0.5) * 2.0 * hair * (across < 0.0 ? -1.0 : 1.0);
  vP = p;
  vAt = vec2(aInner0.w + aCorner.x * ${STEP.toFixed(4)}, aCorner.y);
  vMore = vec4(aOuter0.w, aOuter1.w, aInner1.w, aInner0.w);
  vec3 q = vec3(dot(p, uRight), dot(p, uUp), dot(p, uForward));
  gl_Position = vec4(q.xy / uLens, 0.0, q.z);
}
`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vP;
in vec2 vAt;
in vec3 vFace;
flat in vec4 vMore;
in float vWide;
in float vOpen;
out vec4 fragColor;
uniform float uPixel, uLevel;
uniform vec3 uAbove, uBelow;       // the steady light outside
uniform vec4 uFlash;               // where lightning is, how strong
uniform vec3 uFlashColor;
uniform float uGreen, uRed;        // the instruments' light, the alarm's
uniform float uGone;               // the moment it gives way

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

vec3 around(vec3 d) {
  vec3 c = mix(uBelow, uAbove, smoothstep(-0.6, 0.6, d.y));
  // Glass gives light back without its colour, and what is around is never even: here bright, there dark.
  c = mix(vec3(dot(c, vec3(0.3, 0.5, 0.2))), c, 0.45);
  float patchy = noise(d.xy * 3.1 + 7.0) * noise(d.yz * 4.3 + 3.0);
  c *= 0.5 + 26.0 * patchy * patchy;
  c += uFlashColor * uFlash.w * pow(max(dot(d, uFlash.xyz), 0.0), 8.0) * 2.2;
  // The console, if it is what the face looks at: a small green light in the dark, of which a face gives back a
  // gleam here and there. (As a lamp of even brightness it made green sticks of them, like marks on a display.)
  float to = dot(d, normalize(vec3(0.0, -0.47, -0.88))), down = smoothstep(0.80, 0.98, to);
  float gleam = pow(max(to, 0.0), 70.0) * smoothstep(0.35, 0.85, noise(d.xy * 41.0 + d.z * 17.0));
  c += vec3(0.034, 0.250, 0.125) * uGreen * gleam * 0.22 + vec3(0.55, 0.030, 0.016) * uRed * (0.012 + 0.35 * down);
  return c;
}

void main() {
  vec3 rd = normalize(vP);
  vec3 face = normalize(vFace);
  float graze = 1.0 - abs(dot(rd, face));
  // Faint waves across the broken face, and a few finer feathers near its outer edge.
  float wave = noise(vec2(vAt.x * 34.0, vAt.y * 1.6 + vMore.x * 90.0));
  float feather = noise(vec2(vAt.x * 260.0 + vAt.y * 30.0, vAt.y * 2.0));
  vec3 back = reflect(rd, normalize(face + (wave - 0.5) * 0.16));
  // Past a certain angle all of the light is turned back: thin air behind glass.
  float mirror = 0.03 + 0.97 * smoothstep(0.34, 0.70, graze + (wave - 0.5) * 0.30);
  float pixels = vWide / uPixel;
  // Brightest where it meets the outside, and nothing any more at its inner edge.
  float deep = vAt.y;
  float sheet = mirror * pow(1.0 - deep, 1.6) * (0.75 + 0.5 * feather * (1.0 - deep));
  float edge = vAt.y * max(pixels, 1.5);
  float line = exp(-edge * edge * 0.9);
  float line2 = exp(-pow((1.0 - vAt.y) * max(pixels, 1.5), 2.0) * 1.2) * smoothstep(2.0, 6.0, pixels);
  vec3 light = around(back);
  vec3 col = light * (sheet * 0.75 + line * (0.55 + 0.9 * mirror) + line2 * 0.22);
  col += uFlashColor * uFlash.w * line * 0.06 + vec3(1.5, 1.7, 2.0) * uGone * (0.25 * (1.0 - deep) + line);
  float dark = 0.10 * mirror + 0.30 * sheet + 0.30 * line + 0.14 * line2;
  float a = mix(1.0, 0.5, vMore.z / 3.0) * clamp(pixels / 1.2, 0.45, 1.0) * vMore.y * (0.15 + 0.85 * vOpen) * smoothstep(0.0, 0.004, uLevel - vMore.x);
  fragColor = vec4(col * a, dark * a);
}
`;

export class CracksPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;
  private corners: WebGLBuffer;
  private pieces: WebGLBuffer;
  private version = -1;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, 'cracks');
    this.u = new UniformCache(gl, this.program);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.pieces = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pieces);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_CRACK_PIECES * CRACK_WORDS * 4, gl.STATIC_DRAW);
    for (let i = 0; i < 6; i++) {
      gl.enableVertexAttribArray(1 + i);
      gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, CRACK_WORDS * 4, i * 16);
      gl.vertexAttribDivisor(1 + i, 1);
    }
    gl.bindVertexArray(null);
  }

  render(
    cracks: Cracks,
    view: { right: Vec3; up: Vec3; forward: Vec3; tanHalfFov: number; aspect: number; height: number },
    light: { above: Vec3; below: Vec3; flashDir: Vec3; flash: number; flashColor: Vec3; green: number; red: number; gone: number }
  ): void {
    if (cracks.level <= 0) return;
    const gl = this.gl;
    const { u } = this;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    if (this.version !== cracks.version) {
      this.version = cracks.version;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pieces);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cracks.data, 0, cracks.count * CRACK_WORDS);
    }
    gl.uniform3fv(u.loc('uRight'), view.right);
    gl.uniform3fv(u.loc('uUp'), view.up);
    gl.uniform3fv(u.loc('uForward'), view.forward);
    gl.uniform2f(u.loc('uLens'), view.tanHalfFov * view.aspect, view.tanHalfFov);
    gl.uniform1f(u.loc('uPixel'), (2 * view.tanHalfFov) / view.height);
    gl.uniform1f(u.loc('uLevel'), cracks.level);
    gl.uniform3fv(u.loc('uAbove'), light.above);
    gl.uniform3fv(u.loc('uBelow'), light.below);
    gl.uniform4f(u.loc('uFlash'), light.flashDir[0], light.flashDir[1], light.flashDir[2], light.flash);
    gl.uniform3fv(u.loc('uFlashColor'), light.flashColor);
    gl.uniform1f(u.loc('uGreen'), light.green);
    gl.uniform1f(u.loc('uRed'), light.red);
    gl.uniform1f(u.loc('uGone'), light.gone);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, cracks.count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.corners);
    this.gl.deleteBuffer(this.pieces);
  }
}

early(VERT, FRAG);
