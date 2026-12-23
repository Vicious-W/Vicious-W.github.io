// The cloud tops around the craft as a relief map, eight thousand kilometres across: what the march of
// atmospherePass.ts goes by where its volumes do not reach, far off and from low orbit. It is taken from the
// same field (world/cloudField.ts), so the heaps, canyons and openings one looks down on are the ones one
// comes down among. A second map holds how much of the light from above reaches each place.
//
// Both repeat sideways and follow the craft; some rows are made anew every frame. They lie on the plane of the
// clouds' pattern (world/chart.ts), so another map under the craft changes nothing about them.

import { FULLSCREEN_VERT, RenderTarget, UniformCache, createProgram, createRenderTarget, destroyRenderTarget, early } from '../core/gl';
import { Vec3 } from '../core/math';
import { chart } from '../world/chart';
import { CLOUD_FIELD_GLSL } from '../world/cloudField';

const SIDE = 2048;
const WIDTH = 8192; // km
export const TOPS_WIDTH = WIDTH;
/** How far sideways it can be used, km. */
export const TOPS_REACH = 3900;
const ROWS_PER_FRAME = 96;

const n1 = (v: number) => v.toFixed(1);

const PLACE_GLSL = `
uniform vec2 uCenter;
vec2 place() {
  vec2 cell = gl_FragCoord.xy * ${(WIDTH / SIDE).toFixed(4)};
  return cell + ${n1(WIDTH)} * floor((uCenter - cell) / ${n1(WIDTH)} + 0.5);
}
`;

const HEIGHT_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
out vec4 fragColor;
uniform sampler3D uShapeTex;
uniform float uTime;
${PLACE_GLSL}
${CLOUD_FIELD_GLSL}
void main() {
  vec2 at = place();
  // Down from above, as far each time as the nearest cloud allows.
  float h = 103.0;
  vec4 f = vec4(-40.0, 0.0, 0.0, 0.0);
  for (int i = 0; i < 12; i++) {
    f = cloudField(vec3(at.x, h, at.y));
    if (f.x > -0.5 || h < -44.0) break;
    h += min(f.x * 0.85, -0.8);
  }
  fragColor = vec4(max(h, -46.0), f.z, f.y, 1.0);
}
`;

const LIGHT_FRAG = `#version 300 es
precision highp float;
layout(location = 0) out vec4 outTops;
layout(location = 1) out vec4 outLight;
uniform sampler2D uTops;
uniform vec3 uKeyDir;
${PLACE_GLSL}
float top(vec2 at) { return textureLod(uTops, at / ${n1(WIDTH)}, 0.0).r; }
// What gets through to a place along a ray, over the clouds beside it.
float open(vec2 at, float h, vec3 dir) {
  float seen = 1.0, s = 5.0;
  vec2 way = dir.xz / max(length(dir.xz), 1e-3);
  float climb = dir.y / max(length(dir.xz), 0.05);
  for (int i = 0; i < 8; i++) {
    float over = h + 2.0 + climb * s - top(at + way * s);
    seen = min(seen, smoothstep(-9.0 - s * 0.10, 5.0, over));
    s *= 1.52;
  }
  return seen;
}
void main() {
  vec2 at = place();
  float h = top(at);
  float dome = 0.0;
  for (int i = 0; i < 4; i++) {
    float a = 0.4 + float(i) * 1.5708;
    dome += 0.25 * open(at, h, vec3(cos(a) * 0.9, 0.8, sin(a) * 0.9));
  }
  outLight = vec4(open(at, h, uKeyDir), dome, 0.0, 1.0);
  // A map of heights knows no overhangs, and its walls would hang like curtains: they are made to lean.
  vec4 own = textureLod(uTops, at / ${n1(WIDTH)}, 0.0);
  float low = own.r;
  for (int i = 0; i < 24; i++) {
    float a = float(i) * 2.39996, r = 3.6 * sqrt(float(i) + 0.8);
    low = min(low, top(at + r * vec2(cos(a), sin(a))) + 1.35 * r + 1.6);
  }
  outTops = vec4(low, own.gba);
}
`;

/** What the march asks of it. q = (x, altitude, z) in km; "foot" is the size of a pixel there. Needs uShift and uCurlTex. */
export const CLOUD_TOPS_GLSL = `
uniform sampler2D uTops;       // r: how high (km), g: how brown, b: how streaked
uniform sampler2D uTopsLight;  // r: the light from above that gets there, g: the sky's

vec4 topsAt(vec2 at, float foot) {
  return textureLod(uTops, (at + uShift) * ${(1 / WIDTH).toFixed(9)}, clamp(log2(foot / ${n1(WIDTH / SIDE)} + 1e-4), 0.0, 5.0));
}
// The same four things as the volume holds: how far into cloud, how streaked, how brown, veil.
vec4 fieldFromTops(vec3 q, float foot) {
  // Its walls are pushed in and out as they go down, so they do not hang like curtains.
  vec2 push = foot < 4.0 ? (textureLod(uCurlTex, vec3(q.x, q.y * 1.9, q.z) / 96.0, 0.0).rb - 0.5) * 24.0 * smoothstep(4.0, 1.5, foot) : vec2(0.0);
  vec4 h = topsAt(q.xz + push, foot);
  return vec4(clamp((h.r - q.y) * 0.8, -40.0, 40.0), h.b, h.g, 0.0);
}
// The same three: light from above, light from below, openness.
vec3 lightFromTops(vec3 q, float foot) {
  vec2 l = textureLod(uTopsLight, (q.xz + uShift) * ${(1 / WIDTH).toFixed(9)}, clamp(log2(foot / ${n1(WIDTH / SIDE)} + 1e-4), 0.0, 5.0)).rg;
  // Far off a stride goes deep before it is asked: that is no shadow.
  float under = max(topsAt(q.xz, foot).r - q.y - foot * 4.0, 0.0);
  return vec3((0.62 * l.r + 0.38 * l.g) * exp(-under * 0.10), 0.03 + 0.17 * smoothstep(45.0, -20.0, q.y), l.g);
}
`;

export class CloudTops {
  private raw: RenderTarget;
  private made: RenderTarget;
  private heightProg: WebGLProgram;
  private lightProg: WebGLProgram;
  private uH: UniformCache;
  private uL: UniformCache;
  private row = 0;
  private good = 0; // rows made since the last jump
  private centre: [number, number] = [0, 0];

  constructor(private gl: WebGL2RenderingContext) {
    const height = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
    this.raw = createRenderTarget(gl, SIDE, SIDE, [height]);
    this.made = createRenderTarget(gl, SIDE, SIDE, [height, { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE }]);
    for (const tex of [...this.raw.textures, ...this.made.textures]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    }
    for (const tex of this.made.textures) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.heightProg = createProgram(gl, FULLSCREEN_VERT, HEIGHT_FRAG, 'cloudTops');
    this.lightProg = createProgram(gl, FULLSCREEN_VERT, LIGHT_FRAG, 'cloudTopsLight');
    this.uH = new UniformCache(gl, this.heightProg);
    this.uL = new UniformCache(gl, this.lightProg);
  }

  /** Whether all of it has been made. */
  get ready(): boolean {
    return this.good >= SIDE;
  }

  /** Makes some more rows of it; all of them at once if they are wanted right away. */
  update(p: { shapeTex3D: WebGLTexture; at: Vec3; altKm: number; time: number; key: Vec3 }, rehearsal = false): void {
    if (!rehearsal && (p.altKm > 4600 || p.altKm < 80)) {
      this.good = 0;
      return;
    }
    const gl = this.gl;
    const [x, z] = [p.at[0] + chart.shift[0], p.at[2] + chart.shift[1]];
    if (Math.hypot(x - this.centre[0], z - this.centre[1]) > 600) this.good = 0; // a jump: none of it holds
    this.centre = [x, z];
    const rows = rehearsal ? 1 : this.good === 0 && p.altKm < 3300 ? SIDE : ROWS_PER_FRAME;
    gl.viewport(0, 0, SIDE, SIDE);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, this.row, SIDE, rows);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.raw.fbo);
    gl.useProgram(this.heightProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, p.shapeTex3D);
    gl.uniform1i(this.uH.loc('uShapeTex'), 0);
    gl.uniform1f(this.uH.loc('uTime'), p.time);
    gl.uniform2f(this.uH.loc('uCenter'), x, z);
    gl.uniform2f(this.uH.loc('uShift'), 0, 0);
    gl.uniform2f(this.uH.loc('uWeather'), chart.weather[0], chart.weather[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.made.fbo);
    gl.useProgram(this.lightProg);
    gl.bindTexture(gl.TEXTURE_2D, this.raw.textures[0]);
    gl.uniform1i(this.uL.loc('uTops'), 0);
    gl.uniform2f(this.uL.loc('uCenter'), x, z);
    gl.uniform3fv(this.uL.loc('uKeyDir'), p.key);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    for (const tex of this.made.textures) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    if (rehearsal) return;
    this.row = (this.row + rows) % SIDE;
    this.good += rows;
  }

  bind(u: UniformCache, unit: number): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.made.textures[0]);
    gl.uniform1i(u.loc('uTops'), unit);
    gl.activeTexture(gl.TEXTURE0 + unit + 1);
    gl.bindTexture(gl.TEXTURE_2D, this.made.textures[1]);
    gl.uniform1i(u.loc('uTopsLight'), unit + 1);
  }

  dispose(): void {
    const gl = this.gl;
    destroyRenderTarget(gl, this.raw);
    destroyRenderTarget(gl, this.made);
    gl.deleteProgram(this.heightProg);
    gl.deleteProgram(this.lightProg);
  }
}

early(FULLSCREEN_VERT, HEIGHT_FRAG);
early(FULLSCREEN_VERT, LIGHT_FRAG);
