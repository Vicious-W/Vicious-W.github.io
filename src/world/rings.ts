// The rings: a sheet of ice a few dozen metres thick and a hundred and forty thousand kilometres across, in a
// thousand ringlets. How dense they are at a distance from the planet, and the frame they lie in: for the
// picture from afar (render/skyPass.ts), for the ice close by (render/ringPass.ts) and for the drive, which
// lets no one tear through it (flightController.ts).

import { Vec3, clamp, cross3, dot3, normalize3, scale3, smoothstep, sub3 } from '../core/math';
import { PLANET_CENTER, PLANET_RADIUS_KM, PLANET_RING_NORMAL } from './atmosphereConfig';
import { chart } from './chart';

export const RING_INNER = 1.28;
export const RING_WIDTH = 0.98; // both in planet radii
/** How far from its middle most of the ice is, km. */
export const RING_THICK_KM = 0.016;
/** How far off its blocks can be told apart, km. */
export const RING_REACH_ICE_KM = 0.95;

export const RING_E1: Vec3 = normalize3(cross3(PLANET_RING_NORMAL, [0, 1, 0]));
export const RING_E2: Vec3 = cross3(PLANET_RING_NORMAL, RING_E1);

/** Towards the sun, in the planet's frame: the same as in render/skyPass.ts. */
export const RING_SUN: Vec3 = normalize3([-0.74, -0.34, -0.58]);

/** The broad lie of it, 0..1.2, without the ringlets. "r" in planet radii. */
export function ringDensity(r: number): number {
  const u = (r - RING_INNER) / RING_WIDTH;
  if (u <= 0 || u >= 1) return 0;
  const c = smoothstep(0, 0.17, u) * (1 - smoothstep(0.17, 0.32, u)) * 0.24;
  const b = smoothstep(0.15, 0.28, u) * (1 - smoothstep(0.53, 0.61, u)) * 0.81;
  const a = smoothstep(0.6, 0.66, u) * (1 - smoothstep(0.84, 1, u)) * 0.6;
  const gaps = (1 - 0.95 * Math.exp(-(((u - 0.585) / 0.025) ** 2))) * (1 - 0.8 * Math.exp(-(((u - 0.86) / 0.008) ** 2)));
  return (c + b + a) * gaps;
}

export interface RingPlace {
  /** In the sheet, km, along RING_E1 and RING_E2; over it, km, along the planet's axis. */
  x: number;
  y: number;
  h: number;
  /** Distance from the axis, planet radii. */
  r: number;
  density: number;
  /** 0: in the planet's shadow .. 1: in the sun. */
  sun: number;
}

/** Where a place on the map in use lies in the rings. */
export function inRings(pos: Vec3): RingPlace {
  const p = sub3(chart.where(pos), PLANET_CENTER);
  const x = dot3(p, RING_E1);
  const y = dot3(p, RING_E2);
  const h = dot3(p, PLANET_RING_NORMAL);
  const r = Math.hypot(x, y) / PLANET_RADIUS_KM;
  const along = dot3(p, RING_SUN);
  const off = sub3(p, scale3(RING_SUN, along));
  const sun = along < 0 ? smoothstep(PLANET_RADIUS_KM * 0.986, PLANET_RADIUS_KM * 1.03, Math.hypot(off[0], off[1], off[2])) : 1;
  return { x, y, h, r, density: ringDensity(r), sun };
}

/** How fast one may close with the sheet from a height, and how fast go along it (km/s). */
export function ringPace(h: number): { closing: number; along: number } {
  const d = Math.abs(h);
  return { closing: 0.014 + 0.85 * Math.max(0, d - 0.03), along: 0.055 + 2.4 * clamp(d - 0.02, 0, 1e9) };
}

/** For the sky's shader: fine detail that needs the craft's place exactly, taken modulo what repeats. */
export function ringDetail(at: RingPlace): { height: number; radius: number; across: number; radial: [number, number]; wake: [number, number, number, number]; wakeAt: [number, number] } {
  const radius = at.r * PLANET_RADIUS_KM;
  const radial: [number, number] = [at.x / radius, at.y / radius];
  // The streaks lie aslant to the way round; their direction changes in steps, or they would swim.
  const turn = (Math.round((Math.atan2(at.y, at.x) / (2 * Math.PI)) * 48) / 48) * 2 * Math.PI + Math.PI / 2 - 0.40;
  const long: [number, number] = [Math.cos(turn), Math.sin(turn)];
  const wide: [number, number] = [-long[1], long[0]];
  const mod = (v: number, m: number) => v - m * Math.floor(v / m);
  return {
    height: at.h, radius, across: mod(radius, 512), radial, wake: [...long, ...wide],
    wakeAt: [mod(at.x * long[0] + at.y * long[1], 480), mod(at.x * wide[0] + at.y * wide[1], 96)],
  };
}
