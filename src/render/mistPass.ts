// Near-field 3D micro-mist & ice-crystal vapor advection pass.
// Strictly silent/invisible in clear outer space (localDensity == 0);
// smoothly emerges as organic wispy vapor clouds & delicate micro-droplet wisps when penetrating storms!

import { UniformCache, createProgram } from '../core/gl';
import { Mat4, Vec3 } from '../core/math';
import { LightningSystem, MAX_VOLUMETRIC_FLASHES } from '../world/lightningSystem';

const MIST_COUNT = 2200;

const MIST_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeed;

uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec3 uCamVel;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamForward;
uniform float uTime;
uniform float uLocalDensity;
uniform float uBeaconIntensity;

uniform vec4 uFlashPosRad[${MAX_VOLUMETRIC_FLASHES}];
uniform vec4 uFlashColPow[${MAX_VOLUMETRIC_FLASHES}];

out vec2 vUv;
out vec3 vColor;
out float vAlpha;
out float vKind;

const vec3 BOX_SIZE = vec3(0.26, 0.15, 0.26); // 260m x 150m x 260m toroidal volume

void main() {
  // Zero particles in clear vacuum (Layer 0 outer rim) — eliminates outer-space speed streaks!
  if (uLocalDensity < 0.025) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }

  vec3 windDrift = vec3(
    uTime * 0.032 + sin(uTime * 0.55 + aSeed.y * 19.0) * 0.008,
    cos(uTime * 0.42 + aSeed.x * 17.0) * 0.005,
    uTime * 0.012
  );

  vec3 worldWrap = fract(aSeed.xyz - (uCamPos - windDrift) / BOX_SIZE) - 0.5;
  vec3 relPos = worldWrap * BOX_SIZE;
  vec3 worldPos = uCamPos + relPos;

  float dist = length(relPos);
  float nearFade = smoothstep(0.008, 0.026, dist);
  float farFade = smoothstep(0.125, 0.050, dist);
  float boxMask = nearFade * farFade;

  // 72% soft billowing cloud vapor puffs, 28% delicate fine ammonia-ice micro-droplets
  float isDroplet = step(0.72, aSeed.w);
  vKind = isDroplet;

  vec3 relVel = -uCamVel + vec3(0.02, -0.006, 0.008);
  float spd = length(relVel);
  vec3 velDir = (spd > 0.005) ? (relVel / spd) : uCamForward;

  vec3 toCam = normalize(-relPos + vec3(1e-5));
  vec3 streakAxis = velDir - toCam * dot(velDir, toCam);
  float streakLen = length(streakAxis);
  vec3 axisU = (streakLen > 0.05) ? (streakAxis / streakLen) : uCamRight;
  vec3 axisV = normalize(cross(toCam, axisU) + vec3(1e-5));

  // Gentle organic flow elongation (soft swirling vapor & fine storm ice mist, zero warp lines!)
  float baseRadius = mix(0.014 + fract(aSeed.w * 13.7) * 0.022, 0.00042 + fract(aSeed.w * 29.1) * 0.00048, isDroplet);
  float stretch = mix(1.0 + clamp(spd * 1.4, 0.0, 1.2) * streakLen, 1.0 + clamp(spd * 2.8, 0.0, 2.3) * streakLen, isDroplet);

  vec3 offset = axisU * (aCorner.x * baseRadius * stretch) + axisV * (aCorner.y * baseRadius);
  gl_Position = uViewProj * vec4(worldPos + offset, 1.0);

  // Subtle dark cool-slate ambient vapor
  vec3 light = mix(vec3(0.016, 0.022, 0.036), vec3(0.045, 0.062, 0.095), isDroplet);

  // Real-time volumetric lightning flashes lighting rushing cloud vapor & ice droplets
  for (int i = 0; i < ${MAX_VOLUMETRIC_FLASHES}; i++) {
    float pwr = uFlashColPow[i].w;
    float rad = uFlashPosRad[i].w;
    if (pwr <= 0.02 || rad <= 0.01) continue;
    vec3 toL = uFlashPosRad[i].xyz - worldPos;
    float d2 = dot(toL, toL);
    float atten = 1.0 / (1.0 + d2 / (rad * rad * 0.45));
    light += uFlashColPow[i].rgb * (pwr * atten * mix(0.09, 0.28, isDroplet));
  }

  // Craft crimson anti-collision strobe illuminating close storm vapor!
  if (uBeaconIntensity > 0.01) {
    float bAtten = 1.0 / (1.0 + (dist * dist) / 0.0022);
    light += vec3(1.8, 0.07, 0.04) * (uBeaconIntensity * bAtten * mix(0.28, 0.55, isDroplet));
  }

  vUv = aCorner;
  vColor = light;
  float densFactor = smoothstep(0.025, 0.65, uLocalDensity);
  vAlpha = boxMask * densFactor * mix(0.085, 0.28, isDroplet);
}
`;

const MIST_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
in vec3 vColor;
in float vAlpha;
in float vKind;

out vec4 fragColor;

void main() {
  if (vAlpha <= 0.001) discard;
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;

  float mistShape = exp(-r2 * 4.2) * (1.0 - r2);
  float dropletShape = exp(-vUv.y * vUv.y * 14.0) * exp(-vUv.x * vUv.x * 3.8);
  float shape = mix(mistShape, dropletShape, vKind);

  float a = shape * vAlpha;
  if (a < 0.0008) discard;
  fragColor = vec4(vColor * a, a);
}
`;

export class MistPass {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;
  private quadBuf: WebGLBuffer;
  private seedBuf: WebGLBuffer;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, MIST_VERT, MIST_FRAG, 'mistPass');
    this.u = new UniformCache(gl, this.program);

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Failed to create mist VAO');
    this.vao = vao;
    gl.bindVertexArray(vao);

    const quad = new Float32Array([
      -1, -1, 1, -1, 1, 1,
      -1, -1, 1, 1, -1, 1,
    ]);
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const seeds = new Float32Array(MIST_COUNT * 4);
    let s = 48271;
    const next = () => {
      s = (s * 16807) % 2147483647;
      return (s - 1) / 2147483646;
    };
    for (let i = 0; i < MIST_COUNT; i++) {
      seeds[i * 4 + 0] = next();
      seeds[i * 4 + 1] = next();
      seeds[i * 4 + 2] = next();
      seeds[i * 4 + 3] = next();
    }
    this.seedBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.seedBuf);
    gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);
  }

  render(params: {
    viewProj: Mat4;
    camPos: Vec3;
    camVel: Vec3;
    right: Vec3;
    up: Vec3;
    forward: Vec3;
    time: number;
    localDensity: number;
    beaconIntensity: number;
    lightning: LightningSystem;
  }): void {
    if (params.localDensity < 0.025) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniformMatrix4fv(this.u.loc('uViewProj'), false, params.viewProj);
    gl.uniform3fv(this.u.loc('uCamPos'), params.camPos);
    gl.uniform3fv(this.u.loc('uCamVel'), params.camVel);
    gl.uniform3fv(this.u.loc('uCamRight'), params.right);
    gl.uniform3fv(this.u.loc('uCamUp'), params.up);
    gl.uniform3fv(this.u.loc('uCamForward'), params.forward);
    gl.uniform1f(this.u.loc('uTime'), params.time);
    gl.uniform1f(this.u.loc('uLocalDensity'), params.localDensity);
    gl.uniform1f(this.u.loc('uBeaconIntensity'), params.beaconIntensity);
    gl.uniform4fv(this.u.loc('uFlashPosRad'), params.lightning.posRadiusData);
    gl.uniform4fv(this.u.loc('uFlashColPow'), params.lightning.colorPowerData);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, MIST_COUNT);
    gl.disable(gl.BLEND);

    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.quadBuf);
    gl.deleteBuffer(this.seedBuf);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
