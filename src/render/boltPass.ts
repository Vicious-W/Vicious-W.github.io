// Full-resolution 3D branching lightning channel renderer.
// Razor-thin hot plasma filament core + wide electric blue-violet corona aura,
// seamless segment overlap (zero dark joint notches!), and soft cloud occlusion.

import { UniformCache, createProgram, early } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { LightningSystem, MAX_BOLT_SEGMENTS } from '../world/lightningSystem';

const BOLT_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;     // x in [0,1] along seg, y in [-1,1] across ribbon
layout(location = 1) in vec3 aStart;
layout(location = 2) in vec3 aEnd;
layout(location = 3) in vec3 aColor;
layout(location = 4) in vec2 aParams;   // x = thickness, y = brightness

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec2 uViewport;

out vec2 vLocal;
out vec3 vColor;
out float vBrightness;
out float vDistKm;
out vec2 vScreenUv;

void main() {
  vec3 seg = aEnd - aStart;
  float segLen = max(length(seg), 1e-4);
  vec3 dir = seg / segLen;

  // Extend slightly past endpoints so consecutive ribbon joints fuse seamlessly with zero gaps!
  float t = mix(-0.04, 1.04, aQuad.x);
  vec3 worldPos = aStart + seg * t;
  vec3 toCam = normalize(uCamPos - worldPos);
  vec3 side = normalize(cross(dir, toCam) + vec3(1e-5, 0.0, 0.0));

  float distKm = length(uCamPos - worldPos);
  // Scaled cleanly for 30-180 km Jovian superbolts while keeping the white-hot core razor-thin!
  float worldWidth = (0.14 + distKm * 0.0056) * (0.35 + 0.65 * aParams.x);
  vec3 expanded = worldPos + side * (aQuad.y * worldWidth);

  vec4 clip = uViewProj * vec4(expanded, 1.0);
  gl_Position = clip;

  vLocal = vec2(aQuad.x, aQuad.y);
  vColor = aColor;
  vBrightness = aParams.y;
  vDistKm = distKm;
  vScreenUv = (clip.xy / max(clip.w, 1e-4)) * 0.5 + 0.5;
}
`;

const BOLT_FRAG = `#version 300 es
precision highp float;

in vec2 vLocal;
in vec3 vColor;
in float vBrightness;
in float vDistKm;
in vec2 vScreenUv;

out vec4 fragColor;

uniform sampler2D uCloudDepthTex;
uniform sampler2D uCloudTex;

void main() {
  float across = abs(vLocal.y);
  // Razor-thin blinding plasma filament + broad electric blue-violet corona glow!
  float core = exp(-across * across * 68.0);
  float innerGlow = exp(-across * across * 14.0) * 0.55;
  float outerCorona = exp(-across * across * 2.6) * 0.22;

  // Soft volumetric cloud occlusion: embedded bolts diffuse into cloud glow rather than floating flat on top
  float cloudDepth = texture(uCloudDepthTex, clamp(vScreenUv, 0.0, 1.0)).r;
  float cloudTrans = texture(uCloudTex, clamp(vScreenUv, 0.0, 1.0)).a;
  float behindKm = max(0.0, vDistKm - cloudDepth);
  float occlusion = mix(
    1.0,
    clamp(cloudTrans * 0.8 + exp(-behindKm * 0.09) * 0.45, 0.04, 1.0),
    smoothstep(0.0, 9.0, behindKm)
  );

  vec3 col = vColor * (innerGlow + outerCorona) + vec3(0.95, 0.98, 1.0) * core * 1.45;
  vec3 radiance = col * vBrightness * 2.6 * occlusion;

  fragColor = vec4(radiance, 1.0);
}
`;

export class BoltPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;
  private quadBuf: WebGLBuffer;
  private startBuf: WebGLBuffer;
  private endBuf: WebGLBuffer;
  private colorBuf: WebGLBuffer;
  private paramsBuf: WebGLBuffer;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, BOLT_VERT, BOLT_FRAG, 'boltPass');
    this.u = new UniformCache(gl, this.program);

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create bolt VAO');
    this.vao = vao;
    gl.bindVertexArray(vao);

    const quadVerts = new Float32Array([
      0, -1, 1, -1, 1, 1,
      0, -1, 1, 1, 0, 1,
    ]);
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const initInst = (loc: number, comps: number, byteLen: number): WebGLBuffer => {
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, byteLen, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, comps, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(loc, 1);
      return buf;
    };

    this.startBuf = initInst(1, 3, MAX_BOLT_SEGMENTS * 3 * 4);
    this.endBuf = initInst(2, 3, MAX_BOLT_SEGMENTS * 3 * 4);
    this.colorBuf = initInst(3, 3, MAX_BOLT_SEGMENTS * 3 * 4);
    this.paramsBuf = initInst(4, 2, MAX_BOLT_SEGMENTS * 2 * 4);

    gl.bindVertexArray(null);
  }

  render(params: {
    lightning: LightningSystem;
    viewProj: Mat4;
    camPos: Vec3;
    width: number;
    height: number;
    cloudDepthTex: WebGLTexture;
    cloudTex: WebGLTexture;
  }): void {
    const count = params.lightning.activeSegmentCount;
    if (count <= 0) return;

    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.startBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, params.lightning.segStart.subarray(0, count * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.endBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, params.lightning.segEnd.subarray(0, count * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, params.lightning.segColor.subarray(0, count * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, this.paramsBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, params.lightning.segParams.subarray(0, count * 2));

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, params.cloudDepthTex);
    gl.uniform1i(this.u.loc('uCloudDepthTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, params.cloudTex);
    gl.uniform1i(this.u.loc('uCloudTex'), 1);

    gl.uniformMatrix4fv(this.u.loc('uViewProj'), false, params.viewProj);
    gl.uniform3fv(this.u.loc('uCamPos'), params.camPos);
    gl.uniform2f(this.u.loc('uViewport'), params.width, params.height);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.quadBuf);
    gl.deleteBuffer(this.startBuf);
    gl.deleteBuffer(this.endBuf);
    gl.deleteBuffer(this.colorBuf);
    gl.deleteBuffer(this.paramsBuf);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

early(BOLT_VERT, BOLT_FRAG);
