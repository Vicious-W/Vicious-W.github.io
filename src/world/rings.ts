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
/** Side of a cell of the sheet, km; blocks in it, the first of them the big one. */
export const RING_CELL_KM = 0.026;
export const RING_EACH = 9;
/** From this size on (its middle radius, km) a block is too heavy for the drive's field to push aside. */
export const RING_HEAVY_KM = 0.0032;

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

// ---- touching it ---------------------------------------------------------------------------------------

/** The same throw of the dice as in render/ringPass.ts, to the last bit: 0..1 three times over. */
function dice(cx: number, cy: number, n: number): Vec3 {
  let x = (Math.imul(cx + 4194304, 1664525) + 1013904223) >>> 0;
  let y = (Math.imul(cy + 4194304, 1664525) + 1013904223) >>> 0;
  let z = (Math.imul(n, 1664525) + 1013904223) >>> 0;
  const stir = () => {
    x = (x + Math.imul(y, z)) >>> 0;
    y = (y + Math.imul(z, x)) >>> 0;
    z = (z + Math.imul(x, y)) >>> 0;
  };
  stir();
  x = (x ^ (x >>> 16)) >>> 0;
  y = (y ^ (y >>> 16)) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  stir();
  return [(x >>> 8) / 16777215, (y >>> 8) / 16777215, (z >>> 8) / 16777215];
}

/**
 * Heavy blocks the craft has run into: how deep (km), and the way out, in the planet's frame. A block counts as an
 * egg, long or flat and turned as it is drawn, with a cushion of a metre or two that the drive's field keeps.
 */
export function heavyIceAt(at: RingPlace, time: number, reach: number): { deep: number; out: Vec3; size: number }[] {
  const hits: { deep: number; out: Vec3; size: number }[] = [];
  if (Math.abs(at.h) > 0.07) return hits;
  const cx = Math.floor(at.x / RING_CELL_KM);
  const cy = Math.floor(at.y / RING_CELL_KM);
  const density = clamp(at.density * 1.15, 0, 1);
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const [a, b, c, d] = [0, 1, 2, 3].map((n) => dice(cx + i, cy + j, n));
    if (d[0] > density) continue;
    const size = Math.min(0.00072 * Math.max(b[0] / RING_EACH, 0.003) ** -0.52, 0.0115);
    if (size < RING_HEAVY_KM) continue;
    const deep = (a[2] + b[1] + b[2]) * 0.6667 - 1;
    const bob = c.map((v) => 0.0011 * Math.sin(time * (0.05 + 0.06 * v) + v * 40));
    // From the block's middle to the craft.
    const off: Vec3 = [
      at.x - (cx + i + a[0]) * RING_CELL_KM - bob[0],
      at.y - (cy + j + a[1]) * RING_CELL_KM - bob[1],
      at.h - deep * RING_THICK_KM * 1.9 - bob[2],
    ];
    const ax = normalize3([d[0] * 2 - 0.999, d[1] * 2 - 0.999, d[2] * 2 - 0.999]);
    const turn = time * (0.02 + 0.1 * c[1] * c[1]) + c[2] * 6.2831853;
    const about = (v: Vec3, w: number): Vec3 => {
      const x = cross3(ax, v), k = dot3(ax, v) * (1 - Math.cos(w));
      return [0, 1, 2].map((n) => v[n] * Math.cos(w) + x[n] * Math.sin(w) + ax[n] * k) as Vec3;
    };
    const half = [d[1], d[2], c[0]].map((v) => (0.72 + 0.56 * v) * size * 1.3 + reach);
    const own = about(off, -turn);
    const q = Math.hypot(own[0] / half[0], own[1] / half[1], own[2] / half[2]);
    if (q >= 1 || q < 1e-6) continue;
    const n = about(normalize3([own[0] / half[0] ** 2, own[1] / half[1] ** 2, own[2] / half[2] ** 2]), turn);
    const out = [0, 1, 2].map((k) => RING_E1[k] * n[0] + RING_E2[k] * n[1] + PLANET_RING_NORMAL[k] * n[2]) as Vec3;
    hits.push({ deep: (1 / q - 1) * Math.hypot(...off) * Math.max(0.3, dot3(normalize3(off), n)), out, size });
  }
  return hits;
}
