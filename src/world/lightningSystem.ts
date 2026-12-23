// The giant's lightning. A strike starts inside a cloud (the atmosphere's probes find where cloud is),
// and most of them only light it up from within; some leap through clear air to another cloud and show
// their channel. Four can burn at once, each with its own shadows (render/atmospherePass.ts). Beyond
// them, storms too far off to make out flicker behind the horizon's haze.
//
// Positions of strikes are "local": (x, altitude, z) in km; channels are kept in world coordinates.

import { Vec3, add3, cross3, len3, normalize3, scale3, sub3 } from '../core/math';
import { PLANET_RADIUS_KM, getSphericalAltKm } from './atmosphereConfig';
import { Turn, turnPlace } from './chart';
import { LightningAudioEvent } from './shipState';

export const MAX_VOLUMETRIC_FLASHES = 4;
export const FAR_FLICKERS = 5;

/** Pieces of a channel, as the card gets them: from (3) and when the leader is there (s), to (3) and when, light, rank. */
export const CHANNEL_WORDS = 10;
export const MAX_CHANNEL_PIECES = 3600;

/** How deep in cloud (km) a strike may start: covered, yet near enough to the face to light it. */
const SEAT: readonly [number, number] = [1.5, 9.0];
const POOL = 72;

/** One lightning's channel in the world, km. Its rank: 0 for the channel itself, towards 1 for its last twigs. */
export interface Channel {
  id: number;
  data: Float32Array;
  count: number;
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
  /** How fast a stroke's light goes, per second. */
  fall: number;
  /** What keeps glowing between the strokes, 0..1. */
  ember: number;
  intensity: number;
  /** The channel, where it leaps through clear air; the time its leader needs to get across; its light now. */
  channel: Channel | null;
  leader: number;
  glow: { trunk: number; twigs: number };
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

/** From (x, altitude, z) to the world and back: the ground falls away with the planet's curve. */
export function localToWorld(p: Vec3): Vec3 {
  return [p[0], p[1] - (p[0] * p[0] + p[2] * p[2]) / (2 * PLANET_RADIUS_KM), p[2]];
}
export function worldToLocal(p: Vec3): Vec3 {
  return [p[0], p[1] + (p[0] * p[0] + p[2] * p[2]) / (2 * PLANET_RADIUS_KM), p[2]];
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

  constructor() {
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      this.flashes.push({
        active: false, pos: [0, 0, 0], endPos: [0, 0, 0], color: [0.6, 0.78, 1.0], radius: 40, peakPower: 0,
        age: 0, duration: 0.5, strokes: [], strokeWeights: [], fall: 13, ember: 0, intensity: 0, channel: null, leader: 0,
        glow: { trunk: 0, twigs: 0 }, lit: false,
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

  /** A channel between two places (world km), for looking at it. */
  strikeBetween(from: Vec3, to: Vec3, camPos: Vec3, camForward: Vec3): void {
    this.light(worldToLocal(from), worldToLocal(to), 4, 46, true, camPos, camForward);
  }

  private hue(altKm: number): Vec3 {
    const r = this.rand();
    if (altKm > 30) return r < 0.7 ? [0.62, 0.78, 1.0] : r < 0.9 ? [0.70, 0.80, 1.0] : [0.62, 0.62, 1.0];
    if (altKm > -30) return r < 0.5 ? [0.50, 0.78, 1.0] : r < 0.8 ? [0.44, 0.84, 1.0] : [0.62, 0.60, 1.0];
    return r < 0.45 ? [0.36, 0.82, 0.98] : r < 0.8 ? [0.42, 0.56, 1.0] : [0.72, 0.62, 1.0];
  }

  private within = 0;
  private sinceWithin = 1e3;
  private sinceNear = 1e3;

  private strike(camPos: Vec3, camForward: Vec3, ahead: boolean): void {
    const here = worldToLocal(camPos);
    const alt = getSphericalAltKm(camPos);
    const fl = Math.hypot(camForward[0], camForward[2]) || 1;
    const fx = camForward[0] / fl;
    const fz = camForward[2] / fl;

    if (!ahead && this.sinceWithin > 1.7 && this.rand() < 0.7 * this.within) {
      // In the thick of a cloud there is no channel to be seen: the cloud itself lights up, on this side or that.
      const az = Math.atan2(fz, fx) + this.gauss() * 1.0;
      const d = this.between(5, 19);
      const from: Vec3 = [here[0] + Math.cos(az) * d, here[1] + this.between(-9, 9), here[2] + Math.sin(az) * d];
      const to: Vec3 = [from[0] + this.between(-6, 6), from[1] + this.between(-6, 6), from[2] + this.between(-6, 6)];
      const f = this.light(from, to, this.between(1.2, 3.4), this.between(24, 46), false, camPos, camForward);
      // It is all round one, so it must not hammer: it comes up at once, wavers, and dies away slowly.
      f.fall = this.between(3.4, 6.0);
      f.strokes = [0];
      f.strokeWeights = [1];
      let at = 0, left = 1;
      for (let n = Math.floor(this.rand() * 2.6); n > 0; n--) {
        const gap = this.between(0.10, 0.24);
        at += gap;
        left = Math.min(1, left * Math.exp(-f.fall * gap) * this.between(1.05, 1.4));
        f.strokes.push(at);
        f.strokeWeights.push(left);
      }
      f.duration = at + 1.1;
      f.ember = 0.04;
      this.sinceWithin = 0;
      this.sinceNear = 0;
      return;
    }

    // The seat to strike from: likelier ahead, and at all sorts of distances.
    const close = alt > 36 || alt < -30 ? 0.24 : 0.08; // in the thick of a storm some are right beside one
    const r = this.rand();
    // In a flurry one of them may fill the sky; the rest of it goes on farther off.
    const least = !ahead && this.sinceNear < 0.6 ? 60 : 3.5;
    const wanted = Math.max(least, ahead ? this.between(35, 80) : r < close ? this.between(4, 13) : r < 0.55 ? this.between(14, 48) : this.between(45, 170));
    let best: { at: Vec3; depth: number } | null = null;
    let score = -1e9;
    for (const s of this.seats) {
      const dx = s.at[0] - here[0];
      const dz = s.at[2] - here[2];
      const d = Math.hypot(dx, s.at[1] - here[1], dz);
      if (d < least || d > 230) continue;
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
    if (len3(sub3(from, here)) < 60) this.sinceNear = 0;
    this.light(from, to, ahead ? 3.8 : this.between(1.9, 4.6), ahead ? 46 : this.between(30, 62), visible, camPos, camForward);
  }

  private light(from: Vec3, to: Vec3, power: number, radius: number, visible: boolean, camPos: Vec3, camForward: Vec3): LightningFlash {
    let slot = this.flashes.find((f) => !f.active);
    if (!slot) slot = this.flashes.reduce((a, b) => (a.age / a.duration > b.age / b.duration ? a : b));

    const strokes: number[] = [];
    const weights: number[] = [];
    // The leader feels its way across first; then the strokes run through the channel it has made.
    const leader = visible ? 0.02 + 0.0018 * len3(sub3(to, from)) : 0;
    let t = leader;
    // From right beside it fills the whole view: there it wavers rather than hammers.
    const beside = len3(sub3(localToWorld(scale3(add3(from, to), 0.5)), camPos)) < 20;
    const count = 1 + Math.floor(this.between(1, beside ? 2.7 : 4.6));
    for (let i = 0; i < count; i++) {
      strokes.push(t);
      weights.push(i === 0 ? this.between(0.7, 1) : this.between(0.28, 0.95) * (beside ? 0.6 : 1));
      t += this.between(0.045, 0.16) * (beside ? 1.7 : 1);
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
    slot.fall = beside ? 7 : 13;
    slot.ember = this.rand() < 0.35 ? this.between(0.10, 0.26) : 0.03;
    slot.intensity = 0;
    slot.leader = leader;
    slot.channel = visible ? this.channel(localToWorld(from), localToWorld(to), leader, camPos) : null;
    slot.glow = { trunk: 0, twigs: 0 };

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

  private gauss(): number {
    return Math.sqrt(-2 * Math.log(1 - this.rand() * 0.9999)) * Math.cos(6.2831853 * this.rand());
  }

  /**
   * A forked channel between two places. A line is broken again and again, bent as much at every size as at
   * any other, down to pieces too short to be told apart from where the craft is: nothing of it is straight.
   */
  private channel(start: Vec3, end: Vec3, leader: number, eye: Vec3): Channel {
    const data = new Float32Array(MAX_CHANNEL_PIECES * CHANNEL_WORDS);
    let n = 0;
    const whole = len3(sub3(end, start));

    const bend = (a: Vec3, b: Vec3, out: Vec3[], room: number): void => {
      const way = sub3(b, a);
      const len = len3(way);
      const far = Math.max(1.2, len3(sub3(scale3(add3(a, b), 0.5), eye)) - len * 0.5);
      if (len < far * 0.0042 || len < 0.006 || room <= 0) {
        out.push(b);
        return;
      }
      const dir = scale3(way, 1 / len);
      const u = normalize3(cross3(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      const v = cross3(dir, u);
      // Now and then it turns off sharply.
      const k = len * (this.rand() < 0.09 ? 0.21 : 0.098);
      const at = 0.5 + 0.16 * (this.rand() - 0.5);
      const mid = add3(add3(a, scale3(way, at)), add3(scale3(u, this.gauss() * k), scale3(v, this.gauss() * k)));
      bend(a, mid, out, room - 1);
      bend(mid, b, out, room - 1);
    };

    const grow = (from: Vec3, to: Vec3, rank: number, light: number, t0: number, t1: number): void => {
      const points: Vec3[] = [from];
      bend(from, to, points, 14);
      const last = points.length - 1;
      const taper = rank === 0 ? 0.12 : 1; // a twig thins out to nothing
      for (let i = 0; i < last && n < MAX_CHANNEL_PIECES; i++) {
        const a = points[i], b = points[i + 1];
        const x = i / last;
        data.set([
          a[0], a[1], a[2], t0 + (t1 - t0) * x, b[0], b[1], b[2], t0 + (t1 - t0) * (i + 1) / last,
          light * (1 - taper * x) ** 0.8, Math.min(1, rank / 3),
        ], n++ * CHANNEL_WORDS);
      }
      if (rank >= 3) return;
      // It forks where it goes on, seldom far, most of them near where it set out.
      const length = len3(sub3(to, from));
      const forks = rank === 0 ? 7 + Math.floor(9 * this.rand()) : Math.floor((rank === 1 ? 4.6 : 2.4) * this.rand() + 0.6 * length / (whole * 0.2));
      for (let k = 0; k < forks; k++) {
        const x = 0.04 + 0.90 * this.rand() ** 1.15;
        const i = Math.min(last - 1, Math.floor(x * last));
        const step = Math.max(1, Math.round(last / 14));
        const here = points[i];
        const ahead = normalize3(sub3(points[Math.min(last, i + step)], points[Math.max(0, i - step)]));
        const u = normalize3(cross3(ahead, Math.abs(ahead[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
        const v = cross3(ahead, u);
        const open = 0.35 + 0.65 * this.rand();
        const turn = 6.2831853 * this.rand();
        const way = add3(scale3(ahead, Math.cos(open)), scale3(add3(scale3(u, Math.cos(turn)), scale3(v, Math.sin(turn))), Math.sin(open)));
        const reach = Math.min(0.5, 0.055 * (0.06 + 0.94 * this.rand()) ** -0.75) * (rank === 0 ? whole : length * 1.6) * (1 - 0.5 * x);
        const at = t0 + (t1 - t0) * x;
        grow(here, add3(here, scale3(way, reach)), rank + 1, light * (0.30 + 0.35 * this.rand()), at, at + (t1 - t0) * Math.min(0.8, (1.3 * reach) / Math.max(length, 1e-3)));
      }
    };
    grow(start, end, 0, 1, 0, leader);
    return { id: this.nextEventId, data, count: n };
  }

  drainAudioEvents(): LightningAudioEvent[] {
    if (this.pendingAudioEvents.length === 0) return [];
    const out = this.pendingAudioEvents;
    this.pendingAudioEvents = [];
    return out;
  }

  /** Nothing of what is going on holds any more. */
  /** Another map under the craft: the light stays where it is. (A channel is on the graphics card already: it goes.) */
  turnMap(turn: Turn): void {
    const on = (p: Vec3) => worldToLocal(turnPlace(turn, localToWorld(p)));
    for (const f of this.flashes) {
      if (!f.active) continue;
      f.pos = on(f.pos);
      f.endPos = on(f.endPos);
      f.channel = null;
      f.lit = false;
    }
    for (const f of this.far) f.pos = on(f.pos);
    this.seats.length = 0;
  }

  clear(): void {
    for (const f of this.flashes) f.active = false;
    this.far.length = 0;
    this.seats.length = 0;
  }

  // ---- every frame ------------------------------------------------------------------------------------

  /** "within": 0 in clear air .. 1 in the thick of a cloud. */
  update(dt: number, camPos: Vec3, camForward: Vec3, within = 0): void {
    this.within = Math.max(0, Math.min(1, (within - 0.45) / 0.4));
    this.sinceWithin += dt;
    this.sinceNear += dt;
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
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      const f = this.flashes[i];
      const o = i * 4;
      if (f.active) f.age += dt;
      if (!f.active || f.age >= f.duration || this.suppressed || alt > 260 || alt < -190) {
        f.active = false;
        f.intensity = 0;
        f.channel = null;
        this.posRadiusData[o + 3] = 0;
        this.localPosData[o + 3] = 1;
        this.colorPowerData[o + 3] = 0;
        continue;
      }
      let env = 0;
      for (let s = 0; s < f.strokes.length; s++) {
        const since = f.age - f.strokes[s];
        if (since >= 0) env = Math.max(env, Math.min(1, since / 0.010) * Math.exp(-since * f.fall) * f.strokeWeights[s]);
      }
      const after = f.strokes[f.strokes.length - 1];
      const ember = f.ember * Math.max(0, 1 - Math.max(0, f.age - after) / (f.duration - after));
      env = Math.max(env, f.age < f.leader ? 0 : ember * (0.75 + 0.25 * Math.sin(f.age * 61 + i * 2)));
      // Its twigs burn with the first stroke only; what follows runs through the channel alone.
      const first = f.age - f.strokes[0];
      f.glow.trunk = env;
      f.glow.twigs = first >= 0 ? Math.min(1, first / 0.010) * Math.exp(-first * 22) * f.strokeWeights[0] + 0.07 * env : 0;
      // While the leader gropes its way there is only a glimmer.
      if (f.age < f.leader) env = 0.05 * (f.age / f.leader);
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
