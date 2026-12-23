// How the glass breaks. Under too much pressure it cracks from the metal ring upwards, in sudden runs: each
// crack goes in a long easy curve, forks where it is driven hard, and ends where it meets another. A crack is not
// a line but a surface through the thick glass, leaning one way or the other, and it is that surface one
// sees, where it gives light back.
//
// The whole pattern is laid down beforehand, each run with the damage at which it happens. What has
// cracked stays cracked.

import { Vec3, add3, clamp, cross3, dot3, normalize3, scale3 } from '../core/math';

/**
 * Per piece, 6 x vec4: outer edge at its start, when; inner edge there, how far along; the same two at its end,
 * thinning out, order; which way its face looks at the start, where its run stops; the same at the end, when
 * the crack runs on from there (below zero: not any more).
 */
export const CRACK_WORDS = 24;
export const MAX_CRACK_PIECES = 8000;

/** How thick the glass is, metres. */
const THICK = 0.024;
export const STEP = 0.014; // radians
const CELL = 0.030;

export interface CrackEvent {
  dir: Vec3;
  /** 0..1: how long a run. */
  size: number;
}

interface Run {
  when: number;
  dir: Vec3;
  size: number;
}

export class Cracks {
  readonly data = new Float32Array(MAX_CRACK_PIECES * CRACK_WORDS);
  count = 0;
  /** 0: whole. Pieces whose time is below this are there. */
  level = 0;
  /** Changes when there is a new pattern. */
  version = 0;
  private runs: Run[] = [];
  private next = 0;
  private events: CrackEvent[] = [];
  private seed: number;
  private taken = new Map<string, number>();

  constructor(private centre: Vec3, private radius: number, seed = 20) {
    this.seed = seed;
    this.lay();
  }

  private rand(): number {
    this.seed = (this.seed * 48271) % 2147483647;
    return this.seed / 2147483647;
  }
  private gauss(): number {
    return Math.sqrt(-2 * Math.log(1 - this.rand() * 0.999999)) * Math.cos(6.2831853 * this.rand());
  }

  /** New glass. */
  renew(): void {
    this.level = 0;
    this.next = 0;
    this.events = [];
    this.lay();
  }

  drainEvents(): CrackEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** "warning" 0..1: over its load; "damage" 0..1: giving way. */
  update(dt: number, warning: number, damage: number, imploded: boolean): void {
    const wanted = imploded ? 1.4 : Math.max(warning > 0.01 ? 0.02 + 0.20 * warning : 0, damage > 0 ? 0.2 + 0.85 * damage : 0);
    if (wanted > this.level) this.level = Math.min(wanted, this.level + (imploded ? 40 : 0.9) * dt);
    while (this.next < this.runs.length && this.runs[this.next].when <= this.level) {
      const r = this.runs[this.next++];
      if (this.events.length < 6) this.events.push({ dir: r.dir, size: r.size });
    }
  }

  private key(s: Vec3): string {
    return `${Math.round(s[0] / CELL)},${Math.round(s[1] / CELL)},${Math.round(s[2] / CELL)}`;
  }

  private lay(): void {
    this.count = 0;
    this.runs = [];
    this.taken.clear();
    this.version++;
    const forks: { at: Vec3; way: Vec3; when: number; reach: number; order: number; own: number }[] = [];
    let own = 0;
    const lead = (at: Vec3, way0: Vec3, when0: number, reach: number, order: number) => {
      const id = ++own;
      let s = at;
      let way = way0;
      let when = when0;
      let left = reach;
      let along = 0;
      let lean = this.gauss() * 0.5;
      let leanTo = lean;
      let sway = this.gauss() * 0.02;
      let bend = 0;
      let run = 0;
      let mid: Vec3 = s;
      let long = 0;
      const recent: string[] = [this.key(s)];
      // It does not go equally deep into the glass everywhere.
      let deep = 0.75, deepTo = 0.75;
      let before = this.edge(s, way, lean, deep);
      let began = this.count;
      const stops = (next: number) => {
        for (let i = began; i < this.count; i++) {
          this.data[i * CRACK_WORDS + 19] = along;
          this.data[i * CRACK_WORDS + 23] = next;
        }
        began = this.count;
      };
      while (left > 0 && this.count < MAX_CRACK_PIECES - 2) {
        if (run <= 0) {
          // The next sudden run, a little later than the last.
          if (long > 0) this.runs.push({ when, dir: mid, size: clamp(long / 0.5, 0.1, 1) });
          if (along > 0) when += order === 0 ? 0.012 + 0.035 * this.rand() : 0.03 + 0.07 * this.rand();
          stops(when);
          run = 0.08 + 0.34 * this.rand() ** 2;
          long = run;
        }
        // It curves this way and that, slowly; where it is turned aside it goes round in a hook, not a corner.
        sway = sway * 0.965 + this.gauss() * 0.0085;
        const kink = this.rand() < 0.030;
        if (kink) bend += (this.rand() < 0.5 ? -1 : 1) * (0.16 + 0.30 * this.rand());
        way = turned(way, s, sway * 0.62 + bend * 0.24 + this.gauss() * 0.007);
        bend *= 0.76;
        const t = normalize3(add3(s, scale3(way, STEP)));
        way = normalize3(add3(way, scale3(t, -dot3(way, t))));
        const k = this.key(t);
        const who = this.taken.get(k);
        const meets = who !== undefined && !recent.includes(k) && along > STEP * 3;
        leanTo = clamp(leanTo + this.gauss() * 0.16, -0.95, 0.95);
        lean += (leanTo - lean) * 0.25;
        deepTo = clamp(deepTo + this.gauss() * 0.10, 0.22, 1);
        deep += (deepTo - deep) * 0.18;
        const after = this.edge(t, way, lean * (left < 0.12 ? left / 0.12 : 1), deep * Math.sqrt(Math.min(1, left / 0.16)));
        const o = this.count * CRACK_WORDS;
        this.data.set([
          ...before.outer, when, ...before.inner, along, ...after.outer, Math.min(1, left / 0.10), ...after.inner, order,
          ...before.face, 0, ...after.face, -1,
        ], o);
        this.count++;
        before = after;
        s = t;
        mid = t;
        along += STEP;
        left -= STEP;
        run -= STEP;
        if (who === undefined) this.taken.set(k, id);
        recent.push(k);
        if (recent.length > 14) recent.shift();
        if (meets) break;
        // Forks: mostly where it turned.
        if (order < 3 && this.rand() < (kink ? 0.5 : 0.033 + 0.013 * order) && along > 0.1) {
          const side = this.rand() < 0.5 ? -1 : 1;
          forks.push({ at: s, way: turned(way, s, side * (0.42 + 0.55 * this.rand())), when: when + 0.05 + 0.24 * this.rand() * (1 + order * 0.6), reach: reach * (0.22 + 0.5 * this.rand()), order: order + 1, own: id });
        }
      }
      if (long > 0) this.runs.push({ when, dir: mid, size: clamp(long / 0.5, 0.1, 1) });
      stops(-1);
    };
    // From the ring below, where the load is; the first of them somewhere ahead, to the side.
    const first = (this.rand() < 0.5 ? -1 : 1) * (0.62 + 0.25 * this.rand());
    for (let i = 0; i < 9; i++) {
      const phi = i === 0 ? first : first + (i * 2.399963 + this.gauss() * 0.25);
      const y = -0.64;
      const r = Math.sqrt(1 - y * y);
      const s: Vec3 = [Math.sin(phi) * r, y, -Math.cos(phi) * r];
      const up = normalize3(cross3(cross3(s, [0, 1, 0]), s));
      const when = i === 0 ? 0.022 : i === 1 ? 0.075 : 0.13 + 0.075 * i + 0.05 * this.rand();
      lead(s, turned(up, s, this.gauss() * 0.30), when, 0.9 + 1.4 * this.rand(), 0);
    }
    while (forks.length > 0 && this.count < MAX_CRACK_PIECES - 200) {
      const f = forks.splice(Math.floor(this.rand() * Math.min(4, forks.length)), 1)[0];
      if (f.when < 1.35) lead(f.at, f.way, f.when, f.reach, f.order);
    }
    this.runs.sort((a, b) => a.when - b.when);
  }

  /** The two edges of the crack's surface at a place, outside and further in, and which way the surface looks. */
  private edge(s: Vec3, way: Vec3, lean: number, deep: number): { outer: Vec3; inner: Vec3; face: Vec3 } {
    const across = cross3(s, way);
    const outer = add3(this.centre, scale3(s, this.radius + THICK));
    const inner = add3(this.centre, add3(scale3(s, this.radius + THICK * (1 - deep)), scale3(across, lean * THICK * deep)));
    return { outer, inner, face: normalize3(cross3(way, add3(scale3(s, -1), scale3(across, lean)))) };
  }
}

function turned(v: Vec3, axis: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const x = cross3(axis, v);
  return normalize3([v[0] * c + x[0] * s, v[1] * c + x[1] * s, v[2] * c + x[2] * s]);
}
