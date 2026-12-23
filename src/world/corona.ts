// St. Elmo's fire. In a charged cloud the metal ring that holds the glass, and the beacon on top of it, let
// go of thin streamers: they start at the metal, run over the outside of the glass within a few hundredths
// of a second, fork, die, and light up once or twice more along the same path. They come in bursts, most of
// all right after lightning. No two are alike; each is grown here, step by step, when it happens.
//
// Everything is in the craft's own frame, in metres from the pilot's eye.

import { Vec3, add3, clamp, cross3, dot3, normalize3, scale3 } from '../core/math';

export const MAX_CORONA_SEGMENTS = 12000;
/** Per segment: from (3), to (3), light, how far from the trunk it has forked. */
const WORDS = 8;

export interface CoronaEvent {
  dir: Vec3;
  /** 0..1: how long and bright. */
  power: number;
  again: boolean;
}

interface Streamer {
  segs: Float32Array;
  when: Float32Array; // seconds after its start that each segment is reached
  count: number;
  age: number;
  grown: number; // seconds to its full length
  again: { at: number; light: number }[]; // it lights up once more
  heard: number;
  dir: Vec3;
  power: number;
}

const FORKS = [0.115, 0.085, 0.045, 0];
const STEP = [0.0115, 0.0095, 0.008, 0.007];
const DIMMER = [1, 0.52, 0.30, 0.18];

export class Corona {
  readonly data = new Float32Array(MAX_CORONA_SEGMENTS * WORDS);
  count = 0;
  /** Its light in the cabin: where from (craft's frame), how strong. */
  light: { dir: Vec3; strength: number } = { dir: [0, -1, 0], strength: 0 };
  private streamers: Streamer[] = [];
  private due: { at: number; phi: number; top: boolean; reach: number; light?: number }[] = [];
  private clock = 0;
  private wait = 0.4;
  private lastFlash = 0;
  private events: CoronaEvent[] = [];
  private seed = 1234567;

  constructor(private centre: Vec3, private radius: number) {}

  private rand(): number {
    this.seed = (Math.imul(this.seed ^ (this.seed >>> 15), 2246822519) + 0x6d2b79f5) | 0;
    let z = this.seed;
    z = Math.imul(z ^ (z >>> 13), 3266489917);
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
  }
  private gauss(): number {
    return Math.sqrt(-2 * Math.log(1 - this.rand())) * Math.cos(6.2831853 * this.rand());
  }

  drainEvents(): CoronaEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** "charge": 0..1; "ahead": where the pilot looks, in the craft's frame. */
  update(dt: number, charge: number, nearFlash: number, ahead: Vec3): void {
    this.clock += dt;
    const jolt = nearFlash > 0.3 && this.lastFlash <= 0.3;
    this.lastFlash = nearFlash;
    if (charge > 0.03) {
      this.wait -= dt;
      if (this.wait <= 0 || (jolt && charge > 0.12)) {
        this.burst(clamp(charge + (jolt ? 0.35 : 0), 0, 1), ahead);
        this.wait = (0.5 - 2.6 * Math.log(1 - this.rand() * 0.97)) / (0.35 + 1.9 * charge);
      }
    }
    for (let i = this.due.length - 1; i >= 0; i--) {
      if (this.due[i].at > this.clock) continue;
      const d = this.due.splice(i, 1)[0];
      this.strike(d.phi, d.top, d.reach, d.light);
    }

    let n = 0;
    let sum = 0;
    let from: Vec3 = [0, 0, 0];
    for (const s of this.streamers) {
      s.age += dt;
      // Bright where it is just getting to; then all of it fades, and comes back.
      let steady = Math.exp(-Math.max(0, s.age - s.grown) / 0.042);
      for (const [k, a] of s.again.entries()) {
        const since = s.age - a.at;
        if (since < 0) continue;
        steady = Math.max(steady, a.light * Math.exp(-since / 0.034));
        if (k >= s.heard) {
          s.heard = k + 1;
          this.events.push({ dir: s.dir, power: s.power * a.light, again: true });
        }
      }
      const flicker = 0.75 + 0.25 * this.rand();
      let lit = 0;
      for (let k = 0; k < s.count && n < MAX_CORONA_SEGMENTS; k++) {
        const since = s.age - s.when[k];
        if (since < 0) continue;
        const front = Math.exp(-since / 0.016) * 0.9;
        const light = s.segs[k * WORDS + 6] * Math.max(steady, front) * flicker;
        if (light < 0.008) continue;
        const o = n * WORDS;
        for (let w = 0; w < WORDS; w++) this.data[o + w] = s.segs[k * WORDS + w];
        this.data[o + 6] = light;
        lit += light;
        n++;
      }
      sum += lit;
      from = add3(from, scale3(s.dir, lit));
    }
    this.count = n;
    this.streamers = this.streamers.filter((s) => s.age < s.grown + 0.25 || s.again.some((a) => s.age < a.at + 0.2));
    this.light = { dir: sum > 0 ? normalize3(from) : this.light.dir, strength: Math.min(1, sum / 130) };
  }

  /** Lightning has struck the craft itself: it runs over all of the glass at once, and comes back twice or so. */
  struck(): void {
    for (const [start, many, light] of [[0, 15, 3.4], [0.11, 7, 2.2], [0.27, 5, 1.5]]) {
      const turn = this.rand() * 6.2831853;
      for (let i = 0; i < many; i++) {
        this.due.push({ at: this.clock + start + 0.035 * this.rand(), phi: turn + ((i + 0.7 * this.rand()) / many) * 6.2831853, top: i % 4 === 3, reach: 1.0 + 1.25 * this.rand(), light });
      }
    }
  }

  /** Several at once, close together: the charge goes where it is already going. */
  private burst(charge: number, ahead: Vec3): void {
    const facing = Math.atan2(ahead[0], -ahead[2]);
    const phi = this.rand() < 0.72 ? facing + this.gauss() * 0.75 : this.rand() * 6.2831853;
    const top = this.rand() < 0.16;
    let at = this.clock;
    const n = 1 + Math.floor((0.6 + 4.4 * charge) * this.rand() ** 0.7);
    for (let i = 0; i < n; i++) {
      const reach = Math.min(1.75, 0.22 - (0.20 + 0.34 * charge) * Math.log(1 - this.rand() * 0.98));
      this.due.push({ at, phi: phi + this.gauss() * 0.30, top, reach });
      at += 0.015 - 0.07 * Math.log(1 - this.rand() * 0.97);
    }
  }

  private strike(phi: number, top: boolean, reach: number, brighter = 1): void {
    if (this.streamers.length > (brighter > 1 ? 30 : 14)) return;
    // From the ring below, up; or from the beacon on top, down and outwards.
    const y = top ? 0.988 : -0.62 + 0.02 * this.rand();
    const r = Math.sqrt(1 - y * y);
    const root: Vec3 = [Math.sin(phi) * r, y, -Math.cos(phi) * r];
    let way = normalize3(top ? [root[0], 0, root[2]] : cross3(cross3(root, [0, 1, 0]), root));
    way = turnedAbout(way, root, this.gauss() * 0.42);
    const max = 900;
    const s: Streamer = {
      segs: new Float32Array(max * WORDS), when: new Float32Array(max), count: 0,
      age: 0, grown: 0, again: [], heard: 0, dir: [...root], power: clamp(reach / 1.1, 0.12, 1),
    };
    const speed = 13 + 9 * this.rand();
    this.grow(s, root, way, reach, 0, 0, speed * (brighter > 1 ? 3 : 1), (0.55 + 0.45 * clamp(reach, 0, 1)) * brighter, max);
    let at = s.grown + 0.03;
    while (this.rand() < 0.62 && s.again.length < 5) {
      at += 0.035 + 0.13 * this.rand();
      s.again.push({ at, light: 0.45 + 0.5 * this.rand() });
    }
    const mid = Math.floor(s.count / 3) * WORDS;
    s.dir = normalize3([s.segs[mid], s.segs[mid + 1], s.segs[mid + 2]]);
    this.streamers.push(s);
    this.events.push({ dir: s.dir, power: s.power, again: false });
  }

  private grow(s: Streamer, from: Vec3, way: Vec3, reach: number, forks: number, t: number, speed: number, light: number, max: number): void {
    const step = STEP[forks] * (0.85 + 0.3 * this.rand());
    const n = Math.max(3, Math.round(reach / step));
    let p = from;
    let base = way; // where it is drawn to
    let sway = 0; // it bends, slowly
    for (let i = 0; i < n && s.count < max; i++) {
      const along = i / n;
      sway = sway * 0.87 + this.gauss() * 0.15;
      const kink = this.gauss() * 0.30;
      const go = turnedAbout(base, p, sway + kink);
      const long = step * (0.6 + 0.8 * this.rand());
      const q = normalize3(add3(p, scale3(go, long / this.radius)));
      const o = s.count * WORDS;
      const a = add3(this.centre, scale3(p, this.radius));
      const b = add3(this.centre, scale3(q, this.radius));
      s.segs[o] = a[0]; s.segs[o + 1] = a[1]; s.segs[o + 2] = a[2];
      s.segs[o + 3] = b[0]; s.segs[o + 4] = b[1]; s.segs[o + 5] = b[2];
      s.segs[o + 6] = light * (1 - along) ** 0.55 * (0.8 + 0.4 * this.rand());
      s.segs[o + 7] = Math.min(1, (forks + along) / 3);
      s.when[s.count++] = t;
      t += long / speed;
      s.grown = Math.max(s.grown, t);
      base = normalize3(add3(base, scale3(q, -dot3(base, q))));
      p = q;
      if (this.rand() < FORKS[forks] && i > 1) {
        const side = this.rand() < 0.5 ? -1 : 1;
        const open = side * (0.36 + 0.62 * this.rand());
        const rest = reach * (1 - along) * (0.18 + 0.62 * this.rand());
        if (rest > 0.02) this.grow(s, p, turnedAbout(base, p, sway + open), rest, forks + 1, t, speed, light * (DIMMER[forks + 1] / DIMMER[forks]), max);
        // They push one another away.
        base = turnedAbout(base, p, -side * 0.10);
      }
    }
  }
}

/** A direction along the glass, turned about the way out of it. */
function turnedAbout(v: Vec3, axis: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = cross3(axis, v);
  return normalize3([v[0] * c + x[0] * s, v[1] * c + x[1] * s, v[2] * c + x[2] * s]);
}
