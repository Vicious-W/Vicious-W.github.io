// The giant's face, as a fluid paints it: bands of dye carried through jets and eddies until they are
// drawn out into filaments and wound into vortices. Baked once on the graphics card into a picture that
// repeats both ways; the planet uses it at several scales at once (render/skyPass.ts).
//
// Every pixel is followed backwards through the flow to where its dye came from, so the filaments stay
// sharp however long the flow has been stirring.

import { FULLSCREEN_VERT, createProgram, early } from '../core/gl';

const FLOW = 2048;
const PAINT = 2048;

const NOISE2_GLSL = `
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 cellHash(ivec2 c, ivec2 period, int seed) {
  c = ((c % period) + period) % period;
  return vec3(pcg3(uvec3(c.x, c.y, seed)) >> 8u) / 16777215.0;
}
// Gradient noise over "period" cells across the unit square, repeating.
float gnoise(vec2 x, ivec2 period, int seed) {
  x *= vec2(period);
  ivec2 i = ivec2(floor(x));
  vec2 f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float v[4];
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    float a = 6.2831853 * cellHash(i + o, period, seed).x;
    v[k] = dot(vec2(cos(a), sin(a)), f - vec2(o));
  }
  return 1.5 * mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y);
}
`;

// The stream function: jets that alternate with latitude, eddies of three sizes, and some lone vortices.
const FLOW_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
${NOISE2_GLSL}
const float TAU = 6.2831853;

float vortices(vec2 p) {
  float s = 0.0;
  ivec2 n = ivec2(7, 9);
  ivec2 c = ivec2(floor(p * vec2(n)));
  for (int k = 0; k < 9; k++) {
    ivec2 id = c + ivec2(k % 3, k / 3) - 1;
    vec3 r = cellHash(id, n, 91);
    vec3 q = cellHash(id, n, 92);
    if (q.x > 0.42) continue;
    vec2 at = (vec2(id) + 0.2 + 0.6 * r.xy) / vec2(n);
    vec2 d = (p - at) * vec2(0.72, 1.0);        // drawn out along the jets
    float size = mix(0.012, 0.034, q.y * q.y);
    s += (r.z < 0.5 ? -1.0 : 1.0) * size * 1.3 * exp(-dot(d, d) / (size * size));
  }
  return s;
}
float stream(vec2 p) {
  float jets = (cos(TAU * 3.0 * p.y + 0.7) * 0.020 + cos(TAU * 7.0 * p.y + 2.1) * 0.0055);
  float big = gnoise(p, ivec2(5, 7), 1) * 0.0125;
  float mid = gnoise(p, ivec2(13, 17), 2) * 0.0052 + gnoise(p, ivec2(31, 37), 3) * 0.0019;
  return jets + big + mid + vortices(p) * 0.55;
}
float fine(vec2 p) {
  return gnoise(p, ivec2(23, 29), 4) * 0.0030 + gnoise(p, ivec2(61, 67), 5) * 0.0011 + gnoise(p, ivec2(131, 137), 6) * 0.00042;
}
void main() { fragColor = vec4(stream(vUv), fine(vUv), 0.0, 1.0); }
`;

// The flow runs along the stream function's contours.
const CURL_FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 fragColor;
uniform sampler2D uStream;
void main() {
  ivec2 i = ivec2(gl_FragCoord.xy);
  const int M = ${FLOW - 1};
  vec2 e = texelFetch(uStream, (i + ivec2(1, 0)) & M, 0).xy - texelFetch(uStream, (i - ivec2(1, 0)) & M, 0).xy;
  vec2 n = texelFetch(uStream, (i + ivec2(0, 1)) & M, 0).xy - texelFetch(uStream, (i - ivec2(0, 1)) & M, 0).xy;
  fragColor = vec4(n.x, -e.x, n.y, -e.y) * ${FLOW / 2}.0;
}
`;

const PAINT_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uFlow;
${NOISE2_GLSL}
const float TAU = 6.2831853;

// The flow between its texels, blended by hand: the card's own filter works in steps of 1/256, which
// would show as teeth along every filament.
vec4 flowAt(vec2 p) {
  p = p * ${FLOW}.0 - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  const int M = ${FLOW - 1};
  vec4 a = texelFetch(uFlow, i & M, 0), b = texelFetch(uFlow, (i + ivec2(1, 0)) & M, 0);
  vec4 c = texelFetch(uFlow, (i + ivec2(0, 1)) & M, 0), d = texelFetch(uFlow, (i + ivec2(1, 1)) & M, 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec4 dyeAt(vec2 at) {
  vec2 p = at;
  // Backwards: first the small eddies that stirred last, with the great ones; then the great ones alone.
  for (int i = 0; i < 90; i++) {
    float k = i < 36 ? 1.0 : 0.25;
    vec4 f = flowAt(p);
    vec4 g = flowAt(p - 0.5 * (f.xy * 0.0065 + f.zw * 0.0017 * k));
    p -= g.xy * 0.0065 + g.zw * 0.0017 * k;
  }
  vec2 way = p - at;
  // The dye as it was poured: bands across the jets, clots of several sizes.
  float band = sin(TAU * (4.0 * p.y + 0.30 * gnoise(p, ivec2(3, 4), 11))) * 0.5
             + sin(TAU * (9.0 * p.y + 0.55 * gnoise(p, ivec2(5, 6), 12))) * 0.32;
  float clot = gnoise(p, ivec2(9, 14), 13) * 0.62 + gnoise(p, ivec2(23, 34), 14) * 0.42 + gnoise(p, ivec2(57, 83), 15) * 0.26 + gnoise(p, ivec2(140, 200), 16) * 0.14;
  float hue = gnoise(p, ivec2(4, 9), 21) * 0.8 + gnoise(p, ivec2(15, 26), 22) * 0.4;
  // Towering clouds pop up where the flow is torn.
  float heap = gnoise(at + way * 0.25, ivec2(90, 110), 31) * 0.6 + gnoise(at, ivec2(190, 230), 32) * 0.4;
  float light = 0.5 + 0.30 * band + 0.42 * clot;
  float height = 0.5 + 0.30 * clot + 0.16 * band + 0.20 * heap;
  return vec4(light, 0.5 + 0.55 * hue + 0.10 * band, height, 0.5 + 0.55 * heap);
}

uniform vec2 uPart;   // which quarter of the pixel this pass looks at
void main() { fragColor = dyeAt(vUv + uPart / ${PAINT}.0); }
`;

/** Bakes the picture: R how pale, G hue, B height of the cloud tops, A small towering clouds. */
export function bakePlanetPaint(gl: WebGL2RenderingContext): WebGLTexture {
  const make = (size: number, internal: number, type: number, mips: boolean) => {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.log2(size) + 1 : 1, internal, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return tex;
  };
  const stream = make(FLOW, gl.RGBA32F, gl.FLOAT, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const flow = make(FLOW, gl.RGBA16F, gl.HALF_FLOAT, false);
  const paint = make(PAINT, gl.RGBA8, gl.UNSIGNED_BYTE, true);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

  gl.disable(gl.BLEND);
  gl.viewport(0, 0, FLOW, FLOW);
  const streamProg = createProgram(gl, FULLSCREEN_VERT, FLOW_FRAG, 'planetStream');
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, stream, 0);
  gl.useProgram(streamProg);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const flowProg = createProgram(gl, FULLSCREEN_VERT, CURL_FRAG, 'planetFlow');
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, flow, 0);
  gl.useProgram(flowProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, stream);
  gl.uniform1i(gl.getUniformLocation(flowProg, 'uStream'), 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const paintProg = createProgram(gl, FULLSCREEN_VERT, PAINT_FRAG, 'planetPaint');
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, paint, 0);
  gl.viewport(0, 0, PAINT, PAINT);
  gl.useProgram(paintProg);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, flow);
  gl.uniform1i(gl.getUniformLocation(paintProg, 'uFlow'), 0);
  // Four looks at every pixel, averaged; in small tiles, so no single draw holds the card for long.
  const uPart = gl.getUniformLocation(paintProg, 'uPart');
  gl.enable(gl.SCISSOR_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
  const tile = PAINT / 4;
  for (let k = 0; k < 16; k++) {
    gl.scissor((k % 4) * tile, Math.floor(k / 4) * tile, tile, tile);
    for (let part = 0; part < 4; part++) {
      gl.blendColor(0, 0, 0, 1 / (part + 1));
      gl.uniform2f(uPart, (part % 2) * 0.5 - 0.25, Math.floor(part / 2) * 0.5 - 0.25);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.flush();
  }
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, paint);
  gl.generateMipmap(gl.TEXTURE_2D);
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.deleteTexture(flow);
  gl.deleteTexture(stream);
  gl.deleteProgram(streamProg);
  gl.deleteFramebuffer(fbo);
  gl.deleteProgram(flowProg);
  gl.deleteProgram(paintProg);
  return paint;
}

early(FULLSCREEN_VERT, FLOW_FRAG);
early(FULLSCREEN_VERT, CURL_FRAG);
early(FULLSCREEN_VERT, PAINT_FRAG);
