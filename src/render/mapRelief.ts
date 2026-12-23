// The land of clouds on the star map, when it is drawn up close: lines of radar over the real cloud tops
// around the craft, taken from what the clouds themselves are drawn from. Canyons, thunderheads and the
// cyclones' eyes stand there as they stand outside, with the craft in their midst.
//
// Nothing is stored: every line is an instance, every point on it finds its height for itself.

import { UniformCache, createProgram, early } from '../core/gl';
import { Vec3 } from '../core/math';
import { chart } from '../world/chart';
import { FIELD_SAMPLE_GLSL } from '../world/cloudField';
import { CloudTops, TOPS_REACH, TOPS_WIDTH } from './cloudTops';

const POINTS = 144; // of a line

const VERT = `#version 300 es
precision highp float;
precision highp sampler3D;
${FIELD_SAMPLE_GLSL}
uniform sampler2D uTops;
uniform vec2 uShift;
uniform mat4 uViewProj;
uniform vec3 uAt;              // the craft: x, altitude, z on the map (km)
uniform vec3 uCentre;          // and where it is in the hologram (metres in the cabin)
uniform mat3 uTurn;            // from the map to the cabin, in metres to the km
uniform float uLift;           // heights are drawn larger than they are
uniform float uStep;           // between the lines, km
uniform float uReach;          // km
uniform float uFrom;           // the first cloud below this height is what is drawn; 1000: the highest of all, by the map of the tops
uniform float uAlong;          // 0: lines along x, 1: along z
uniform float uLines;
uniform vec3 uHoloCenter, uScopeUp;
uniform float uCrtCollapse, uStrength;
out vec3 vCraftPos;
out vec3 vColor;
out float vAlpha;
out float vGroup;

float height(vec2 at) {
  if (uFrom > 999.0) return textureLod(uTops, (at + uShift) * ${(1 / TOPS_WIDTH).toFixed(9)}, clamp(log2(uStep / 9.0), 0.0, 5.0)).r;
  float h = uFrom;
  for (int i = 0; i < 22; i++) {
    float d = fieldAt(vec3(at.x, h, at.y)).x;
    if (d > -0.3 || h < -132.0) break;
    h += min(d * 0.9, -1.0);
  }
  return h;
}

void main() {
  float k = (float(gl_InstanceID) - floor(uLines * 0.5)) * uStep;
  float s = (float(gl_VertexID) / ${(POINTS - 1).toFixed(1)} * 2.0 - 1.0) * uReach;
  // The lines lie still on the world while the craft goes over it.
  vec2 at = uAlong < 0.5 ? vec2(uAt.x + s, (floor(uAt.z / uStep) + 0.5) * uStep + k) : vec2((floor(uAt.x / uStep) + 0.5) * uStep + k, uAt.z + s);
  vec2 off = at - uAt.xz;
  float far = length(off) / uReach;
  float h = height(at);
  vec3 d = vec3(off.x, (h - uAt.y) * uLift - dot(off, off) / PLANET_2R, off.y);
  vec3 p = uCentre + uTurn * d;
  p -= uScopeUp * (dot(p - uHoloCenter, uScopeUp) * 0.90 * uCrtCollapse);
  vCraftPos = p;
  vGroup = 5.0;
  // The higher the brighter; what lies deep is only hinted at.
  float high = smoothstep(20.0, 92.0, h);
  vColor = mix(vec3(0.030, 0.30, 0.125), vec3(0.10, 0.72, 0.31), high * high);
  vAlpha = uStrength * (0.045 + 0.56 * high) * smoothstep(1.0, 0.72, far) * (h < -125.0 ? 0.0 : 1.0);
  gl_Position = uViewProj * vec4(p, 1.0);
}
`;

export class MapRelief {
  private program: WebGLProgram;
  private u: UniformCache;
  private vao: WebGLVertexArrayObject;

  constructor(
    private gl: WebGL2RenderingContext,
    frag: string
  ) {
    this.program = createProgram(gl, VERT, frag, 'mapRelief');
    this.u = new UniformCache(gl, this.program);
    this.vao = gl.createVertexArray()!;
  }

  static register(frag: string): void {
    early(VERT, frag);
  }

  /** "clip" sets what the line shader needs to stay within the round of the map. */
  render(p: {
    field: WebGLTexture;
    tops: CloudTops;
    viewProj: Float32Array;
    /** The craft on the map in use. */
    at: Vec3;
    altKm: number;
    /** Columns: from the map to the cabin, metres to the km. */
    turn: number[];
    centre: Vec3;
    lift: number;
    reachKm: number;
    /** The heading on the map: lines across it are drawn stronger than lines along it. */
    heading: Vec3;
    strength: number;
    clip: (u: UniformCache) => void;
  }): void {
    const byTops = p.altKm > 82 && p.tops.ready;
    if (!byTops && (p.altKm > 440 || p.altKm < -132)) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    const u = this.u;
    p.clip(u);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, p.field);
    gl.uniform1i(u.loc('uField'), 0);
    p.tops.bind(u, 1);
    gl.uniform2f(u.loc('uShift'), chart.shift[0], chart.shift[1]);
    gl.uniformMatrix4fv(u.loc('uViewProj'), false, p.viewProj);
    gl.uniform3f(u.loc('uAt'), p.at[0], p.altKm, p.at[2]);
    gl.uniform3fv(u.loc('uCentre'), p.centre);
    gl.uniformMatrix3fv(u.loc('uTurn'), false, p.turn);
    gl.uniform1f(u.loc('uLift'), p.lift);
    const reach = Math.min(p.reachKm, byTops ? TOPS_REACH * 0.9 : 360);
    const step = Math.max(2.5, 2.5 * 2 ** Math.round(Math.log2(reach / 34 / 2.5)));
    const lines = 2 * Math.ceil(reach / step) + 1;
    gl.uniform1f(u.loc('uReach'), reach);
    gl.uniform1f(u.loc('uStep'), step);
    gl.uniform1f(u.loc('uLines'), lines);
    const flat = Math.hypot(p.heading[0], p.heading[2]) || 1;
    const layers = byTops ? [[1000, 1]] : p.altKm > 58 ? [[104, 1]] : [[104, 0.34], [p.altKm, 1]];
    for (const [from, share] of layers) {
      gl.uniform1f(u.loc('uFrom'), from);
      for (const along of [0, 1]) {
        const across = Math.abs(p.heading[along === 0 ? 2 : 0]) / flat;
        gl.uniform1f(u.loc('uAlong'), along);
        gl.uniform1f(u.loc('uStrength'), p.strength * share * (0.16 + 0.84 * across * across));
        gl.drawArraysInstanced(gl.LINE_STRIP, 0, POINTS, lines);
      }
    }
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vao);
  }
}
