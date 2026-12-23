// The giant's lightning. A strike starts inside a cloud (the atmosphere's probes find where cloud is),
// and most of them only light it up from within; some leap through clear air to another cloud and show
// their channel. Four can burn at once, each with its own shadows (render/atmospherePass.ts). Beyond
// them, storms too far off to make out flicker behind the horizon's haze.
//
// Positions of strikes are "local": (x, altitude, z) in km; channels are kept in world coordinates.

import { Vec3, add3, cross3, len3, normalize3, scale3, sub3 } from '../core/math';
import { PLANET_RADIUS_KM, getSphericalAltKm } from './atmosphereConfig';
import { LightningAudioEvent } from './shipState';

export const MAX_VOLUMETRIC_FLASHES = 4;
export const FAR_FLICKERS = 5;
export const MAX_BOLT_SEGMENTS = 1600;

/** How deep in cloud (km) a strike may start: covered, yet near enough to the face to light it. */
const SEAT: readonly [number, number] = [1.5, 9.0];
const POOL = 72;

export interface BoltSegment {
  a: Vec3;
  b: Vec3;
  thickness: number;
  brightness: number;
}

export interface LightningFlash {
  active: boolean;
  /** The channel's ends, local. */
  pos: Vec3;
  endPos: Vec3;
  color: Vec3;
  /** Half its light is left at about a third of this (km). */
  radius: number;
  peakPower: number;
  age: number;
  duration: number;
  strokes: number[];
  strokeWeights: number[];
  /** What keeps glowing between the strokes, 0..1. */
  ember: number;
  intensity: number;
  hasBolt: boolean;
  boltSegments: BoltSegment[];
  /** Whether the volume of its light has been worked out. */
  lit: boolean;
}

interface FarFlicker {
  pos: Vec3;
  color: Vec3;
  radius: number;
  power: number;
  age: number;
  duration: number;
  beats: number[];
}

export function localToWorld(p: Vec3): Vec3 {
  return [p[0], p[1] + (p[0] * p[0] + p[2] * p[2]) / (2 * PLANET_RADIUS_KM), p[2]];
}
export function worldToLocal(p: Vec3): Vec3 {
  return [p[0], p[1] - (p[0] * p[0] + p[2] * p[2]) / (2 * PLANET_RADIUS_KM), p[2]];
}

export class LightningSystem {
  flashes: LightningFlash[] = [];
  totalEnergy = 0;
  flashDelta = 0;
  nearFlashStrength = 0;
  dominantFlashColor: Vec3 = [0.62, 0.78, 1.0];
  /** Where most of the light comes from, in the world. */
  flashDir: Vec3 = [0, 1, 0];

  private nextStrike = 0.6;
  private nextFar = 0.2;
  private rngState = 133791;
  private nextEventId = 1;
  private pendingAudioEvents: LightningAudioEvent[] = [];
  private suppressed = false;
  private quiet = 1;
  private far: FarFlicker[] = [];
  /** Places known to be inside cloud, local. */
  private seats: { at: Vec3; depth: number }[] = [];

  /** World position and reach of each strike (0 = none). */
  readonly posRadiusData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  /** The same for the march: local positions; the other end; colour and power. */
  readonly localPosData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  readonly localEndData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  readonly colorPowerData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  readonly farPosData = new Float32Array(FAR_FLICKERS * 4);
  readonly farColorData = new Float32Array(FAR_FLICKERS * 4);

  readonly segStart = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segEnd = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segColor = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segParams = new Float32Array(MAX_BOLT_SEGMENTS * 2);
  activeSegmentCount = 0;

  constructor() {
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      this.flashes.push({
        active: false, pos: [0, 0, 0], endPos: [0, 0, 0], color: [0.6, 0.78, 1.0], radius: 40, peakPower: 0,
        age: 0, duration: 0.5, strokes: [], strokeWeights: [], ember: 0, intensity: 0, hasBolt: false,
        boltSegments: [], lit: false,
      });
    }
  }

  private rand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) % 1000003) / 1000003;
  }
  private between(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rand();
  }

  seed(s: number): void {
    this.rngState = (Math.floor(s * 9973) ^ 0x5bd1e995) | 1;
  }

  /** No lightning at all (an impossibly calm place). */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (!suppressed) return;
    for (const f of this.flashes) f.active = false;
    this.far = [];
  }

  /** 0 (hushed) .. 1 (as the storm would have it): the director holds the storm's breath with it. */
  setQuiet(level: number): void {
    this.quiet = level;
  }

  // ---- where clouds are -------------------------------------------------------------------------------

  /** Places to ask the atmosphere about: around the craft, more of them where it is heading. */
  candidates(count: number, camPos: Vec3, camForward: Vec3): Vec3[] {
    const alt = getSphericalAltKm(camPos);
    const out: Vec3[] = [];
    const heading = Math.atan2(camForward[2], camForward[0]);
    for (let i = 0; i < count; i++) {
      const az = heading + (this.rand() < 0.7 ? this.between(-0.95, 0.95) : this.between(-Math.PI, Math.PI));
      const dist = 12 + 190 * Math.pow(this.rand(), 1.5);
      const x = camPos[0] + Math.cos(az) * dist;
      const z = camPos[2] + Math.sin(az) * dist;
      const lo = Math.max(-112, Math.min(48, alt - 70));
      const hi = Math.min(84, Math.max(-60, alt + 45));
      out.push(localToWorld([x, this.between(lo, hi), z]));
    }
    return out;
  }

  /** What the atmosphere answered: the distance into cloud (km) at some of those places. */
  learn(answers: { at: Vec3; far: number }[], camPos: Vec3): void {
    for (const a of answers) {
      if (a.far > SEAT[0] && a.far < SEAT[1]) this.seats.push({ at: worldToLocal(a.at), depth: a.far });
    }
    const near = (s: { at: Vec3 }) => Math.hypot(s.at[0] - camPos[0], s.at[2] - camPos[2]) < 260;
    if (this.seats.length > POOL) this.seats = this.seats.filter(near).slice(-POOL);
  }

  // ---- strikes ----------------------------------------------------------------------------------------

  triggerShowcaseFlash(camPos: Vec3, camForward: Vec3): void {
    const alt = getSphericalAltKm(camPos);
    if (this.suppressed || alt > 220 || alt < -170) return;
    this.strike(camPos, camForward, true);
  }

  /**
   * A strike at a place someone chose, behind something that should show against it (world km). It
   * flickers on for longer than most: one has to have time to see, and not enough to be sure.
   */
  triggerTargetedFlash(target: Vec3, camPos: Vec3, camForward: Vec3, power = 4.3): void {
    const alt = getSphericalAltKm(camPos);
    if (this.suppressed || alt > 220 || alt < -170) return;
    const at = worldToLocal(target);
    const end: Vec3 = [at[0] + this.between(-7, 7), at[1] - this.between(9, 16), at[2] + this.between(-7, 7)];
    const f = this.light(at, end, power, 58, false, camPos, camForward);
    f.strokes = [0, 0.09, 0.24, 0.31, 0.62, 0.71, 1.02];
    f.strokeWeights = [0.75, 1, 0.6, 0.85, 0.9, 0.5, 0.65];
    f.ember = 0.22;
    f.duration = 1.75;
  }

  private hue(altKm: number): Vec3 {
    const r = this.rand();
    if (altKm > 30) return r < 0.7 ? [0.62, 0.78, 1.0] : r < 0.9 ? [0.70, 0.80, 1.0] : [0.62, 0.62, 1.0];
    if (altKm > -30) return r < 0.5 ? [0.50, 0.78, 1.0] : r < 0.8 ? [0.44, 0.84, 1.0] : [0.62, 0.60, 1.0];
    return r < 0.45 ? [0.36, 0.82, 0.98] : r < 0.8 ? [0.42, 0.56, 1.0] : [0.72, 0.62, 1.0];
  }

  private strike(camPos: Vec3, camForward: Vec3, ahead: boolean): void {
    const here = worldToLocal(camPos);
    const alt = getSphericalAltKm(camPos);
    const fl = Math.hypot(camForward[0], camForward[2]) || 1;
    const fx = camForward[0] / fl;
    const fz = camForward[2] / fl;

    // The seat to strike from: likelier ahead, and at all sorts of distances.
    const close = alt > 36 || alt < -30 ? 0.24 : 0.08; // in the thick of a storm some are right beside one
    const r = this.rand();
    const wanted = ahead ? this.between(35, 80) : r < close ? this.between(4, 13) : r < 0.55 ? this.between(14, 48) : this.between(45, 170);
    let best: { at: Vec3; depth: number } | null = null;
    let score = -1e9;
    for (const s of this.seats) {
      const dx = s.at[0] - here[0];
      const dz = s.at[2] - here[2];
      const d = Math.hypot(dx, s.at[1] - here[1], dz);
      if (d < 3.5 || d > 230) continue;
      const facing = (dx * fx + dz * fz) / (Math.hypot(dx, dz) || 1);
      const v = -Math.abs(Math.log(d / wanted)) * 1.6 + (ahead ? 2.2 : 0.7) * facing - s.depth * 0.05 + this.rand() * 1.1;
      if (v > score) {
        score = v;
        best = s;
      }
    }
    let from: Vec3;
    if (best) {
      from = [...best.at];
      this.seats.splice(this.seats.indexOf(best), 1);
    } else {
      const az = Math.atan2(fz, fx) + this.between(-0.6, 0.6);
      const h = alt > 34 ? this.between(44, 72) : alt > -25 ? (this.rand() < 0.5 ? this.between(38, 52) : this.between(-60, -36)) : alt + this.between(-24, 14);
      from = [here[0] + Math.cos(az) * wanted, h, here[2] + Math.sin(az) * wanted];
    }

    // Does it leap to another cloud?
    let to: Vec3 | null = null;
    if (this.rand() < 0.62) {
      let bestLeap = 1e9;
      for (const s of this.seats) {
        const len = len3(sub3(s.at, from));
        if (len < 11 || len > 52) continue;
        const v = Math.abs(len - 26) + this.rand() * 14;
        if (v < bestLeap) {
          bestLeap = v;
          to = [...s.at];
        }
      }
    }
    const visible = to !== null;
    if (!to) to = [from[0] + this.between(-9, 9), from[1] + this.between(-7, 5), from[2] + this.between(-9, 9)];
    this.light(from, to, ahead ? 3.8 : this.between(1.9, 4.6), ahead ? 46 : this.between(30, 62), visible, camPos, camForward);
  }

  private light(from: Vec3, to: Vec3, power: number, radius: number, visible: boolean, camPos: Vec3, camForward: Vec3): LightningFlash {
    let slot = this.flashes.find((f) => !f.active);
    if (!slot) slot = this.flashes.reduce((a, b) => (a.age / a.duration > b.age / b.duration ? a : b));

    const strokes: number[] = [];
    const weights: number[] = [];
    let t = 0;
    const count = 1 + Math.floor(this.between(1, 4.6));
    for (let i = 0; i < count; i++) {
      strokes.push(t);
      weights.push(i === 0 ? this.between(0.7, 1) : this.between(0.28, 0.95));
      t += this.between(0.045, 0.16);
    }
    slot.active = true;
    slot.lit = false;
    slot.pos = from;
    slot.endPos = to;
    slot.color = this.hue(from[1]);
    slot.radius = radius;
    slot.peakPower = power;
    slot.age = 0;
    slot.duration = t + this.between(0.35, 0.75);
    slot.strokes = strokes;
    slot.strokeWeights = weights;
    slot.ember = this.rand() < 0.35 ? this.between(0.10, 0.26) : 0.03;
    slot.intensity = 0;
    slot.hasBolt = visible;
    slot.boltSegments = visible ? this.channel(localToWorld(from), localToWorld(to)) : [];

    const w = localToWorld(from);
    const alt = getSphericalAltKm(camPos);
    const fl = Math.hypot(camForward[0], camForward[2]) || 1;
    const dx = w[0] - camPos[0];
    const dz = w[2] - camPos[2];
    this.pendingAudioEvents.push({
      id: this.nextEventId++,
      distKm: len3(sub3(w, camPos)),
      azimuthRad: Math.atan2((-dx * camForward[2] + dz * camForward[0]) / fl, (dx * camForward[0] + dz * camForward[2]) / fl),
      intensity: Math.min(1, power / 4.4),
      isDeep: from[1] < -28 || alt < -20,
    });
    return slot;
  }

  /** A forked channel between two places, by breaking a line again and again. */
  private channel(start: Vec3, end: Vec3): BoltSegment[] {
    const out: BoltSegment[] = [];
    const grow = (a: Vec3, b: Vec3, depth: number, thickness: number, brightness: number, bend: number) => {
      if (out.length >= 380) return;
      const along = sub3(b, a);
      const len = len3(along);
      if (depth <= 0 || len < 0.25) {
        out.push({ a, b, thickness, brightness });
        return;
      }
      const dir = normalize3(along);
      const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = normalize3(cross3(dir, ref));
      const v = cross3(dir, u);
      const mid = add3(
        add3(scale3(add3(a, b), 0.5), scale3(u, (this.rand() - 0.5) * len * bend)),
        scale3(v, (this.rand() - 0.5) * len * bend)
      );
      grow(a, mid, depth - 1, thickness, brightness, bend * 0.95);
      grow(mid, b, depth - 1, thickness * 0.94, brightness * 0.95, bend * 0.95);
      if (depth >= 2 && thickness > 0.2 && this.rand() < 0.42) {
        const side = this.between(-1.2, 1.2);
        const fork = normalize3(add3(scale3(dir, 0.75), add3(scale3(u, Math.sin(side) * 0.8), scale3(v, Math.cos(side) * 0.55))));
        grow(mid, add3(mid, scale3(fork, len * this.between(0.3, 0.8))), depth - 2, thickness * 0.42, brightness * 0.5, bend * 1.15);
      }
    };
    grow(start, end, 6, 1, 1, 0.34);
    return out;
  }

  drainAudioEvents(): LightningAudioEvent[] {
    if (this.pendingAudioEvents.length === 0) return [];
    const out = this.pendingAudioEvents;
    this.pendingAudioEvents = [];
    return out;
  }

  /** Nothing of what is going on holds any more. */
  clear(): void {
    for (const f of this.flashes) f.active = false;
    this.far.length = 0;
    this.seats.length = 0;
  }

  // ---- every frame ------------------------------------------------------------------------------------

  update(dt: number, camPos: Vec3, camForward: Vec3): void {
    const before = this.totalEnergy;
    const alt = getSphericalAltKm(camPos);
    const inReach = alt < 230 && alt > -165;

    if (!this.suppressed && inReach) {
      this.nextStrike -= dt * this.quiet;
      if (this.nextStrike <= 0) {
        this.strike(camPos, camForward, false);
        // They come in flurries, with pauses between.
        const often = alt < -34 ? 1.9 : alt < 34 && alt > -26 ? 4.2 : 3.2;
        this.nextStrike = this.rand() < (alt < -34 ? 0.5 : 0.36) ? this.between(0.12, 0.55) : this.between(alt < -34 ? 0.6 : 1.0, often);
      }
      this.nextFar -= dt;
      if (this.nextFar <= 0) {
        this.flicker(camPos, camForward, alt);
        this.nextFar = this.between(0.15, 1.3);
      }
    }

    let sum = 0;
    let nearest = 0;
    let from: Vec3 = [0, 0, 0];
    this.activeSegmentCount = 0;
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      const f = this.flashes[i];
      const o = i * 4;
      if (f.active) f.age += dt;
      if (!f.active || f.age >= f.duration || this.suppressed || alt > 260 || alt < -190) {
        f.active = false;
        f.intensity = 0;
        this.posRadiusData[o + 3] = 0;
        this.localPosData[o + 3] = 1;
        this.colorPowerData[o + 3] = 0;
        continue;
      }
      let env = 0;
      for (let s = 0; s < f.strokes.length; s++) {
        const since = f.age - f.strokes[s];
        if (since >= 0) env = Math.max(env, Math.min(1, since / 0.010) * Math.exp(-since * 13) * f.strokeWeights[s]);
      }
      const after = f.strokes[f.strokes.length - 1];
      const ember = f.ember * Math.max(0, 1 - Math.max(0, f.age - after) / (f.duration - after));
      env = Math.max(env, ember * (0.75 + 0.25 * Math.sin(f.age * 61 + i * 2)));
      f.intensity = env * f.peakPower;
      sum += f.intensity;

      const w = localToWorld(f.pos);
      const dist = len3(sub3(w, camPos));
      const near = f.intensity / 4.5 / (1 + (dist / 30) * (dist / 30));
      from = add3(from, scale3(sub3(w, camPos), near / Math.max(dist, 1e-3)));
      if (near > nearest) {
        nearest = near;
        this.dominantFlashColor = [...f.color];
      }
      this.posRadiusData.set([w[0], w[1], w[2], f.radius], o);
      this.localPosData.set([f.pos[0], f.pos[1], f.pos[2], f.radius], o);
      this.localEndData.set([f.endPos[0], f.endPos[1], f.endPos[2], 0], o);
      this.colorPowerData.set([f.color[0], f.color[1], f.color[2], f.intensity], o);

      if (f.hasBolt && env > 0.02) {
        for (const seg of f.boltSegments) {
          const k = this.activeSegmentCount;
          if (k >= MAX_BOLT_SEGMENTS) break;
          this.segStart.set(seg.a, k * 3);
          this.segEnd.set(seg.b, k * 3);
          this.segColor.set(f.color, k * 3);
          this.segParams[k * 2] = seg.thickness;
          this.segParams[k * 2 + 1] = seg.brightness * env;
          this.activeSegmentCount++;
        }
      }
    }
    this.totalEnergy = sum;
    this.flashDelta = Math.abs(sum - before);
    this.nearFlashStrength = nearest;
    if (nearest > 0.001) this.flashDir = normalize3(from);
    this.updateFar(dt);
  }

  private flicker(camPos: Vec3, camForward: Vec3, alt: number): void {
    if (this.far.length >= FAR_FLICKERS) return;
    const az = Math.atan2(camForward[2], camForward[0]) + (this.rand() < 0.75 ? this.between(-1.1, 1.1) : this.between(-Math.PI, Math.PI));
    const dist = this.between(130, 345);
    // In the deck above, or in the water storms below; from outside, only the deck.
    const above = alt > 96 || this.rand() < 0.45;
    const beats: number[] = [];
    let t = this.between(0, 0.1);
    for (let i = 0, n = 2 + Math.floor(this.rand() * 6); i < n; i++) {
      beats.push(t);
      t += this.between(0.05, 0.42);
    }
    const height = above ? this.between(44, 72) : this.between(-82, -38);
    this.far.push({
      pos: [camPos[0] + Math.cos(az) * dist, height, camPos[2] + Math.sin(az) * dist],
      color: this.hue(height),
      radius: this.between(22, 52),
      power: this.between(0.10, 0.42),
      age: 0,
      duration: t + 0.4,
      beats,
    });
  }

  private updateFar(dt: number): void {
    this.farColorData.fill(0);
    this.far = this.far.filter((f) => (f.age += dt) < f.duration);
    this.far.forEach((f, i) => {
      let env = 0;
      f.beats.forEach((b, k) => {
        const since = f.age - b;
        if (since >= 0) env = Math.max(env, Math.min(1, since / 0.02) * Math.exp(-since * 9) * (0.45 + 0.55 * Math.abs(Math.sin(k * 7.3 + 1))));
      });
      this.farPosData.set([f.pos[0], f.pos[1], f.pos[2], f.radius], i * 4);
      this.farColorData.set([f.color[0], f.color[1], f.color[2], env * f.power], i * 4);
    });
  }
}
