// WebGL2 context, shader compilation, framebuffer, and fullscreen quad utilities.

export interface RenderTarget {
  fbo: WebGLFramebuffer;
  textures: WebGLTexture[];
  width: number;
  height: number;
}

export const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  // Single oversized triangle covering [-1, 1] NDC cleanly.
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

export function createWebGL2Context(canvas: HTMLCanvasElement): WebGL2RenderingContext {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  if (!gl) {
    throw new Error('WebGL2 is not supported on this browser/GPU.');
  }
  const extColorFloat = gl.getExtension('EXT_color_buffer_float');
  if (!extColorFloat) {
    console.warn('EXT_color_buffer_float unavailable; falling back where needed.');
  }
  gl.getExtension('OES_texture_float_linear');
  gl.getExtension('EXT_color_buffer_half_float');
  return gl;
}

export function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label = 'shader'
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`Failed to create shader: ${label}`);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    const numbered = source
      .split('\n')
      .map((line, i) => `${String(i + 1).padStart(4, ' ')} | ${line}`)
      .join('\n');
    gl.deleteShader(shader);
    throw new Error(`Shader compile error [${label}]:\n${log}\n${numbered}`);
  }
  return shader;
}

/** Programs known to be needed: the modules that use them name them as they load. */
const known: [string, string][] = [];
const started = new Map<string, { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader }>();

export function early(vertSource: string, fragSource: string): void {
  known.push([vertSource, fragSource]);
}

/**
 * Has all of them made at once. As long as nobody asks how it went, the browser works on them side by side;
 * one after another they would take three times as long, before the first picture.
 */
export function startPrograms(gl: WebGL2RenderingContext): void {
  for (const [vertSource, fragSource] of known) {
    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    const prog = gl.createProgram()!;
    gl.shaderSource(vs, vertSource);
    gl.shaderSource(fs, fragSource);
    gl.compileShader(vs);
    gl.compileShader(fs);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    started.set(vertSource + fragSource, { prog, vs, fs });
  }
}

export function createProgram(
  gl: WebGL2RenderingContext,
  vertSource: string,
  fragSource: string,
  label = 'program'
): WebGLProgram {
  const begun = started.get(vertSource + fragSource);
  if (begun) {
    started.delete(vertSource + fragSource);
    if (gl.getProgramParameter(begun.prog, gl.LINK_STATUS)) {
      gl.deleteShader(begun.vs);
      gl.deleteShader(begun.fs);
      return begun.prog;
    }
    // It failed: once more, slowly, to be told why.
  }
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSource, `${label}:vs`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSource, `${label}:fs`);
  const prog = gl.createProgram();
  if (!prog) throw new Error(`Failed to create program: ${label}`);
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error [${label}]:\n${log}`);
  }
  return prog;
}

export function createTexture2D(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  internalFormat: number,
  format: number,
  type: number,
  filter: number = gl.LINEAR,
  wrap: number = gl.CLAMP_TO_EDGE,
  data: ArrayBufferView | null = null
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Failed to create 2D texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

export interface AttachmentSpec {
  internalFormat: number;
  format: number;
  type: number;
  filter?: number;
}

export function createRenderTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
  attachments: AttachmentSpec[]
): RenderTarget {
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error('Failed to create framebuffer');
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

  const textures: WebGLTexture[] = [];
  const drawBuffers: number[] = [];

  for (let i = 0; i < attachments.length; i++) {
    const spec = attachments[i];
    const tex = createTexture2D(
      gl,
      width,
      height,
      spec.internalFormat,
      spec.format,
      spec.type,
      spec.filter ?? gl.LINEAR,
      gl.CLAMP_TO_EDGE,
      null
    );
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
    textures.push(tex);
    drawBuffers.push(gl.COLOR_ATTACHMENT0 + i);
  }

  gl.drawBuffers(drawBuffers);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`Incomplete framebuffer status: 0x${status.toString(16)}`);
  }

  return { fbo, textures, width, height };
}

export function destroyRenderTarget(gl: WebGL2RenderingContext, rt: RenderTarget | null): void {
  if (!rt) return;
  for (const t of rt.textures) gl.deleteTexture(t);
  gl.deleteFramebuffer(rt.fbo);
}

export class UniformCache {
  private map = new Map<string, WebGLUniformLocation | null>();
  constructor(
    private gl: WebGL2RenderingContext,
    private program: WebGLProgram
  ) {}

  loc(name: string): WebGLUniformLocation | null {
    if (!this.map.has(name)) {
      this.map.set(name, this.gl.getUniformLocation(this.program, name));
    }
    return this.map.get(name) ?? null;
  }
}
