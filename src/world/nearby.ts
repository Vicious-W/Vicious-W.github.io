// What one can be beside down there: what people left behind, and the great hull. How far it is to their
// skin and which way it lies, for whoever wants to go slowly round them, touch them, or be stopped by them.

import { Vec3, add3, clamp, cross3, dot3, len3, normalize3, scale3, sub3 } from '../core/math';
import { LANDMARKS } from './atmosphereConfig';
import { chart } from './chart';

export type ThingKind = 'relay' | 'pod' | 'hull';

export interface Thing {
  kind: ThingKind;
  /** Its middle, on the map in use. */
  at: Vec3;
  /** From its skin to the craft, km, and which way that is. */
  gap: number;
  out: Vec3;
}

/** On later voyages it is not always there (ExplorationDirector.expect). */
export const theHull = { there: true };
/** The hull, as render/entityPass.ts draws it: its scale (km), and how it lies in the dive's own frame. */
export const HULL_SCALE = 8;
export const HULL_FORWARD: Vec3 = normalize3([0.82, 0.055, 0.57]);
export const HULL_UP: Vec3 = normalize3(cross3(cross3(HULL_FORWARD, [0, 1, 0]), HULL_FORWARD));
const HULL_HALF = 0.9 * HULL_SCALE;
const girth = (x: number) => 0.118 * HULL_SCALE * Math.sqrt(Math.max(0, 1 - (Math.abs(x) / HULL_HALF) ** 3.4));

/** Nearer than this to the middle of either there is something in the way, km. */
const RELAY_RADIUS = 0.017;
const POD_RADIUS = 0.0042;

function round(kind: ThingKind, at: Vec3, radius: number, p: Vec3): Thing {
  const off = sub3(p, at);
  const d = len3(off);
  return { kind, at, gap: d - radius, out: d > 1e-7 ? scale3(off, 1 / d) : [0, 1, 0] };
}

function hull(p: Vec3): Thing {
  const at = chart.site(LANDMARKS.cigarMonolithPos);
  const f = chart.siteDir(HULL_FORWARD);
  const rel = sub3(p, at);
  const x = clamp(dot3(rel, f), -HULL_HALF, HULL_HALF);
  // Its skin leans towards the ends: the way out leans with it.
  const lean = (girth(x - 0.05) - girth(x + 0.05)) / 0.1;
  const side = sub3(rel, scale3(f, x));
  const r = len3(side);
  const across = r > 1e-6 ? scale3(side, 1 / r) : HULL_UP;
  const out = Math.abs(x) < HULL_HALF ? normalize3(add3(across, scale3(f, clamp(lean, -1.5, 1.5)))) : across;
  return { kind: 'hull', at, gap: (r - girth(x)) / Math.hypot(1, clamp(lean, -1.5, 1.5)), out };
}

/** Everything within reach, the nearest first. "pods": all that hang there, Li Jun's and the others'. */
export function nearby(p: Vec3, pods: readonly Vec3[], within: number): Thing[] {
  const things = [round('relay', chart.site(LANDMARKS.signal1Pos), RELAY_RADIUS, p)];
  if (theHull.there) things.push(hull(p));
  for (const at of pods.length ? pods : [chart.site(LANDMARKS.emptyPodPos)]) things.push(round('pod', at, POD_RADIUS, p));
  return things.filter((t) => t.gap < within).sort((a, b) => a.gap - b.gap);
}
