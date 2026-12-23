// Draws lightning channels (world/lightningSystem.ts): a thread of light a few metres wide, whatever the
// distance never thinner than the eye's own blur, with the glow of the haze around it. First the leader
// feels its way across, a dim tree growing; then the strokes light the channel it has found.
//
// Everything across the channel is worked out on the screen, in pixels of a picture 1600 high.

import { UniformCache, createProgram, early } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { CHANNEL_WORDS, LightningSystem, MAX_CHANNEL_PIECES, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';

const VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;   // x: from 0 to 1 along, y: -1..1 across
layout(location = 1) in vec4 aFrom;     // w: when the leader gets there
layout(location = 2) in vec4 aTo;
layout(location = 3) in vec2 aMore;     // its light; 0 the channel itself .. 1 its last twigs

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec2 uView;                     // the picture, pixels
uniform float uAge, uLeader;            // seconds since it began, and that the leader needs
uniform vec2 uGlow;                     // how bright the strokes are now: in the channel, in its twigs

out vec2 vAt;                           // along, across (pixels of the picture 1600 high)
out float vLong;
flat out float vThread, vLight, vFar;
out vec2 vUv;

const float HALO = 26.0;

void main() {
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  vAt = vec2(0.0); vLong = 0.0; vThread = 1.0; vLight = 0.0; vFar = 0.0; vUv = vec2(0.0);
  float since = uAge - aFrom.w;
  if (since < 0.0) return;
  vec4 a = uViewProj * vec4(aFrom.xyz, 1.0), b = uViewProj * vec4(aTo.xyz, 1.0);
  if (min(a.w, b.w) < 0.05) return;

  // The leader: bright at its tips, a glimmer behind them.
  float leader = uAge < uLeader ? 0.012 + 0.11 * exp(-since / 0.0045) : 0.0;
  float light = aMore.x * max(leader, mix(uGlow.x, uGlow.y, step(0.01, aMore.y)));
  if (light < 0.002) return;

  float unit = uView.y / 1600.0;
  vec2 pa = (a.xy / a.w * 0.5 + 0.5) * uView / unit, pb = (b.xy / b.w * 0.5 + 0.5) * uView / unit;
  vec2 way = pb - pa;
  float len = length(way);
  way = len > 1e-3 ? way / len : vec2(1.0, 0.0);
  float along = mix(-HALO, len + HALO, aCorner.x);
  vec2 p = pa + way * along + vec2(-way.y, way.x) * (aCorner.y * HALO);
  vUv = p * unit / uView;
  gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0);
  vAt = vec2(along, aCorner.y * HALO);
  vLong = len;
  vFar = length((aFrom.xyz + aTo.xyz) * 0.5 - uCamPos);
  // Some five metres of it glow.
  float real = 0.0050 / max(vFar, 0.05) * 1186.0 * (1.0 - 0.55 * aMore.y);
  vThread = max(real, 0.95);
  // Far away it is a finer line than a pixel, and fainter for it; but not as faint as it should be.
  vLight = light * pow(min(1.0, real / vThread), 0.40);
}
`;

const FRAG = `#version 300 es
precision highp float;

in vec2 vAt;
in float vLong;
flat in float vThread, vLight, vFar;
in vec2 vUv;
out vec4 fragColor;

uniform vec3 uColour;
uniform sampler2D uCloudDepth;
uniform sampler2D uClouds;

const float HALO = 26.0;

// The share of a blurred line that lies on one side of a point, -1..1.
float upTo(float x) { return sign(x) * sqrt(1.0 - exp(-1.2732 * x * x)); }

void main() {
  float r2 = vAt.y * vAt.y;
  // The light of a piece of line at a distance from it: pieces join without a mark.
  float r = sqrt(r2 + 2.2 * 2.2 + vThread * vThread);
  float glow = (atan((vLong - vAt.x) / r) + atan(vAt.x / r)) / (3.14159265 * r) * 2.2;
  float out_ = max(max(-vAt.x, vAt.x - vLong), 0.0);
  float edge = max(0.0, 1.0 - sqrt(r2 + out_ * out_) / HALO);
  glow *= edge * edge;
  float thread = exp(-r2 / (vThread * vThread)) * 0.5 * (upTo((vLong - vAt.x) / vThread) + upTo(vAt.x / vThread));

  // In the cloud it is lost to sight within a few kilometres, first the thread and then the glow.
  float behind = max(0.0, vFar - texture(uCloudDepth, vUv).r);
  float through = max(clamp(texture(uClouds, vUv).a, 0.0, 1.0), exp(-behind / 2.4));
  vec3 c = vec3(1.0, 0.97, 1.0) * (thread * through * through * 13.0) + mix(uColour, vec3(1.0), 0.25) * (glow * through * 1.35);
  fragColor = vec4(c * vLight, 0.0);
}
`;

export class BoltPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private corners: WebGLBuffer;
  /** One for each strike that can burn at once. */
  private slots: { vao: WebGLVertexArrayObject; pieces: WebGLBuffer; id: number }[] = [];

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, VERT, FRAG, 'bolt');
    this.u = new UniformCache(gl, this.program);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 1, 1, 0, -1, 1, 1, 0, 1]), gl.STATIC_DRAW);
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const pieces = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, pieces);
      gl.bufferData(gl.ARRAY_BUFFER, MAX_CHANNEL_PIECES * CHANNEL_WORDS * 4, gl.DYNAMIC_DRAW);
      for (const [at, size, offset] of [[1, 4, 0], [2, 4, 16], [3, 2, 32]]) {
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, CHANNEL_WORDS * 4, offset);
        gl.vertexAttribDivisor(at, 1);
      }
      this.slots.push({ vao, pieces, id: -1 });
    }
    gl.bindVertexArray(null);
  }

  render(p: {
    lightning: LightningSystem;
    viewProj: Mat4;
    camPos: Vec3;
    width: number;
    height: number;
    cloudDepthTex: WebGLTexture;
    cloudTex: WebGLTexture;
  }): void {
    const gl = this.gl;
    let ready = false;
    p.lightning.flashes.forEach((f, i) => {
      if (!f.active || !f.channel || f.channel.count === 0) return;
      if (f.age > f.leader && Math.max(f.glow.trunk, f.glow.twigs) < 0.004) return;
      if (!ready) {
        gl.useProgram(this.program);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, p.cloudDepthTex);
        gl.uniform1i(this.u.loc('uCloudDepth'), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, p.cloudTex);
        gl.uniform1i(this.u.loc('uClouds'), 1);
        gl.uniformMatrix4fv(this.u.loc('uViewProj'), false, p.viewProj);
        gl.uniform3fv(this.u.loc('uCamPos'), p.camPos);
        gl.uniform2f(this.u.loc('uView'), p.width, p.height);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        ready = true;
      }
      const slot = this.slots[i];
      gl.bindVertexArray(slot.vao);
      if (slot.id !== f.channel.id) {
        slot.id = f.channel.id;
        gl.bindBuffer(gl.ARRAY_BUFFER, slot.pieces);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, f.channel.data, 0, f.channel.count * CHANNEL_WORDS);
      }
      gl.uniform1f(this.u.loc('uAge'), f.age);
      gl.uniform1f(this.u.loc('uLeader'), f.leader);
      gl.uniform2f(this.u.loc('uGlow'), f.glow.trunk, f.glow.twigs);
      gl.uniform3fv(this.u.loc('uColour'), f.color);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, f.channel.count);
    });
    if (ready) gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    for (const s of this.slots) {
      gl.deleteVertexArray(s.vao);
      gl.deleteBuffer(s.pieces);
    }
    gl.deleteBuffer(this.corners);
    gl.deleteProgram(this.program);
  }
}

early(VERT, FRAG);
