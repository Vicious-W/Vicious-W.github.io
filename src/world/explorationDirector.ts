// What happens on the way down, and when: the signal's three stations, and the things nobody expects.
//
// Nothing here is on a timetable. Each encounter waits for the right place and a stretch of quiet, comes
// one at a time, and is over before it is understood; flying on by oneself, they come back now and then,
// never the same way. The signal leads: Li Jun's relay -> the empty pod -> the source.
//
// Through the source one comes out where the voyage began, with the signal calling again from below. What
// has changed by then is little: a lamp goes ahead that was not there, and Li Jun's pod is no longer alone.

import { add3, clamp, cross3, damp, dot3, len3, lerp, normalize3, scale3, smoothstep, sub3, Vec3 } from '../core/math';
import { LANDMARKS, PLANET_CENTER, PLANET_RADIUS_KM } from './atmosphereConfig';
import { HOME_WORLD, Turn, chart, turnPlace } from './chart';
import { GATE_RADIUS_KM, Mouth, mouthNear, mouthPos } from './gate';
import { localToWorld, worldToLocal } from './lightningSystem';
import { HULL_FORWARD, HULL_SCALE, HULL_UP, theHull } from './nearby';
import { ExplorationEventId, WorldEntityRenderItem } from './shipState';

export const MAX_ACTIVE_WORLD_ENTITIES = 8;
/** Where the pods of those who came later hang, from Li Jun's (km), and which way they face. */
const LATER_PODS: { at: Vec3; ahead: Vec3 }[] = [
  { at: [0.0165, 0.0021, -0.0140], ahead: normalize3([-0.25, -0.02, -0.97]) },
  { at: [-0.0290, -0.0052, -0.0310], ahead: normalize3([0.24, 0.03, -0.97]) },
  { at: [0.0070, 0.0125, -0.0590], ahead: normalize3([-0.69, -0.04, -0.72]) },
];

/** Something vast and alive in the hollow: only what the light does not come through. */
export interface LivingThing {
  at: Vec3;
  along: [number, number];
  size: number;
  presence: number;
  time: number;
  /** Which of its appearances this is. */
  step: number;
}

export interface ExplorationUpdateResult {
  stage: number; // 0: to the relay, 1: to the empty pod, 2: to the source, 3: arrived
  signalTargetPos: Vec3;
  signalPulse: number;
  gravityCorePower: number;
  inCalmAnomalyPocket: boolean;
  instrumentDistortion: number;
  blackoutIntensity: number;
  blackoutFlash: number;
  gravityAnomalyStrength: number;
  leviathanPulse: number;
  leviathanDirWorld: Vec3;
  radioEchoActive: number;
  beaconScanProgress: number;
  beaconChirpPulse: number;
  beaconDirWorld: Vec3;
  humanBeaconPos: Vec3 | null; // Only what people made answers the radar.
  /** What has been found stays on the map, also on the next voyage. */
  knownPlaces: Vec3[];
  worldEntities: WorldEntityRenderItem[];
  being: LivingThing | null;
  turns: number;
  /** Light falling into the cabin from something outside: where from, how strong. */
  guest: { dir: Vec3; strength: number };
  /** 1: the storm as it is; lower: it holds its breath. */
  stormBreath: number;
  newlyUnlockedLogIds: string[];
  /** Lightning wanted at a place (world km), to show something against it. */
  requestBacklightFlashPos: Vec3 | null;
}

function flat(v: Vec3): Vec3 {
  const h = Math.hypot(v[0], v[2]);
  return h < 1e-4 ? [0, 0, -1] : [v[0] / h, 0, v[2] / h];
}
/** The way one flies, never quite straight up or down. */
function steep(v: Vec3): Vec3 {
  const h = Math.hypot(v[0], v[2]);
  if (h < 1e-4) return [0, 0, -1];
  const y = clamp(v[1] / h, -1.2, 1.2);
  return normalize3([v[0] / h, y, v[2] / h]);
}
/** A heading turned to the right by an angle. */
function turned(f: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [f[0] * c - f[2] * s, 0, f[2] * c + f[0] * s];
}
function doubleBlink(time: number, period: number, spacing: number, width: number): number {
  const p = ((time % period) + period) % period;
  const a = Math.exp(-(((p - 0.12) / width) ** 2));
  const b = Math.exp(-(((p - 0.12 - spacing) / width) ** 2)) * 0.84;
  return Math.max(a, b);
}
function tumbling(pitch: number, yaw: number, roll: number): { forward: Vec3; up: Vec3 } {
  const f: Vec3 = normalize3([Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]);
  const r = normalize3(cross3(f, Math.abs(f[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0]));
  const u = cross3(r, f);
  return { forward: f, up: normalize3(add3(scale3(u, Math.cos(roll)), scale3(r, -Math.sin(roll)))) };
}

/** Three quick beats every four seconds and a bit; deeper down the rhythm drifts from anything human. */
function signalBeat(time: number, altKm: number, stage: number): number {
  const deep = clamp(Math.max(smoothstep(35, -32000, altKm), stage >= 2 ? 0.65 : stage >= 1 ? 0.25 : 0), 0, 1);
  const period = lerp(4.2, 4.68, deep);
  const p = ((time % period) + period) % period;
  const drift = deep * 0.045 * Math.sin(time * 0.13);
  const beat = (at: number, w: number) => Math.exp(-(((p - at) / w) ** 2));
  return clamp(Math.max(beat(0.18, 0.085), beat(0.44 + drift, 0.075) * 0.74, beat(0.68 + drift * 1.6, 0.07) * 0.52, beat(0.98 + drift * 2.1, 0.082) * 0.3 * deep), 0, 1);
}

type Orb = {
  /** "there": beside what Li Jun left, since before one came. */
  state: 'there' | 'coming' | 'beside' | 'falling';
  age: number;
  pos: Vec3;
  vel: Vec3;
  /** Which way it keeps, in the heading's own frame: ahead, right, up (km). */
  seat: Vec3;
  heading: Vec3;
  alpha: number;
  stay: number;
  /** For how long one has looked at it, s. */
  seen: number;
};

export class ExplorationDirector {
  private stage = 0;
  private showcase: ExplorationEventId | null = null;
  private clock = 0;
  private seedState = 90210;
  /** The notebook is open: nothing comes, and nobody leaves. */
  private waiting = false;

  private logs = new Set<string>();
  private newLogs: string[] = [];

  private relayRead = false;
  private podRead = false;
  private scan = 0;
  private scanHold = 0;

  private orb: Orb | null = null;
  private orbWait = 0; // seconds among the first clouds before it comes (see "expect")
  /** It does not come this time: it is there already, beside the relay. */
  private orbWaits = false;

  private being: { leaving: number; seen: number; step: number; age: number; next: number; at: Vec3; along: [number, number]; drift: Vec3; size: number; presence: number; time: number } | null = null;
  private beingWait = 0;
  private beingGlow = 0;

  private tri: { seen: number; age: number; pos: Vec3; dir: Vec3; next: Vec3; turnAt: number; gone: number } | null = null;
  private triWait = 0;

  private cigarFlash = 4;

  /** "silent": nothing struck; it just went out. */
  private outage: { age: number; silent: boolean } | null = null;
  private outageDone = false;
  private stormDwell = 0;
  /** After how long among the water storms lightning finds the craft, s; or not at all. */
  private strikeAfter: number | null = null;
  private outageIn = -1;
  /** On later voyages: how far down the lights go out by themselves, km; or never. */
  private failsAt: number | null = null;

  private echoWait = 6;
  private echoAge = -1;
  private echo = 0;

  private distortion = 0;
  private anomaly = 0;

  /** How many times the craft has come up through the source. */
  private turns = 0;
  /** Where something of Li Jun's has been found, on all voyages, in the planet's frame. */
  private found: Vec3[] = [];
  /** Whether the notebook knew the light beside the glass when this voyage began, and whether it knew anything. */
  private met = false;
  private been = false;

  constructor() {
    this.expect();
  }

  reset(): void {
    const { turns, seedState, found, logs } = this;
    const been = this.been || logs.size > 0, met = this.met || logs.has('uap_orb');
    Object.assign(this, new ExplorationDirector());
    Object.assign(this, { turns, seedState, found, been, met });
    this.expect();
  }

  /**
   * When each of them is to come. The first time down none of them is missed. Whoever has been here before
   * cannot tell any more when, or whether.
   */
  private expect(): void {
    const late = () => this.between(200, 480);
    if (!this.been && this.turns === 0) {
      this.orbWait = this.between(17, 31);
      this.beingWait = this.between(3, 9);
      this.triWait = this.between(11, 20);
      this.strikeAfter = this.between(14, 20);
      theHull.there = true;
      return;
    }
    const r = this.rand();
    this.orbWaits = this.met && r < 0.25;
    this.orbWait = this.orbWaits || r > 0.75 ? late() : this.between(6, 95);
    this.beingWait = this.rand() < 0.35 ? late() : this.between(3, 60);
    this.triWait = this.rand() < 0.4 ? late() : this.between(4, 45);
    this.ahead = { aside: (this.rand() < 0.5 ? -1 : 1) * this.between(0.05, 0.13), along: this.between(-0.07, 0.07), until: this.between(112, 420) };
    // Whoever has come through the source waits for it in vain.
    this.strikeAfter = this.turns === 0 && this.rand() < 0.65 ? this.between(8, 25) : null;
    // The cyclone is there every time. What hung in its eye is not.
    theHull.there = this.rand() < 0.62;
  }

  /** What is known from voyages before. */
  recall(kept: { turns: number; found: Vec3[]; written: string[] }): void {
    this.turns = kept.turns;
    this.found = kept.found.map((p) => [...p] as Vec3);
    this.logs = new Set(kept.written);
    this.been = this.logs.size > 0;
    this.met = this.logs.has('uap_orb');
    this.expect();
  }
  /** Whether one has been down here before. */
  get returning(): boolean {
    return this.been || this.turns > 0;
  }
  get known(): { turns: number; found: Vec3[] } {
    return { turns: this.turns, found: this.found };
  }

  /** Another voyage, other chances: without it every one is the same. */
  chance(seed: number): void {
    this.seedState = (Math.floor(seed * 2147483000) | 0) || 1;
    this.expect();
  }

  private mark(here: Vec3): void {
    const p = chart.where(here).map((x) => Math.round(x * 10) / 10) as Vec3;
    if (this.found.every((q) => len3(sub3(p, q)) > 5)) this.found = [...this.found, p].slice(-40);
  }

  setTurns(n: number): void {
    this.turns = Math.max(0, Math.floor(n));
    this.expect();
  }

  /** Another map under the craft: whoever is here stays beside it. */
  turnMap(turn: Turn): void {
    if (this.orb) {
      const o = this.orb;
      o.pos = turnPlace(turn, o.pos);
      o.vel = turn(o.vel);
      o.heading = turn(o.heading);
    }
    if (this.tri) {
      const t = this.tri;
      t.pos = turnPlace(turn, t.pos);
      t.dir = turn(t.dir);
      t.next = turn(t.next);
    }
    if (this.being) {
      const b = this.being;
      b.at = worldToLocal(turnPlace(turn, localToWorld(b.at)));
      const along = turn([b.along[0], 0, b.along[1]]);
      b.along = [along[0], along[2]];
      b.drift = turn(b.drift);
    }
  }

  /** The craft has gone through the source and come out at an end of it. */
  passed(into: Mouth): void {
    this.setTurns(this.turns + (into === 'above' ? 1 : -1));
    const logs = this.logs;
    this.reset();
    this.logs = logs;
    if (into === 'above') this.log('same_sky');
    else {
      this.stage = 3;
      this.relayRead = this.podRead = true;
    }
  }

  /** Where the eye is, where it looks, and how the craft lies around it. */
  private eye: Vec3 = [0, 0, 0];
  private look: Vec3 = [0, 0, -1];
  private craft: { right: Vec3; up: Vec3; forward: Vec3 } = { right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] };
  /** How long some things have been before one's eyes, s. Nothing is written down of what was never seen. */
  private seenFor = { hull: 0, own: 0, other: 0, source: 0, home: 0 };
  /** The light ahead on later voyages: how far to the side it keeps, and at what height one loses it, km. */
  private ahead = { aside: -0.127, along: 0.012, until: 240 };

  /** Whether a place is in plain view: not at the rim of sight, nor behind the console, nor under the floor. */
  private sees(p: Vec3, within = 0.62): boolean {
    const d = sub3(p, this.eye), n = len3(d);
    if (n < 1e-6) return true;
    if (dot3(d, this.look) / n < Math.cos(within)) return false;
    const { right, up, forward } = this.craft;
    const rises = Math.asin(clamp(dot3(d, up) / n, -1, 1)), aside = Math.abs(Math.atan2(dot3(d, right), dot3(d, forward)));
    return rises > (aside < 0.80 ? -0.36 : -0.80);
  }

  private rand(): number {
    let x = this.seedState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seedState = x;
    return ((x >>> 0) % 1000003) / 1000003;
  }
  private between(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rand();
  }

  private log(id: string): void {
    if (this.logs.has(id)) return;
    this.logs.add(id);
    this.newLogs.push(id);
  }

  triggerBlackout(silent = false): void {
    this.outage = { age: 0, silent };
    this.outageDone = true;
    this.outageIn = -1;
  }

  /** After a jump: the signal leads on from here, never back up. */
  syncStageToAltitude(altKm: number): void {
    if (altKm < -35) {
      this.stage = Math.max(this.stage, 2);
      this.relayRead = this.podRead = true;
    } else if (altKm < 26) {
      this.stage = Math.max(this.stage, 1);
      this.relayRead = true;
    }
  }

  /** Puts one of the encounters on, for looking at it (?event=...). */
  stageEvent(id: ExplorationEventId, camPos: Vec3, forward: Vec3): void {
    this.reset();
    this.showcase = id;
    const f = flat(forward);
    if (id === 'orb') this.orb = { state: 'beside', age: 0, pos: [...camPos], vel: [0, 0, 0], seat: [0.022, 0.0125, 0.0025], heading: f, alpha: 1, stay: 60, seen: 0 };
    if (id === 'beacon') this.scan = 0.16;
    if (id === 'leviathan') {
      this.stage = 1;
      this.beingWait = 0;
    }
    if (id === 'cigar') {
      this.stage = 1;
      this.cigarFlash = 0.6;
    }
    if (id === 'triangle') {
      this.stage = 1;
      this.triWait = 0;
    }
    if (id === 'pod') {
      this.stage = 1;
      this.relayRead = true;
      this.scan = 0.14;
    }
    if (id === 'blackout') {
      this.stage = 2;
      this.relayRead = this.podRead = true;
      this.outageIn = 1.1;
    }
    if (id === 'origin') {
      this.stage = 3;
      this.relayRead = this.podRead = true;
      this.distortion = 0.76;
      this.anomaly = 0.95;
      this.echoWait = 1.6;
      this.log('abyss_source');
    }
  }

  private target(): Vec3 {
    return chart.site(this.stage === 0 ? LANDMARKS.signal1Pos : this.stage === 1 ? LANDMARKS.emptyPodPos : LANDMARKS.abyssOriginPos);
  }

  // ---- the orb ----------------------------------------------------------------------------------------

  /**
   * Comes out of the cloud ahead, keeps beside the glass for a while, and drops. Li Jun followed it. Those who
   * know it may find it waiting beside his relay.
   */
  private updateOrb(dt: number, cam: Vec3, vel: Vec3, forward: Vec3, altKm: number, busy: boolean): { item: WorldEntityRenderItem | null; near: number } {
    const fromRelay = len3(sub3(chart.site(LANDMARKS.signal1Pos), cam));
    if (!this.orb && this.orbWaits && fromRelay < 42 && altKm > 30 && this.showcase === null) {
      this.orbWaits = false;
      this.orb = { state: 'there', age: 0, pos: chart.site(add3(LANDMARKS.signal1Pos, [0.019, 0.006, -0.012])), vel: [0, 0, 0], seat: [0, 0, 0], heading: flat(forward), alpha: 0, stay: this.between(6, 9), seen: 0 };
    }
    if (!this.orb && altKm < 82 && altKm > 30 && (this.showcase === null || this.showcase === 'orb') && !busy) {
      if (!this.waiting) this.orbWait -= dt * (1 + 0.7 * Math.max(0, len3(vel) - 3.3));
      if (this.orbWait <= 0) {
        const f = steep(len3(vel) > 0.05 ? vel : forward);
        const side = this.rand() < 0.75 ? 1 : -1;
        const start = add3(cam, add3(scale3(f, 5.5), add3(scale3(turned(flat(f), Math.PI / 2), 1.6 * side), [0, 0.5, 0])));
        this.orb = { state: 'coming', age: 0, pos: start, vel: [...vel], seat: [this.between(0.021, 0.026), side * this.between(0.0085, 0.0105), this.between(0.001, 0.004)], heading: f, alpha: 0, stay: this.between(13, 18), seen: 0 };
      }
    }
    const o = this.orb;
    if (!o) return { item: null, near: 0 };
    if (o.alpha > 0.5 && len3(sub3(o.pos, cam)) < 0.5 && this.sees(o.pos, 0.8)) o.seen += dt;
    const keeps = o.state === 'beside' || o.state === 'there';
    if (!(this.waiting && keeps)) o.age += dt;
    const wanted = len3(vel) > 0.02 ? steep(vel) : o.heading;
    o.heading = normalize3([0, 1, 2].map((k) => damp(o.heading[k], wanted[k], 0.7, dt)) as Vec3);
    const right = turned(flat(o.heading), Math.PI / 2);
    const over = cross3(right, o.heading);
    const seat = add3(cam, add3(scale3(o.heading, o.seat[0]), add3(scale3(right, o.seat[1]), scale3(over, o.seat[2] + 0.0004 * Math.sin(this.clock * 0.5)))));

    if (o.state === 'there') {
      o.pos[1] += 0.0003 * Math.cos(this.clock * 0.5) * dt;
      o.alpha = smoothstep(42, 33, fromRelay);
      if (!this.relayRead) o.age = 0;
      if (o.age > o.stay) {
        o.state = 'falling';
        o.age = 0;
      } else if (fromRelay > 45) {
        this.orb = null;
        return { item: null, near: 0 };
      }
    } else if (o.state === 'coming') {
      // It does not fly as things fly: the gap closes evenly, and stops.
      o.alpha = Math.min(1, o.alpha + dt * 0.5);
      // Seen from the craft: it is carried along with it from the first.
      const gap = sub3(add3(o.pos, scale3(vel, dt)), seat);
      o.pos = add3(seat, scale3(gap, Math.exp(-0.62 * dt)));
      if (len3(gap) < 0.004) {
        o.state = 'beside';
        o.age = 0;
      }
    } else if (o.state === 'beside') {
      o.pos = seat;
      if (o.age > o.stay) {
        o.state = 'falling';
        o.age = 0;
        o.vel = [...vel];
      }
    } else {
      // First it only sinks, slowly enough to look after it; then it drops, faster than anything falls, without
      // a sound. All the while it goes the craft's way, if it came with it.
      const own: Vec3 = o.age < 2.6 && o.seat[0] > 0 ? vel : [0, 0, 0];
      const fall = o.age < 1.9 ? 0.0052 * o.age : 0.0099 + 0.42 * (o.age - 1.9) ** 2;
      const along = Math.exp(-(o.age < 2.6 ? 5 : 0.6) * dt);
      o.vel = [lerp(own[0], o.vel[0], along), 0, lerp(own[2], o.vel[2], along)];
      o.pos = add3(o.pos, scale3([o.vel[0], own[1] - fall, o.vel[2]], dt));
      if (o.age > 2.4 && o.seen > 1) this.log('uap_orb');
      if (o.age > 6) o.alpha = clamp(1 - (o.age - 6) / 2.5, 0, 1);
      if (o.age > 8.5) {
        this.orb = null;
        this.orbWait = this.showcase === 'orb' ? 3 : this.between(240, 420);
        return { item: null, near: 0 };
      }
    }
    const d = len3(sub3(o.pos, cam));
    return {
      item: { kind: 'uap_orb', pos: [...o.pos], forward: [0, 0, -1], up: [0, 1, 0], radiusKm: 0.0017, alpha: o.alpha, phase: this.clock, accent: 1 },
      near: o.alpha * smoothstep(0.9, 0.05, d),
    };
  }

  // ---- the living thing -------------------------------------------------------------------------------

  /**
   * In the dark it is moved; a lightning behind it shows it, for a second. Three times, each nearer than
   * the last and not where it was. Then it goes: slowly, into the clouds above or below. It is never switched
   * off, nor moved, before one's eyes.
   */
  private updateBeing(dt: number, cam: Vec3, forward: Vec3, altKm: number, open: boolean, energy: number, busy: boolean): { flash: Vec3 | null } {
    const shown = this.showcase === 'leviathan';
    const inHollow = altKm < 27 && altKm > -24;
    if (!this.being) {
      if (!(shown || (this.showcase === null && inHollow && open && !busy))) return { flash: null };
      if (!this.waiting) this.beingWait -= dt;
      if (this.beingWait > 0) return { flash: null };
      this.being = { leaving: -1, seen: 0, step: -1, age: 0, next: 0, at: [0, 0, 0], along: [1, 0], drift: [0, 0, 0], size: 1, presence: 0, time: this.between(0, 400) };
    }
    const b = this.being;
    b.age += dt;
    b.time += dt;
    b.at = add3(b.at, scale3(b.drift, dt));
    b.at[1] += 0.45 * Math.cos(b.time * 0.42) * dt;
    let flash: Vec3 | null = null;
    const lit = energy > 0.5 && this.sees(localToWorld(b.at), 0.9);

    if (b.leaving >= 0) {
      b.leaving += dt;
      // Once more a light behind it, as it goes.
      if (b.leaving > 4.5 && b.leaving - dt <= 4.5) flash = localToWorld(add3(b.at, scale3(normalize3(sub3(b.at, worldToLocal(cam))), 24)));
      b.presence = 1 - smoothstep(15, 24, b.leaving);
      this.beingGlow *= Math.exp(-0.42 * dt);
      if (b.leaving > 24 || (b.leaving > 9 && !lit && !this.sees(localToWorld(b.at), 0.95)) || !inHollow) {
        // No instrument has anything on it. What there is about it one has written oneself.
        if (b.seen > 0.8) this.log('nothing_recorded');
        this.being = null;
        this.beingWait = this.between(170, 300);
      }
      return { flash };
    }

    if (!this.waiting) b.next -= dt;
    if (b.next <= 0 && lit && b.step >= 0) b.next = 0.3;
    // It shows itself where it can be seen.
    if (b.next <= 0 && !open && b.step < 2 && !shown) b.next = 0.5;
    if (b.next <= 0) {
      b.step++;
      if (b.step >= (shown ? 1e9 : 3) || (!shown && !inHollow)) {
        b.leaving = 0;
        const way = normalize3([b.drift[0], 0, b.drift[2]]);
        b.drift = [way[0] * 1.1, b.at[1] > altKm - 4 ? 1.7 : -1.7, way[2] * 1.1];
        return { flash: null };
      }
      const k = b.step % 3;
      const f = flat(forward);
      const side = this.rand() < 0.5 ? -1 : 1;
      const dist = [104, 74, 43][k] * this.between(0.93, 1.07);
      const dir = turned(f, side * [0.20, 0.30, 0.12][k]);
      const here = worldToLocal(cam);
      const across = turned(dir, Math.PI / 2 + this.between(-0.5, 0.5));
      b.at = [here[0] + dir[0] * dist, clamp(here[1] + [2, 7, 17][k], -16, 26), here[2] + dir[2] * dist];
      b.along = [across[0], across[2]];
      b.size = 1;
      b.drift = scale3(across, 0.75 * side);
      b.age = 0;
      b.next = k === 2 ? 7.5 : this.between(6.5, 8.5);
      // The light is behind it, and a little to the side.
      flash = localToWorld(add3(b.at, add3(scale3(dir, 26), add3(scale3(across, this.between(-14, 14)), [0, this.between(-8, 4), 0]))));
    }
    if (b.step >= 0 && b.age < 2.5 && this.sees(localToWorld(b.at), 0.8)) b.seen += dt;
    // Between the flashes it is as good as not there.
    b.presence = clamp(smoothstep(0.0, 0.05, b.age) * (1 - 0.45 * smoothstep(2.5, 5, b.age)), 0, 1);
    this.beingGlow = Math.max(this.beingGlow * Math.exp(-0.42 * dt), clamp(energy / 3.5, 0, 1) * (b.age < 2 ? 1 : 0));
    return { flash };
  }

  // ---- the triangle -----------------------------------------------------------------------------------

  /** Three dim lights that keep their distance from one another; then it turns as nothing can, and is gone. */
  private updateTriangle(dt: number, cam: Vec3, vel: Vec3, forward: Vec3, altKm: number, busy: boolean): { item: WorldEntityRenderItem | null; near: number } {
    if (!this.tri) {
      const allowed = this.showcase === 'triangle' || (this.showcase === null && altKm < 24 && altKm > -28 && !busy);
      if (!allowed) return { item: null, near: 0 };
      if (!this.waiting) this.triWait -= dt;
      if (this.triWait > 0) return { item: null, near: 0 };
      const f = flat(forward);
      const side = this.rand() < 0.5 ? -1 : 1;
      const right = turned(f, Math.PI / 2);
      // Where one looks, however steeply one is going down: overhead nobody would ever know of it.
      const pos = add3(cam, add3(scale3(steep(forward), 5.6), add3(scale3(right, -4.4 * side), [0, 2.0, 0])));
      const dir = normalize3(add3(scale3(right, side), scale3(f, 0.16)));
      this.tri = { seen: 0, age: 0, pos: add3(pos, scale3(vel, 0.0)), dir, next: normalize3(add3(scale3(f, 0.98), [0, 0.34, 0])), turnAt: this.between(11, 14), gone: 0 };
    }
    const t = this.tri;
    if (!this.waiting) t.age += dt;
    // It goes with us, crossing slowly in front, until it turns.
    const own = this.waiting ? 0 : t.age < t.turnAt ? 0.62 : Math.min(26, 2 * Math.exp((t.age - t.turnAt) * 1.9));
    if (t.age >= t.turnAt) {
      t.dir = normalize3([damp(t.dir[0], t.next[0], 30, dt), damp(t.dir[1], t.next[1], 30, dt), damp(t.dir[2], t.next[2], 30, dt)]);
      t.gone += dt;
    }
    t.pos = add3(t.pos, scale3(add3(scale3(t.dir, own), t.age < t.turnAt ? vel : [0, 0, 0]), dt));
    const d = len3(sub3(t.pos, cam));
    if (t.gone > 4.5) {
      this.tri = null;
      this.triWait = this.showcase === 'triangle' ? 3 : this.between(260, 460);
      return { item: null, near: 0 };
    }
    if (t.age > 2.5 && this.sees(t.pos, 0.75)) t.seen += dt;
    if (t.gone > 1.2 && t.seen > 1.5) this.log('uap_monolith');
    const level = flat(t.dir);
    return {
      item: {
        kind: 'triangle', pos: [...t.pos], forward: level, up: [0, 1, 0], radiusKm: 0.21,
        alpha: smoothstep(0, 4, t.age) * smoothstep(4.5, 2.5, t.gone), phase: this.clock, accent: t.gone > 0 ? 1 : 0,
      },
      near: smoothstep(9, 2, d),
    };
  }

  // ---- the strike -------------------------------------------------------------------------------------

  private updateOutage(dt: number): { power: number; dark: number; flash: number; struck: boolean } {
    if (!this.outage) return { power: 1, dark: 0, flash: 0, struck: false };
    const struck = this.outage.age === 0 && !this.outage.silent;
    this.outage.age += dt;
    const t = this.outage.age;
    const flash = this.outage.silent ? 0 : t < 0.42 ? clamp(t < 0.03 ? t / 0.03 : Math.exp(-(t - 0.03) * 9), 0, 1) : 0;
    let power = 1;
    if (t < 0.08) power = 1 - t / 0.08;
    else if (t < 5.6) power = 0;
    else if (t < 7.3) {
      // The relays try, fail, try again.
      const u = t - 5.6;
      if (u < 0.22) power = lerp(0, 0.45, u / 0.22);
      else if (u < 0.42) power = lerp(0.45, 0.1, (u - 0.22) / 0.2);
      else if (u < 0.8) power = lerp(0.1, 0.78, smoothstep(0.42, 0.8, u));
      else if (u < 1.0) power = lerp(0.78, 0.35, (u - 0.8) / 0.2);
      else power = lerp(0.35, 1, smoothstep(1.0, 1.7, u));
    } else {
      this.outage = null;
      return { power: 1, dark: 0, flash: 0, struck: false };
    }
    return { power, dark: 1 - power, flash, struck };
  }

  // ---- every frame ------------------------------------------------------------------------------------

  update(
    dtRaw: number,
    camPos: Vec3,
    camVel: Vec3,
    camForward: Vec3,
    altKm: number,
    cloudHere: number,
    nearFlash: number,
    flashEnergy: number,
    reading = false,
    broken = false,
    craft = this.craft
  ): ExplorationUpdateResult {
    const dt = clamp(dtRaw, 0, 0.1);
    this.waiting = reading || broken;
    this.eye = camPos;
    this.look = camForward;
    this.craft = craft;
    this.clock += dt;
    const time = this.clock;
    let flashAt: Vec3 | null = null;
    let distort = 0;
    let anomaly = 0;
    const items: { dist: number; item: WorldEntityRenderItem }[] = [];
    // Where the stations of the way are, on the map in use.
    const RELAY = chart.site(LANDMARKS.signal1Pos);
    const POD = chart.site(LANDMARKS.emptyPodPos);
    const HULL = chart.site(LANDMARKS.cigarMonolithPos);
    const SOURCE = chart.site(LANDMARKS.abyssOriginPos);
    const add = (item: WorldEntityRenderItem) => items.push({ dist: len3(sub3(item.pos, camPos)), item });

    if (this.showcase === null) {
      // Whoever dives past a station is not called back to it.
      if (altKm < -180 && this.stage < 2) {
        this.stage = 2;
        this.relayRead = this.podRead = true;
      } else if (altKm < -28 && this.stage < 1) {
        this.stage = 1;
        this.relayRead = true;
      }
    }

    // 1. Lightning finds the craft, once, in the water storms.
    if (this.waiting) {
      // Not while one reads.
    } else if (this.outageIn >= 0) {
      this.outageIn -= dt;
      if (this.outageIn < 0) this.triggerBlackout();
    } else if (!this.outageDone && this.showcase === null && this.strikeAfter !== null && altKm < -40 && altKm > -128) {
      this.stormDwell += dt;
      if (this.stormDwell > this.strikeAfter || (this.stormDwell > 0.55 * this.strikeAfter && nearFlash > 0.25)) this.triggerBlackout();
    } else if (!this.outageDone && this.showcase === null && this.strikeAfter === null && altKm < -128) {
      // Another time one waits for it, and it does not come; or it comes far below, and nothing has struck.
      this.failsAt ??= this.rand() < 0.65 ? -this.between(500, 2600) : -Infinity;
      if (altKm < this.failsAt) this.triggerBlackout(true);
    }
    const outage = this.updateOutage(dt);
    if (outage.struck) flashAt = add3(camPos, add3(scale3(camForward, 5), [0, 1.6, 0]));

    // 2. What people left here.
    const dRelay = len3(sub3(RELAY, camPos));
    const dPod = len3(sub3(POD, camPos));
    let humanBeaconPos: Vec3 | null = null;
    let chirp = 0;
    let chirpDir: Vec3 = [0, 0, -1];
    let scanning = false;
    if (dRelay < 135 && altKm > -180) {
      const basis = tumbling(0.38 + time * 0.07, 0.62 + time * 0.10, 0.24 + time * 0.055);
      const strobe = doubleBlink(time, 2.2, 0.18, 0.042);
      add({ kind: 'beacon_lijun', pos: [...RELAY], forward: basis.forward, up: basis.up, radiusKm: 0.011, alpha: smoothstep(135, 95, dRelay), phase: time, accent: strobe });
      if (dRelay < 90) {
        chirp = strobe * (0.35 + 0.65 * smoothstep(90, 12, dRelay));
        chirpDir = normalize3(sub3(RELAY, camPos));
      }
      if (dRelay < 65) humanBeaconPos = [...RELAY];
      // It is read from beside it, and while one looks at it: the notebook is not to know before one does.
      if (dRelay < 0.14 && !this.relayRead && this.sees(RELAY)) {
        scanning = true;
        this.scan = clamp(this.scan + dt / 4.2, 0, 1);
        if (this.scan >= 1) {
          this.relayRead = true;
          this.mark(RELAY);
          this.scanHold = 1.25;
          this.log('beacon_lijun');
          this.log('sig_02');
          if (this.stage < 1) this.stage = 1;
        }
      }
    }
    if (dPod < 98 && altKm > -180 && altKm < 75) {
      const pod = (at: Vec3, ahead: Vec3, clock: number, own: boolean) => {
        const roll = 0.036 * Math.sin(clock * 0.42);
        const f = normalize3([ahead[0] + 0.02 * Math.sin(clock * 0.25), ahead[1] + 0.024 * Math.cos(clock * 0.31), ahead[2]]);
        const r = normalize3(cross3(f, [0, 1, 0]));
        const u = cross3(r, f);
        const pulse = 0.60 + 0.26 * Math.sin(clock * 0.9) * Math.sin(clock * 0.37) + 0.14 * doubleBlink(clock, 3.6, 0.26, 0.085);
        add({
          kind: 'empty_pod', pos: at, forward: f, up: normalize3(add3(scale3(u, Math.cos(roll)), scale3(r, Math.sin(roll)))),
          radiusKm: 0.00156, alpha: smoothstep(98, 68, dPod), phase: clock, accent: clamp(pulse, 0, 1), own,
        });
      };
      // It looks the way it was going, down the chasm: one comes up behind it.
      pod([...POD], [0.60, -0.03, -0.80], time, false);
      if (dPod < 30) LATER_PODS.slice(0, this.turns).forEach((p, i) => pod(add3(POD, p.at), p.ahead, time * 0.93 + 7 * (i + 1), true));
      if (dPod < 60 && dPod < dRelay) {
        chirp = doubleBlink(time + 0.4, 2.6, 0.2, 0.045) * (0.32 + 0.68 * smoothstep(60, 4, dPod));
        chirpDir = normalize3(sub3(POD, camPos));
      }
      if (dPod < 8) humanBeaconPos = [...POD];
      if (dPod < 0.045 && !this.podRead && this.sees(POD)) {
        scanning = true;
        this.scan = clamp(this.scan + dt / 5, 0, 1);
        if (this.scan >= 1) {
          this.podRead = true;
          this.mark(POD);
          this.scanHold = 1.35;
          this.log('empty_pod');
          if (this.stage < 2) this.stage = 2;
        }
      }
      // The other one is written down when one has looked at it, after his.
      if (this.turns > 0 && this.podRead && dPod < 0.3) {
        if (this.sees(add3(POD, LATER_PODS[0].at), 0.5)) this.seenFor.own += dt;
        if (this.seenFor.own > 2.5) this.log('own_pod');
        if (this.turns > 1 && this.seenFor.own > 2.5 && this.sees(add3(POD, LATER_PODS[1].at), 0.5)) this.seenFor.other += dt;
        if (this.seenFor.other > 2.5) this.log('own_pods');
      }
    }
    if (!scanning) {
      if (this.scanHold > 0) {
        this.scanHold -= dt;
        this.scan = 1;
      } else this.scan = Math.max(0, this.scan - dt * 0.45);
    }

    // 3. One stranger at a time, and none while something of Li Jun's is close or the power is out.
    const dCigar = theHull.there ? len3(sub3(HULL, camPos)) : 1e9;
    // Whoever turns their back on it all and goes as far as the drive carries, with the world they came from before them.
    if (altKm > 385000 && len3(camVel) < 900 && dot3(chart.out(this.look), HOME_WORLD) > 0.955) this.seenFor.home += dt;
    if (this.seenFor.home > 3) this.log('far_out');

    const occupied = scanning || dRelay < 4 || dPod < 9 || this.outage !== null || dCigar < 42;

    const orb = this.updateOrb(dt, camPos, camVel, camForward, altKm, (occupied || dRelay < 16) && this.orb === null);
    if (orb.item) add(orb.item);
    distort = Math.max(distort, 0.3 * orb.near);

    const being = this.updateBeing(dt, camPos, camForward, altKm, cloudHere < 0.15, flashEnergy, occupied || this.tri !== null || orb.item !== null);
    if (being.flash && !flashAt) flashAt = being.flash;

    const tri = this.updateTriangle(dt, camPos, camVel, camForward, altKm, occupied || this.being !== null || orb.item !== null || cloudHere > 0.3);
    if (tri.item) add(tri.item);
    distort = Math.max(distort, 0.6 * tri.near);

    if (dCigar < 47) {
      add({
        kind: 'cigar', pos: [...HULL], forward: chart.siteDir(HULL_FORWARD), up: chart.siteDir(HULL_UP), radiusKm: HULL_SCALE,
        // Not before one is in the eye with it.
        alpha: smoothstep(47, 37, dCigar), phase: time, accent: clamp(flashEnergy * 0.45, 0, 1),
      });
      distort = Math.max(distort, 0.78 * smoothstep(56, 20, dCigar));
      if (dCigar < 32 && this.sees(HULL, 0.75)) this.seenFor.hull += dt;
      if (this.seenFor.hull > 2 && dCigar < 26) this.log('uap_monolith');
      if (dCigar < 40) {
        // The storm's wall lights up behind it, now and then.
        this.cigarFlash -= dt;
        if (this.cigarFlash <= 0 && !flashAt) {
          const away = normalize3(sub3(HULL, camPos));
          const side = turned(flat(away), this.between(-0.55, 0.55));
          flashAt = add3(HULL, add3(scale3(side, 30), [0, this.between(-4, 18), 0]));
          this.cigarFlash = this.between(4.5, 8);
        }
      }
    }

    // 4. The source, and the calm around it.
    const dOrigin = len3(sub3(camPos, SOURCE));
    const calm = dOrigin < 750;
    if ((altKm < -90 || calm) && !broken) {
      if (this.echoAge >= 0) {
        this.echoAge += dt;
        const u = this.echoAge / 4.2;
        if (u >= 1) {
          this.echoAge = -1;
          this.echo = 0;
          this.echoWait = this.showcase === 'origin' ? 12.5 : this.between(16, 34);
          this.log('radio_echo');
        } else {
          this.echo = clamp(Math.sin(u * Math.PI) * (0.72 + 0.28 * Math.sin(this.echoAge * 5.8) * Math.cos(this.echoAge * 2.3)), 0, 1);
        }
      } else {
        this.echo = damp(this.echo, 0, 4, dt);
        this.echoWait -= dt;
        if (this.echoWait <= 0) this.echoAge = 0;
      }
    } else {
      this.echo = damp(this.echo, 0, 3, dt);
      this.echoAge = -1;
    }
    const pulse = signalBeat(time, altKm, this.stage);
    if (calm) {
      anomaly = clamp(0.22 * smoothstep(750, 120, dOrigin) + 0.78 * smoothstep(95, 4.5, dOrigin), 0, 1);
      distort = Math.max(distort, lerp(0.45, 0.82, smoothstep(180, 5, dOrigin)));
      if (dOrigin < 46) this.stage = 3;
      if (dOrigin < 60 && this.sees(SOURCE)) this.seenFor.source += dt;
      if (this.seenFor.source > 2 && dOrigin < 46) this.log('abyss_source');
    }
    const mouth = mouthPos(mouthNear(camPos));
    const dMouth = len3(sub3(mouth, camPos));
    if (dMouth < 9000) {
      add({
        kind: 'abyss_origin', pos: [...mouth], forward: [0, 0, 1], up: [0, 1, 0], radiusKm: GATE_RADIUS_KM,
        alpha: calm ? smoothstep(740, 560, dOrigin) : smoothstep(9000, 5000, dMouth) * (altKm > 0 ? 1 : 0), phase: time, accent: doubleBlink(time, 2.2, 0.18, 0.042),
      });
    }
    if (this.turns > 0 && altKm > this.ahead.until) {
      // Someone is always a little further down. It goes when one goes, and waits when one waits.
      const up = normalize3(sub3(camPos, PLANET_CENTER));
      const far = altKm / 230600;
      const side = normalize3(add3(up, [this.ahead.aside * far ** 0.8, 0.012 * far ** 0.8, this.ahead.along * far ** 0.8]));
      const pos = add3(PLANET_CENTER, scale3(side, PLANET_RADIUS_KM + 96 + (altKm - 96) * 0.42));
      add({ kind: 'lantern', pos, forward: [0, 0, 1], up: [0, 1, 0], radiusKm: 0.01, alpha: smoothstep(this.ahead.until, this.ahead.until * 2.2, altKm), phase: time, accent: doubleBlink(time, 2.2, 0.18, 0.042) });
    }
    if (dOrigin < 740) {
      const o = SOURCE;
      // Others have come to it too. They do not move.
      if (dOrigin < 210) {
        const escort = smoothstep(210, 80, dOrigin);
        add({ kind: 'triangle', pos: [o[0] - 21, o[1] + 12, o[2] - 6], forward: normalize3([0.38, 0, 0.91]), up: [0, 1, 0], radiusKm: 0.55, alpha: escort, phase: time, accent: 0 });
        add({ kind: 'uap_orb', pos: [o[0] + 16.5, o[1] - 4.5, o[2] + 7], forward: [0, 0, 1], up: [0, 1, 0], radiusKm: 0.045, alpha: escort, phase: time, accent: 0.6 });
        add({ kind: 'uap_orb', pos: [o[0] + 27, o[1] + 15, o[2] - 24], forward: [0, 0, 1], up: [0, 1, 0], radiusKm: 0.05, alpha: escort * 0.8, phase: time + 1.4, accent: 0.5 });
      }
    }

    this.distortion = damp(this.distortion, distort, 3.2, dt);
    this.anomaly = damp(this.anomaly, anomaly, 2.6, dt);

    const beingDir = this.being ? normalize3(sub3(localToWorld(this.being.at), camPos)) : ([0, 0, -1] as Vec3);
    const newlyUnlockedLogIds = this.newLogs;
    this.newLogs = [];
    items.sort((a, b) => a.dist - b.dist);
    const o = this.orb;
    const guestDist = o ? len3(sub3(o.pos, camPos)) : 1;

    return {
      stage: this.stage,
      signalTargetPos: this.target(),
      signalPulse: pulse,
      gravityCorePower: outage.power,
      inCalmAnomalyPocket: calm,
      instrumentDistortion: clamp(this.distortion, 0, 1),
      blackoutIntensity: outage.dark,
      blackoutFlash: outage.flash,
      gravityAnomalyStrength: clamp(this.anomaly, 0, 1),
      leviathanPulse: this.being ? clamp(0.25 + 0.75 * this.beingGlow, 0, 1) * [0.5, 0.75, 1][Math.max(0, this.being.step % 3)] : 0,
      leviathanDirWorld: beingDir,
      radioEchoActive: clamp(this.echo, 0, 1),
      beaconScanProgress: clamp(this.scan, 0, 1),
      beaconChirpPulse: clamp(chirp, 0, 1),
      beaconDirWorld: chirpDir,
      humanBeaconPos,
      knownPlaces: this.found.map((p) => chart.place(p)),
      worldEntities: items.slice(0, MAX_ACTIVE_WORLD_ENTITIES).map((i) => i.item),
      being: this.being && this.being.step >= 0 ? { at: this.being.at, along: this.being.along, size: this.being.size, presence: this.being.presence, time: this.being.time, step: this.being.step } : null,
      turns: this.turns,
      guest: o ? { dir: normalize3(sub3(o.pos, camPos)), strength: o.alpha * clamp(0.0007 / Math.max(guestDist * guestDist, 1e-5), 0, 1.2) } : { dir: [0, 0, -1], strength: 0 },
      // Before it shows itself, the storm holds its breath.
      stormBreath: this.being ? 0.12 : 1,
      newlyUnlockedLogIds,
      requestBacklightFlashPos: flashAt,
    };
  }
}
