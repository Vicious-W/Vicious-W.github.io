// The sky at the source's other end, all the way round: what is seen through it. It is painted while the
// source is near, a side at a time, and kept alive, since there is lightning on the giant's night.

import { Vec3, smoothstep } from '../core/math';
import { PRESETS, getPlanetRelInfo } from '../world/atmosphereConfig';
import { GATE_RADIUS_KM, Mouth, mouthPos } from '../world/gate';
import { VolumeTextures } from '../world/volumeTextures';
import { AbyssPass } from './abyssPass';
import { SkyPass } from './skyPass';

const SIZE = 1280;
const MIPS = 11;

// [forward, right, up] of each side as cube maps want them: "up" is where the rows go.
const SIDES: [Vec3, Vec3, Vec3][] = [
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, -1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, -1, 0]],
];
/** Below the upper mouth hangs the giant: that side is painted every other time. */
const ORDER = [3, 0, 3, 1, 3, 2, 3, 4, 3, 5];

export class GateSky {
  readonly texture: WebGLTexture;
  private fbos: WebGLFramebuffer[] = [];
  private seen: Mouth | null = null;
  private turn = 0;
  private painted = 0; // one bit a side

  constructor(private gl: WebGL2RenderingContext) {
    this.texture = gl.createTexture()!;
  }

  private create(): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.texture);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, MIPS, gl.R11F_G11F_B10F, SIZE, SIZE);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (let i = 0; i < 6; i++) {
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, this.texture, 0);
      this.fbos.push(fbo);
    }
  }

  /** Whether all of the sky at that end has been painted. */
  ready(end: Mouth): boolean {
    return this.seen === end && this.painted === 63;
  }

  /** Paints one more side of the sky at an end. */
  paint(end: Mouth, sky: SkyPass, abyss: AbyssPass, volumes: VolumeTextures, time: number, dist: number): void {
    const gl = this.gl;
    if (this.fbos.length === 0) this.create();
    if (this.seen !== end) {
      this.seen = end;
      this.turn = 0;
      this.painted = 0;
    }
    // First every side once.
    let side = ORDER[this.turn++ % ORDER.length];
    if (this.painted !== 63) for (side = 0; this.painted & (1 << side); side++);
    if (end === 'below' && this.painted === 63) return; // Nothing moves down there.
    this.painted |= 1 << side;

    const [forward, right, up] = SIDES[side];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[side]);
    gl.viewport(0, 0, SIZE, SIZE);
    if (end === 'above') {
      const at = PRESETS.deep.pos;
      const rel = getPlanetRelInfo(at);
      sky.render({
        shapeTex3D: volumes.shapeTex3D, innerTex: null, camRelCenter: rel.oc, cCloudTop: rel.cCloudTop, camAltKm: rel.altKm,
        right, up, forward, tanHalfFov: 1, aspect: 1, height: SIZE, time, globalFlash: 0, // Seen small, most stars would be lost; close to, they are as they are.
        stars: 1 + 8 * smoothstep(1.1, 2.6, dist / GATE_RADIUS_KM),
      });
    } else {
      const m = mouthPos('below');
      abyss.draw(
        {
          shapeTex: volumes.shapeTex3D, blueNoiseTex: volumes.blueNoiseTex2D, camPos: [m[0], m[1] + GATE_RADIUS_KM, m[2]],
          right, up, forward, tanHalfFov: 1, aspect: 1, speedKmS: 0, flash: 0,
        },
        8.1
      );
    }
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.texture);
    if (this.painted === 63) gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
    for (const f of this.fbos) this.gl.deleteFramebuffer(f);
  }
}
