// M4 + M5 Exploration Director & 360° Natural Encounter Orchestrator for Night Flight (《夜航》).
// Drives the 3-stage mystery signal chain (Li Jun Relay -> Intact Empty Pod-02 -> Deep Abyssal Origin),
// zero-echo non-human anomalies (Luminous Sphere, Atmospheric Leviathan, Mega-Cyclone Cigar Monolith,
// Matte-Black Triangular UAP, Silent Escort Formation), direct-strike gravity-core blackout,
// deep distorted radio echoes, passive logbook unlocks, and all 8 ?event=... QA showcase scenarios.

import {
  Vec3,
  add3,
  clamp,
  cross3,
  damp,
  dot3,
  len3,
  lerp,
  normalize3,
  scale3,
  smoothstep,
  sub3,
} from '../core/math';
import { LANDMARKS } from './atmosphereConfig';
import { ExplorationEventId, WorldEntityRenderItem } from './shipState';

export const MAX_ACTIVE_WORLD_ENTITIES = 8;

export interface ExplorationUpdateResult {
  stage: number; // 0: Signal #1, 1: Signal #2, 2: Signal #3, 3: Free Abyss
  signalTargetPos: Vec3;
  signalPulse: number; // 0..1 (4.2s triple-harmonic pulse, subtly mutating deeper!)
  gravityCorePower: number; // 1.0 nominal; drops to 0.0 during blackout -> staggered flicker reboot
  inCalmAnomalyPocket: boolean; // True within ~750 km of Abyssal Origin (-43,500 km)!
  instrumentDistortion: number; // 0..1 driven by UAP / Cigar / Triangle / Abyssal Origin proximity
  blackoutIntensity: number; // 0..1 during blackout darkness
  blackoutFlash: number; // 0..1 momentary blinding white-blue strike flash
  gravityAnomalyStrength: number; // 0..1 local optical/gravity distortion near Abyssal Origin
  leviathanPulse: number; // 0..1 infrasound pulse when leviathan is revealed
  leviathanDirWorld: Vec3;
  radioEchoActive: number; // 0..1 eerie distorted long-wave radio bursts (< -90 km or near origin)
  beaconScanProgress: number; // 0..1 passive capture progress near Signal #1 Relay / Signal #2 Empty Pod-02
  beaconChirpPulse: number; // 0..1 crisp periodic double-ping from nearby Li Jun hardware
  beaconDirWorld: Vec3;
  humanBeaconPos: Vec3 | null; // Only human hardware (Relay / Pod-02) shows on radar; UAPs NEVER show!
  worldEntities: WorldEntityRenderItem[]; // Max 8 active entities
  newlyUnlockedLogIds: string[]; // Drained per-frame logbook unlock IDs
  requestBacklightFlashPos: Vec3 | null; // Optional world pos where coordinator triggers a showcase lightning flash
}

// Compute an orthonormal (forward, up) pair from Euler-like tumble angles without gimbal singularities.
function tumbleBasis(pitch: number, yaw: number, roll: number): { forward: Vec3; up: Vec3 } {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fwd: Vec3 = normalize3([sy * cp, sp, -cy * cp]);
  const ref: Vec3 = Math.abs(fwd[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  let right = normalize3(cross3(fwd, ref));
  let up = normalize3(cross3(right, fwd));

  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const upRolled = normalize3(add3(scale3(up, cr), scale3(right, -sr)));
  return { forward: fwd, up: upRolled };
}

// Horizontal unit vector projection with safe fallback.
function horizontalUnit(v: Vec3, fallback: Vec3 = [0, 0, -1]): Vec3 {
  const h = Math.hypot(v[0], v[2]);
  if (h < 1e-4) return [...fallback];
  return [v[0] / h, 0, v[2] / h];
}

// Double-blink strobe/transponder pulse envelope [0..1].
function evalDoubleBlink(time: number, period: number, spacing = 0.18, width = 0.044): number {
  const p = ((time % period) + period) % period;
  const s1 = Math.exp(-Math.pow((p - 0.12) / width, 2));
  const s2 = Math.exp(-Math.pow((p - (0.12 + spacing)) / width, 2)) * 0.84;
  return Math.max(s1, s2);
}

// Haunting 4.2-second triple-harmonic mystery signal pulse that subtly stretches & mutates deeper in the abyss.
function evalMysterySignalPulse(time: number, altKm: number, stage: number): number {
  const deepT = clamp(
    Math.max(smoothstep(35.0, -32000.0, altKm), stage >= 2 ? 0.65 : stage >= 1 ? 0.25 : 0.0),
    0.0,
    1.0
  );
  const period = lerp(4.2, 4.68, deepT);
  const p = ((time % period) + period) % period;

  // Subtle temporal drift in deeper harmonics gives an unplaceable non-human cadence
  const drift = deepT * 0.045 * Math.sin(time * 0.13);
  const b1 = Math.exp(-Math.pow((p - 0.18) / 0.085, 2));
  const b2 = Math.exp(-Math.pow((p - (0.44 + drift)) / 0.075, 2)) * 0.74;
  const b3 = Math.exp(-Math.pow((p - (0.68 + drift * 1.6)) / 0.070, 2)) * 0.52;
  const b4 = Math.exp(-Math.pow((p - (0.98 + drift * 2.1)) / 0.082, 2)) * (0.30 * deepT);
  return clamp(Math.max(b1, b2, b3, b4), 0.0, 1.0);
}

// Fixed motionless Mega-Cyclone Cigar Monolith basis (~7 deg upward tilt, broadside to ?event=cigar view).
const CIGAR_FWD: Vec3 = normalize3([0.78, 0.122, 0.614]);
const CIGAR_RIGHT: Vec3 = normalize3(cross3(CIGAR_FWD, [0, 1, 0]));
const CIGAR_UP: Vec3 = normalize3(cross3(CIGAR_RIGHT, CIGAR_FWD));

export class ExplorationDirector {
  private stage = 0; // 0: Signal #1, 1: Signal #2, 2: Signal #3, 3: Free Abyss
  private activeShowcase: ExplorationEventId | null = null;
  private showcaseAge = 0;

  private unlockedLogs = new Set<string>();
  private pendingLogUnlocks: string[] = [];

  // 1. M4 Zero-Echo Luminous Sphere (uap_orb)
  private orbState: 'idle' | 'pacing' | 'plunging' | 'cooldown' | 'done' = 'idle';
  private orbLayer1Dwell = 0;
  private orbTimer = 0;
  private orbAlpha = 0;
  private orbPos: Vec3 = [0, 0, 0];
  private orbVel: Vec3 = [0, 0, 0];
  private orbBasisFwd: Vec3 = [0, 0, -1];
  private orbBasisRight: Vec3 = [1, 0, 0];
  private orbBasisUp: Vec3 = [0, 1, 0];

  // 2. M4 Signal #1 (Li Jun Relay) & M5 Signal #2 (Empty Pod-02) passive scan state
  private beaconCaptured = false;
  private podCaptured = false;
  private beaconScanProgress = 0;
  private scanConfirmHold = 0;

  // 3. M5 Atmospheric Leviathan Silhouette
  private leviathanActive = false;
  private leviathanPos: Vec3 = [0, 0, 0];
  private leviathanHeading: Vec3 = [1, 0, 0];
  private leviathanAlpha = 0;
  private leviathanBacklight = 0;
  private leviathanFlashCooldown = 1.5;
  private leviathanRelocCooldown = 0;

  // 4. M5 Mega-Cyclone Cigar Monolith showcase lightning assist
  private cigarFlashCooldown = 2.2;

  // 5. M5 Matte-Black Triangular UAP
  private triActive = false;
  private triPos: Vec3 = [0, 0, 0];
  private triAnchorPos: Vec3 = [-27.8, -9.85, -253.05];
  private triDir: Vec3 = [1, 0, 0];
  private triTargetDir: Vec3 = [1, 0, 0];
  private triUp: Vec3 = [0, 1, 0];
  private triAlpha = 0;
  private triPivotTimer = 0;
  private triPivotStep = 0;

  // 6. M5 Direct Lightning-Strike Gravity Core Blackout
  private blackoutActive = false;
  private blackoutTimer = 0;
  private blackoutTriggeredOnce = false;
  private deepLayer3Dwell = 0;
  private scheduledBlackoutDelay = -1;
  private pendingStrikeFlash = false;

  // 7. M5 Deep Radio Echoes
  private radioEchoTimer = 6.0;
  private radioEchoBurstT = -1;
  private radioEchoActive = 0;

  // Smoothed distortion & gravity anomaly outputs
  private smoothedDistortion = 0;
  private smoothedGravityAnomaly = 0;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.stage = 0;
    this.activeShowcase = null;
    this.showcaseAge = 0;

    this.unlockedLogs.clear();
    this.pendingLogUnlocks = [];

    this.orbState = 'idle';
    this.orbLayer1Dwell = 0;
    this.orbTimer = 0;
    this.orbAlpha = 0;
    this.orbPos = [0, 0, 0];
    this.orbVel = [0, 0, 0];
    this.orbBasisFwd = [0, 0, -1];
    this.orbBasisRight = [1, 0, 0];
    this.orbBasisUp = [0, 1, 0];

    this.beaconCaptured = false;
    this.podCaptured = false;
    this.beaconScanProgress = 0;
    this.scanConfirmHold = 0;

    this.leviathanActive = false;
    this.leviathanPos = [0, 0, 0];
    this.leviathanHeading = [1, 0, 0];
    this.leviathanAlpha = 0;
    this.leviathanBacklight = 0;
    this.leviathanFlashCooldown = 1.5;
    this.leviathanRelocCooldown = 0;

    this.cigarFlashCooldown = 2.2;

    this.triActive = false;
    this.triPos = [0, 0, 0];
    this.triAnchorPos = [-27.8, -9.85, -253.05];
    this.triDir = [1, 0, 0];
    this.triTargetDir = [1, 0, 0];
    this.triUp = [0, 1, 0];
    this.triAlpha = 0;
    this.triPivotTimer = 0;
    this.triPivotStep = 0;

    this.blackoutActive = false;
    this.blackoutTimer = 0;
    this.blackoutTriggeredOnce = false;
    this.deepLayer3Dwell = 0;
    this.scheduledBlackoutDelay = -1;
    this.pendingStrikeFlash = false;

    this.radioEchoTimer = 5.0;
    this.radioEchoBurstT = -1;
    this.radioEchoActive = 0;

    this.smoothedDistortion = 0;
    this.smoothedGravityAnomaly = 0;
  }

  private unlockLog(id: string): void {
    if (!this.unlockedLogs.has(id)) {
      this.unlockedLogs.add(id);
      this.pendingLogUnlocks.push(id);
    }
  }

  triggerBlackout(): void {
    this.blackoutActive = true;
    this.blackoutTimer = 0;
    this.blackoutTriggeredOnce = true;
    this.scheduledBlackoutDelay = -1;
    this.pendingStrikeFlash = true;
  }

  // Synchronizes exploration stage cleanly after preset jumps or post-implosion safety reboots
  // so the mystery signal always leads deeper ahead rather than pointing back upward.
  syncStageToAltitude(altKm: number): void {
    if (altKm < -35.0) {
      this.stage = Math.max(this.stage, 2);
      this.beaconCaptured = true;
      this.podCaptured = true;
    } else if (altKm < 26.0) {
      this.stage = Math.max(this.stage, 1);
      this.beaconCaptured = true;
    }
  }

  stageEvent(
    eventId: ExplorationEventId,
    camPos: Vec3,
    camForward: Vec3,
    camRight: Vec3,
    camUp: Vec3
  ): void {
    this.reset();
    this.activeShowcase = eventId;
    this.showcaseAge = 0;

    const fwd = normalize3(camForward);
    const right = normalize3(camRight);
    const up = normalize3(camUp);

    switch (eventId) {
      case 'orb': {
        this.stage = 0;
        this.orbState = 'pacing';
        this.orbTimer = 0;
        this.orbAlpha = 1.0;
        this.orbBasisFwd = [...fwd];
        this.orbBasisRight = [...right];
        this.orbBasisUp = [...up];
        this.orbPos = add3(
          camPos,
          add3(scale3(fwd, 0.036), add3(scale3(right, 0.0115), scale3(up, 0.0042)))
        );
        this.smoothedDistortion = 0.24;
        break;
      }

      case 'beacon': {
        this.stage = 0;
        this.beaconCaptured = false;
        this.beaconScanProgress = 0.16;
        break;
      }

      case 'leviathan': {
        this.stage = 1;
        this.leviathanActive = true;
        this.leviathanAlpha = 1.0;
        this.leviathanPos = add3(
          camPos,
          add3(scale3(fwd, 34.0), add3(scale3(right, -2.2), scale3(up, 1.8)))
        );
        this.leviathanHeading = normalize3(add3(scale3(right, 0.92), scale3(fwd, 0.36)));
        this.leviathanBacklight = 0.88;
        this.leviathanFlashCooldown = 0.0; // Immediately trigger showcase backlight flash!
        break;
      }

      case 'cigar': {
        this.stage = 1;
        this.smoothedDistortion = 0.72;
        this.cigarFlashCooldown = 0.25; // Kick off cyclone lightning glint quickly
        break;
      }

      case 'triangle': {
        this.stage = 1;
        this.triActive = true;
        this.triAlpha = 1.0;
        this.triAnchorPos = [-27.8, -9.85, -253.05];
        this.triPos = [...this.triAnchorPos];
        this.triDir = normalize3([0.92, 0.02, 0.38]);
        this.triTargetDir = [...this.triDir];
        // Slightly pitched/banked toward the observer so its razor delta geometry & 3 underside corner nodes are unmistakable
        this.triUp = normalize3([-0.10, 0.962, -0.254]);
        this.triPivotTimer = 0;
        this.triPivotStep = 0;
        this.smoothedDistortion = 0.62;
        break;
      }

      case 'pod': {
        this.stage = 1;
        this.beaconCaptured = true;
        this.podCaptured = false;
        this.beaconScanProgress = 0.14;
        break;
      }

      case 'blackout': {
        this.stage = 2;
        this.beaconCaptured = true;
        this.podCaptured = true;
        this.scheduledBlackoutDelay = 1.1; // 1.1s normal Layer 3 flight -> direct strike blackout!
        break;
      }

      case 'origin': {
        this.stage = 3;
        this.beaconCaptured = true;
        this.podCaptured = true;
        this.smoothedDistortion = 0.76;
        this.smoothedGravityAnomaly = 0.95;
        this.radioEchoTimer = 1.6;
        this.unlockLog('abyss_source');
        break;
      }
    }
  }

  private getActiveSignalTarget(): Vec3 {
    if (this.stage === 0) return [...LANDMARKS.signal1Pos];
    if (this.stage === 1) return [...LANDMARKS.emptyPodPos];
    return [...LANDMARKS.abyssOriginPos];
  }

  private evalBlackoutState(dt: number): {
    gravityCorePower: number;
    blackoutIntensity: number;
    blackoutFlash: number;
  } {
    if (!this.blackoutActive) {
      return { gravityCorePower: 1.0, blackoutIntensity: 0.0, blackoutFlash: 0.0 };
    }

    this.blackoutTimer += dt;
    const t = this.blackoutTimer;

    // 0.00..0.38s: Blinding white-blue direct hull strike discharge flash
    let blackoutFlash = 0.0;
    if (t < 0.38) {
      blackoutFlash = t < 0.035 ? t / 0.035 : Math.exp(-(t - 0.035) * 9.5);
      blackoutFlash = clamp(blackoutFlash, 0.0, 1.0);
    }

    // Power & blackout timeline:
    // 0.00..0.08s: violent cut 1.0 -> 0.0
    // 0.08..4.70s: dead pitch-black cabin (gravityCorePower = 0.0) & uncompensated 2.53g free-fall
    // 4.70..6.30s: staggered relay reboot flicker (0 -> 0.45 -> 0.12 -> 0.78 -> 0.35 -> 1.0)
    let power = 1.0;
    if (t < 0.08) {
      power = clamp(1.0 - t / 0.08, 0.0, 1.0);
    } else if (t < 4.70) {
      power = 0.0;
    } else if (t < 6.30) {
      const u = t - 4.70;
      if (u < 0.22) {
        power = lerp(0.0, 0.45, smoothstep(0.0, 0.22, u));
      } else if (u < 0.42) {
        power = lerp(0.45, 0.12, smoothstep(0.22, 0.42, u));
      } else if (u < 0.78) {
        power = lerp(0.12, 0.78, smoothstep(0.42, 0.78, u));
      } else if (u < 0.98) {
        power = lerp(0.78, 0.35, smoothstep(0.78, 0.98, u));
      } else {
        power = lerp(0.35, 1.0, smoothstep(0.98, 1.60, u));
      }
    } else {
      this.blackoutActive = false;
      this.blackoutTimer = 0;
      return { gravityCorePower: 1.0, blackoutIntensity: 0.0, blackoutFlash: 0.0 };
    }

    const blackoutIntensity = clamp(1.0 - power, 0.0, 1.0);
    return { gravityCorePower: power, blackoutIntensity, blackoutFlash };
  }

  update(
    dt: number,
    time: number,
    camPos: Vec3,
    camVel: Vec3,
    camForward: Vec3,
    camRight: Vec3,
    camUp: Vec3,
    altKm: number,
    nearFlashStrength: number,
    totalFlashEnergy: number
  ): ExplorationUpdateResult {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 0.016, 0.0, 0.1);
    const safeTime = Number.isFinite(time) ? time : 0.0;
    this.showcaseAge += safeDt;

    const fwd = normalize3(camForward);
    const right = normalize3(camRight);
    const up = normalize3(camUp);

    let requestBacklightFlashPos: Vec3 | null = null;
    let targetDistortion = 0.0;
    let targetGravityAnomaly = 0.0;

    // Graceful forward progression if the pilot manually free-dives deep without visiting earlier relays
    if (this.activeShowcase === null) {
      if (altKm < -180.0 && this.stage < 2) {
        this.stage = 2;
        this.beaconCaptured = true;
        this.podCaptured = true;
      } else if (altKm < -28.0 && this.stage < 1) {
        this.stage = 1;
        this.beaconCaptured = true;
      }
    }

    // -------------------------------------------------------------------------
    // 1. Direct Lightning-Strike Blackout Scheduling & Update
    // -------------------------------------------------------------------------
    if (this.scheduledBlackoutDelay >= 0) {
      this.scheduledBlackoutDelay -= safeDt;
      if (this.scheduledBlackoutDelay <= 0) {
        this.triggerBlackout();
      }
    } else if (!this.blackoutTriggeredOnce && this.activeShowcase === null) {
      if (altKm < -42.0 && altKm > -135.0) {
        this.deepLayer3Dwell += safeDt;
        if (this.deepLayer3Dwell > 4.8 || (this.deepLayer3Dwell > 1.8 && nearFlashStrength > 0.35)) {
          this.triggerBlackout();
        }
      } else {
        this.deepLayer3Dwell = Math.max(0, this.deepLayer3Dwell - safeDt * 0.5);
      }
    }

    if (this.pendingStrikeFlash) {
      this.pendingStrikeFlash = false;
      requestBacklightFlashPos = add3(camPos, add3(scale3(fwd, 6.0), scale3(up, 2.0)));
    }
    const blackout = this.evalBlackoutState(safeDt);

    // -------------------------------------------------------------------------
    // 2. Collect World Entities (built fresh each frame, sorted/clamped to <= 8)
    // -------------------------------------------------------------------------
    const candidates: Array<{ dist: number; item: WorldEntityRenderItem }> = [];

    // -------------------------------------------------------------------------
    // 2A. M4 Encounter 1 · Zero-Echo Luminous Sphere (uap_orb)
    // -------------------------------------------------------------------------
    if (this.orbState === 'idle' && this.activeShowcase === null) {
      if (altKm < 82.0 && altKm > 32.0) {
        this.orbLayer1Dwell += safeDt;
        if (this.orbLayer1Dwell >= 2.2) {
          this.orbState = 'pacing';
          this.orbTimer = 0;
          this.orbAlpha = 0.02;
          this.orbBasisFwd = [...fwd];
          this.orbBasisRight = [...right];
          this.orbBasisUp = [...up];
          this.orbPos = add3(
            camPos,
            add3(scale3(fwd, 0.036), add3(scale3(right, 0.0115), scale3(up, 0.0042)))
          );
        }
      }
    }

    if (this.orbState === 'pacing') {
      this.orbTimer += safeDt;
      const pacingDur = this.activeShowcase === 'orb' ? 11.0 : 9.5;
      this.orbAlpha = this.activeShowcase === 'orb'
        ? Math.min(1.0, this.orbAlpha + safeDt * 3.5)
        : damp(this.orbAlpha, 1.0, 2.4, safeDt);

      // Gently track ship's travel heading (velocity dir when cruising) so Auto-Nav pitch keeps the orb
      // outside the forward-right window, while rapid pilot head-look lets you look past it in true 3D!
      const spd = len3(camVel);
      const guideFwd = spd > 0.015 ? normalize3(camVel) : fwd;
      const trackRate = spd > 0.015 ? 0.85 : 0.25;
      const blendedFwd = normalize3([
        damp(this.orbBasisFwd[0], guideFwd[0], trackRate, safeDt),
        damp(this.orbBasisFwd[1], guideFwd[1], trackRate, safeDt),
        damp(this.orbBasisFwd[2], guideFwd[2], trackRate, safeDt),
      ]);
      const worldUpRef: Vec3 = Math.abs(blendedFwd[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
      this.orbBasisFwd = blendedFwd;
      this.orbBasisRight = normalize3(cross3(blendedFwd, worldUpRef));
      this.orbBasisUp = normalize3(cross3(this.orbBasisRight, blendedFwd));

      // Exact velocity matching with eerie microscopic inertial hover — ZERO wind buffeting!
      const microFloat = 0.00018 * Math.sin(safeTime * 0.72);
      const microDrift = 0.00012 * Math.cos(safeTime * 0.51);
      this.orbPos = add3(
        camPos,
        add3(
          scale3(this.orbBasisFwd, 0.036 + microDrift),
          add3(scale3(this.orbBasisRight, 0.0115), scale3(this.orbBasisUp, 0.0042 + microFloat))
        )
      );

      if (this.orbTimer > (this.activeShowcase === 'orb' ? 0.5 : 1.3)) {
        this.unlockLog('uap_orb');
      }

      // Gentle avionics distortion while hovering right outside glass, yet ZERO radar echo!
      targetDistortion = Math.max(targetDistortion, 0.25 * this.orbAlpha);

      if (this.orbTimer >= pacingDur) {
        this.orbState = 'plunging';
        this.orbTimer = 0;
        this.orbVel = [...camVel];
      }
    } else if (this.orbState === 'plunging') {
      this.orbTimer += safeDt;
      // Non-ballistic silent vertical plunge straight down into the cloud abyss (-Y) with zero wake
      const horizDecay = Math.exp(-1.15 * safeDt);
      this.orbVel[0] *= horizDecay;
      this.orbVel[2] *= horizDecay;
      this.orbVel[1] -= (0.058 + 0.24 * this.orbTimer) * safeDt;
      this.orbPos = add3(this.orbPos, scale3(this.orbVel, safeDt));

      if (this.orbTimer > 4.2) {
        this.orbAlpha = clamp(1.0 - (this.orbTimer - 4.2) / 2.4, 0.0, 1.0);
      }

      const orbDist = len3(sub3(this.orbPos, camPos));
      targetDistortion = Math.max(targetDistortion, 0.25 * smoothstep(0.65, 0.04, orbDist) * this.orbAlpha);

      if (this.orbTimer >= 6.8) {
        if (this.activeShowcase === 'orb') {
          this.orbState = 'cooldown';
          this.orbTimer = 0;
          this.orbAlpha = 0;
        } else {
          this.orbState = 'done';
          this.orbAlpha = 0;
        }
      }
    } else if (this.orbState === 'cooldown') {
      this.orbTimer += safeDt;
      if (this.orbTimer >= 1.6) {
        this.orbState = 'pacing';
        this.orbTimer = 0;
        this.orbAlpha = 0.05;
        this.orbBasisFwd = [...fwd];
        this.orbBasisRight = [...right];
        this.orbBasisUp = [...up];
      }
    }

    if ((this.orbState === 'pacing' || this.orbState === 'plunging') && this.orbAlpha > 0.005) {
      candidates.push({
        dist: len3(sub3(this.orbPos, camPos)),
        item: {
          kind: 'uap_orb',
          pos: [...this.orbPos],
          forward: [0, 0, -1],
          up: [0, 1, 0],
          radiusKm: 0.0028,
          alpha: this.orbAlpha,
          phase: safeTime,
          accent: 0.86 + 0.14 * Math.sin(safeTime * 2.1),
        },
      });
    }

    // -------------------------------------------------------------------------
    // 2B. Human Hardware: M4 Signal #1 (Li Jun Relay) & M5 Signal #2 (Empty Pod-02)
    // -------------------------------------------------------------------------
    let humanBeaconPos: Vec3 | null = null;
    let beaconChirpPulse = 0.0;
    let beaconDirWorld: Vec3 = [0, 0, -1];
    let scanningAny = false;

    const distRelay = len3(sub3(LANDMARKS.signal1Pos, camPos));
    const distPod = len3(sub3(LANDMARKS.emptyPodPos, camPos));

    // Signal #1: Li Jun's Frosted Relay Fragment
    if (distRelay < 135.0 && altKm > -180.0) {
      const relayAlpha = smoothstep(135.0, 95.0, distRelay);
      const relayBasis = tumbleBasis(
        0.38 + safeTime * 0.11,
        0.62 + safeTime * 0.16,
        0.24 + safeTime * 0.085
      );
      const relayStrobe = evalDoubleBlink(safeTime, 2.2, 0.18, 0.042);

      candidates.push({
        dist: distRelay,
        item: {
          kind: 'beacon_lijun',
          pos: [...LANDMARKS.signal1Pos],
          forward: relayBasis.forward,
          up: relayBasis.up,
          radiusKm: 0.011,
          alpha: relayAlpha,
          phase: safeTime,
          accent: relayStrobe,
        },
      });

      if (distRelay < 90.0 && (distRelay <= distPod || distPod >= 60.0)) {
        const rangeGain = smoothstep(90.0, 12.0, distRelay);
        beaconChirpPulse = relayStrobe * clamp(0.35 + 0.65 * rangeGain, 0.0, 1.0);
        beaconDirWorld = normalize3(sub3(LANDMARKS.signal1Pos, camPos));
      }

      if (distRelay < 65.0) {
        humanBeaconPos = [...LANDMARKS.signal1Pos];
      }

      if (distRelay < 14.0 && !this.beaconCaptured) {
        scanningAny = true;
        this.beaconScanProgress = clamp(this.beaconScanProgress + safeDt / 3.2, 0.0, 1.0);
        if (this.beaconScanProgress >= 1.0) {
          this.beaconCaptured = true;
          this.scanConfirmHold = 1.25;
          this.unlockLog('beacon_lijun');
          this.unlockLog('sig_02');
          if (this.stage < 1) this.stage = 1;
        }
      }
    }

    // Signal #2: Li Jun's Intact Empty Spherical Pod-02
    if (distPod < 98.0 && altKm > -180.0 && altKm < 75.0) {
      const podAlpha = smoothstep(98.0, 68.0, distPod);
      // Oriented three-quarter toward ?event=pod camera (-Z look) with calm wind-gap micro-sway
      const swayRoll = 0.036 * Math.sin(safeTime * 0.42);
      const swayPitch = 0.024 * Math.cos(safeTime * 0.31);
      const podFwd = normalize3([0.52 + 0.02 * Math.sin(safeTime * 0.25), swayPitch, 0.854]);
      const podRightRaw = normalize3(cross3(podFwd, [0, 1, 0]));
      const podUpRaw = normalize3(cross3(podRightRaw, podFwd));
      const podUp = normalize3(add3(scale3(podUpRaw, Math.cos(swayRoll)), scale3(podRightRaw, Math.sin(swayRoll))));

      // Eerie faint dark-amber interior console pulse (distinct from player's radar-green cockpit)
      const podPulse =
        0.52 +
        0.34 * (0.5 + 0.5 * Math.sin(safeTime * 1.85)) +
        0.14 * evalDoubleBlink(safeTime, 3.6, 0.26, 0.085);

      candidates.push({
        dist: distPod,
        item: {
          kind: 'empty_pod',
          pos: [...LANDMARKS.emptyPodPos],
          forward: podFwd,
          up: podUp,
          radiusKm: 0.0022,
          alpha: podAlpha,
          phase: safeTime,
          accent: clamp(podPulse, 0.0, 1.0),
        },
      });

      if (distPod < 60.0 && distPod < distRelay) {
        const podChirp = evalDoubleBlink(safeTime + 0.4, 2.6, 0.20, 0.045);
        const rangeGain = smoothstep(60.0, 4.0, distPod);
        beaconChirpPulse = podChirp * clamp(0.32 + 0.68 * rangeGain, 0.0, 1.0);
        beaconDirWorld = normalize3(sub3(LANDMARKS.emptyPodPos, camPos));
      }

      if (distPod < 8.0) {
        humanBeaconPos = [...LANDMARKS.emptyPodPos];
        if (!this.podCaptured) {
          scanningAny = true;
          this.beaconScanProgress = clamp(this.beaconScanProgress + safeDt / 3.5, 0.0, 1.0);
          if (this.beaconScanProgress >= 1.0) {
            this.podCaptured = true;
            this.scanConfirmHold = 1.35;
            this.unlockLog('empty_pod');
            if (this.stage < 2) this.stage = 2;
          }
        }
      }
    }

    if (!scanningAny) {
      if (this.scanConfirmHold > 0) {
        this.scanConfirmHold = Math.max(0, this.scanConfirmHold - safeDt);
        this.beaconScanProgress = 1.0;
      } else {
        this.beaconScanProgress = Math.max(0, this.beaconScanProgress - safeDt * 0.45);
      }
    }

    // -------------------------------------------------------------------------
    // 2C. M5 Encounter · Atmospheric Leviathan Silhouette (leviathan)
    // -------------------------------------------------------------------------
    let leviathanPulse = 0.0;
    let leviathanDirWorld: Vec3 = [0, 0, -1];
    const inChasmBand = altKm < 32.0 && altKm > -120.0;
    const leviathanAllowed =
      this.activeShowcase === 'leviathan' ||
      (this.activeShowcase === null && inChasmBand);

    if (leviathanAllowed) {
      if (!this.leviathanActive) {
        this.leviathanActive = true;
        this.leviathanAlpha = 0.01;
        const hFwd = horizontalUnit(fwd);
        const hRight = normalize3(cross3(hFwd, [0, 1, 0]));
        const spawnAlt = clamp(altKm - 2.0, -48.0, 20.0);
        this.leviathanPos = [
          camPos[0] + hFwd[0] * 36.0 - hRight[0] * 7.5,
          spawnAlt,
          camPos[2] + hFwd[2] * 36.0 - hRight[2] * 7.5,
        ];
        this.leviathanHeading = normalize3(add3(scale3(hRight, 0.88), scale3(hFwd, 0.42)));
        this.leviathanBacklight = 0.12;
        this.leviathanFlashCooldown = 1.8;
      }

      this.leviathanAlpha = this.activeShowcase === 'leviathan'
        ? 1.0
        : damp(this.leviathanAlpha, 1.0, 0.85, safeDt);

      // Ponderous silent drift through the chasm fog
      const driftSpeed = this.activeShowcase === 'leviathan' ? 0.18 : 0.42;
      this.leviathanPos[0] += this.leviathanHeading[0] * driftSpeed * safeDt;
      this.leviathanPos[1] += Math.sin(safeTime * 0.28) * 0.08 * safeDt;
      this.leviathanPos[2] += this.leviathanHeading[2] * driftSpeed * safeDt;

      // In ?event=leviathan showcase, gently keep the silhouette framed in the chasm without drifting out of view
      if (this.activeShowcase === 'leviathan') {
        const rel = sub3(this.leviathanPos, camPos);
        const lateral = dot3(rel, right);
        if (Math.abs(lateral) > 10.5) {
          this.leviathanHeading = scale3(this.leviathanHeading, -1);
        }
      }

      // Track recent volumetric lightning backlighting with a haunting 2.5s slow afterglow decay
      const flashDrive = smoothstep(0.12, 2.1, totalFlashEnergy);
      if (flashDrive > this.leviathanBacklight) {
        this.leviathanBacklight = damp(this.leviathanBacklight, flashDrive, 14.0, safeDt);
      } else {
        const floorGlow = this.activeShowcase === 'leviathan' ? 0.26 : 0.0;
        this.leviathanBacklight = damp(this.leviathanBacklight, floorGlow, 0.52, safeDt);
      }

      const toLev = sub3(this.leviathanPos, camPos);
      const distLev = len3(toLev);
      leviathanDirWorld = normalize3(toLev);

      // Request real volumetric lightning flash ~18 km BEHIND the leviathan so its colossal silhouette is carved out!
      this.leviathanFlashCooldown -= safeDt;
      if (this.leviathanFlashCooldown <= 0 && distLev < 75.0) {
        if (!requestBacklightFlashPos) {
          requestBacklightFlashPos = add3(
            this.leviathanPos,
            add3(scale3(leviathanDirWorld, 18.0), [0, 3.8, 0])
          );
        }
        this.leviathanBacklight = Math.max(this.leviathanBacklight, 0.92);
        this.leviathanFlashCooldown = this.activeShowcase === 'leviathan' ? 3.2 : 6.8;
      }

      // Uncanny relocation between dark flashes in natural play: when dark & off-angle/far, silently shifts closer!
      this.leviathanRelocCooldown = Math.max(0, this.leviathanRelocCooldown - safeDt);
      if (
        this.activeShowcase === null &&
        this.leviathanBacklight < 0.09 &&
        this.leviathanRelocCooldown <= 0 &&
        (distLev > 54.0 || distLev < 16.0 || dot3(leviathanDirWorld, fwd) < 0.15)
      ) {
        const hFwd = horizontalUnit(fwd);
        const hRight = normalize3(cross3(hFwd, [0, 1, 0]));
        const sideSign = Math.sin(safeTime * 1.7) >= 0 ? -1 : 1;
        const targetDist = 27.0 + 9.0 * (0.5 + 0.5 * Math.cos(safeTime * 0.9));
        this.leviathanPos = [
          camPos[0] + hFwd[0] * targetDist + hRight[0] * (sideSign * 5.5),
          clamp(altKm + (Math.sin(safeTime * 0.7) * 5.0 - 1.5), -52.0, 22.0),
          camPos[2] + hFwd[2] * targetDist + hRight[2] * (sideSign * 5.5),
        ];
        this.leviathanHeading = normalize3(
          add3(scale3(hRight, -sideSign * 0.86), scale3(hFwd, 0.32))
        );
        this.leviathanRelocCooldown = 7.5;
      }

      const proxFactor = smoothstep(78.0, 22.0, distLev);
      const subWave = 0.5 + 0.5 * Math.sin(safeTime * 0.85);
      leviathanPulse = clamp(
        (this.leviathanBacklight * 0.84 + 0.18 * subWave) * this.leviathanAlpha * proxFactor,
        0.0,
        1.0
      );

      if (this.leviathanAlpha > 0.005) {
        candidates.push({
          dist: distLev,
          item: {
            kind: 'leviathan',
            pos: [...this.leviathanPos],
            forward: [...this.leviathanHeading],
            up: [0, 1, 0],
            radiusKm: 9.2,
            alpha: this.leviathanAlpha,
            phase: safeTime,
            accent: clamp(this.leviathanBacklight, 0.0, 1.0),
          },
        });
      }
    } else if (this.leviathanActive) {
      this.leviathanAlpha = damp(this.leviathanAlpha, 0.0, 1.5, safeDt);
      if (this.leviathanAlpha < 0.01) {
        this.leviathanActive = false;
      }
    }

    // -------------------------------------------------------------------------
    // 2D. M5 Encounter · Colossal Matte-Obsidian Cigar Monolith (cigar)
    // -------------------------------------------------------------------------
    const distCigar = len3(sub3(LANDMARKS.cigarMonolithPos, camPos));
    if (distCigar < 128.0 && altKm > -185.0 && altKm < 135.0) {
      const cigarAlpha = smoothstep(128.0, 92.0, distCigar);
      candidates.push({
        dist: distCigar,
        item: {
          kind: 'cigar',
          pos: [...LANDMARKS.cigarMonolithPos],
          forward: [...CIGAR_FWD],
          up: [...CIGAR_UP],
          radiusKm: 1.45,
          alpha: cigarAlpha,
          phase: safeTime,
          accent: clamp(totalFlashEnergy * 0.45, 0.0, 1.0),
        },
      });

      if (distCigar < 55.0) {
        const cigarDistort = smoothstep(55.0, 4.5, distCigar) * 0.78;
        targetDistortion = Math.max(targetDistortion, cigarDistort);
      }
      if (distCigar < 18.0 && (this.activeShowcase !== 'cigar' || this.showcaseAge > 0.45)) {
        this.unlockLog('uap_monolith');
      }

      // In ?event=cigar showcase, trigger periodic cyclone storm flashes so cold glints trace the 2.4 km hull
      if (this.activeShowcase === 'cigar') {
        this.cigarFlashCooldown -= safeDt;
        if (this.cigarFlashCooldown <= 0) {
          if (!requestBacklightFlashPos) {
            requestBacklightFlashPos = [
              LANDMARKS.cigarMonolithPos[0] + 18.0,
              LANDMARKS.cigarMonolithPos[1] + 9.0,
              LANDMARKS.cigarMonolithPos[2] - 24.0,
            ];
          }
          this.cigarFlashCooldown = 4.4;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 2E. M5 Encounter · Silent Matte-Black Triangular UAP (triangle)
    // -------------------------------------------------------------------------
    const inTriBand = altKm < 26.0 && altKm > -110.0;
    const triAllowed =
      this.activeShowcase === 'triangle' ||
      (this.activeShowcase === null && inTriBand && distPod > 2.5);

    if (triAllowed) {
      if (!this.triActive) {
        this.triActive = true;
        this.triAlpha = 0.01;
        const hFwd = horizontalUnit(fwd);
        const hRight = normalize3(cross3(hFwd, [0, 1, 0]));
        this.triPos = [
          camPos[0] + hFwd[0] * 1.45 - hRight[0] * 0.55,
          camPos[1] - 0.08,
          camPos[2] + hFwd[2] * 1.45 - hRight[2] * 0.55,
        ];
        this.triAnchorPos = [...this.triPos];
        this.triDir = [...hRight];
        this.triTargetDir = [...hRight];
        // Subtle ventral tilt toward viewer (~20 deg) so razor stealth wedge & 3 pale nodes read clearly in chasm
        this.triUp = normalize3(add3([0.0, 0.94, 0.0], scale3(hFwd, 0.34)));
        this.triPivotTimer = 0;
        this.triPivotStep = 0;
      }

      this.triAlpha = this.activeShowcase === 'triangle'
        ? 1.0
        : damp(this.triAlpha, 1.0, 1.6, safeDt);

      // Crisp impossible 90-degree silent course pivots every ~7.0s (ZERO banking, ZERO turn arc!)
      this.triPivotTimer += safeDt;
      if (this.triPivotTimer >= 7.0) {
        this.triPivotTimer -= 7.0;
        this.triPivotStep = (this.triPivotStep + 1) % 4;
        // Exact 90-degree yaw snap around local vertical
        const nx = -this.triTargetDir[2];
        const nz = this.triTargetDir[0];
        this.triTargetDir = normalize3([nx, this.triTargetDir[1] * 0.25, nz]);
      }

      // Instantaneous crisp non-inertial yaw snap (0.12s settle)
      this.triDir = normalize3([
        damp(this.triDir[0], this.triTargetDir[0], 24.0, safeDt),
        damp(this.triDir[1], this.triTargetDir[1], 24.0, safeDt),
        damp(this.triDir[2], this.triTargetDir[2], 24.0, safeDt),
      ]);

      const triSpeed = this.activeShowcase === 'triangle' ? 0.022 : 0.14;
      this.triPos = add3(this.triPos, scale3(this.triDir, triSpeed * safeDt));

      // Keep showcase craft gliding smoothly within the forward frame
      if (this.activeShowcase === 'triangle') {
        const off = sub3(this.triPos, this.triAnchorPos);
        if (len3(off) > 0.32) {
          this.triTargetDir = normalize3(scale3(off, -1));
        }
      } else {
        // In natural play, if far behind (> 14 km), silently reposition ahead inside the bright Layer 2/3 chasm band
        const distTriNat = len3(sub3(this.triPos, camPos));
        if (distTriNat > 16.0) {
          const hFwd = horizontalUnit(fwd);
          const hRight = normalize3(cross3(hFwd, [0, 1, 0]));
          const sideSign = Math.sin(safeTime * 1.3) >= 0 ? -1 : 1;
          this.triPos = [
            camPos[0] + hFwd[0] * 1.45 + hRight[0] * (sideSign * 0.55),
            camPos[1] - 0.08,
            camPos[2] + hFwd[2] * 1.45 + hRight[2] * (sideSign * 0.55),
          ];
          this.triTargetDir = scale3(hRight, -sideSign);
          this.triDir = [...this.triTargetDir];
          this.triUp = normalize3(add3([0.0, 0.94, 0.0], scale3(hFwd, 0.34)));
        }
      }

      const distTri = len3(sub3(this.triPos, camPos));
      if (distTri < 8.0) {
        targetDistortion = Math.max(targetDistortion, smoothstep(8.0, 0.9, distTri) * 0.66 * this.triAlpha);
      }
      if (distTri < 4.5 && (this.activeShowcase !== 'triangle' || this.showcaseAge > 0.45)) {
        this.unlockLog('uap_monolith');
      }

      // Compute orthogonalized up vector preserving subtle downward tilt toward viewer in showcase
      const triSide = normalize3(cross3(this.triDir, this.triUp));
      const triOrthoUp = normalize3(cross3(triSide, this.triDir));

      if (this.triAlpha > 0.005) {
        candidates.push({
          dist: distTri,
          item: {
            kind: 'triangle',
            pos: [...this.triPos],
            forward: [...this.triDir],
            up: triOrthoUp,
            radiusKm: 0.24,
            alpha: this.triAlpha,
            phase: safeTime,
            accent: 0.84 + 0.16 * Math.sin(safeTime * 1.35),
          },
        });
      }
    } else if (this.triActive) {
      this.triAlpha = damp(this.triAlpha, 0.0, 1.8, safeDt);
      if (this.triAlpha < 0.01) {
        this.triActive = false;
      }
    }

    // -------------------------------------------------------------------------
    // 2F. M5 Deep Radio Echoes + Signal #3 Ultimate Abyssal Origin + 3-UAP Escort
    // -------------------------------------------------------------------------
    const distOrigin = len3(sub3(camPos, LANDMARKS.abyssOriginPos));
    const inCalmAnomalyPocket = distOrigin < 750.0;

    // Radio echoes below -90 km (or near Abyssal Origin)
    if (altKm < -90.0 || inCalmAnomalyPocket) {
      if (this.radioEchoBurstT >= 0) {
        this.radioEchoBurstT += safeDt;
        const burstDur = 4.2;
        if (this.radioEchoBurstT >= burstDur) {
          this.radioEchoBurstT = -1;
          this.radioEchoActive = 0;
          this.radioEchoTimer = this.activeShowcase === 'origin' ? 12.5 : 16.0 + 4.0 * Math.abs(Math.sin(safeTime));
        } else {
          const u = this.radioEchoBurstT / burstDur;
          const env = Math.sin(u * Math.PI);
          // Slight fragmented static cadence inside the burst
          const stutter = 0.72 + 0.28 * Math.sin(this.radioEchoBurstT * 5.8) * Math.cos(this.radioEchoBurstT * 2.3);
          this.radioEchoActive = clamp(env * stutter, 0.0, 1.0);
          this.unlockLog('radio_echo');
        }
      } else {
        this.radioEchoActive = damp(this.radioEchoActive, 0.0, 4.0, safeDt);
        this.radioEchoTimer -= safeDt;
        if (this.radioEchoTimer <= 0) {
          this.radioEchoBurstT = 0;
        }
      }
    } else {
      this.radioEchoActive = damp(this.radioEchoActive, 0.0, 3.0, safeDt);
      this.radioEchoBurstT = -1;
    }

    const signalPulse = evalMysterySignalPulse(safeTime, altKm, this.stage);

    // Ultimate Abyssal Origin & Calm Anomaly Pocket (-43,500 km)
    if (inCalmAnomalyPocket) {
      const gravProx = clamp(
        0.22 * smoothstep(750.0, 120.0, distOrigin) +
        0.78 * smoothstep(95.0, 4.5, distOrigin),
        0.0,
        1.0
      );
      targetGravityAnomaly = Math.max(targetGravityAnomaly, gravProx);

      const origDistort = lerp(0.45, 0.82, smoothstep(180.0, 5.0, distOrigin));
      targetDistortion = Math.max(targetDistortion, origDistort);

      if (distOrigin < 30.0) {
        this.unlockLog('abyss_source');
        if (this.stage < 3) this.stage = 3;
      }
    }

    if (distOrigin < 170.0) {
      const origAlpha = smoothstep(170.0, 48.0, distOrigin);
      const ox = LANDMARKS.abyssOriginPos[0];
      const oy = LANDMARKS.abyssOriginPos[1];
      const oz = LANDMARKS.abyssOriginPos[2];

      candidates.push({
        dist: distOrigin,
        item: {
          kind: 'abyss_origin',
          pos: [ox, oy, oz],
          forward: [0, 0, 1],
          up: [0, 1, 0],
          radiusKm: 1.05,
          alpha: origAlpha,
          phase: safeTime,
          accent: clamp(0.32 + 0.68 * signalPulse, 0.0, 1.0),
        },
      });

      // Asymmetric documentary escort staging of 3 silent non-human UAPs at varied depths & angles
      if (distOrigin < 68.0) {
        const escortAlpha = smoothstep(68.0, 26.0, distOrigin);
        // 1. Matte-black Triangle silently tilted in far upper-left flank
        const triFlankPos: Vec3 = [ox - 2.4, oy + 1.45, oz - 1.8];
        // 2. Subtle motionless Orb in lower-right midrange
        const orbMidPos: Vec3 = [ox + 2.2, oy - 0.58, oz + 0.85];
        // 3. Distant fainter motionless Orb high in upper-right abyssal depth
        const orbDeepPos: Vec3 = [ox + 3.6, oy + 2.15, oz - 3.8];

        candidates.push({
          dist: len3(sub3(triFlankPos, camPos)),
          item: {
            kind: 'triangle',
            pos: triFlankPos,
            forward: normalize3([0.38, 0.16, 0.91]),
            up: normalize3([-0.24, 0.94, -0.24]),
            radiusKm: 0.30,
            alpha: escortAlpha,
            phase: safeTime,
            accent: 0.58 + 0.30 * signalPulse,
          },
        });

        candidates.push({
          dist: len3(sub3(orbMidPos, camPos)),
          item: {
            kind: 'uap_orb',
            pos: orbMidPos,
            forward: [0, 0, 1],
            up: [0, 1, 0],
            radiusKm: 0.046,
            alpha: escortAlpha,
            phase: safeTime,
            accent: 0.68 + 0.24 * signalPulse,
          },
        });

        candidates.push({
          dist: len3(sub3(orbDeepPos, camPos)),
          item: {
            kind: 'uap_orb',
            pos: orbDeepPos,
            forward: [0, 0, 1],
            up: [0, 1, 0],
            radiusKm: 0.052,
            alpha: escortAlpha * 0.80,
            phase: safeTime + 1.4,
            accent: 0.56 + 0.22 * signalPulse,
          },
        });
      }
    }

    // Smooth avionics distortion & gravitational anomaly envelopes
    this.smoothedDistortion = damp(this.smoothedDistortion, targetDistortion, 3.2, safeDt);
    this.smoothedGravityAnomaly = damp(this.smoothedGravityAnomaly, targetGravityAnomaly, 2.6, safeDt);

    // Sort front-to-back and cap strictly at MAX_ACTIVE_WORLD_ENTITIES (8)
    candidates.sort((a, b) => a.dist - b.dist);
    const worldEntities: WorldEntityRenderItem[] = [];
    const maxCount = Math.min(MAX_ACTIVE_WORLD_ENTITIES, candidates.length);
    for (let i = 0; i < maxCount; i++) {
      worldEntities.push(candidates[i].item);
    }

    // Drain newly unlocked logbook entries once per frame
    let newlyUnlockedLogIds: string[] = [];
    if (this.pendingLogUnlocks.length > 0) {
      newlyUnlockedLogIds = this.pendingLogUnlocks;
      this.pendingLogUnlocks = [];
    }

    return {
      stage: this.stage,
      signalTargetPos: this.getActiveSignalTarget(),
      signalPulse,
      gravityCorePower: blackout.gravityCorePower,
      inCalmAnomalyPocket,
      instrumentDistortion: clamp(this.smoothedDistortion, 0.0, 1.0),
      blackoutIntensity: blackout.blackoutIntensity,
      blackoutFlash: blackout.blackoutFlash,
      gravityAnomalyStrength: clamp(this.smoothedGravityAnomaly, 0.0, 1.0),
      leviathanPulse,
      leviathanDirWorld,
      radioEchoActive: clamp(this.radioEchoActive, 0.0, 1.0),
      beaconScanProgress: clamp(this.beaconScanProgress, 0.0, 1.0),
      beaconChirpPulse: clamp(beaconChirpPulse, 0.0, 1.0),
      beaconDirWorld,
      humanBeaconPos,
      worldEntities,
      newlyUnlockedLogIds,
      requestBacklightFlashPos,
    };
  }
}
