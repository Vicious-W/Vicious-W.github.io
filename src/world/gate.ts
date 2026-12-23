// The source has two mouths: one lies in the calm far down in the giant, the other where every voyage
// begins, right behind the craft. What is seen through one is the sky at the other. Whoever flies in at
// one comes out of the other, turned so that the giant lies ahead, with the way they had on them.

import { Vec3, add3, cross3, dot3, len3, normalize3, scale3, sub3 } from '../core/math';
import { LANDMARKS, PRESETS, getSphericalAltKm } from './atmosphereConfig';
import { chart } from './chart';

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
const reversed = (m: Turn): Turn => [0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => m[i]);

const apply = (m: Turn, v: Vec3): Vec3 => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];

/**
 * The lower one belongs to the dive and is given in its frame, the upper one in the planet's: the voyage begins
 * just out of it, ahead of it. What turns from one to the other goes from frame to frame likewise.
 */
const MOUTHS: Record<Mouth, Vec3> = {
  below: LANDMARKS.abyssOriginPos,
  above: sub3(PRESETS.deep.pos, scale3([0, Math.sin(START_PITCH), -Math.cos(START_PITCH)], GATE_RADIUS_KM * 1.06)),
};

/** The way into the lower mouth that the turn above is made for: level, slightly down. */
const LEVEL: Vec3 = normalize3([0, -0.062, -1]);
/** From a direction of the way in to that: so everyone comes out facing the giant, however they went in. */
let upwards: Turn = UPWARDS;
let downwards: Turn = reversed(UPWARDS);

/** Someone is coming nearer: as long as they cannot make out what is in it, it is turned towards them. */
export function facing(pos: Vec3): void {
  if (mouthNear(pos) !== 'below') return;
  const to = sub3(MOUTHS.below, chart.inHome(pos));
  const d = len3(to);
  if (d < 60 || d > 4000) return;
  const a = scale3(to, 1 / d);
  const [x, y, z] = cross3(a, LEVEL);
  const k = 1 / Math.max(1 + dot3(a, LEVEL), 1e-3);
  const turn: Turn = [
    1 - k * (y * y + z * z), z + k * x * y, -y + k * x * z,
    -z + k * x * y, 1 - k * (x * x + z * z), x + k * y * z,
    y + k * x * z, -x + k * y * z, 1 - k * (x * x + y * y),
  ];
  upwards = [0, 3, 6].flatMap((i) => apply(UPWARDS, [turn[i], turn[i + 1], turn[i + 2]]));
  downwards = reversed(upwards);
}

/** Where a mouth is, on the map in use. */
export function mouthPos(m: Mouth): Vec3 {
  return m === 'below' ? chart.site(MOUTHS.below) : chart.place(MOUTHS.above);
}
export function otherMouth(m: Mouth): Mouth {
  return m === 'below' ? 'above' : 'below';
}
/** Which mouth is on this side for someone at a place. */
export function mouthNear(p: Vec3): Mouth {
  return getSphericalAltKm(p) < -5000 ? 'below' : 'above';
}
/** How directions here turn for one who goes in at a mouth, into the frame of the other: a matrix for the shaders. */
export function turnThrough(m: Mouth): Turn {
  const t = m === 'below' ? upwards : downwards;
  const own = m === 'below' ? chart.dirInHome : chart.out;
  return ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).flatMap((e) => apply(t, own(e)));
}

export interface Passage {
  into: Mouth;
  /** In the frame of the mouth one comes out of, and how directions turn from here into that. */
  pos: Vec3;
  turn: (v: Vec3) => Vec3;
}

/** Someone who is inside a mouth is really at the other one, on its far side. */
export function passage(p: Vec3): Passage | null {
  const m = mouthNear(p);
  const off = sub3(p, mouthPos(m));
  const d = len3(off);
  if (d >= GATE_RADIUS_KM * 1.003) return null;
  const turned = turnThrough(m);
  const turn = (v: Vec3) => apply(turned, v);
  const out = otherMouth(m);
  const way = d > 1e-6 ? normalize3(scale3(off, -1)) : ([0, 0, -1] as Vec3);
  return { into: out, pos: add3(MOUTHS[out], scale3(normalize3(turn(way)), GATE_RADIUS_KM * 1.012)), turn };
}
