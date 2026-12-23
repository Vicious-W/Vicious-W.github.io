// How the glass breaks. Under too much pressure it gives way at a point of the metal ring that holds it, and from
// there cracks shoot out in a fan, in sudden runs. Each goes straight for a little, is thrown aside, goes
// straight again; where it is thrown aside it may fork, and it ends where it meets another. Round the point
// itself shorter ones run across from one to the next. A crack is not a line but a surface through the thick
// glass, leaning another way after every turn, and it is these facets one sees, where they give light back.
// (They once went in long easy curves, as cracks in heated glass do. To everyone they looked like wire.)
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
const THICK = 0.046;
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
    const lead = (at: Vec3, way0: Vec3, when0: number, reach: number, order: number, web = 0) => {
      const id = ++own;
      let s = at;
      let way = way0;
      let aim = way0;                       // where it is going on the whole
      let when = when0;
      let left = reach;
      let along = 0;
      let lean = (this.rand() - 0.5) * 1.9;
      let deep = 0.55 + 0.45 * this.rand();
      let run = 0;
      let mid: Vec3 = s;
      let long = 0;
      let straight = 0;                     // until it is thrown aside
      const recent: string[] = [this.key(s)];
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
          if (along > 0) when += order === 0 ? 0.010 + 0.030 * this.rand() : 0.03 + 0.07 * this.rand();
          stops(when);
          run = 0.10 + 0.40 * this.rand() ** 2;
          long = run;
        }
        // Along what it is under the greatest strain across it goes on the whole; from place to place to the side.
        aim = turned(aim, s, this.gauss() * 0.006 + web * STEP);
        let thrown = false;
        if (straight <= 0) {
          thrown = along > 0;
          straight = (0.035 + 0.15 * this.rand() ** 1.6) * (order === 0 ? 1.15 : 0.8);
          const aside = clamp(this.gauss() * (order === 0 ? 0.26 : 0.36), -0.78, 0.78);
          way = along > 0 ? turned(aim, s, aside) : aim;
          // After every turn its face looks another way.
          lean = clamp(this.gauss() * 0.75, -1.5, 1.5);
          deep = 0.35 + 0.65 * this.rand();
          if (thrown) before = this.edge(s, way, lean, deep * Math.sqrt(Math.min(1, left / 0.16)));
        }
        const t = normalize3(add3(s, scale3(way, STEP)));
        const carried = (v: Vec3) => normalize3(add3(v, scale3(t, -dot3(v, t))));
        way = turned(carried(way), t, this.gauss() * 0.022);        // straight, but not by the ruler
        aim = carried(aim);
        const k = this.key(t);
        const who = this.taken.get(k);
        const meets = who !== undefined && !recent.includes(k) && along > STEP * 3;
        // The rim of a facet is ragged.
        const ragged = deep * (0.86 + 0.28 * this.rand());
        const after = this.edge(t, way, lean, Math.min(1, ragged) * Math.sqrt(Math.min(1, left / 0.16)));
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
        straight -= STEP;
        if (who === undefined) this.taken.set(k, id);
        recent.push(k);
        if (recent.length > 14) recent.shift();
        if (meets) break;
        // Forks: where it was thrown aside, to the other side of its way.
        if (order < 3 && thrown && this.rand() < (web ? 0.12 : 0.62 - 0.10 * order)) {
          const side = dot3(cross3(s, aim), way) > 0 ? -1 : 1;
          forks.push({ at: s, way: turned(aim, s, side * (0.30 + 0.62 * this.rand())), when: when + 0.02 + 0.20 * this.rand() * (1 + order * 0.6), reach: reach * (0.16 + 0.46 * this.rand()), order: order + 1, own: id });
        }
      }
      if (long > 0) this.runs.push({ when, dir: mid, size: clamp(long / 0.5, 0.1, 1) });
      stops(-1);
    };
    // It gives way at a flaw: the first ahead and to one side, where one sees it happen. A star of cracks shoots
    // out from there. Later others, some in the glass, some at the ring that holds it.
    const first = (this.rand() < 0.5 ? -1 : 1) * (0.42 + 0.22 * this.rand());
    for (let i = 0; i < 5; i++) {
      const star = i !== 1 && i !== 3;
      const phi = i === 0 ? first : i === 2 ? -first * (1.1 + 0.6 * this.rand()) : first + (i * 2.399963 + this.gauss() * 0.25);
      const y = star ? (i === 0 ? -0.10 + 0.20 * this.rand() : 0.15 + 0.40 * this.rand()) : -0.60 + 0.05 * this.rand();
      const r = Math.sqrt(1 - y * y);
      const s: Vec3 = [Math.sin(phi) * r, y, -Math.cos(phi) * r];
      const up = normalize3(cross3(cross3(s, [0, 1, 0]), s));
      const when = i === 0 ? 0.022 : 0.10 + 0.13 * i + 0.05 * this.rand();
      const rays = star ? 7 + Math.floor(3 * this.rand()) : 5;
      const turn = this.rand() * 6.2831853;
      const ways: Vec3[] = [];
      for (let n = 0; n < rays; n++) {
        const a = star ? turn + (n / rays) * 6.2831853 + this.gauss() * 0.13 : (n / (rays - 1) - 0.5) * 2.4 + this.gauss() * 0.10;
        const w = turned(up, s, a);
        ways.push(w);
        // Two or three of them go far; the rest come to nothing soon.
        const far = (n * 3 + 1) % rays < (star ? 3 : 2);
        lead(s, w, when + (star ? 0 : 0.04 * n) + 0.012 * this.rand(), far ? 0.8 + 1.1 * this.rand() : 0.10 + 0.34 * this.rand(), far ? 0 : 1);
      }
      // Across between them, round the point: each a little farther out, and later.
      const between = star ? 6.2831853 / rays : 2.4 / (rays - 1);
      for (const [d, late] of [[0.030, 0.004], [0.072, 0.03], [0.135, 0.10], [0.24, 0.24]]) {
        for (let n = 0; n < (star ? rays : rays - 1); n++) {
          if (this.rand() < 0.10 + 1.6 * d) continue;
          const off = d * (0.86 + 0.28 * this.rand());
          const at = normalize3(add3(scale3(s, Math.cos(off)), scale3(ways[n], Math.sin(off))));
          const out = normalize3(add3(ways[n], scale3(at, -dot3(ways[n], at))));
          lead(at, turned(out, at, 1.5708 + 0.5 * between + 0.18 * this.gauss()), when + late + 0.03 * this.rand(), 1.15 * between * off + 0.012, 2, 1 / off * 0.7);
        }
      }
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
