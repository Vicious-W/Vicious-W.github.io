// The clouds are laid out about the pole of a map: right around it the ground is as good as flat, far from it
// the map is of no use. The dive the signal leads to lies at the pole of the first map. Whoever goes down
// somewhere else on the planet gets a map of their own: the whole of space is turned about the planet's
// middle, so that they are at the pole, and nobody can tell, since the stars, the rings and the planet's
// face are turned with it.
//
// The clouds' pattern is laid out on a plane of its own. A new map starts on it where the old one was left
// ("shift"), so nothing about the clouds around changes, and no two places on the planet are alike; what
// belongs to the first dive alone (its canyon, its cyclones) stays there.
//
// "Here" is the map in use, in which everything flies and is drawn. "There" is the planet's own frame, in
// which the sky stands still. The places of the dive (LANDMARKS, the way down) are given in a frame of their
// own, "home", whose Y goes up over it: on the first voyage it is the planet's, later the dive lies elsewhere
// (places.ts). The first map is always that one's.

import { Vec3, add3, cross3, dot3, len3, normalize3, scale3, smoothstep, sub3 } from '../core/math';
import { PLANET_CENTER, PLANET_RADIUS_KM, PLANET_RING_NORMAL } from './atmosphereConfig';

/** How directions on an old map lie on a new one. */
export type Turn = (v: Vec3) => Vec3;
/** The same for a place. */
export const turnPlace = (turn: Turn, p: Vec3): Vec3 => add3(PLANET_CENTER, turn(sub3(p, PLANET_CENTER)));

/** Three columns: turns directions of the dive's own frame into directions there. */
let home: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
let homeIsPlanet = true;
/** Three columns: turns directions here into directions there. */
let m: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];
let first = true;
const apply = (c: readonly number[], v: Vec3): Vec3 => [c[0] * v[0] + c[3] * v[1] + c[6] * v[2], c[1] * v[0] + c[4] * v[1] + c[7] * v[2], c[2] * v[0] + c[5] * v[1] + c[8] * v[2]];
const undo = (c: readonly number[], v: Vec3): Vec3 => [c[0] * v[0] + c[1] * v[1] + c[2] * v[2], c[3] * v[0] + c[4] * v[1] + c[5] * v[2], c[6] * v[0] + c[7] * v[1] + c[8] * v[2]];
let shift: [number, number] = [0, 0];
let weather: [number, number] = [0, 0];

const POLE: Vec3 = [0, 1, 0];
/** Where the first dive's own map begins, and from what height on it does. */
const SEAM_KM = 2400;
const SEAM_ALT_KM = 350;

export const chart = {
  /** Whether this is the map of the first dive. */
  get first(): boolean {
    return first;
  },
  /** Whether here and there are the same. */
  get plain(): boolean {
    return first && homeIsPlanet;
  },
  /** Whether the dive lies elsewhere than on the first voyage. */
  get moved(): boolean {
    return !homeIsPlanet;
  },
  /** Lays the dive somewhere else on the planet. Only from far out: whatever is around changes with it. */
  setHome(columns: readonly number[]): void {
    home = [...columns];
    homeIsPlanet = home.every((x, i) => Math.abs(x - (i % 4 === 0 ? 1 : 0)) < 1e-9);
    chart.reset();
  },
  /** A direction, and a place, of the dive's own frame on this map. */
  siteDir(v: Vec3): Vec3 {
    return first ? [v[0], v[1], v[2]] : undo(m, apply(home, v));
  },
  site(p: Vec3): Vec3 {
    if (first) return [p[0], p[1], p[2]];
    return add3(PLANET_CENTER, chart.siteDir(sub3(p, PLANET_CENTER)));
  },
  /** The other way about: a place on this map, and a direction here, in the dive's own frame. */
  inHome(p: Vec3): Vec3 {
    if (first) return [p[0], p[1], p[2]];
    return add3(PLANET_CENTER, chart.dirInHome(sub3(p, PLANET_CENTER)));
  },
  dirInHome(v: Vec3): Vec3 {
    return first ? [v[0], v[1], v[2]] : undo(home, apply(m, v));
  },
  /** For the shaders: three columns, from here to there. */
  get columns(): readonly number[] {
    return m;
  },
  /** Where this map's pole lies on the plane of the clouds' pattern, km. */
  get shift(): readonly [number, number] {
    return shift;
  },
  /**
   * How far the noise the clouds are made of has been moved, km. Canyons, wells and cyclones stay where they
   * are; the clouds around them are others. Not to be changed while any are in sight.
   */
  get weather(): readonly [number, number] {
    return weather;
  },
  setWeather(to: readonly [number, number]): void {
    weather = [to[0], to[1]];
  },
  /** A direction here, as it is there. */
  out(v: Vec3): Vec3 {
    return apply(m, v);
  },
  /** A direction there, as it is here. */
  in(v: Vec3): Vec3 {
    return undo(m, v);
  },
  /** A place given in the planet's frame, on this map. */
  place(p: Vec3): Vec3 {
    if (chart.plain) return [p[0], p[1], p[2]];
    return add3(PLANET_CENTER, chart.in(sub3(p, PLANET_CENTER)));
  },
  /** A place on this map, in the planet's frame. */
  where(p: Vec3): Vec3 {
    if (chart.plain) return [p[0], p[1], p[2]];
    return add3(PLANET_CENTER, chart.out(sub3(p, PLANET_CENTER)));
  },
  /** How far a place is from the first dive, along the ground, km. */
  fromHome(p: Vec3): number {
    return Math.acos(Math.min(1, dot3(normalize3(sub3(chart.where(p), PLANET_CENTER)), apply(home, POLE)))) * PLANET_RADIUS_KM;
  },
  /**
   * How much of the clouds' relief is to be shown, 0..1. Whoever comes back to the first dive from elsewhere
   * crosses a seam, where other clouds begin: there it sinks into the giant's painted face, and rises again.
   */
  seam(pos: Vec3, vel: Vec3, altKm: number): number {
    if (first || altKm < SEAM_ALT_KM || altKm > 4600) return 1;
    const left = chart.fromHome(pos) - SEAM_KM;
    if (left > 1500) return 1;
    const closing = (chart.fromHome(pos) - chart.fromHome(add3(pos, vel))) || 1e-6;
    return closing <= 0 ? 1 : smoothstep(0.1, 1.4, left / closing);
  },
  reset(): void {
    m = [...home];
    first = true;
    shift = [0, 0];
  },
  /**
   * Takes up another map if the craft, coming down, is far from the pole of this one. Returns how
   * directions on the old map lie on the new (to turn the craft itself), or null if all stays as it is.
   */
  follow(pos: Vec3, vel: Vec3, altKm: number): Turn | null {
    if (altKm > 4600 || altKm < -260) return null;
    const rel = sub3(pos, PLANET_CENTER);
    const up = normalize3(rel);
    const away = Math.acos(Math.min(1, up[1])) * PLANET_RADIUS_KM;
    const home = chart.fromHome(pos);
    // Back at the first dive, the first map. The clouds are then others than one flew over: from high up that is
    // hidden (see "seam"); in the midst of them one keeps what one has until the way down is near.
    const back_ = home < (altKm > SEAM_ALT_KM ? SEAM_KM : 700);
    if (back_ ? first : away < 2600) return null;
    const old = m.slice();
    if (back_) chart.reset();
    else {
      // The new pole is where the craft is going to come down, or it would need yet another map by then.
      const sinking = -dot3(vel, up);
      const across = add3(vel, scale3(up, sinking));
      const left = sinking > 0.5 ? Math.max(altKm - 100, 0) / sinking : 0;
      const ahead = scale3(across, Math.min(left, 1800 / Math.max(len3(across), 1e-6)));
      const to = normalize3(add3(scale3(up, PLANET_RADIUS_KM), ahead));
      // The shortest turn that brings that place to the pole.
      const axis = cross3(to, POLE);
      const s = len3(axis);
      const a = Math.atan2(s, to[1]);
      const k = scale3(axis, 1 / Math.max(s, 1e-9));
      const turned: Turn = (v) => add3(add3(scale3(v, Math.cos(a)), scale3(cross3(k, v), Math.sin(a))), scale3(k, dot3(k, v) * (1 - Math.cos(a))));
      // New to there = old to there, after undoing the turn.
      const back = (v: Vec3): Vec3 => add3(add3(scale3(v, Math.cos(a)), scale3(cross3(k, v), -Math.sin(a))), scale3(k, dot3(k, v) * (1 - Math.cos(a))));
      const cols = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => chart.out(back(e)));
      m = cols.flat();
      first = false;
      const arc = (a * PLANET_RADIUS_KM) / Math.max(s, 1e-9);
      shift = [shift[0] + to[0] * arc, shift[1] + to[2] * arc];
      return turned;
    }
    return (v) => chart.in(apply(old, v));
  },
};

// ---- what falls on the clouds from above, by where on the planet the map lies ---------------------------

export const SUN: Vec3 = normalize3([-0.74, -0.34, -0.58]);
/** Towards the third planet, where the team has its camp, in the planet's frame. */
export const HOME_WORLD: Vec3 = normalize3([0.30, 0.34, 0.89]);
/** The rings' light at the first dive. */
const RINGS: Vec3 = [-0.3511, 0.8716, -0.3423];
/** What falls on the clouds by night, from the rings and the sky. */
export const NIGHT: Vec3 = [0.078, 0.09, 0.116];

export interface KeyLight {
  /** Towards it, on the map in use. */
  dir: Vec3;
  colour: Vec3;
  /** What the air over the clouds shines with, far off: the same as in render/skyPass.ts. */
  haze: Vec3;
  /** 0 night .. 1 day. */
  day: number;
}

const HAZE: Vec3 = [0.026, 0.034, 0.048];
function hazeAt(height: number): Vec3 {
  const day = 0.95 * smoothstep(-0.16, 0.24, height);
  const blue = smoothstep(-0.10, 0.22, height);
  return [0, 1, 2].map((k) => HAZE[k] + day * ([0.62, 0.30, 0.15][k] * (1 - blue) + [0.61, 0.56, 0.51][k] * blue)) as Vec3;
}

/**
 * The sun from a place on this map: towards it, and how much of it gets there, colour and all. The planet
 * hides it, and the air along its rim lets the red through longest. "cloud": how much of it is around one.
 */
export function sunFrom(pos: Vec3, altKm: number, cloud: number): { dir: Vec3; light: Vec3 } {
  const dir = chart.in(SUN);
  const rel = sub3(pos, PLANET_CENTER);
  const b = dot3(rel, dir);
  // How high over the ground the line to it passes, at its lowest.
  const low = b > 0 ? len3(rel) - PLANET_RADIUS_KM : Math.sqrt(Math.max(0, dot3(rel, rel) - b * b)) - PLANET_RADIUS_KM;
  const through = b > 0 ? smoothstep(58, 100, low) : smoothstep(80, 230, low);
  const own = through * (1 - Math.min(1, cloud * 1.4)) * smoothstep(40, 96, altKm);
  const red = 1 - smoothstep(110, 420, low) * (b > 0 ? smoothstep(-0.02, 0.16, b / len3(rel)) : 1);
  return { dir, light: [own, own * (0.96 - 0.52 * red), own * (0.90 - 0.72 * red)] };
}

/** The rings by night, the sun by day, over a place on this map. */
export function keyLight(at: Vec3): KeyLight {
  const up = chart.out(normalize3(sub3(at, PLANET_CENTER)));
  const height = dot3(up, SUN);
  const day = Math.min(1, Math.max(0, (height + 0.07) / 0.23));
  const dusk = Math.exp(-(((height - 0.03) / 0.09) ** 2));
  // The rings stand over the planet's waist: from here, the nearest of them.
  const flat = sub3(up, scale3(PLANET_RING_NORMAL, dot3(up, PLANET_RING_NORMAL)));
  const lift = (v: Vec3, least: number): Vec3 => normalize3([v[0], Math.max(v[1], least), v[2]]);
  const ring = lift(chart.in(normalize3(sub3(scale3(normalize3(add3(flat, [1e-4, 0, 0])), 1.75), up))), 0.5);
  const sun = lift(chart.in(SUN), 0.14);
  const dir = chart.plain ? RINGS : normalize3(add3(scale3(ring, 1 - day), scale3(sun, day)));
  const colour: Vec3 = [NIGHT[0] + 1.02 * day * day + 0.30 * dusk, NIGHT[1] + 0.97 * day * day + 0.15 * dusk, NIGHT[2] + 0.9 * day * day + 0.07 * dusk];
  return { dir, colour, haze: hazeAt(height), day };
}
