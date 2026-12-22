// The source has two mouths: one lies in the calm far down in the giant, the other where every voyage
// begins, right behind the craft. What is seen through one is the sky at the other. Whoever flies in at
// one comes out of the other, turned as below, with the way they had on them.

import { Vec3, add3, len3, normalize3, scale3, sub3 } from '../core/math';
import { LANDMARKS, PRESETS } from './atmosphereConfig';

/** Its size, km: the same at both ends. */
export const GATE_RADIUS_KM = 8;
export type Mouth = 'below' | 'above';

/** Three columns, as WebGL takes them. */
type Turn = number[];

const START_PITCH = PRESETS.deep.pitch;
// Level flight below, slightly down towards it, is a dive at the giant above; and not quite at its middle.
const A = START_PITCH + 0.062 + 0.17;
const B = -0.15;
const [ca, sa, cb, sb] = [Math.cos(A), Math.sin(A), Math.cos(B), Math.sin(B)];
/** From below to above: about X, then about Y. */
const UPWARDS: Turn = [cb, 0, -sb, sb * sa, ca, cb * sa, sb * ca, -sa, cb * ca];
const DOWNWARDS: Turn = [0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => UPWARDS[i]);

const apply = (m: Turn, v: Vec3): Vec3 => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];

/** Where the voyage begins: just out of the upper mouth, ahead of it. */
const BELOW: Vec3 = LANDMARKS.abyssOriginPos;
const ABOVE: Vec3 = sub3(PRESETS.deep.pos, scale3([0, Math.sin(START_PITCH), -Math.cos(START_PITCH)], GATE_RADIUS_KM * 1.06));

export function mouthPos(m: Mouth): Vec3 {
  return m === 'below' ? BELOW : ABOVE;
}
export function otherMouth(m: Mouth): Mouth {
  return m === 'below' ? 'above' : 'below';
}
/** Which mouth is on this side for someone at a place. */
export function mouthNear(p: Vec3): Mouth {
  return p[1] < -20000 ? 'below' : 'above';
}
/** How directions turn for one who goes in at a mouth: a matrix for the shaders. */
export function turnThrough(m: Mouth): Turn {
  return m === 'below' ? UPWARDS : DOWNWARDS;
}

export interface Passage {
  into: Mouth;
  pos: Vec3;
  turn: (v: Vec3) => Vec3;
}

/** Someone who is inside a mouth is really at the other one, on its far side. */
export function passage(p: Vec3): Passage | null {
  const m = mouthNear(p);
  const off = sub3(p, mouthPos(m));
  const d = len3(off);
  if (d >= GATE_RADIUS_KM * 1.003) return null;
  const turn = (v: Vec3) => apply(turnThrough(m), v);
  const out = otherMouth(m);
  const way = d > 1e-6 ? normalize3(scale3(off, -1)) : ([0, 0, -1] as Vec3);
  return { into: out, pos: add3(mouthPos(out), scale3(normalize3(turn(way)), GATE_RADIUS_KM * 1.012)), turn };
}
