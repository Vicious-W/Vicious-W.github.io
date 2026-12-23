// Draws St. Elmo's fire (world/corona.ts): threads of light on the outside of the glass, a hair wide, with
// the violet of the gas around them.

import { UniformCache, createProgram, early } from '../core/gl';
import { Vec3 } from '../core/math';
import { Corona, MAX_CORONA_SEGMENTS } from '../world/corona';

const VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;   // x: from 0 to 1 along, y: -1..1 across
layout(location = 1) in vec3 aFrom;
layout(location = 2) in vec3 aTo;
layout(location = 3) in vec2 aLight;    // how bright, how far out on the tree
uniform vec3 uRight, uUp, uForward;
uniform vec2 uLens;                     // tan of half the view, across and up
uniform float uPixel;                   // the angle one pixel covers
out vec2 vAt;                           // along (in widths, beyond the ends), across (metres)
out float vLong;
out vec2 vLight;
flat out float vThread;

void main() {
  // A piece that reaches behind the eye is left out whole: with only some of its corners moved away it
  // would be drawn out right across the view.
  if (min(dot(aFrom, uForward), dot(aTo, uForward)) < 0.08) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  vec3 way = aTo - aFrom;
  float len = length(way);
  way /= max(len, 1e-6);
  vec3 eye = normalize(aFrom);
  vec3 side = normalize(cross(way, eye));
  const float HALO = 0.0165;
  float along = mix(-HALO, len + HALO, aCorner.x);
  vec3 p = aFrom + way * along + side * aCorner.y * HALO;
  vAt = vec2(along, aCorner.y * HALO);
  vLong = len;
  vLight = aLight;
  vThread = max(0.00062, uPixel * length(aFrom) * 0.62);
  vec3 q = vec3(dot(p, uRight), dot(p, uUp), dot(p, uForward));
  gl_Position = vec4(q.xy / uLens, 0.0, q.z);
}
`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vAt;
in float vLong;
in vec2 vLight;
flat in float vThread;
out vec4 fragColor;
void main() {
  // The light of a piece of line at a distance from it, so that pieces join without a mark.
  float d2 = vAt.y * vAt.y;
  float soft = 0.0021;
  float r = sqrt(d2 + soft * soft);
  float halo = (((vLong - vAt.x) / sqrt((vLong - vAt.x) * (vLong - vAt.x) + r * r)) + (vAt.x / sqrt(vAt.x * vAt.x + r * r))) * soft / r;
  halo *= max(0.0, 1.0 - sqrt(d2 + pow(max(max(-vAt.x, vAt.x - vLong), 0.0), 2.0)) / 0.0165);
  float inside = step(0.0, vAt.x) * step(vAt.x, vLong);
  float thread = exp(-d2 / (vThread * vThread)) * inside * min(1.0, 0.0011 / vThread);
  vec3 white = mix(vec3(0.80, 0.80, 1.20), vec3(0.60, 0.42, 1.15), vLight.y);
  vec3 gas = mix(vec3(0.150, 0.150, 0.600), vec3(0.210, 0.085, 0.520), vLight.y);
  fragColor = vec4((white * thread * 1.9 + gas * halo * 0.21) * vLight.x, 0.0);
}
`;

export class CoronaPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;
  private corners: WebGLBuffer;
  private segs: WebGLBuffer;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, 'corona');
    this.u = new UniformCache(gl, this.program);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.segs = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segs);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_CORONA_SEGMENTS * 32, gl.DYNAMIC_DRAW);
    for (const [at, size, offset] of [[1, 3, 0], [2, 3, 12], [3, 2, 24]]) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, 32, offset);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.bindVertexArray(null);
  }

  render(corona: Corona, right: Vec3, up: Vec3, forward: Vec3, tanHalfFov: number, aspect: number, height: number): void {
    if (corona.count === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.segs);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, corona.data, 0, corona.count * 8);
    gl.uniform3fv(this.u.loc('uRight'), right);
    gl.uniform3fv(this.u.loc('uUp'), up);
    gl.uniform3fv(this.u.loc('uForward'), forward);
    gl.uniform2f(this.u.loc('uLens'), tanHalfFov * aspect, tanHalfFov);
    gl.uniform1f(this.u.loc('uPixel'), (2 * tanHalfFov) / height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, corona.count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteBuffer(this.corners);
    this.gl.deleteBuffer(this.segs);
  }
}

early(VERT, FRAG);
