// Where on the planet the signal comes from. The first time it is where the way was laid out: over the giant's
// night side, at the pole of the first map. On every later voyage the whole of it, the canyon, the cyclones, Li
// Jun's relay and his craft, the well and the source far below, lies somewhere else and faces another way
// (chart.ts, "home"). The other places have been looked at one by one (?place=1 ... shows them): all by night but
// one, each under another part of the rings, in the giant's own colours there.

import { Vec3, cross3, dot3, normalize3, scale3, sub3 } from '../core/math';

interface Place {
  /** From the planet's middle. */
  at: Vec3;
  /** The way the canyon leads from there. */
  way: Vec3;
}

const OTHERS: readonly Place[] = [
  { at: [-0.34, 0.80, 0.49], way: [0.90, 0.35, 0.10] },     // at the rim of the great red spot
  { at: [-0.58, 0.77, 0.27], way: [-0.74, -0.34, -0.58] },  // where the sun has just gone down, towards it
  { at: [0.22, 0.42, 0.88], way: [0.20, 0.90, -0.40] },     // among the cyclones round the pole
  { at: [0.45, 0.86, 0.25], way: [-0.35, 0.10, -0.93] },
  { at: [0.30, 0.93, -0.22], way: [0.95, 0.00, 0.30] },
  { at: [-0.25, 0.95, 0.15], way: [-0.15, 0.00, 1.00] },
];
export const PLACES = OTHERS.length;

/** Three columns: turns the dive's own frame, up its Y and into the canyon its -Z, into the planet's. */
export function placeColumns(n: number): number[] {
  if (n <= 0) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const { at, way } = OTHERS[(n - 1) % OTHERS.length];
  const up = normalize3(at);
  const back = normalize3(scale3(sub3(way, scale3(up, dot3(way, up))), -1));
  return [...cross3(up, back), ...up, ...back];
}
