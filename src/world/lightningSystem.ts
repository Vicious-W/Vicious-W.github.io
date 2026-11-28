// Jupiter-scale multi-stroke volumetric superbolt & 3D fractal lightning manager.
// Produces 15-40 km Jovian superbolts & 30-75 km spider crawlers scaled proportionally
// to the colossal 238 km atmospheric depth!

import { Vec3, add3, cross3, len3, normalize3, scale3, sub3 } from '../core/math';
import { getSphericalAltKm } from './atmosphereConfig';
import { LightningAudioEvent } from './shipState';

export const MAX_VOLUMETRIC_FLASHES = 4;
export const MAX_BOLT_SEGMENTS = 1400;

export interface BoltSegment {
  a: Vec3;
  b: Vec3;
  thickness: number;
  brightness: number;
}

export interface LightningFlash {
  active: boolean;
  pos: Vec3;
  endPos: Vec3;
  color: Vec3;
  radius: number;
  peakPower: number;
  age: number;
  duration: number;
  strokes: number[];
  strokeWeights: number[];
  intensity: number;
  hasBolt: boolean;
  boltSegments: BoltSegment[];
}

export class LightningSystem {
  flashes: LightningFlash[] = [];
  totalEnergy = 0;
  prevTotalEnergy = 0;
  flashDelta = 0;
  nearFlashStrength = 0;
  dominantFlashColor: Vec3 = [0.44, 0.70, 1.0];

  private nextSpawnTimer = 0.5;
  private rngState = 133791;
  private nextEventId = 1;
  private pendingAudioEvents: LightningAudioEvent[] = [];
  private suppressed = false;

  readonly posRadiusData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  readonly colorPowerData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);
  readonly endShapeData = new Float32Array(MAX_VOLUMETRIC_FLASHES * 4);

  readonly segStart = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segEnd = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segColor = new Float32Array(MAX_BOLT_SEGMENTS * 3);
  readonly segParams = new Float32Array(MAX_BOLT_SEGMENTS * 2);
  activeSegmentCount = 0;

  constructor() {
    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      this.flashes.push({
        active: false,
        pos: [0, 0, 0],
        endPos: [0, 0, 0],
        color: [0.46, 0.72, 1.0],
        radius: 38.0,
        peakPower: 0,
        age: 0,
        duration: 0.5,
        strokes: [],
        strokeWeights: [],
        intensity: 0,
        hasBolt: false,
        boltSegments: [],
      });
    }
  }

  private rand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) % 100000) / 100000;
  }

  private randRange(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rand();
  }

  seed(s: number): void {
    this.rngState = (Math.floor(s * 9973) ^ 0x5bd1e995) | 1;
  }

  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (suppressed) {
      for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
        this.flashes[i].active = false;
        this.flashes[i].intensity = 0;
        this.posRadiusData[i * 4 + 3] = 0;
        this.colorPowerData[i * 4 + 3] = 0;
      }
      this.activeSegmentCount = 0;
      this.totalEnergy = 0;
      this.nearFlashStrength = 0;
    }
  }

  triggerShowcaseFlash(camPos: Vec3, camForward: Vec3): void {
    const alt = getSphericalAltKm(camPos);
    if (this.suppressed || alt > 220.0 || alt < -220.0) return; // Atmospheric storm lightning exists only inside cloud layers!
    this.spawnFlash(camPos, camForward, true);
  }

  // Trigger a dramatic volumetric backlighting flash at an explicit world coordinate
  // (e.g. behind the Layer 2/3 Atmospheric Leviathan silhouette or Mega-Cyclone Cigar Monolith).
  triggerTargetedFlash(targetPos: Vec3, camPos: Vec3, camForward: Vec3, powerBoost = 4.3): void {
    const alt = getSphericalAltKm(camPos);
    if (this.suppressed || alt > 220.0 || alt < -220.0) return;
    let slot = this.flashes.find((f) => !f.active);
    if (!slot) {
      slot = this.flashes.reduce((a, b) => (a.age / a.duration > b.age / b.duration ? a : b));
    }

    const pos: Vec3 = [targetPos[0], targetPos[1], targetPos[2]];
    const hLen = this.randRange(20.0, 34.0);
    const endPos: Vec3 = [
      pos[0] + this.randRange(-12.0, 12.0),
      pos[1] - hLen * 0.72,
      pos[2] + this.randRange(-12.0, 12.0),
    ];

    slot.active = true;
    slot.pos = pos;
    slot.endPos = endPos;
    slot.color = alt < 20.0 ? [0.24, 0.76, 1.0] : [0.44, 0.72, 1.0];
    slot.radius = 58.0;
    slot.peakPower = powerBoost;
    slot.age = 0;
    slot.duration = 0.92;
    slot.strokes = [0.0, 0.14, 0.31];
    slot.strokeWeights = [1.0, 0.85, 0.62];
    slot.intensity = 0;
    slot.hasBolt = true;
    slot.boltSegments = this.generateBoltGeometry(pos, endPos, false);

    const horizFwd = normalize3([camForward[0], 0, camForward[2]]);
    const horizRight = normalize3(cross3(horizFwd, [0, 1, 0]));
    const dx = pos[0] - camPos[0];
    const dz = pos[2] - camPos[2];
    const fwdDot = dx * horizFwd[0] + dz * horizFwd[2];
    const rightDot = dx * horizRight[0] + dz * horizRight[2];
    const azimuthRad = Math.atan2(rightDot, fwdDot);
    const dist3D = len3(sub3(pos, camPos));
    this.pendingAudioEvents.push({
      id: this.nextEventId++,
      distKm: dist3D,
      azimuthRad,
      intensity: Math.min(1, powerBoost / 4.4),
      isDeep: alt < -15.0,
    });
  }

  private pickFlashColor(altKm: number, isDeepBelow: boolean): Vec3 {
    const r = this.rand();
    if (altKm < -26.0 || isDeepBelow) {
      if (r < 0.45) return [0.22, 0.78, 1.0];
      if (r < 0.8) return [0.36, 0.48, 1.0];
      return [0.58, 0.40, 1.0];
    }
    if (altKm < 34.0) {
      if (r < 0.5) return [0.40, 0.70, 1.0];
      if (r < 0.82) return [0.28, 0.78, 1.0];
      return [0.54, 0.48, 1.0];
    }
    if (r < 0.62) return [0.44, 0.70, 1.0];
    if (r < 0.88) return [0.38, 0.56, 1.0];
    return [0.58, 0.78, 1.0];
  }

  private generateBoltGeometry(start: Vec3, end: Vec3, isSpider: boolean): BoltSegment[] {
    const segs: BoltSegment[] = [];
    const buildChain = (
      p0: Vec3,
      p1: Vec3,
      depth: number,
      thickness: number,
      brightness: number,
      jitterScale: number
    ) => {
      if (segs.length >= 340) return;
      const diff = sub3(p1, p0);
      const dist = len3(diff);
      if (depth <= 0 || dist < 0.4) {
        segs.push({ a: p0, b: p1, thickness, brightness });
        return;
      }

      const dir = normalize3(diff);
      const ref: Vec3 = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = normalize3(cross3(dir, ref));
      const v = normalize3(cross3(dir, u));

      const mid: Vec3 = [
        (p0[0] + p1[0]) * 0.5,
        (p0[1] + p1[1]) * 0.5,
        (p0[2] + p1[2]) * 0.5,
      ];
      const offU = (this.rand() - 0.5) * dist * jitterScale;
      const offV = (this.rand() - 0.5) * dist * jitterScale;
      const displaced = add3(mid, add3(scale3(u, offU), scale3(v, offV)));

      buildChain(p0, displaced, depth - 1, thickness, brightness, jitterScale * 0.92);
      buildChain(displaced, p1, depth - 1, thickness * 0.92, brightness * 0.94, jitterScale * 0.92);

      const branchChance = isSpider ? 0.56 : 0.44;
      if (depth >= 2 && thickness > 0.24 && this.rand() < branchChance) {
        const bAngle = this.randRange(-1.25, 1.25);
        const bDir = normalize3(
          add3(
            scale3(dir, isSpider ? 0.48 : 0.62),
            add3(scale3(u, Math.sin(bAngle) * 0.8), scale3(v, Math.cos(bAngle) * 0.6))
          )
        );
        const bLen = dist * this.randRange(0.32, 0.72);
        const bEnd = add3(displaced, scale3(bDir, bLen));
        buildChain(
          displaced,
          bEnd,
          depth - 2,
          thickness * 0.44,
          brightness * 0.58,
          jitterScale * 1.18
        );
      }
    };

    buildChain(start, end, 5, 1.0, 1.0, isSpider ? 0.44 : 0.36);
    return segs;
  }

  private spawnFlash(camPos: Vec3, camForward: Vec3, forceShowcase = false): void {
    let slot = this.flashes.find((f) => !f.active);
    if (!slot) {
      slot = this.flashes.reduce((a, b) => (a.age / a.duration > b.age / b.duration ? a : b));
    }

    const alt = getSphericalAltKm(camPos);
    const horizFwd = normalize3([camForward[0], 0, camForward[2]]);
    const horizRight = normalize3(cross3(horizFwd, [0, 1, 0]));

    const angleSpread = forceShowcase ? 0.48 : this.rand() < 0.78 ? 1.35 : Math.PI;
    const az = forceShowcase
      ? (this.rand() < 0.5 ? -1 : 1) * this.randRange(0.14, 0.45)
      : this.randRange(-angleSpread, angleSpread);
    const dirX = horizFwd[0] * Math.cos(az) + horizRight[0] * Math.sin(az);
    const dirZ = horizFwd[2] * Math.cos(az) + horizRight[2] * Math.sin(az);

    // Colossal Jupiter-scale distances (35 km .. 190 km!) so lightning illuminates continent-sized cloud walls!
    let dist: number;
    if (alt > 95.0) {
      dist = forceShowcase ? this.randRange(85.0, 145.0) : this.randRange(65.0, 210.0);
    } else if (alt >= 34.0) {
      dist = forceShowcase
        ? this.randRange(42.0, 82.0)
        : this.rand() < 0.45
          ? this.randRange(26.0, 68.0)
          : this.randRange(72.0, 185.0);
    } else {
      dist = forceShowcase ? this.randRange(55.0, 110.0) : this.randRange(38.0, 195.0);
    }

    let flashY: number;
    let isDeepBelow = false;
    let isSpider = false;

    if (alt > 95.0) {
      flashY = this.randRange(48.0, 82.0);
      isSpider = this.rand() < 0.45;
    } else if (alt >= 34.0) {
      flashY = this.randRange(40.0, 84.0);
      isSpider = this.rand() < 0.42;
    } else if (alt >= -28.0) {
      if (this.rand() < 0.48) {
        flashY = this.randRange(24.0, 38.0);
        isSpider = true;
      } else {
        flashY = this.randRange(-44.0, -14.0);
        isDeepBelow = true;
      }
    } else {
      flashY = alt + this.randRange(-32.0, 14.0);
      isDeepBelow = true;
      isSpider = this.rand() < 0.42;
    }

    const px = camPos[0] + dirX * dist;
    const pz = camPos[2] + dirZ * dist;
    const pos: Vec3 = [px, flashY, pz];

    let endPos: Vec3;
    if (isSpider) {
      // 30-70 km wide Jovian spider lightning crawling horizontally across cloud shelves!
      const spAng = this.randRange(0, Math.PI * 2);
      const spLen = this.randRange(28.0, 68.0);
      endPos = [
        px + Math.cos(spAng) * spLen,
        flashY + this.randRange(-5.5, 5.5),
        pz + Math.sin(spAng) * spLen,
      ];
    } else {
      // 16-36 km tall Jovian vertical superbolt!
      const hLen = this.randRange(16.0, 36.0);
      endPos = [
        px + this.randRange(-9.0, 9.0),
        flashY - hLen * (this.rand() < 0.78 ? 1 : -0.55),
        pz + this.randRange(-9.0, 9.0),
      ];
    }

    const strokeCount = forceShowcase ? 3 : Math.floor(this.randRange(2, 5.2));
    const strokes: number[] = [];
    const strokeWeights: number[] = [];
    let tCursor = 0.0;
    for (let s = 0; s < strokeCount; s++) {
      strokes.push(tCursor);
      const w =
        s === 0
          ? this.randRange(0.75, 1.0)
          : s === 1
            ? this.randRange(0.55, 0.95)
            : this.randRange(0.3, 0.72);
      strokeWeights.push(w);
      tCursor += this.randRange(0.075, 0.17);
    }
    const duration = tCursor + this.randRange(0.32, 0.60);
    const hasBolt = dist < 175.0 && (forceShowcase || this.rand() < 0.56);

    slot.active = true;
    slot.pos = pos;
    slot.endPos = endPos;
    slot.color = this.pickFlashColor(alt, isDeepBelow);
    // 32..68 km volumetric lantern radius sculpting huge Jovian thunderheads cleanly!
    slot.radius = forceShowcase ? 44.0 : this.randRange(30.0, 62.0);
    slot.peakPower = forceShowcase ? 3.8 : this.randRange(2.2, 4.4);
    slot.age = 0;
    slot.duration = duration;
    slot.strokes = strokes;
    slot.strokeWeights = strokeWeights;
    slot.intensity = 0;
    slot.hasBolt = hasBolt;
    slot.boltSegments = hasBolt ? this.generateBoltGeometry(pos, endPos, isSpider) : [];

    // Queue spatial audio event for M3 SoundEngine (distance-delayed realistic thunder!)
    const dx = pos[0] - camPos[0];
    const dz = pos[2] - camPos[2];
    const fwdDot = dx * horizFwd[0] + dz * horizFwd[2];
    const rightDot = dx * horizRight[0] + dz * horizRight[2];
    const azimuthRad = Math.atan2(rightDot, fwdDot);
    const dist3D = len3(sub3(pos, camPos));
    this.pendingAudioEvents.push({
      id: this.nextEventId++,
      distKm: dist3D,
      azimuthRad,
      intensity: Math.min(1, slot.peakPower / 4.4),
      isDeep: isDeepBelow || alt < -20.0,
    });
  }

  drainAudioEvents(): LightningAudioEvent[] {
    if (this.pendingAudioEvents.length === 0) return [];
    const out = this.pendingAudioEvents;
    this.pendingAudioEvents = [];
    return out;
  }

  update(dt: number, camPos: Vec3, camForward: Vec3): void {
    this.prevTotalEnergy = this.totalEnergy;
    const alt = getSphericalAltKm(camPos);

    // Only run local 3D volumetric storm lightning inside atmospheric cloud layers (-220 .. +230 km)
    // and never inside an Anomalous Calm Pocket!
    if (!this.suppressed && alt < 230.0 && alt > -220.0) {
      this.nextSpawnTimer -= dt;
      if (this.nextSpawnTimer <= 0) {
        this.spawnFlash(camPos, camForward, false);
        const inStorm = alt < 96.0;
        if (this.rand() < (inStorm ? 0.30 : 0.24)) {
          this.nextSpawnTimer = this.randRange(0.22, 0.52);
        } else {
          this.nextSpawnTimer = inStorm
            ? this.randRange(0.9, 2.6)
            : this.randRange(1.1, 2.9);
        }
      }
    }

    let sumEnergy = 0;
    let maxNear = 0;
    this.activeSegmentCount = 0;

    for (let i = 0; i < MAX_VOLUMETRIC_FLASHES; i++) {
      const f = this.flashes[i];
      if (!f.active) {
        this.posRadiusData[i * 4 + 3] = 0;
        this.colorPowerData[i * 4 + 3] = 0;
        continue;
      }

      f.age += dt;
      if (f.age >= f.duration || this.suppressed || alt > 260.0 || alt < -240.0) {
        f.active = false;
        f.intensity = 0;
        this.posRadiusData[i * 4 + 3] = 0;
        this.colorPowerData[i * 4 + 3] = 0;
        continue;
      }

      let env = 0;
      for (let s = 0; s < f.strokes.length; s++) {
        const dtStroke = f.age - f.strokes[s];
        if (dtStroke >= 0) {
          const rise = Math.min(1.0, dtStroke / 0.012);
          const decay = Math.exp(-dtStroke * 9.5);
          env = Math.max(env, rise * decay * f.strokeWeights[s]);
        }
      }
      const shimmer = 0.88 + 0.12 * Math.sin(f.age * 165.0 + i * 2.1);
      f.intensity = env * shimmer * f.peakPower;
      sumEnergy += f.intensity;

      const distToCam = len3(sub3(f.pos, camPos));
      const nearContrib = (f.intensity / 4.5) / (1.0 + (distToCam / 35.0) * (distToCam / 35.0));
      if (nearContrib > maxNear) {
        maxNear = nearContrib;
        this.dominantFlashColor = [...f.color];
      }

      this.posRadiusData[i * 4 + 0] = f.pos[0];
      this.posRadiusData[i * 4 + 1] = f.pos[1];
      this.posRadiusData[i * 4 + 2] = f.pos[2];
      this.posRadiusData[i * 4 + 3] = f.radius;

      this.colorPowerData[i * 4 + 0] = f.color[0];
      this.colorPowerData[i * 4 + 1] = f.color[1];
      this.colorPowerData[i * 4 + 2] = f.color[2];
      this.colorPowerData[i * 4 + 3] = f.intensity;

      this.endShapeData[i * 4 + 0] = f.endPos[0];
      this.endShapeData[i * 4 + 1] = f.endPos[1];
      this.endShapeData[i * 4 + 2] = f.endPos[2];
      this.endShapeData[i * 4 + 3] = f.hasBolt ? 1.0 : 0.0;

      if (f.hasBolt && env > 0.05) {
        const boltGain = env * shimmer * 1.1;
        for (let k = 0; k < f.boltSegments.length; k++) {
          if (this.activeSegmentCount >= MAX_BOLT_SEGMENTS) break;
          const seg = f.boltSegments[k];
          const idx = this.activeSegmentCount;
          this.segStart[idx * 3 + 0] = seg.a[0];
          this.segStart[idx * 3 + 1] = seg.a[1];
          this.segStart[idx * 3 + 2] = seg.a[2];

          this.segEnd[idx * 3 + 0] = seg.b[0];
          this.segEnd[idx * 3 + 1] = seg.b[1];
          this.segEnd[idx * 3 + 2] = seg.b[2];

          this.segColor[idx * 3 + 0] = f.color[0];
          this.segColor[idx * 3 + 1] = f.color[1];
          this.segColor[idx * 3 + 2] = f.color[2];

          this.segParams[idx * 2 + 0] = seg.thickness;
          this.segParams[idx * 2 + 1] = seg.brightness * boltGain;
          this.activeSegmentCount++;
        }
      }
    }

    this.totalEnergy = sumEnergy;
    this.flashDelta = Math.abs(this.totalEnergy - this.prevTotalEnergy);
    this.nearFlashStrength = maxNear;
  }
}
