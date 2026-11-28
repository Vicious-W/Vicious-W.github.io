// Master procedural Web Audio engine for Night Flight (M3 Immersive Physical Soundscape).
// Zero background music, 100% Web Audio procedural synthesis driven continuously by ShipTelemetry:
//   1. Spherical glass-bubble aerodynamic wind rush (vacuum silence -> stratospheric whistle -> storm roar)
//   2. Grounded gravity core deep infrasonic hum (strains under load, cuts dead on blackout w/ droop & reboot)
//   3. Glass shell structural pressure creaks, restrained pressure warning double-thump, and implosion collapse
//   4. Realistic speed-of-sound distance-delayed thunder via ThunderSynth
//   5. Ammonia rain wash & stochastic stereo ice hailstone pings on curved glass
//   6. St. Elmo's fire delicate electrostatic corona hiss & stereo micro-snaps
//   7. 360-degree directional mystery signal pulse & deep planetary abyssal infrasound

import { Vec3, clamp, damp, dot3, lerp, normalize3, smoothstep, sub3 } from '../core/math';
import { LANDMARKS } from '../world/atmosphereConfig';
import { ShipTelemetry } from '../world/shipState';
import {
  SharedNoiseBuffers,
  ThunderSynth,
  createSharedNoiseBuffers,
  safeExpGain,
  safeFinite,
  safeFreq,
  safeGain,
  safePan,
} from './thunderSynth';

function randRange(lo: number, hi: number): number {
  return lo + (hi - lo) * Math.random();
}

interface TransientVoice {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  timer: number | null;
  cleaned: boolean;
}

const FADE_IN_SECONDS = 1.8;
const MAX_TRANSIENT_VOICES = 52;

function createSoftClipCurve(drive = 2.2): Float32Array<ArrayBuffer> {
  const n = 512;
  const buf = new ArrayBuffer(n * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buf);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return curve;
}

const VORTEX_CENTERS: readonly Vec3[] = [
  LANDMARKS.supercellCenter,
  LANDMARKS.fastVortexCenter,
  LANDMARKS.vortexCenter,
  LANDMARKS.twinStormCenter,
];

function quantizeThrottleNotch(throttle: number): number {
  const t = clamp(safeFinite(throttle, 0), -0.25, 1.0);
  return Math.round(((t + 0.25) / 1.25) * 12);
}

function quantizeIntegrityStep(integrity: number): number {
  const cl = clamp(safeFinite(integrity, 1.0), 0, 1);
  return cl < 0.98 ? Math.floor(cl / 0.045) : 22;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  private muted = false;
  private disposed = false;
  private fadeStartTime: number | null = null;

  private buffers: SharedNoiseBuffers | null = null;
  private thunderSynth: ThunderSynth | null = null;

  // Mastering & bus routing
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private worldBus: GainNode | null = null;
  private implosionBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;

  // Layer 1: Spherical glass-bubble aerodynamic wind rush
  private windWhistleL: BiquadFilterNode | null = null;
  private windWhistleR: BiquadFilterNode | null = null;
  private windWhistleGain: GainNode | null = null;
  private windMidBp: BiquadFilterNode | null = null;
  private windMidLp: BiquadFilterNode | null = null;
  private windMidGain: GainNode | null = null;
  private windLowLp: BiquadFilterNode | null = null;
  private windLowGain: GainNode | null = null;
  private windBuffetLp: BiquadFilterNode | null = null;
  private windBuffetGain: GainNode | null = null;

  // Layer 2: Gravity core deep infrasonic transformer hum
  private coreOscA: OscillatorNode | null = null;
  private coreOscB: OscillatorNode | null = null;
  private coreOscH2: OscillatorNode | null = null;
  private coreOscH3: OscillatorNode | null = null;
  private coreH2Gain: GainNode | null = null;
  private coreH3Gain: GainNode | null = null;
  private coreLp: BiquadFilterNode | null = null;
  private coreGain: GainNode | null = null;

  // Layer 5: Ammonia rain wet glass wash
  private rainBp: BiquadFilterNode | null = null;
  private rainHighGain: GainNode | null = null;
  private rainBodyGain: GainNode | null = null;

  // Layer 6: St. Elmo's fire delicate electrostatic corona
  private stElmoGain: GainNode | null = null;

  // Layer 7A: Directional 360° mystery signal pulse
  private sigOsc3Gain: GainNode | null = null;
  private sigFilter: BiquadFilterNode | null = null;
  private sigGain: GainNode | null = null;
  private sigPanner: StereoPannerNode | null = null;
  private sigWetGain: GainNode | null = null;

  // Layer 7B: Deep abyssal planetary infrasound (< 25 km)
  private abyssOsc3Gain: GainNode | null = null;
  private abyssGain: GainNode | null = null;

  // Layer 8 (M2.5): 6-DOF gravity thruster burn & Match-Velocity (X) counter-burn load
  private thrusterOsc1: OscillatorNode | null = null;
  private thrusterOsc2: OscillatorNode | null = null;
  private thrusterOsc2Gain: GainNode | null = null;
  private thrusterNoiseBp: BiquadFilterNode | null = null;
  private thrusterLp: BiquadFilterNode | null = null;
  private thrusterPanner: StereoPannerNode | null = null;
  private thrusterGain: GainNode | null = null;

  // Layer 9 (M3+): Sealed pressurized cabin micro-life & 6-DOF attitude gyro/torque whir
  private cabinGain: GainNode | null = null;
  private gyroBp: BiquadFilterNode | null = null;
  private gyroOsc: OscillatorNode | null = null;
  private gyroOscSub: OscillatorNode | null = null;
  private gyroPanner: StereoPannerNode | null = null;
  private gyroGain: GainNode | null = null;

  // Layer 10 (M3+): Stratospheric entry bow-shock plasma-sheath hiss (185..80 km, >1.2 km/s)
  private bowBp1: BiquadFilterNode | null = null;
  private bowBp2: BiquadFilterNode | null = null;
  private bowGain: GainNode | null = null;

  // Layer 11 (M3+): 100 km storm-cyclone vortex proximity sub-bass wall roar (<175 km)
  private vortexBp: BiquadFilterNode | null = null;
  private vortexPanner: StereoPannerNode | null = null;
  private vortexGain: GainNode | null = null;

  // Layer 12 (M3+): Liquid metallic hydrogen geomagnetic dynamo hum (< -12,000 km)
  private dynamoGain: GainNode | null = null;

  // Layer 13 (M4/M5): UAP proximity electromagnetic bus interference & dead-air static
  private emiHumGain: GainNode | null = null;
  private emiHissGain: GainNode | null = null;

  // Layer 14 (M5): Directional atmospheric leviathan sub-harmonic infrasound (21-32 + 44 Hz)
  private levOscSub: OscillatorNode | null = null;
  private levOscBeat: OscillatorNode | null = null;
  private levOscHarm: OscillatorNode | null = null;
  private levLp: BiquadFilterNode | null = null;
  private levPanner: StereoPannerNode | null = null;
  private levGain: GainNode | null = null;

  // Layer 15 (M5): Abyssal Origin non-musical crystalline stillness sub-resonance
  private originGain: GainNode | null = null;
  private hullSatCurve: Float32Array<ArrayBuffer> | null = null;

  // Lifecycle tracking for leak-free disposal
  private persistentSources: AudioScheduledSourceNode[] = [];
  private persistentNodes: AudioNode[] = [];
  private transientVoices = new Set<TransientVoice>();

  // Edge detection, smoothed derivatives & stochastic event timers
  private prevCorePower = 1.0;
  private prevImploded = false;
  private prevThrottleNotch = 8;
  private prevMapZoom = 0.0;
  private prevLogbookOpen = false;
  private prevBookPageTurnSeq = 0;
  private prevIntegrityStep = 22;
  private prevAltKm = 230600;
  private prevCloudDensity = 0.0;
  private prevHullStrikeHigh = false;
  private prevBeaconChirpHigh = false;
  private prevBeaconScan = 0.0;
  private beaconConfirmLatched = false;
  private smoothedCloudRate = 0.0;
  private smoothedAngSpeed = 0.0;
  private flashChargeBoost = 0.0;
  private edgeInitialized = false;
  private creakCooldown = 2.2;
  private warningPulseCooldown = 0.6;
  private hailCooldown = 0.2;
  private staticCooldown = 0.15;
  private throttleTickCooldown = 0.0;
  private mapRelayCooldown = 0.0;
  private thermalTickCooldown = 0.9;
  private cloudWhooshCooldown = 0.0;
  private hullStrikeCooldown = 0.0;
  private rebootRelayCooldown = 0.0;
  private beaconChirpCooldown = 0.0;
  private fskTickCooldown = 0.0;
  private emiCrackleCooldown = 0.2;
  private radioBurstCooldown = 1.2;

  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) return;

      let ctx: AudioContext;
      try {
        ctx = new AudioCtxCtor({ latencyHint: 'interactive' });
      } catch {
        ctx = new AudioCtxCtor();
      }
      this.ctx = ctx;
      this.buildGraph(ctx);

      ctx.onstatechange = () => {
        if (this.disposed || !this.ctx) return;
        if (this.ctx.state === 'running' && this.fadeStartTime === null) {
          this.fadeStartTime = this.ctx.currentTime;
        }
      };

      if (ctx.state === 'running') {
        this.fadeStartTime = ctx.currentTime;
      }
      this.unlocked = true;
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx
        .resume()
        .then(() => {
          if (!this.disposed && this.ctx && this.ctx.state === 'running' && this.fadeStartTime === null) {
            this.fadeStartTime = this.ctx.currentTime;
          }
        })
        .catch(() => {
          // Will retry on next user gesture
        });
    }
  }

  isUnlocked(): boolean {
    return this.unlocked && this.ctx !== null && this.ctx.state === 'running';
  }

  setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    if (this.ctx && this.masterGain && this.ctx.state === 'running') {
      const now = this.ctx.currentTime;
      const target = this.muted ? 0 : this.computeFadeEnvelope(now);
      this.masterGain.gain.setTargetAtTime(safeGain(target, 1.0), now, 0.045);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private computeFadeEnvelope(now: number): number {
    if (this.fadeStartTime === null) return 0;
    const elapsed = Math.max(0, now - this.fadeStartTime);
    const t = clamp(elapsed / FADE_IN_SECONDS, 0, 1);
    // Smoothstep S-curve for an unhurried, breath-like fade-in over ~1.8s
    return t * t * (3 - 2 * t);
  }

  private createLoopedBufferSource(ctx: AudioContext, buffer: AudioBuffer, offsetSec: number): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const startOffset = buffer.duration > 0.2 ? offsetSec % buffer.duration : 0;
    src.start(ctx.currentTime, startOffset);
    this.persistentSources.push(src);
    this.persistentNodes.push(src);
    return src;
  }

  private createLfo(ctx: AudioContext, freqHz: number, depth: number, target: AudioParam): void {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(clamp(safeFinite(freqHz, 0.2), 0.01, 40), ctx.currentTime);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(safeFinite(depth, 0), ctx.currentTime);
    osc.connect(gain);
    gain.connect(target);
    osc.start(ctx.currentTime);
    this.persistentSources.push(osc);
    this.persistentNodes.push(osc, gain);
  }

  private buildGraph(ctx: AudioContext): void {
    const now = ctx.currentTime;
    const buffers = createSharedNoiseBuffers(ctx);
    this.buffers = buffers;

    // -------------------------------------------------------------------------
    // Master Bus & Dynamics Protection
    // -------------------------------------------------------------------------
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0, now);
    masterGain.connect(ctx.destination);
    this.masterGain = masterGain;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-10.0, now);
    compressor.knee.setValueAtTime(14.0, now);
    compressor.ratio.setValueAtTime(4.0, now);
    compressor.attack.setValueAtTime(0.006, now);
    compressor.release.setValueAtTime(0.18, now);
    compressor.connect(masterGain);
    this.compressor = compressor;

    const worldBus = ctx.createGain();
    worldBus.gain.setValueAtTime(1.0, now);
    worldBus.connect(compressor);
    this.worldBus = worldBus;

    const implosionBus = ctx.createGain();
    implosionBus.gain.setValueAtTime(1.0, now);
    implosionBus.connect(compressor);
    this.implosionBus = implosionBus;

    // Diffuse darkened cloud-chasm reverb bus feeding worldBus
    const reverbSend = ctx.createGain();
    reverbSend.gain.setValueAtTime(1.0, now);
    const convolver = ctx.createConvolver();
    convolver.buffer = buffers.reverbIR;
    const reverbReturn = ctx.createGain();
    reverbReturn.gain.setValueAtTime(0.42, now);
    reverbSend.connect(convolver);
    convolver.connect(reverbReturn);
    reverbReturn.connect(worldBus);
    this.reverbSend = reverbSend;

    this.persistentNodes.push(
      masterGain,
      compressor,
      worldBus,
      implosionBus,
      reverbSend,
      convolver,
      reverbReturn
    );

    // Initialize realistic speed-of-sound thunder synthesizer
    this.thunderSynth = new ThunderSynth(ctx, worldBus, buffers, reverbSend);

    // -------------------------------------------------------------------------
    // LAYER 1: Spherical Glass-Bubble Aerodynamic Wind Rush
    // -------------------------------------------------------------------------
    // 1A. Stratospheric high-altitude airy whistle (stereo split detuned bandpass)
    const whistleSrc = this.createLoopedBufferSource(ctx, buffers.pink, 0.35);
    const whistleSplit = ctx.createChannelSplitter(2);
    const whistleL = ctx.createBiquadFilter();
    whistleL.type = 'bandpass';
    whistleL.Q.setValueAtTime(4.2, now);
    whistleL.frequency.setValueAtTime(680, now);
    const whistleR = ctx.createBiquadFilter();
    whistleR.type = 'bandpass';
    whistleR.Q.setValueAtTime(4.5, now);
    whistleR.frequency.setValueAtTime(755, now);
    const whistleMerge = ctx.createChannelMerger(2);
    const whistleGain = ctx.createGain();
    whistleGain.gain.setValueAtTime(0, now);

    whistleSrc.connect(whistleSplit);
    whistleSplit.connect(whistleL, 0);
    whistleSplit.connect(whistleR, 1);
    whistleL.connect(whistleMerge, 0, 0);
    whistleR.connect(whistleMerge, 0, 1);
    whistleMerge.connect(whistleGain);
    whistleGain.connect(worldBus);

    this.createLfo(ctx, 0.13, 125, whistleL.frequency);
    this.createLfo(ctx, 0.19, 140, whistleR.frequency);
    this.windWhistleL = whistleL;
    this.windWhistleR = whistleR;
    this.windWhistleGain = whistleGain;

    // 1B. Mid-band turbulent cloud shear (moving notch + sculpted bandpass)
    const windMidSrc = this.createLoopedBufferSource(ctx, buffers.pink, 2.7);
    const windMidNotch = ctx.createBiquadFilter();
    windMidNotch.type = 'notch';
    windMidNotch.Q.setValueAtTime(1.8, now);
    windMidNotch.frequency.setValueAtTime(520, now);
    const windMidBp = ctx.createBiquadFilter();
    windMidBp.type = 'bandpass';
    windMidBp.Q.setValueAtTime(0.82, now);
    windMidBp.frequency.setValueAtTime(340, now);
    const windMidLp = ctx.createBiquadFilter();
    windMidLp.type = 'lowpass';
    windMidLp.frequency.setValueAtTime(1600, now);
    const windMidGain = ctx.createGain();
    windMidGain.gain.setValueAtTime(0, now);

    windMidSrc.connect(windMidNotch);
    windMidNotch.connect(windMidBp);
    windMidBp.connect(windMidLp);
    windMidLp.connect(windMidGain);
    windMidGain.connect(worldBus);

    this.createLfo(ctx, 0.25, 185, windMidNotch.frequency);
    this.windMidBp = windMidBp;
    this.windMidLp = windMidLp;
    this.windMidGain = windMidGain;

    // 1C. Deep enveloping curved-glass dome roar
    const windLowSrc = this.createLoopedBufferSource(ctx, buffers.brown, 0.9);
    const windLowHp = ctx.createBiquadFilter();
    windLowHp.type = 'highpass';
    windLowHp.frequency.setValueAtTime(22, now);
    const windLowLp = ctx.createBiquadFilter();
    windLowLp.type = 'lowpass';
    windLowLp.Q.setValueAtTime(1.45, now);
    windLowLp.frequency.setValueAtTime(140, now);
    const windLowGain = ctx.createGain();
    windLowGain.gain.setValueAtTime(0, now);

    windLowSrc.connect(windLowHp);
    windLowHp.connect(windLowLp);
    windLowLp.connect(windLowGain);
    windLowGain.connect(worldBus);

    this.createLfo(ctx, 0.31, 32, windLowLp.frequency);
    this.windLowLp = windLowLp;
    this.windLowGain = windLowGain;

    // 1D. Sub-dome turbulence buffeting slaps
    const windBuffetSrc = this.createLoopedBufferSource(ctx, buffers.brown, 4.4);
    const windBuffetLp = ctx.createBiquadFilter();
    windBuffetLp.type = 'lowpass';
    windBuffetLp.Q.setValueAtTime(1.1, now);
    windBuffetLp.frequency.setValueAtTime(76, now);
    const windBuffetGain = ctx.createGain();
    windBuffetGain.gain.setValueAtTime(0, now);

    windBuffetSrc.connect(windBuffetLp);
    windBuffetLp.connect(windBuffetGain);
    windBuffetGain.connect(worldBus);
    this.windBuffetLp = windBuffetLp;
    this.windBuffetGain = windBuffetGain;

    this.persistentNodes.push(
      whistleSplit,
      whistleL,
      whistleR,
      whistleMerge,
      whistleGain,
      windMidNotch,
      windMidBp,
      windMidLp,
      windMidGain,
      windLowHp,
      windLowLp,
      windLowGain,
      windBuffetLp,
      windBuffetGain
    );

    // -------------------------------------------------------------------------
    // LAYER 2: Gravity Core Deep Infrasonic Transformer Hum
    // -------------------------------------------------------------------------
    const coreOscA = ctx.createOscillator();
    coreOscA.type = 'sine';
    coreOscA.frequency.setValueAtTime(38.0, now);

    const coreOscB = ctx.createOscillator();
    coreOscB.type = 'sine';
    coreOscB.frequency.setValueAtTime(38.58, now);
    const coreBGain = ctx.createGain();
    coreBGain.gain.setValueAtTime(0.62, now);

    const coreOscH2 = ctx.createOscillator();
    coreOscH2.type = 'triangle';
    coreOscH2.frequency.setValueAtTime(76.0, now);
    const coreH2Gain = ctx.createGain();
    coreH2Gain.gain.setValueAtTime(0.18, now);

    const coreOscH3 = ctx.createOscillator();
    coreOscH3.type = 'sine';
    coreOscH3.frequency.setValueAtTime(114.0, now);
    const coreH3Gain = ctx.createGain();
    coreH3Gain.gain.setValueAtTime(0.025, now);

    const coreLp = ctx.createBiquadFilter();
    coreLp.type = 'lowpass';
    coreLp.Q.setValueAtTime(0.9, now);
    coreLp.frequency.setValueAtTime(98, now);

    const coreGain = ctx.createGain();
    coreGain.gain.setValueAtTime(0.09, now);

    coreOscA.connect(coreLp);
    coreOscB.connect(coreBGain);
    coreBGain.connect(coreLp);
    coreOscH2.connect(coreH2Gain);
    coreH2Gain.connect(coreLp);
    coreOscH3.connect(coreH3Gain);
    coreH3Gain.connect(coreLp);
    coreLp.connect(coreGain);
    coreGain.connect(worldBus);

    coreOscA.start(now);
    coreOscB.start(now);
    coreOscH2.start(now);
    coreOscH3.start(now);

    this.coreOscA = coreOscA;
    this.coreOscB = coreOscB;
    this.coreOscH2 = coreOscH2;
    this.coreOscH3 = coreOscH3;
    this.coreH2Gain = coreH2Gain;
    this.coreH3Gain = coreH3Gain;
    this.coreLp = coreLp;
    this.coreGain = coreGain;

    this.persistentSources.push(coreOscA, coreOscB, coreOscH2, coreOscH3);
    this.persistentNodes.push(
      coreOscA,
      coreOscB,
      coreBGain,
      coreOscH2,
      coreH2Gain,
      coreOscH3,
      coreH3Gain,
      coreLp,
      coreGain
    );

    // -------------------------------------------------------------------------
    // LAYER 5: Ammonia Rain & Wet Glass Dome Wash
    // -------------------------------------------------------------------------
    const rainSrc = this.createLoopedBufferSource(ctx, buffers.pink, 4.6);
    const rainHp = ctx.createBiquadFilter();
    rainHp.type = 'highpass';
    rainHp.frequency.setValueAtTime(680, now);

    const rainBp = ctx.createBiquadFilter();
    rainBp.type = 'bandpass';
    rainBp.Q.setValueAtTime(1.1, now);
    rainBp.frequency.setValueAtTime(1950, now);

    const rainLp = ctx.createBiquadFilter();
    rainLp.type = 'lowpass';
    rainLp.frequency.setValueAtTime(5200, now);

    const rainHighGain = ctx.createGain();
    rainHighGain.gain.setValueAtTime(0, now);

    // Hollow glass-dome rain interior resonance
    const rainBodyBp = ctx.createBiquadFilter();
    rainBodyBp.type = 'bandpass';
    rainBodyBp.Q.setValueAtTime(1.8, now);
    rainBodyBp.frequency.setValueAtTime(510, now);
    const rainBodyGain = ctx.createGain();
    rainBodyGain.gain.setValueAtTime(0, now);

    rainSrc.connect(rainHp);
    rainHp.connect(rainBp);
    rainBp.connect(rainLp);
    rainLp.connect(rainHighGain);
    rainHighGain.connect(worldBus);

    rainSrc.connect(rainBodyBp);
    rainBodyBp.connect(rainBodyGain);
    rainBodyGain.connect(worldBus);

    this.createLfo(ctx, 5.1, 210, rainBp.frequency);
    this.rainBp = rainBp;
    this.rainHighGain = rainHighGain;
    this.rainBodyGain = rainBodyGain;
    this.persistentNodes.push(rainHp, rainBp, rainLp, rainHighGain, rainBodyBp, rainBodyGain);

    // -------------------------------------------------------------------------
    // LAYER 6: St. Elmo's Fire Delicate Electrostatic Corona Hiss
    // -------------------------------------------------------------------------
    const stElmoSrc = this.createLoopedBufferSource(ctx, buffers.white, 1.8);
    const stElmoHp = ctx.createBiquadFilter();
    stElmoHp.type = 'highpass';
    stElmoHp.frequency.setValueAtTime(3600, now);
    const stElmoBp = ctx.createBiquadFilter();
    stElmoBp.type = 'bandpass';
    stElmoBp.Q.setValueAtTime(2.2, now);
    stElmoBp.frequency.setValueAtTime(5900, now);
    const stElmoGain = ctx.createGain();
    stElmoGain.gain.setValueAtTime(0, now);

    stElmoSrc.connect(stElmoHp);
    stElmoHp.connect(stElmoBp);
    stElmoBp.connect(stElmoGain);
    stElmoGain.connect(worldBus);

    this.createLfo(ctx, 3.2, 850, stElmoBp.frequency);
    this.stElmoGain = stElmoGain;
    this.persistentNodes.push(stElmoHp, stElmoBp, stElmoGain);

    // -------------------------------------------------------------------------
    // LAYER 7A: Directional 360-Degree Mystery Signal Harmonic Pulse
    // -------------------------------------------------------------------------
    const sigOsc1 = ctx.createOscillator();
    sigOsc1.type = 'sine';
    sigOsc1.frequency.setValueAtTime(218.0, now);

    const sigOsc2 = ctx.createOscillator();
    sigOsc2.type = 'sine';
    sigOsc2.frequency.setValueAtTime(327.45, now); // Slightly uncanny non-exact harmonic interval
    const sigOsc2Gain = ctx.createGain();
    sigOsc2Gain.gain.setValueAtTime(0.42, now);

    const sigOsc3 = ctx.createOscillator();
    sigOsc3.type = 'sine';
    sigOsc3.frequency.setValueAtTime(546.2, now);
    const sigOsc3Gain = ctx.createGain();
    sigOsc3Gain.gain.setValueAtTime(0.06, now);

    const sigFilter = ctx.createBiquadFilter();
    sigFilter.type = 'lowpass';
    sigFilter.Q.setValueAtTime(1.5, now);
    sigFilter.frequency.setValueAtTime(980, now);

    const sigGain = ctx.createGain();
    sigGain.gain.setValueAtTime(0, now);

    const sigPanner = ctx.createStereoPanner();
    sigPanner.pan.setValueAtTime(0, now);

    const sigDryGain = ctx.createGain();
    sigDryGain.gain.setValueAtTime(0.62, now);
    const sigWetGain = ctx.createGain();
    sigWetGain.gain.setValueAtTime(0.54, now);

    sigOsc1.connect(sigFilter);
    sigOsc2.connect(sigOsc2Gain);
    sigOsc2Gain.connect(sigFilter);
    sigOsc3.connect(sigOsc3Gain);
    sigOsc3Gain.connect(sigFilter);

    sigFilter.connect(sigGain);
    sigGain.connect(sigPanner);
    sigPanner.connect(sigDryGain);
    sigDryGain.connect(worldBus);
    sigPanner.connect(sigWetGain);
    sigWetGain.connect(reverbSend);

    // Eerie ultra-slow planetary Doppler/plasma drift on fundamental
    this.createLfo(ctx, 0.17, 1.35, sigOsc1.frequency);

    sigOsc1.start(now);
    sigOsc2.start(now);
    sigOsc3.start(now);

    this.sigOsc3Gain = sigOsc3Gain;
    this.sigFilter = sigFilter;
    this.sigGain = sigGain;
    this.sigPanner = sigPanner;
    this.sigWetGain = sigWetGain;

    this.persistentSources.push(sigOsc1, sigOsc2, sigOsc3);
    this.persistentNodes.push(
      sigOsc1,
      sigOsc2,
      sigOsc2Gain,
      sigOsc3,
      sigOsc3Gain,
      sigFilter,
      sigGain,
      sigPanner,
      sigDryGain,
      sigWetGain
    );

    // -------------------------------------------------------------------------
    // LAYER 7B: Deep Abyssal Planetary Infrasound (< 25 km)
    // -------------------------------------------------------------------------
    const abyssOsc1 = ctx.createOscillator();
    abyssOsc1.type = 'sine';
    abyssOsc1.frequency.setValueAtTime(26.5, now);

    const abyssOsc2 = ctx.createOscillator();
    abyssOsc2.type = 'sine';
    abyssOsc2.frequency.setValueAtTime(26.74, now); // Vast 4-second interference breathing
    const abyssOsc2Gain = ctx.createGain();
    abyssOsc2Gain.gain.setValueAtTime(0.7, now);

    const abyssOsc3 = ctx.createOscillator();
    abyssOsc3.type = 'sine';
    abyssOsc3.frequency.setValueAtTime(33.4, now);
    const abyssOsc3Gain = ctx.createGain();
    abyssOsc3Gain.gain.setValueAtTime(0.18, now);

    const abyssNoiseSrc = this.createLoopedBufferSource(ctx, buffers.brown, 6.1);
    const abyssNoiseLp = ctx.createBiquadFilter();
    abyssNoiseLp.type = 'lowpass';
    abyssNoiseLp.Q.setValueAtTime(1.2, now);
    abyssNoiseLp.frequency.setValueAtTime(40, now);
    const abyssNoiseGain = ctx.createGain();
    abyssNoiseGain.gain.setValueAtTime(0.38, now);

    const abyssGain = ctx.createGain();
    abyssGain.gain.setValueAtTime(0, now);

    abyssOsc1.connect(abyssGain);
    abyssOsc2.connect(abyssOsc2Gain);
    abyssOsc2Gain.connect(abyssGain);
    abyssOsc3.connect(abyssOsc3Gain);
    abyssOsc3Gain.connect(abyssGain);
    abyssNoiseSrc.connect(abyssNoiseLp);
    abyssNoiseLp.connect(abyssNoiseGain);
    abyssNoiseGain.connect(abyssGain);
    abyssGain.connect(worldBus);

    // Tectonic pressure sway between ~24..31 Hz
    this.createLfo(ctx, 0.068, 3.6, abyssOsc1.frequency);

    abyssOsc1.start(now);
    abyssOsc2.start(now);
    abyssOsc3.start(now);

    this.abyssOsc3Gain = abyssOsc3Gain;
    this.abyssGain = abyssGain;

    this.persistentSources.push(abyssOsc1, abyssOsc2, abyssOsc3);
    this.persistentNodes.push(
      abyssOsc1,
      abyssOsc2,
      abyssOsc2Gain,
      abyssOsc3,
      abyssOsc3Gain,
      abyssNoiseLp,
      abyssNoiseGain,
      abyssGain
    );

    // -------------------------------------------------------------------------
    // LAYER 8 (M2.5): 6-DOF Gravity Thruster Burn & Match-Velocity Counter-Burn
    // -------------------------------------------------------------------------
    const thrusterOsc1 = ctx.createOscillator();
    thrusterOsc1.type = 'triangle';
    thrusterOsc1.frequency.setValueAtTime(62.0, now);

    const thrusterOsc2 = ctx.createOscillator();
    thrusterOsc2.type = 'sine';
    thrusterOsc2.frequency.setValueAtTime(92.8, now);
    const thrusterOsc2Gain = ctx.createGain();
    thrusterOsc2Gain.gain.setValueAtTime(0.46, now);

    const thrusterNoiseSrc = this.createLoopedBufferSource(ctx, buffers.brown, 3.15);
    const thrusterNoiseBp = ctx.createBiquadFilter();
    thrusterNoiseBp.type = 'bandpass';
    thrusterNoiseBp.Q.setValueAtTime(1.55, now);
    thrusterNoiseBp.frequency.setValueAtTime(72.0, now);
    const thrusterNoiseGain = ctx.createGain();
    thrusterNoiseGain.gain.setValueAtTime(0.38, now);

    const thrusterLp = ctx.createBiquadFilter();
    thrusterLp.type = 'lowpass';
    thrusterLp.Q.setValueAtTime(1.12, now);
    thrusterLp.frequency.setValueAtTime(135.0, now);

    const thrusterPanner = ctx.createStereoPanner();
    thrusterPanner.pan.setValueAtTime(0, now);

    const thrusterGain = ctx.createGain();
    thrusterGain.gain.setValueAtTime(0, now);

    thrusterOsc1.connect(thrusterLp);
    thrusterOsc2.connect(thrusterOsc2Gain);
    thrusterOsc2Gain.connect(thrusterLp);
    thrusterNoiseSrc.connect(thrusterNoiseBp);
    thrusterNoiseBp.connect(thrusterNoiseGain);
    thrusterNoiseGain.connect(thrusterLp);
    thrusterLp.connect(thrusterPanner);
    thrusterPanner.connect(thrusterGain);
    thrusterGain.connect(worldBus);

    // Subtle slow field-coil phase breathe
    this.createLfo(ctx, 1.85, 1.4, thrusterOsc2.frequency);

    thrusterOsc1.start(now);
    thrusterOsc2.start(now);

    this.thrusterOsc1 = thrusterOsc1;
    this.thrusterOsc2 = thrusterOsc2;
    this.thrusterOsc2Gain = thrusterOsc2Gain;
    this.thrusterNoiseBp = thrusterNoiseBp;
    this.thrusterLp = thrusterLp;
    this.thrusterPanner = thrusterPanner;
    this.thrusterGain = thrusterGain;

    this.persistentSources.push(thrusterOsc1, thrusterOsc2);
    this.persistentNodes.push(
      thrusterOsc1,
      thrusterOsc2,
      thrusterOsc2Gain,
      thrusterNoiseBp,
      thrusterNoiseGain,
      thrusterLp,
      thrusterPanner,
      thrusterGain
    );

    // -------------------------------------------------------------------------
    // LAYER 9A (M3+): Sealed Pressurized Cabin Micro-Life Circulation Floor
    // -------------------------------------------------------------------------
    const cabinSrc = this.createLoopedBufferSource(ctx, buffers.pink, 1.15);
    const cabinHp = ctx.createBiquadFilter();
    cabinHp.type = 'highpass';
    cabinHp.frequency.setValueAtTime(165, now);
    const cabinBp = ctx.createBiquadFilter();
    cabinBp.type = 'bandpass';
    cabinBp.Q.setValueAtTime(1.35, now);
    cabinBp.frequency.setValueAtTime(270, now);
    const cabinLp = ctx.createBiquadFilter();
    cabinLp.type = 'lowpass';
    cabinLp.frequency.setValueAtTime(420, now);
    const cabinGain = ctx.createGain();
    cabinGain.gain.setValueAtTime(0, now);

    cabinSrc.connect(cabinHp);
    cabinHp.connect(cabinBp);
    cabinBp.connect(cabinLp);
    cabinLp.connect(cabinGain);
    cabinGain.connect(worldBus);

    this.createLfo(ctx, 0.09, 28, cabinBp.frequency);
    this.cabinGain = cabinGain;
    this.persistentNodes.push(cabinHp, cabinBp, cabinLp, cabinGain);

    // -------------------------------------------------------------------------
    // LAYER 9B (M3+): 6-DOF Attitude Gyro / Magnetic-Torque Whir
    // -------------------------------------------------------------------------
    const gyroNoiseSrc = this.createLoopedBufferSource(ctx, buffers.pink, 5.35);
    const gyroBp = ctx.createBiquadFilter();
    gyroBp.type = 'bandpass';
    gyroBp.Q.setValueAtTime(5.2, now);
    gyroBp.frequency.setValueAtTime(112, now);
    const gyroNoiseMix = ctx.createGain();
    gyroNoiseMix.gain.setValueAtTime(0.65, now);

    const gyroOsc = ctx.createOscillator();
    gyroOsc.type = 'sine';
    gyroOsc.frequency.setValueAtTime(112, now);

    const gyroOscSub = ctx.createOscillator();
    gyroOscSub.type = 'triangle';
    gyroOscSub.frequency.setValueAtTime(56, now);
    const gyroSubMix = ctx.createGain();
    gyroSubMix.gain.setValueAtTime(0.34, now);

    const gyroToneLp = ctx.createBiquadFilter();
    gyroToneLp.type = 'lowpass';
    gyroToneLp.frequency.setValueAtTime(235, now);
    const gyroToneMix = ctx.createGain();
    gyroToneMix.gain.setValueAtTime(0.46, now);

    const gyroPanner = ctx.createStereoPanner();
    gyroPanner.pan.setValueAtTime(0, now);

    const gyroGain = ctx.createGain();
    gyroGain.gain.setValueAtTime(0, now);

    gyroNoiseSrc.connect(gyroBp);
    gyroBp.connect(gyroNoiseMix);
    gyroNoiseMix.connect(gyroPanner);

    gyroOsc.connect(gyroToneLp);
    gyroOscSub.connect(gyroSubMix);
    gyroSubMix.connect(gyroToneLp);
    gyroToneLp.connect(gyroToneMix);
    gyroToneMix.connect(gyroPanner);

    gyroPanner.connect(gyroGain);
    gyroGain.connect(worldBus);

    gyroOsc.start(now);
    gyroOscSub.start(now);

    this.gyroBp = gyroBp;
    this.gyroOsc = gyroOsc;
    this.gyroOscSub = gyroOscSub;
    this.gyroPanner = gyroPanner;
    this.gyroGain = gyroGain;

    this.persistentSources.push(gyroOsc, gyroOscSub);
    this.persistentNodes.push(
      gyroBp,
      gyroNoiseMix,
      gyroOsc,
      gyroOscSub,
      gyroSubMix,
      gyroToneLp,
      gyroToneMix,
      gyroPanner,
      gyroGain
    );

    // -------------------------------------------------------------------------
    // LAYER 10 (M3+): Stratospheric Entry Bow-Shock Plasma-Sheath Hiss
    // -------------------------------------------------------------------------
    const bowSrc = this.createLoopedBufferSource(ctx, buffers.pink, 3.65);
    const bowHp = ctx.createBiquadFilter();
    bowHp.type = 'highpass';
    bowHp.frequency.setValueAtTime(950, now);

    const bowBp1 = ctx.createBiquadFilter();
    bowBp1.type = 'bandpass';
    bowBp1.Q.setValueAtTime(3.6, now);
    bowBp1.frequency.setValueAtTime(1650, now);

    const bowBp2 = ctx.createBiquadFilter();
    bowBp2.type = 'bandpass';
    bowBp2.Q.setValueAtTime(4.8, now);
    bowBp2.frequency.setValueAtTime(2340, now);
    const bowBp2Mix = ctx.createGain();
    bowBp2Mix.gain.setValueAtTime(0.44, now);

    const bowGain = ctx.createGain();
    bowGain.gain.setValueAtTime(0, now);

    bowSrc.connect(bowHp);
    bowHp.connect(bowBp1);
    bowHp.connect(bowBp2);
    bowBp1.connect(bowGain);
    bowBp2.connect(bowBp2Mix);
    bowBp2Mix.connect(bowGain);
    bowGain.connect(worldBus);

    this.createLfo(ctx, 0.43, 145, bowBp2.frequency);
    this.bowBp1 = bowBp1;
    this.bowBp2 = bowBp2;
    this.bowGain = bowGain;
    this.persistentNodes.push(bowHp, bowBp1, bowBp2, bowBp2Mix, bowGain);

    // -------------------------------------------------------------------------
    // LAYER 11 (M3+): 100 km Storm-Cyclone Vortex Proximity Sub-Bass Wall Roar
    // -------------------------------------------------------------------------
    const vortexSrc = this.createLoopedBufferSource(ctx, buffers.brown, 2.05);
    const vortexHp = ctx.createBiquadFilter();
    vortexHp.type = 'highpass';
    vortexHp.frequency.setValueAtTime(32, now);

    const vortexBp = ctx.createBiquadFilter();
    vortexBp.type = 'bandpass';
    vortexBp.Q.setValueAtTime(1.25, now);
    vortexBp.frequency.setValueAtTime(68, now);

    const vortexLp = ctx.createBiquadFilter();
    vortexLp.type = 'lowpass';
    vortexLp.frequency.setValueAtTime(145, now);

    const vortexPanner = ctx.createStereoPanner();
    vortexPanner.pan.setValueAtTime(0, now);

    const vortexGain = ctx.createGain();
    vortexGain.gain.setValueAtTime(0, now);

    vortexSrc.connect(vortexHp);
    vortexHp.connect(vortexBp);
    vortexBp.connect(vortexLp);
    vortexLp.connect(vortexPanner);
    vortexPanner.connect(vortexGain);
    vortexGain.connect(worldBus);

    // Slow cyclonic Doppler swell + 0.18 Hz 3D eyewall stereo rotation
    this.createLfo(ctx, 0.23, 16, vortexBp.frequency);
    this.createLfo(ctx, 0.18, 0.38, vortexPanner.pan);

    this.vortexBp = vortexBp;
    this.vortexPanner = vortexPanner;
    this.vortexGain = vortexGain;
    this.persistentNodes.push(vortexHp, vortexBp, vortexLp, vortexPanner, vortexGain);

    // -------------------------------------------------------------------------
    // LAYER 12 (M3+): Liquid Metallic Hydrogen Geomagnetic Dynamo Hum (< -12,000 km)
    // -------------------------------------------------------------------------
    const dynamoOsc1 = ctx.createOscillator();
    dynamoOsc1.type = 'sine';
    dynamoOsc1.frequency.setValueAtTime(61.5, now);

    const dynamoOsc1Beat = ctx.createOscillator();
    dynamoOsc1Beat.type = 'sine';
    dynamoOsc1Beat.frequency.setValueAtTime(61.82, now);
    const dynamoBeatMix = ctx.createGain();
    dynamoBeatMix.gain.setValueAtTime(0.65, now);

    const dynamoOsc2 = ctx.createOscillator();
    dynamoOsc2.type = 'triangle';
    dynamoOsc2.frequency.setValueAtTime(92.6, now);
    const dynamoOsc2Mix = ctx.createGain();
    dynamoOsc2Mix.gain.setValueAtTime(0.38, now);

    const dynamoLp = ctx.createBiquadFilter();
    dynamoLp.type = 'lowpass';
    dynamoLp.Q.setValueAtTime(1.55, now);
    dynamoLp.frequency.setValueAtTime(155, now);

    const dynamoGain = ctx.createGain();
    dynamoGain.gain.setValueAtTime(0, now);

    const dynamoWet = ctx.createGain();
    dynamoWet.gain.setValueAtTime(0.28, now);

    dynamoOsc1.connect(dynamoLp);
    dynamoOsc1Beat.connect(dynamoBeatMix);
    dynamoBeatMix.connect(dynamoLp);
    dynamoOsc2.connect(dynamoOsc2Mix);
    dynamoOsc2Mix.connect(dynamoLp);
    dynamoLp.connect(dynamoGain);
    dynamoGain.connect(worldBus);
    dynamoGain.connect(dynamoWet);
    dynamoWet.connect(reverbSend);

    this.createLfo(ctx, 0.085, 20, dynamoLp.frequency);

    dynamoOsc1.start(now);
    dynamoOsc1Beat.start(now);
    dynamoOsc2.start(now);

    this.dynamoGain = dynamoGain;
    this.persistentSources.push(dynamoOsc1, dynamoOsc1Beat, dynamoOsc2);
    this.persistentNodes.push(
      dynamoOsc1,
      dynamoOsc1Beat,
      dynamoBeatMix,
      dynamoOsc2,
      dynamoOsc2Mix,
      dynamoLp,
      dynamoGain,
      dynamoWet
    );

    this.hullSatCurve = createSoftClipCurve(2.3);

    // -------------------------------------------------------------------------
    // LAYER 13 (M4/M5): UAP Proximity Electromagnetic Bus Interference & Static
    // -------------------------------------------------------------------------
    const emiOsc1 = ctx.createOscillator();
    emiOsc1.type = 'triangle';
    emiOsc1.frequency.setValueAtTime(118.0, now);

    const emiOscBeat = ctx.createOscillator();
    emiOscBeat.type = 'sine';
    emiOscBeat.frequency.setValueAtTime(118.45, now);
    const emiBeatMix = ctx.createGain();
    emiBeatMix.gain.setValueAtTime(0.38, now);

    const emiOsc2 = ctx.createOscillator();
    emiOsc2.type = 'sine';
    emiOsc2.frequency.setValueAtTime(236.0, now);
    const emiOsc2Mix = ctx.createGain();
    emiOsc2Mix.gain.setValueAtTime(0.52, now);

    const emiHumLp = ctx.createBiquadFilter();
    emiHumLp.type = 'lowpass';
    emiHumLp.Q.setValueAtTime(1.8, now);
    emiHumLp.frequency.setValueAtTime(310, now);

    const emiHumGain = ctx.createGain();
    emiHumGain.gain.setValueAtTime(0, now);

    emiOsc1.connect(emiHumLp);
    emiOscBeat.connect(emiBeatMix);
    emiBeatMix.connect(emiHumLp);
    emiOsc2.connect(emiOsc2Mix);
    emiOsc2Mix.connect(emiHumLp);
    emiHumLp.connect(emiHumGain);
    emiHumGain.connect(worldBus);

    emiOsc1.start(now);
    emiOscBeat.start(now);
    emiOsc2.start(now);

    const emiHissSrc = this.createLoopedBufferSource(ctx, buffers.white, 2.95);
    const emiHissHp = ctx.createBiquadFilter();
    emiHissHp.type = 'highpass';
    emiHissHp.frequency.setValueAtTime(2800, now);
    const emiHissBp = ctx.createBiquadFilter();
    emiHissBp.type = 'bandpass';
    emiHissBp.Q.setValueAtTime(1.65, now);
    emiHissBp.frequency.setValueAtTime(4150, now);
    const emiHissGain = ctx.createGain();
    emiHissGain.gain.setValueAtTime(0, now);

    emiHissSrc.connect(emiHissHp);
    emiHissHp.connect(emiHissBp);
    emiHissBp.connect(emiHissGain);
    emiHissGain.connect(worldBus);

    this.createLfo(ctx, 0.63, 580, emiHissBp.frequency);

    this.emiHumGain = emiHumGain;
    this.emiHissGain = emiHissGain;
    this.persistentSources.push(emiOsc1, emiOscBeat, emiOsc2);
    this.persistentNodes.push(
      emiOsc1,
      emiOscBeat,
      emiBeatMix,
      emiOsc2,
      emiOsc2Mix,
      emiHumLp,
      emiHumGain,
      emiHissHp,
      emiHissBp,
      emiHissGain
    );

    // -------------------------------------------------------------------------
    // LAYER 14 (M5): Directional Atmospheric Leviathan Infrasound (21-32 + 44 Hz)
    // -------------------------------------------------------------------------
    const levOscSub = ctx.createOscillator();
    levOscSub.type = 'sine';
    levOscSub.frequency.setValueAtTime(25.0, now);

    const levOscBeat = ctx.createOscillator();
    levOscBeat.type = 'sine';
    levOscBeat.frequency.setValueAtTime(25.55, now);
    const levBeatMix = ctx.createGain();
    levBeatMix.gain.setValueAtTime(0.68, now);

    const levOscHarm = ctx.createOscillator();
    levOscHarm.type = 'triangle';
    levOscHarm.frequency.setValueAtTime(44.0, now);
    const levHarmMix = ctx.createGain();
    levHarmMix.gain.setValueAtTime(0.42, now);

    const levFluidSrc = this.createLoopedBufferSource(ctx, buffers.brown, 7.1);
    const levFluidBp = ctx.createBiquadFilter();
    levFluidBp.type = 'bandpass';
    levFluidBp.Q.setValueAtTime(1.85, now);
    levFluidBp.frequency.setValueAtTime(38.0, now);
    const levFluidMix = ctx.createGain();
    levFluidMix.gain.setValueAtTime(0.55, now);

    const levLp = ctx.createBiquadFilter();
    levLp.type = 'lowpass';
    levLp.Q.setValueAtTime(1.35, now);
    levLp.frequency.setValueAtTime(84.0, now);

    const levPanner = ctx.createStereoPanner();
    levPanner.pan.setValueAtTime(0, now);

    const levGain = ctx.createGain();
    levGain.gain.setValueAtTime(0, now);

    const levWet = ctx.createGain();
    levWet.gain.setValueAtTime(0.38, now);

    levOscSub.connect(levLp);
    levOscBeat.connect(levBeatMix);
    levBeatMix.connect(levLp);
    levOscHarm.connect(levHarmMix);
    levHarmMix.connect(levLp);
    levFluidSrc.connect(levFluidBp);
    levFluidBp.connect(levFluidMix);
    levFluidMix.connect(levLp);

    levLp.connect(levPanner);
    levPanner.connect(levGain);
    levGain.connect(worldBus);
    levGain.connect(levWet);
    levWet.connect(reverbSend);

    levOscSub.start(now);
    levOscBeat.start(now);
    levOscHarm.start(now);

    this.levOscSub = levOscSub;
    this.levOscBeat = levOscBeat;
    this.levOscHarm = levOscHarm;
    this.levLp = levLp;
    this.levPanner = levPanner;
    this.levGain = levGain;

    this.persistentSources.push(levOscSub, levOscBeat, levOscHarm);
    this.persistentNodes.push(
      levOscSub,
      levOscBeat,
      levBeatMix,
      levOscHarm,
      levHarmMix,
      levFluidBp,
      levFluidMix,
      levLp,
      levPanner,
      levGain,
      levWet
    );

    // -------------------------------------------------------------------------
    // LAYER 15 (M5): Abyssal Origin Non-Musical Crystalline Sub-Resonance
    // -------------------------------------------------------------------------
    const originOsc1 = ctx.createOscillator();
    originOsc1.type = 'sine';
    originOsc1.frequency.setValueAtTime(38.0, now);

    const originOsc2 = ctx.createOscillator();
    originOsc2.type = 'sine';
    originOsc2.frequency.setValueAtTime(114.2, now);
    const originOsc2Mix = ctx.createGain();
    originOsc2Mix.gain.setValueAtTime(0.46, now);

    const originOsc3 = ctx.createOscillator();
    originOsc3.type = 'sine';
    originOsc3.frequency.setValueAtTime(287.0, now);
    const originOsc3Mix = ctx.createGain();
    originOsc3Mix.gain.setValueAtTime(0.22, now);

    const originOsc3Beat = ctx.createOscillator();
    originOsc3Beat.type = 'sine';
    originOsc3Beat.frequency.setValueAtTime(287.34, now);
    const originOsc3BeatMix = ctx.createGain();
    originOsc3BeatMix.gain.setValueAtTime(0.16, now);

    const originLp = ctx.createBiquadFilter();
    originLp.type = 'lowpass';
    originLp.Q.setValueAtTime(1.2, now);
    originLp.frequency.setValueAtTime(460, now);

    const originGain = ctx.createGain();
    originGain.gain.setValueAtTime(0, now);

    const originWet = ctx.createGain();
    originWet.gain.setValueAtTime(0.55, now);

    originOsc1.connect(originLp);
    originOsc2.connect(originOsc2Mix);
    originOsc2Mix.connect(originLp);
    originOsc3.connect(originOsc3Mix);
    originOsc3Mix.connect(originLp);
    originOsc3Beat.connect(originOsc3BeatMix);
    originOsc3BeatMix.connect(originLp);
    originLp.connect(originGain);
    originGain.connect(worldBus);
    originGain.connect(originWet);
    originWet.connect(reverbSend);

    originOsc1.start(now);
    originOsc2.start(now);
    originOsc3.start(now);
    originOsc3Beat.start(now);

    this.originGain = originGain;
    this.persistentSources.push(originOsc1, originOsc2, originOsc3, originOsc3Beat);
    this.persistentNodes.push(
      originOsc1,
      originOsc2,
      originOsc2Mix,
      originOsc3,
      originOsc3Mix,
      originOsc3Beat,
      originOsc3BeatMix,
      originLp,
      originGain,
      originWet
    );
  }

  update(telemetry: ShipTelemetry, camRight: Vec3, camForward: Vec3): void {
    if (this.disposed) return;

    const corePower = clamp(safeFinite(telemetry.gravityCorePower, 1.0), 0, 1);
    const imploded = Boolean(telemetry.pressure?.imploded);
    const throttleNotch = quantizeThrottleNotch(telemetry.throttle);
    const mapZoom = clamp(safeFinite(telemetry.mapZoom, 0), 0, 1);
    const logbookOpen = Boolean(telemetry.logbookOpen);
    const bookPageTurnSeq = Math.max(0, Math.floor(safeFinite(telemetry.bookPageTurnSeq, 0)));
    const integrity = clamp(safeFinite(telemetry.pressure?.integrity, 1), 0, 1);
    const integrityStep = quantizeIntegrityStep(integrity);
    const altKm = safeFinite(telemetry.altKm, 100);
    const cloudDensity = clamp(safeFinite(telemetry.localCloudDensity, 0), 0, 1);
    const blackoutFlash = clamp(safeFinite(telemetry.blackoutFlash, 0), 0, 1);
    const beaconChirpPulse = clamp(safeFinite(telemetry.beaconChirpPulse, 0), 0, 1);
    const beaconScanProgress = clamp(safeFinite(telemetry.beaconScanProgress, 0), 0, 1);

    if (!this.ctx || !this.unlocked || this.ctx.state !== 'running') {
      // Keep edge trackers in sync so unlocking mid-flight causes no spurious triggers.
      this.prevCorePower = corePower;
      this.prevImploded = imploded;
      this.prevThrottleNotch = throttleNotch;
      this.prevMapZoom = mapZoom;
      this.prevLogbookOpen = logbookOpen;
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.prevIntegrityStep = integrityStep;
      this.prevAltKm = altKm;
      this.prevCloudDensity = cloudDensity;
      this.prevHullStrikeHigh = blackoutFlash > 0.45;
      this.prevBeaconChirpHigh = beaconChirpPulse > 0.5;
      this.prevBeaconScan = beaconScanProgress;
      this.beaconConfirmLatched = beaconScanProgress >= 0.98;
      this.smoothedCloudRate = 0;
      this.edgeInitialized = true;
      return;
    }

    const ctx = this.ctx;
    const now = ctx.currentTime;
    if (this.fadeStartTime === null) {
      this.fadeStartTime = now;
    }

    const dt = clamp(safeFinite(telemetry.dt, 1 / 60), 0, 0.1);
    const t = safeFinite(telemetry.time, now);

    // Master smooth unlock fade-in (0 -> 1 over ~1.8s) + mute control
    if (this.masterGain) {
      const targetMaster = this.muted ? 0 : this.computeFadeEnvelope(now);
      this.masterGain.gain.setTargetAtTime(safeGain(targetMaster, 1.0), now, 0.055);
    }

    // Initialize edge state cleanly on first active audio frame
    if (!this.edgeInitialized) {
      this.prevCorePower = corePower;
      this.prevImploded = imploded;
      this.prevThrottleNotch = throttleNotch;
      this.prevMapZoom = mapZoom;
      this.prevLogbookOpen = logbookOpen;
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.prevIntegrityStep = integrityStep;
      this.prevAltKm = altKm;
      this.prevCloudDensity = cloudDensity;
      this.prevHullStrikeHigh = blackoutFlash > 0.45;
      this.prevBeaconChirpHigh = beaconChirpPulse > 0.5;
      this.prevBeaconScan = beaconScanProgress;
      this.beaconConfirmLatched = beaconScanProgress >= 0.98;
      this.smoothedCloudRate = 0;
      this.edgeInitialized = true;
    }

    // Detect instantaneous preset jumps so derivative/step triggers stay clean
    const presetJumped = Math.abs(altKm - this.prevAltKm) > 18.0 && dt < 0.09;
    this.prevAltKm = altKm;
    if (presetJumped) {
      this.prevCloudDensity = cloudDensity;
      this.smoothedCloudRate = 0;
      this.prevIntegrityStep = integrityStep;
      this.prevThrottleNotch = throttleNotch;
      this.prevBeaconScan = beaconScanProgress;
      this.beaconConfirmLatched = beaconScanProgress >= 0.98;
    }

    // -------------------------------------------------------------------------
    // Implosion Edge Handling (visceral shatter + thud -> immediate total dead silence)
    // -------------------------------------------------------------------------
    if (imploded && !this.prevImploded) {
      this.thunderSynth?.silenceImmediate();
      this.cleanupAllTransients();
      if (this.worldBus) {
        this.worldBus.gain.cancelScheduledValues(now);
        this.worldBus.gain.setTargetAtTime(0.0, now, 0.015);
      }
      this.spawnImplosionCollapse();
    } else if (!imploded && this.prevImploded) {
      // Pilot rebooted to safe depth or orbit — sync discrete state & smoothly restore soundscape
      this.prevThrottleNotch = throttleNotch;
      this.prevMapZoom = mapZoom;
      this.prevLogbookOpen = logbookOpen;
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.prevIntegrityStep = integrityStep;
      this.prevCloudDensity = cloudDensity;
      this.prevHullStrikeHigh = blackoutFlash > 0.45;
      this.prevBeaconChirpHigh = beaconChirpPulse > 0.5;
      this.prevBeaconScan = beaconScanProgress;
      this.beaconConfirmLatched = beaconScanProgress >= 0.98;
      this.smoothedCloudRate = 0;
      if (this.worldBus) {
        this.worldBus.gain.cancelScheduledValues(now);
        this.worldBus.gain.setTargetAtTime(1.0, now, 0.32);
      }
    }
    this.prevImploded = imploded;

    if (imploded) {
      this.prevCorePower = corePower;
      this.prevThrottleNotch = throttleNotch;
      this.prevMapZoom = mapZoom;
      this.prevLogbookOpen = logbookOpen;
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.prevIntegrityStep = integrityStep;
      this.prevCloudDensity = cloudDensity;
      this.prevHullStrikeHigh = blackoutFlash > 0.45;
      this.prevBeaconChirpHigh = beaconChirpPulse > 0.5;
      this.prevBeaconScan = beaconScanProgress;
      this.smoothedCloudRate = 0;
      if (this.worldBus) {
        this.worldBus.gain.setTargetAtTime(0.0, now, 0.02);
      }
      return;
    }

    // Extract & sanitize remaining telemetry parameters
    const speedKmS = Math.max(0, safeFinite(telemetry.speedKmS, 0));
    const turbulence = clamp(safeFinite(telemetry.turbulence, 0), 0, 1);
    const rainRaw = clamp(safeFinite(telemetry.rainIntensity, 0), 0, 1);
    const stElmoRaw = clamp(safeFinite(telemetry.stElmoIntensity, 0), 0, 1);
    const nearFlash = clamp(safeFinite(telemetry.nearFlashStrength, 0), 0, 1);
    const shieldLoad = Math.max(0, safeFinite(telemetry.pressure?.shieldLoad, 0));
    const warningLevel = clamp(safeFinite(telemetry.pressure?.warningLevel, 0), 0, 1);
    const inCalmPocket = Boolean(telemetry.pressure?.inCalmAnomalyPocket);
    const gravityAnomaly = clamp(safeFinite(telemetry.gravityAnomalyStrength, 0), 0, 1);
    const instrumentDistortion = clamp(safeFinite(telemetry.instrumentDistortion, 0), 0, 1);
    const blackoutIntensity = clamp(safeFinite(telemetry.blackoutIntensity, 0), 0, 1);
    const leviathanPulse = clamp(safeFinite(telemetry.leviathanPulse, 0), 0, 1);
    const radioEchoActive = clamp(safeFinite(telemetry.radioEchoActive, 0), 0, 1);

    // Deep anomalous stillness near the -43,500 km Abyssal Origin / calm pocket
    const anomalyQuiet = Math.max(inCalmPocket ? 0.88 : 0.0, clamp(gravityAnomaly * 0.90, 0, 0.92));
    const calmScale = 1.0 - anomalyQuiet;

    // Logarithmic airspeed normalization: 0 hover -> ~0.62 cruise -> ~0.91 max atmo -> ~1.25 high-speed
    const normSpeed = clamp(Math.log1p(speedKmS * 4.5) / Math.log1p(5.0), 0, 1.32);

    // -------------------------------------------------------------------------
    // LAYER 1: Spherical Glass-Bubble Aerodynamic Wind & Supercritical Bathyscaphe Rush
    // -------------------------------------------------------------------------
    // Completely silent in outer space vacuum (altKm > 180 km).
    const atmoFactor = smoothstep(180.0, 88.0, altKm);
    // Below -140 km: gaseous storm transitions smoothly into dense supercritical H2 fluid (<340 Hz conduction)
    const superFluidShift = smoothstep(-140.0, -1800.0, altKm);

    // High-altitude thin stratospheric whistle (peaks 175 -> 90 km, vanishes in supercritical ocean)
    const stratoEntry = smoothstep(180.0, 128.0, altKm) * (1.0 - 0.62 * smoothstep(94.0, 34.0, altKm));
    const whistleEnv =
      atmoFactor *
      (stratoEntry * (0.45 + 0.55 * normSpeed) + (1.0 - stratoEntry) * 0.24 * normSpeed * (1.0 - cloudDensity * 0.55)) *
      (1.0 - 0.96 * superFluidShift) *
      calmScale;

    if (this.windWhistleGain && this.windWhistleL && this.windWhistleR) {
      this.windWhistleGain.gain.setTargetAtTime(safeGain(whistleEnv * 0.145, 0.22), now, 0.16);
      const baseWhistleHz = lerp(560, 1120, clamp(normSpeed * 0.72 + stratoEntry * 0.28, 0, 1));
      this.windWhistleL.frequency.setTargetAtTime(safeFreq(ctx, baseWhistleHz), now, 0.25);
      this.windWhistleR.frequency.setTargetAtTime(safeFreq(ctx, baseWhistleHz * 1.11), now, 0.25);
    }

    // Mid-band turbulent cloud shear -> muffled <310 Hz bathyscaphe fluid conduction below -140 km
    const stormBed = smoothstep(138.0, 74.0, altKm);
    const midEnv =
      atmoFactor *
      (0.18 * stormBed + 0.42 * cloudDensity + 0.34 * turbulence + 0.32 * normSpeed * stormBed + 0.18 * superFluidShift) *
      (1.0 - 0.48 * superFluidShift) *
      calmScale;

    if (this.windMidGain && this.windMidBp && this.windMidLp) {
      this.windMidGain.gain.setTargetAtTime(safeGain(midEnv * 0.24, 0.36), now, 0.14);
      const midCenterHz = lerp(
        lerp(230, 690, clamp(normSpeed * 0.62 + turbulence * 0.38, 0, 1)),
        lerp(135, 225, clamp(normSpeed * 0.65, 0, 1)),
        superFluidShift
      );
      const midLpHz = lerp(1850 * lerp(0.82, 1.15, normSpeed), 305, superFluidShift);
      this.windMidBp.frequency.setTargetAtTime(safeFreq(ctx, midCenterHz), now, 0.18);
      this.windMidLp.frequency.setTargetAtTime(safeFreq(ctx, midLpHz), now, 0.22);
    }

    // Deep curved-glass dome roar & supercritical ocean hull conduction
    const lowEnv =
      atmoFactor *
      (0.22 * stormBed + 0.48 * cloudDensity + 0.38 * turbulence + 0.28 * normSpeed * stormBed + 0.34 * superFluidShift) *
      calmScale;

    if (this.windLowGain && this.windLowLp) {
      this.windLowGain.gain.setTargetAtTime(safeGain(lowEnv * 0.34, 0.48), now, 0.14);
      const lowCutoffHz = lerp(
        lerp(105, 315, clamp(cloudDensity * 0.42 + turbulence * 0.38 + normSpeed * 0.28, 0, 1)),
        lerp(88, 195, clamp(normSpeed * 0.65 + turbulence * 0.35, 0, 1)),
        superFluidShift
      );
      this.windLowLp.Q.setTargetAtTime(lerp(1.45, 1.88, superFluidShift), now, 0.20);
      this.windLowLp.frequency.setTargetAtTime(safeFreq(ctx, lowCutoffHz), now, 0.18);
    }

    // Dynamic organic low-frequency turbulence gust buffeting on the glass dome
    const gustWave =
      0.52 +
      0.26 * Math.sin(t * 1.47 + 0.3) +
      0.16 * Math.sin(t * 3.19 + 1.7) * Math.cos(t * 0.71) +
      0.08 * Math.sin(t * 6.4);
    const buffetEnv =
      atmoFactor *
      clamp(turbulence * 0.85 + cloudDensity * 0.32, 0, 1.15) *
      clamp(gustWave, 0.12, 1.1) *
      calmScale;

    if (this.windBuffetGain && this.windBuffetLp) {
      this.windBuffetGain.gain.setTargetAtTime(safeGain(buffetEnv * 0.36, 0.50), now, 0.10);
      this.windBuffetLp.frequency.setTargetAtTime(
        safeFreq(ctx, lerp(58, 118, clamp(turbulence + gustWave * 0.35, 0, 1))),
        now,
        0.12
      );
    }

    // -------------------------------------------------------------------------
    // LAYER 2: Gravity Core Deep Infrasonic Hum + Hull-Strike Blackout & Reboot
    // -------------------------------------------------------------------------
    // Direct hull-strike lightning detonation on rising edge of blackoutFlash > 0.45
    this.hullStrikeCooldown = Math.max(0, this.hullStrikeCooldown - dt);
    if (!this.prevHullStrikeHigh && blackoutFlash > 0.45 && this.hullStrikeCooldown <= 0) {
      this.prevHullStrikeHigh = true;
      this.hullStrikeCooldown = 1.2;
      this.spawnHullStrikeBlackoutBang();
    } else if (blackoutFlash < 0.25) {
      this.prevHullStrikeHigh = false;
    }

    const coreActive = corePower >= 0.05;
    const prevCoreActive = this.prevCorePower >= 0.05;
    const coreStepUp = corePower - this.prevCorePower;
    this.rebootRelayCooldown = Math.max(0, this.rebootRelayCooldown - dt);

    if (prevCoreActive && !coreActive) {
      this.spawnCorePowerDown();
    } else if (!prevCoreActive && coreActive) {
      this.spawnCoreReboot();
    }

    // Staggered reboot physical relay clacks as core power steps/flickers upward
    if (
      !presetJumped &&
      coreStepUp > 0.12 &&
      this.prevCorePower < 0.92 &&
      this.rebootRelayCooldown <= 0
    ) {
      this.spawnRebootRelayClack(corePower);
      this.rebootRelayCooldown = 0.085;
    }
    this.prevCorePower = corePower;

    if (this.coreGain && this.coreOscA && this.coreOscB && this.coreOscH2 && this.coreOscH3 && this.coreH2Gain && this.coreH3Gain && this.coreLp) {
      if (!coreActive) {
        // Abrupt blackout cut to dead silence
        this.coreGain.gain.setTargetAtTime(0.0, now, 0.015);
      } else {
        const strain = clamp(turbulence * 0.55 + Math.min(shieldLoad, 1.5) * 0.58, 0, 1.25);
        // Grounded ~38 Hz transformer fundamental subtly drooping/straining under high pressure load
        const f0 = 38.0 - Math.min(shieldLoad, 1.45) * 1.35 + turbulence * 1.1;
        const beatHz = 0.58 + strain * 0.82;
        this.coreOscA.frequency.setTargetAtTime(safeFreq(ctx, f0), now, 0.16);
        this.coreOscB.frequency.setTargetAtTime(safeFreq(ctx, f0 + beatHz), now, 0.16);
        this.coreOscH2.frequency.setTargetAtTime(safeFreq(ctx, f0 * 2.0), now, 0.16);
        this.coreOscH3.frequency.setTargetAtTime(safeFreq(ctx, f0 * 3.0), now, 0.16);

        this.coreH2Gain.gain.setTargetAtTime(safeGain(0.16 + strain * 0.16, 0.42), now, 0.18);
        this.coreH3Gain.gain.setTargetAtTime(safeGain(0.02 + Math.max(0, strain - 0.35) * 0.14, 0.22), now, 0.18);
        this.coreLp.frequency.setTargetAtTime(safeFreq(ctx, 94 + strain * 88), now, 0.18);

        const targetCoreGain = (0.095 + strain * 0.092) * corePower;
        this.coreGain.gain.setTargetAtTime(safeGain(targetCoreGain, 0.24), now, 0.12);
      }
    }

    // -------------------------------------------------------------------------
    // LAYER 3: Glass Shell Stress Creaks & Restrained Pressure Warning Pulse
    // -------------------------------------------------------------------------
    const turbStress = atmoFactor * clamp((turbulence - 0.20) / 0.80, 0, 1);
    const loadStress = clamp((shieldLoad - 0.65) / 0.80, 0, 1);
    const dmgStress = clamp(1.0 - integrity, 0, 1);
    const totalStress =
      clamp(Math.max(turbStress * 0.56, loadStress * 0.72, warningLevel * 0.96, dmgStress), 0, 1) * calmScale;

    this.creakCooldown -= dt;
    if (totalStress > 0.06 && this.creakCooldown <= 0) {
      const tickChance = clamp(0.12 + warningLevel * 0.42 + dmgStress * 0.35, 0.12, 0.72);
      if (Math.random() < tickChance && (warningLevel > 0.08 || dmgStress > 0.01)) {
        this.spawnGlassStressTick(Math.max(warningLevel, dmgStress));
      } else {
        this.spawnHullStressCreak(totalStress, warningLevel);
      }
      const minInterval = lerp(4.2, 0.42, totalStress);
      const maxInterval = lerp(8.4, 1.25, totalStress);
      this.creakCooldown = randRange(minInterval, maxInterval);
    }

    // Restrained sonar-like muted hull-pressure double-thump warning pulse
    if (warningLevel > 0.02 && coreActive) {
      this.warningPulseCooldown -= dt;
      if (this.warningPulseCooldown <= 0) {
        this.spawnPressureWarningDoubleThump(warningLevel);
        this.warningPulseCooldown = lerp(2.35, 0.92, warningLevel);
      }
    } else {
      this.warningPulseCooldown = Math.min(this.warningPulseCooldown, 0.45);
    }

    // Integrity-synced crystalline armored-glass fracture-propagation cracks (every ~0.045 drop < 0.98)
    if (!presetJumped && integrityStep < this.prevIntegrityStep) {
      this.prevIntegrityStep = integrityStep;
      this.spawnGlassFractureSnap(clamp(1.0 - integrity, 0.18, 1.0));
    } else if (integrityStep > this.prevIntegrityStep + 1) {
      // Hysteresis recovery if pilot ascends back out of crush depth
      this.prevIntegrityStep = integrityStep - 1;
    }

    // -------------------------------------------------------------------------
    // LAYER 4: Realistic Speed-of-Sound Delayed Thunder
    // -------------------------------------------------------------------------
    const events = telemetry.newLightningEvents;
    if (this.thunderSynth && Array.isArray(events) && events.length > 0) {
      if (events.length <= 3) {
        for (let i = 0; i < events.length; i++) {
          this.thunderSynth.scheduleStrike(events[i], altKm);
        }
      } else {
        // Prioritize closest/strongest strikes if a huge burst arrives in one frame
        const sorted = [...events].sort((a, b) => a.distKm - b.distKm);
        for (let i = 0; i < 3; i++) {
          this.thunderSynth.scheduleStrike(sorted[i], altKm);
        }
      }
    }

    // -------------------------------------------------------------------------
    // LAYER 5: Altitude-Differentiated Ammonia Ice Hail (Layer 1) vs Deep Water Rain (Layer 3)
    // -------------------------------------------------------------------------
    const rain = rainRaw * smoothstep(118.0, 90.0, altKm) * (inCalmPocket ? 0.22 : 1.0);
    // 1.0 in crystalline upper ammonia deck (>20 km) -> 0.0 in warm deep water storms (<-25 km)
    const iceRegime = smoothstep(-25.0, 20.0, altKm);
    const deepWaterRegime = 1.0 - iceRegime;

    if (this.rainHighGain && this.rainBodyGain && this.rainBp) {
      const speedBright = 0.72 + 0.42 * normSpeed;
      const highScale = lerp(0.105, 0.145, iceRegime);
      const bodyScale = lerp(0.075, 0.145, deepWaterRegime);
      this.rainHighGain.gain.setTargetAtTime(safeGain(rain * highScale * speedBright, 0.24), now, 0.14);
      this.rainBodyGain.gain.setTargetAtTime(safeGain(rain * bodyScale, 0.20), now, 0.16);
      const baseRainHz = lerp(
        lerp(980, 1780, clamp(normSpeed * 0.65 + rain * 0.35, 0, 1)),
        lerp(1850, 3350, clamp(normSpeed * 0.7 + rain * 0.3, 0, 1)),
        iceRegime
      );
      this.rainBp.frequency.setTargetAtTime(safeFreq(ctx, baseRainHz), now, 0.18);
    }

    this.hailCooldown -= dt;
    if (rain > 0.06 && this.hailCooldown <= 0) {
      this.spawnHailOrDrop(rain, normSpeed, altKm);
      const torrentRate = 1.0 + 0.45 * deepWaterRegime;
      const rateScale = clamp(rain * (0.62 + 0.72 * normSpeed) * torrentRate, 0.08, 1.85);
      this.hailCooldown = randRange(0.068, 0.31) / rateScale;
    }

    // -------------------------------------------------------------------------
    // LAYER 6: St. Elmo's Fire & Post-Lightning Ozone Charge Buildup
    // -------------------------------------------------------------------------
    if (nearFlash > 0.30) {
      const surge = clamp((nearFlash - 0.25) * 1.35, 0, 1.0);
      this.flashChargeBoost = Math.max(this.flashChargeBoost, surge);
    } else {
      this.flashChargeBoost *= Math.exp(-1.45 * dt);
    }

    const stElmoBase = stElmoRaw * smoothstep(130.0, 95.0, altKm);
    const stElmo = clamp(stElmoBase + this.flashChargeBoost * 0.35 * atmoFactor, 0, 1.2);
    if (this.stElmoGain) {
      const coronaFlicker = 0.72 + 0.28 * Math.sin(t * 11.7) * Math.cos(t * 4.3);
      const ozoneBoost = 1.0 + 0.45 * this.flashChargeBoost;
      this.stElmoGain.gain.setTargetAtTime(
        safeGain(stElmo * 0.036 * coronaFlicker * ozoneBoost, 0.068),
        now,
        0.08
      );
    }

    this.staticCooldown -= dt;
    if (stElmo > 0.05 && this.staticCooldown <= 0) {
      this.spawnStElmoMicroCluster(stElmo, this.flashChargeBoost);
      const snapRate = clamp(stElmo * (1.15 + 1.85 * this.flashChargeBoost), 0.12, 2.8);
      this.staticCooldown = randRange(0.085, 0.44) / snapRate;
    }

    // -------------------------------------------------------------------------
    // LAYER 7A: Directional 360-Degree Mystery Signal Pulse
    // -------------------------------------------------------------------------
    const sigDir = telemetry.signalDirWorld;
    const sigPan =
      sigDir && camRight ? safePan(dot3(sigDir, camRight)) : 0;
    const sigFront =
      sigDir && camForward ? clamp(safeFinite(dot3(sigDir, camForward), 0), -1, 1) : 0;
    const sigDistKm = Math.max(0, safeFinite(telemetry.signalDistanceKm, 200));
    const sigPulse = clamp(safeFinite(telemetry.signalPulse, 0), 0, 1);

    // Audible as a faint beckoning pulse even across deep space; grows clearer & closer as you dive!
    const distClarity = clamp(0.38 + 0.62 / (1.0 + Math.pow(sigDistKm / 145.0, 0.55)), 0.38, 1.0);
    const frontFactor = sigFront * 0.5 + 0.5; // 0 directly behind -> 1 straight ahead
    const shapedPulse = Math.pow(sigPulse, 1.35);
    const blackoutFactor = coreActive ? 1.0 : 0.48; // Persists faintly as an uncanny external presence

    if (this.sigGain && this.sigPanner && this.sigFilter && this.sigOsc3Gain && this.sigWetGain) {
      this.sigPanner.pan.setTargetAtTime(sigPan, now, 0.06);
      const targetSigCutoff = lerp(540, 1780, frontFactor) * lerp(0.75, 1.08, distClarity);
      this.sigFilter.frequency.setTargetAtTime(safeFreq(ctx, targetSigCutoff), now, 0.09);
      this.sigOsc3Gain.gain.setTargetAtTime(safeGain(0.03 + 0.16 * frontFactor * shapedPulse, 0.22), now, 0.08);
      this.sigWetGain.gain.setTargetAtTime(safeGain(lerp(0.68, 0.36, distClarity), 0.78), now, 0.15);

      const targetSigGain = shapedPulse * distClarity * (0.68 + 0.32 * frontFactor) * 0.085 * blackoutFactor;
      this.sigGain.gain.setTargetAtTime(safeGain(targetSigGain, 0.14), now, 0.045);
    }

    // -------------------------------------------------------------------------
    // LAYER 7B: Deep Abyssal Planetary Infrasound (< 25 km)
    // -------------------------------------------------------------------------
    const abyssDepth = smoothstep(25.0, -52.0, altKm);
    const ultraDepth = smoothstep(-140.0, -32000.0, altKm);
    if (this.abyssGain && this.abyssOsc3Gain) {
      const slowBreath = 0.72 + 0.28 * Math.sin(t * 0.52 + 0.8);
      const abyssStillness = 1.0 - 0.58 * anomalyQuiet;
      const targetAbyssGain = (abyssDepth * 0.14 + ultraDepth * 0.085) * slowBreath * abyssStillness;
      this.abyssGain.gain.setTargetAtTime(safeGain(targetAbyssGain, 0.26), now, 0.25);
      this.abyssOsc3Gain.gain.setTargetAtTime(safeGain(0.14 + ultraDepth * 0.26, 0.45), now, 0.30);
    }

    // -------------------------------------------------------------------------
    // LAYER 8 (M2.5): 6-DOF Gravity Thruster Burn & Match-Velocity Counter-Burn
    // -------------------------------------------------------------------------
    const ti = telemetry.thrustInput;
    const tx = ti ? clamp(safeFinite(ti[0], 0), -1.5, 1.5) : 0;
    const ty = ti ? clamp(safeFinite(ti[1], 0), -1.5, 1.5) : 0;
    const tz = ti ? clamp(safeFinite(ti[2], 0), -1.5, 1.5) : 0;
    const thrustMag = clamp(Math.hypot(tx, ty, tz), 0, 1.5);
    const manualBurn = smoothstep(0.05, 1.0, thrustMag);

    const braking = Boolean(telemetry.braking);
    // Counter-burn load engages smoothly while decelerating relative planetary drift, easing off -> 0 m/s
    const brakeBurn = braking ? smoothstep(0.0015, 0.14, speedKmS) : 0;
    const driveLoad = coreActive ? clamp(Math.max(manualBurn, brakeBurn * 0.96), 0, 1.15) : 0;

    if (
      this.thrusterGain &&
      this.thrusterOsc1 &&
      this.thrusterOsc2 &&
      this.thrusterOsc2Gain &&
      this.thrusterNoiseBp &&
      this.thrusterLp &&
      this.thrusterPanner
    ) {
      const brakeBlend =
        driveLoad > 0.002 ? clamp(brakeBurn / (manualBurn + brakeBurn + 1e-4), 0, 1) : 0;

      const manualF1 = lerp(56.0, 74.0, clamp(manualBurn, 0, 1)) + ty * 2.2;
      const brakeF1 = lerp(47.0, 53.5, brakeBurn);
      const targetF1 = lerp(manualF1, brakeF1, brakeBlend);

      // Warm ~3:2 coil fifth on 6-DOF burn -> taut ~4:3 counter-field harmonic while braking
      const harmonicRatio = lerp(1.496, 1.338, brakeBlend);
      const targetF2 = targetF1 * harmonicRatio;
      const targetLp = lerp(
        lerp(128, 192, clamp(manualBurn, 0, 1)),
        lerp(104, 152, brakeBurn),
        brakeBlend
      );
      const targetNoiseHz = lerp(
        lerp(68, 92, clamp(manualBurn, 0, 1)),
        lerp(54, 72, brakeBurn),
        brakeBlend
      );
      const targetPan = safePan(lerp(tx * 0.28, 0.0, brakeBlend));

      this.thrusterOsc1.frequency.setTargetAtTime(safeFreq(ctx, targetF1), now, 0.075);
      this.thrusterOsc2.frequency.setTargetAtTime(safeFreq(ctx, targetF2), now, 0.075);
      this.thrusterOsc2Gain.gain.setTargetAtTime(safeGain(lerp(0.44, 0.56, brakeBlend), 0.7), now, 0.08);
      this.thrusterNoiseBp.frequency.setTargetAtTime(safeFreq(ctx, targetNoiseHz), now, 0.085);
      this.thrusterLp.frequency.setTargetAtTime(safeFreq(ctx, targetLp), now, 0.085);
      this.thrusterPanner.pan.setTargetAtTime(targetPan, now, 0.08);

      const targetThrusterGain = driveLoad * 0.115 * corePower;
      const tau = driveLoad > 0.02 ? 0.065 : 0.11;
      this.thrusterGain.gain.setTargetAtTime(safeGain(targetThrusterGain, 0.18), now, tau);
    }

    // -------------------------------------------------------------------------
    // M2.5 Tactile Cockpit Hardware & Physical Field-Notebook Transients
    // -------------------------------------------------------------------------
    // 1. Machined linear throttle detent micro-ticks (12-step anodized rail on right)
    this.throttleTickCooldown = Math.max(0, this.throttleTickCooldown - dt);
    if (throttleNotch !== this.prevThrottleNotch) {
      const stepDir = throttleNotch > this.prevThrottleNotch ? 1 : -1;
      const isHoverZero = throttleNotch === 2;
      this.prevThrottleNotch = throttleNotch;
      if (this.throttleTickCooldown <= 0) {
        this.spawnThrottleDetentTick(stepDir, isHoverZero);
        this.throttleTickCooldown = 0.036;
      }
    }

    // 2. 3D radar scope zoom relay latch + deflection coil micro-thump
    this.mapRelayCooldown = Math.max(0, this.mapRelayCooldown - dt);
    const crossedExpand = this.prevMapZoom < 0.15 && mapZoom >= 0.15;
    const crossedCollapse = this.prevMapZoom > 0.85 && mapZoom <= 0.85;
    this.prevMapZoom = mapZoom;
    if ((crossedExpand || crossedCollapse) && coreActive && this.mapRelayCooldown <= 0) {
      this.spawnRadarZoomRelay(crossedExpand);
      this.mapRelayCooldown = 0.08;
    }

    // 3. Physical hardbound field notebook cover/spread & page-turn rustle
    if (logbookOpen !== this.prevLogbookOpen) {
      this.prevLogbookOpen = logbookOpen;
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.spawnBookOpenCloseRustle(logbookOpen);
    } else if (logbookOpen && bookPageTurnSeq > this.prevBookPageTurnSeq) {
      this.prevBookPageTurnSeq = bookPageTurnSeq;
      this.spawnBookPageFlipBrush();
    } else {
      this.prevBookPageTurnSeq = bookPageTurnSeq;
    }

    // -------------------------------------------------------------------------
    // LAYER 9 (M3+): Sealed Cabin Micro-Life & 6-DOF Attitude Gyro/Torque Whir
    // -------------------------------------------------------------------------
    if (this.cabinGain) {
      const stormMask = clamp(atmoFactor * (cloudDensity * 0.6 + turbulence * 0.5), 0, 1);
      const targetCabin = coreActive ? lerp(0.015, 0.009, stormMask) * corePower : 0.0;
      this.cabinGain.gain.setTargetAtTime(safeGain(targetCabin, 0.022), now, coreActive ? 0.16 : 0.03);
    }

    const av = telemetry.angularVelLocal;
    const wx = av ? clamp(safeFinite(av[0], 0), -8, 8) : 0;
    const wy = av ? clamp(safeFinite(av[1], 0), -8, 8) : 0;
    const wz = av ? clamp(safeFinite(av[2], 0), -8, 8) : 0;
    const angSpeed = Math.hypot(wx, wy, wz);
    this.smoothedAngSpeed = damp(this.smoothedAngSpeed, angSpeed, 14.0, dt);
    const levelingBoost = telemetry.levelingHorizon ? 0.28 : 0.0;
    const gyroEffort = coreActive
      ? smoothstep(0.035, 2.15, this.smoothedAngSpeed + levelingBoost)
      : 0.0;

    if (this.gyroGain && this.gyroBp && this.gyroOsc && this.gyroOscSub && this.gyroPanner) {
      const gyroHz = lerp(92.0, 168.0, clamp((this.smoothedAngSpeed + levelingBoost * 0.6) / 2.5, 0, 1));
      const gyroPan = safePan(clamp((-wy * 0.45 + wz * 0.38) / 1.8, -0.45, 0.45));
      this.gyroBp.frequency.setTargetAtTime(safeFreq(ctx, gyroHz), now, 0.065);
      this.gyroOsc.frequency.setTargetAtTime(safeFreq(ctx, gyroHz), now, 0.065);
      this.gyroOscSub.frequency.setTargetAtTime(safeFreq(ctx, gyroHz * 0.5), now, 0.065);
      this.gyroPanner.pan.setTargetAtTime(gyroPan, now, 0.075);

      const targetGyroGain = gyroEffort * 0.052 * corePower;
      this.gyroGain.gain.setTargetAtTime(
        safeGain(targetGyroGain, 0.055),
        now,
        gyroEffort > 0.02 ? 0.055 : 0.095
      );
    }

    // -------------------------------------------------------------------------
    // LAYER 10 (M3+): Stratospheric Entry Bow-Shock & Thermal Glass Micro-Ticks
    // -------------------------------------------------------------------------
    const bowAlt = smoothstep(185.0, 145.0, altKm) * smoothstep(78.0, 108.0, altKm);
    const bowSpd = smoothstep(1.2, 6.2, speedKmS);
    const bowEnv = bowAlt * bowSpd * calmScale;

    if (this.bowGain && this.bowBp1 && this.bowBp2) {
      const bowHz = lerp(1150, 3200, clamp((speedKmS - 1.2) / 7.5, 0, 1));
      this.bowBp1.frequency.setTargetAtTime(safeFreq(ctx, bowHz), now, 0.14);
      this.bowBp2.frequency.setTargetAtTime(safeFreq(ctx, bowHz * 1.41), now, 0.14);
      this.bowGain.gain.setTargetAtTime(safeGain(bowEnv * 0.062, 0.065), now, 0.12);
    }

    this.thermalTickCooldown -= dt;
    if (bowAlt > 0.12 && speedKmS > 0.85 && this.thermalTickCooldown <= 0) {
      this.spawnThermalGlassTick(clamp(bowEnv + 0.25, 0.25, 1.0));
      this.thermalTickCooldown = randRange(0.62, 2.35) / clamp(0.55 + bowEnv, 0.55, 1.55);
    }

    // -------------------------------------------------------------------------
    // LAYER 11 (M3+): Cloud-Wall Shear Whoosh & 100 km Storm-Cyclone Vortex Roar
    // -------------------------------------------------------------------------
    const rawCloudRate = dt > 1e-4 && !presetJumped ? (cloudDensity - this.prevCloudDensity) / dt : 0;
    this.prevCloudDensity = cloudDensity;
    this.smoothedCloudRate = damp(this.smoothedCloudRate, clamp(rawCloudRate, -2.5, 2.5), 8.5, dt);

    this.cloudWhooshCooldown = Math.max(0, this.cloudWhooshCooldown - dt);
    if (
      atmoFactor > 0.15 &&
      this.smoothedCloudRate > 0.14 &&
      speedKmS > 0.035 &&
      this.cloudWhooshCooldown <= 0
    ) {
      const whooshStrength = clamp(this.smoothedCloudRate / 0.52, 0.35, 1.0) * calmScale;
      if (whooshStrength > 0.12) {
        this.spawnCloudWallWhoosh(whooshStrength, normSpeed);
        this.cloudWhooshCooldown = 1.62;
      }
    }

    // Nearest 3D storm-cyclone vortex proximity (< 175 km inside -160..+120 km storm ocean)
    const pos = telemetry.pos;
    let minVortexDist = 1e9;
    let nearestVortex: Vec3 | null = null;
    if (pos) {
      for (let i = 0; i < VORTEX_CENTERS.length; i++) {
        const vc = VORTEX_CENTERS[i];
        const d = Math.hypot(vc[0] - pos[0], vc[1] - pos[1], vc[2] - pos[2]);
        if (d < minVortexDist) {
          minVortexDist = d;
          nearestVortex = vc;
        }
      }
    }
    const vortexAltGate = smoothstep(125.0, 92.0, altKm) * smoothstep(-165.0, -115.0, altKm);
    const vortexProx = smoothstep(175.0, 26.0, minVortexDist) * vortexAltGate * calmScale;

    if (this.vortexGain && this.vortexBp && this.vortexPanner) {
      let vortexDirPan = 0;
      if (nearestVortex && pos && camRight && minVortexDist > 0.5) {
        const dirToVortex = normalize3(sub3(nearestVortex, pos));
        vortexDirPan = clamp(safeFinite(dot3(dirToVortex, camRight), 0) * 0.48, -0.52, 0.52);
      }
      const vortexCenterHz = lerp(48.0, 108.0, vortexProx);
      this.vortexBp.frequency.setTargetAtTime(safeFreq(ctx, vortexCenterHz), now, 0.22);
      this.vortexPanner.pan.setTargetAtTime(safePan(vortexDirPan), now, 0.25);
      this.vortexGain.gain.setTargetAtTime(safeGain(vortexProx * 0.21, 0.25), now, 0.22);
    }

    // -------------------------------------------------------------------------
    // LAYER 12 (M3+): Liquid Metallic Hydrogen Geomagnetic Dynamo Hum (< -12,000 km)
    // -------------------------------------------------------------------------
    const metallicFactor = smoothstep(-11500.0, -18500.0, altKm) * Math.min(calmScale, inCalmPocket ? 0.04 : 1.0);
    if (this.dynamoGain) {
      const dynamoSwell = 0.78 + 0.22 * Math.sin(t * 0.41 + 1.9);
      this.dynamoGain.gain.setTargetAtTime(
        safeGain(metallicFactor * 0.045 * dynamoSwell, 0.048),
        now,
        0.28
      );
    }

    // -------------------------------------------------------------------------
    // LAYER 13 (M4/M5): UAP Proximity Electromagnetic Interference (drops on blackout)
    // -------------------------------------------------------------------------
    const emiPowerGate =
      blackoutIntensity > 0.6
        ? 0.0
        : smoothstep(0.60, 0.35, blackoutIntensity) * (coreActive ? 1.0 : 0.0);
    const emiStutter =
      instrumentDistortion > 0.45
        ? 0.78 + 0.22 * Math.sin(t * 17.3) * Math.cos(t * 29.1)
        : 1.0;

    if (this.emiHumGain && this.emiHissGain) {
      const targetHum = instrumentDistortion * 0.038 * emiStutter * emiPowerGate;
      const targetHiss = Math.pow(instrumentDistortion, 1.15) * 0.026 * emiPowerGate;
      const emiTau = emiPowerGate < 0.05 ? 0.025 : 0.10;
      this.emiHumGain.gain.setTargetAtTime(safeGain(targetHum, 0.048), now, emiTau);
      this.emiHissGain.gain.setTargetAtTime(safeGain(targetHiss, 0.036), now, emiTau);
    }

    this.emiCrackleCooldown -= dt;
    const activeEmi = instrumentDistortion * emiPowerGate;
    if (activeEmi > 0.22 && this.emiCrackleCooldown <= 0) {
      this.spawnEmiStaticTick(activeEmi);
      this.emiCrackleCooldown = randRange(0.11, 0.48) / clamp(activeEmi * 1.4, 0.25, 1.4);
    }

    // -------------------------------------------------------------------------
    // LAYER 14 (M5): Directional Atmospheric Leviathan Infrasound (21-32 + 44 Hz)
    // -------------------------------------------------------------------------
    if (
      this.levGain &&
      this.levPanner &&
      this.levLp &&
      this.levOscSub &&
      this.levOscBeat &&
      this.levOscHarm
    ) {
      const levDir = telemetry.leviathanDirWorld;
      const levPan = levDir && camRight ? safePan(dot3(levDir, camRight) * 0.90) : 0;
      const levFront =
        levDir && camForward ? clamp(safeFinite(dot3(levDir, camForward), 0), -1, 1) * 0.5 + 0.5 : 0.5;

      this.levPanner.pan.setTargetAtTime(levPan, now, 0.14);

      if (leviathanPulse > 0.02) {
        const subHz = lerp(21.5, 31.5, Math.pow(leviathanPulse, 0.72));
        const harmHz = lerp(41.5, 46.5, leviathanPulse);
        this.levOscSub.frequency.setTargetAtTime(safeFreq(ctx, subHz), now, 0.20);
        this.levOscBeat.frequency.setTargetAtTime(safeFreq(ctx, subHz + 0.58), now, 0.20);
        this.levOscHarm.frequency.setTargetAtTime(safeFreq(ctx, harmHz), now, 0.20);
        this.levLp.frequency.setTargetAtTime(safeFreq(ctx, lerp(66, 114, levFront * leviathanPulse)), now, 0.20);
        this.levGain.gain.setTargetAtTime(safeGain(leviathanPulse * 0.24, 0.28), now, 0.16);
      } else {
        this.levGain.gain.setTargetAtTime(0.0, now, 0.22);
      }
    }

    // -------------------------------------------------------------------------
    // LAYER 15 (M4/M5): Li Jun Hardware Transponder Ping & Data-Capture Handshake
    // -------------------------------------------------------------------------
    const beaconDir = telemetry.beaconDirWorld;
    const beaconPan = beaconDir && camRight ? safePan(dot3(beaconDir, camRight) * 0.88) : 0;
    const beaconFront =
      beaconDir && camForward ? clamp(safeFinite(dot3(beaconDir, camForward), 0), -1, 1) * 0.5 + 0.5 : 0.5;

    this.beaconChirpCooldown = Math.max(0, this.beaconChirpCooldown - dt);
    if (!this.prevBeaconChirpHigh && beaconChirpPulse > 0.5 && this.beaconChirpCooldown <= 0) {
      this.prevBeaconChirpHigh = true;
      this.beaconChirpCooldown = 0.35;
      this.spawnBeaconDoublePing(beaconPan, beaconFront);
    } else if (beaconChirpPulse < 0.32) {
      this.prevBeaconChirpHigh = false;
    }

    if (beaconScanProgress < 0.25) {
      this.beaconConfirmLatched = false;
    }
    this.fskTickCooldown = Math.max(0, this.fskTickCooldown - dt);
    if (coreActive && !presetJumped) {
      if (
        beaconScanProgress >= 0.05 &&
        beaconScanProgress < 0.98 &&
        beaconScanProgress > this.prevBeaconScan + 0.0004 &&
        this.fskTickCooldown <= 0
      ) {
        this.spawnBeaconFskTick(beaconPan * 0.35);
        this.fskTickCooldown = randRange(0.068, 0.105);
      }
      if (!this.beaconConfirmLatched && this.prevBeaconScan < 0.98 && beaconScanProgress >= 0.98) {
        this.beaconConfirmLatched = true;
        this.spawnBeaconCaptureConfirm();
      }
    }
    this.prevBeaconScan = beaconScanProgress;

    // -------------------------------------------------------------------------
    // LAYER 16 (M5): Uncanny Distorted Long-Wave Radio Echoes (<-90 km / Origin)
    // -------------------------------------------------------------------------
    this.radioBurstCooldown -= dt;
    if (radioEchoActive > 0.15 && coreActive && this.radioBurstCooldown <= 0) {
      this.spawnGhostRadioEchoBurst(radioEchoActive);
      this.radioBurstCooldown = randRange(3.6, 6.8);
    }

    // -------------------------------------------------------------------------
    // LAYER 17 (M5): Abyssal Origin Anomalous Crystalline Sub-Resonance
    // -------------------------------------------------------------------------
    if (this.originGain) {
      const originPresence = clamp(Math.max(inCalmPocket ? 0.78 : 0.0, gravityAnomaly), 0, 1.0);
      const originBreath = (0.62 + 0.38 * shapedPulse) * (0.82 + 0.18 * Math.sin(t * 0.37));
      this.originGain.gain.setTargetAtTime(
        safeGain(originPresence * originBreath * 0.034, 0.036),
        now,
        0.30
      );
    }
  }

  // ===========================================================================
  // Leak-Free Transient Voice Helper
  // ===========================================================================
  private registerTransientVoice(
    nodes: AudioNode[],
    sources: AudioScheduledSourceNode[],
    longestSource: AudioScheduledSourceNode,
    durationSec: number
  ): void {
    if (!this.ctx) return;
    if (this.transientVoices.size >= MAX_TRANSIENT_VOICES) {
      const oldest = this.transientVoices.values().next().value;
      if (oldest) this.cleanupTransientVoice(oldest);
    }

    const voice: TransientVoice = {
      nodes,
      sources,
      timer: null,
      cleaned: false,
    };
    this.transientVoices.add(voice);

    longestSource.onended = () => {
      this.cleanupTransientVoice(voice);
    };

    const failsafeMs = Math.max(150, (durationSec + 0.25) * 1000);
    voice.timer = window.setTimeout(() => {
      voice.timer = null;
      this.cleanupTransientVoice(voice);
    }, failsafeMs);
  }

  private cleanupTransientVoice(voice: TransientVoice): void {
    if (voice.cleaned) return;
    voice.cleaned = true;
    if (voice.timer !== null) {
      window.clearTimeout(voice.timer);
      voice.timer = null;
    }
    for (const src of voice.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
    for (const node of voice.nodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    }
    voice.nodes.length = 0;
    voice.sources.length = 0;
    this.transientVoices.delete(voice);
  }

  private cleanupAllTransients(): void {
    const list = Array.from(this.transientVoices);
    for (const v of list) {
      this.cleanupTransientVoice(v);
    }
  }

  // ===========================================================================
  // Transient Synthesizers
  // ===========================================================================

  // Gravity core blackout droop (transformer sag + relay click)
  private spawnCorePowerDown(): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const dur = 0.46;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(76, t0);
    osc.frequency.exponentialRampToValueAtTime(20, t0 + dur);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(190, t0);
    lp.frequency.exponentialRampToValueAtTime(48, t0 + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.22, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    // Subtle mechanical relay disengagement clunk
    const clickOsc = ctx.createOscillator();
    clickOsc.type = 'sine';
    clickOsc.frequency.setValueAtTime(145, t0);
    clickOsc.frequency.exponentialRampToValueAtTime(52, t0 + 0.055);
    const clickGain = ctx.createGain();
    clickGain.gain.setValueAtTime(0.16, t0);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.065);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.worldBus);

    clickOsc.connect(clickGain);
    clickGain.connect(this.worldBus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
    clickOsc.start(t0);
    clickOsc.stop(t0 + 0.08);

    this.registerTransientVoice([osc, lp, gain, clickOsc, clickGain], [osc, clickOsc], osc, dur + 0.05);
  }

  // Gravity core reboot pulse thrum
  private spawnCoreReboot(): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const dur = 1.15;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(24, t0);
    osc.frequency.exponentialRampToValueAtTime(38.5, t0 + 0.72);

    const osc2 = ctx.createOscillator();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(48, t0);
    osc2.frequency.exponentialRampToValueAtTime(76.5, t0 + 0.75);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(80, t0);
    lp.frequency.exponentialRampToValueAtTime(185, t0 + 0.55);
    lp.frequency.exponentialRampToValueAtTime(105, t0 + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(0.24, t0 + 0.36);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(lp);
    osc2.connect(lp);
    lp.connect(gain);
    gain.connect(this.worldBus);

    osc.start(t0);
    osc2.start(t0);
    osc.stop(t0 + dur + 0.04);
    osc2.stop(t0 + dur + 0.04);

    this.registerTransientVoice([osc, osc2, lp, gain], [osc, osc2], osc, dur + 0.06);
  }

  // Physical glass/composite hull groan under barometric pressure or heavy storm turbulence
  private spawnHullStressCreak(stress: number, warningLevel: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.01;
    const dur = randRange(0.42, 1.18);

    const src = ctx.createBufferSource();
    src.buffer = Math.random() < 0.6 ? this.buffers.pink : this.buffers.brown;
    src.loop = true;

    // Two sharp resonant modal formants bending slightly like stressed submarine/glass hull
    const f1Start = randRange(145, 340);
    const bend = Math.random() < 0.65 ? randRange(0.84, 0.94) : randRange(1.06, 1.15);
    const bp1 = ctx.createBiquadFilter();
    bp1.type = 'bandpass';
    bp1.Q.setValueAtTime(randRange(14, 23), t0);
    bp1.frequency.setValueAtTime(safeFreq(ctx, f1Start), t0);
    bp1.frequency.exponentialRampToValueAtTime(safeFreq(ctx, f1Start * bend), t0 + dur);

    const f2Start = f1Start * randRange(2.3, 3.1);
    const bp2 = ctx.createBiquadFilter();
    bp2.type = 'bandpass';
    bp2.Q.setValueAtTime(randRange(16, 26), t0);
    bp2.frequency.setValueAtTime(safeFreq(ctx, f2Start), t0);
    bp2.frequency.exponentialRampToValueAtTime(safeFreq(ctx, f2Start * bend), t0 + dur);

    const bp2Gain = ctx.createGain();
    bp2Gain.gain.setValueAtTime(0.48, t0);

    const env = ctx.createGain();
    const peak = safeGain((0.065 + 0.16 * stress + 0.09 * warningLevel) * randRange(0.7, 1.15), 0.34);
    const attack = dur * randRange(0.18, 0.36);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(safePan(randRange(-0.88, 0.88)), t0);

    src.connect(bp1);
    src.connect(bp2);
    bp1.connect(env);
    bp2.connect(bp2Gain);
    bp2Gain.connect(env);
    env.connect(panner);
    panner.connect(this.worldBus);

    const offset = randRange(0, Math.max(0.1, src.buffer.duration - 1.0));
    src.start(t0, offset);
    src.stop(t0 + dur + 0.04);

    this.registerTransientVoice([src, bp1, bp2, bp2Gain, env, panner], [src], src, dur + 0.06);
  }

  // Crisp hairline glass micro-fracture tick in high-pressure warning / crush zone
  private spawnGlassStressTick(intensity: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.006;
    const dur = randRange(0.022, 0.055);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const baseHz = randRange(2100, 4600);
    osc.frequency.setValueAtTime(safeFreq(ctx, baseHz), t0);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, baseHz * 0.88), t0 + dur);

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(safeFreq(ctx, randRange(680, 1150)), t0);

    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.32, t0);

    const env = ctx.createGain();
    const peak = safeGain((0.045 + 0.11 * intensity) * randRange(0.65, 1.1), 0.18);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0025);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(safePan(randRange(-0.92, 0.92)), t0);

    osc.connect(env);
    bodyOsc.connect(bodyGain);
    bodyGain.connect(env);
    env.connect(panner);
    panner.connect(this.worldBus);

    osc.start(t0);
    bodyOsc.start(t0);
    osc.stop(t0 + dur + 0.02);
    bodyOsc.stop(t0 + dur + 0.02);

    this.registerTransientVoice([osc, bodyOsc, bodyGain, env, panner], [osc, bodyOsc], osc, dur + 0.04);
  }

  // Restrained low-key deep sonar-like muted double-thump for Pressure Warning Zone
  private spawnPressureWarningDoubleThump(warningLevel: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.01;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(340, t0);
    lp.connect(this.worldBus);
    nodes.push(lp);

    if (this.reverbSend) {
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.18, t0);
      lp.connect(wet);
      wet.connect(this.reverbSend);
      nodes.push(wet);
    }

    const baseAmp = safeGain(0.055 + 0.115 * warningLevel, 0.18);
    const thumps = [
      { offset: 0.0, fStart: 158, fEnd: 134, dur: 0.21, amp: baseAmp },
      { offset: 0.22, fStart: 142, fEnd: 122, dur: 0.19, amp: baseAmp * 0.68 },
    ];

    let lastOsc: OscillatorNode | null = null;
    for (const th of thumps) {
      const st = t0 + th.offset;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(th.fStart, st);
      osc.frequency.exponentialRampToValueAtTime(th.fEnd, st + th.dur);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, st);
      g.gain.linearRampToValueAtTime(safeExpGain(th.amp), st + 0.014);
      g.gain.exponentialRampToValueAtTime(0.0001, st + th.dur);

      osc.connect(g);
      g.connect(lp);
      osc.start(st);
      osc.stop(st + th.dur + 0.02);

      nodes.push(osc, g);
      sources.push(osc);
      lastOsc = osc;
    }

    if (lastOsc) {
      this.registerTransientVoice(nodes, sources, lastOsc, 0.52);
    }
  }

  // Catastrophic hull implosion: visceral glass fracture cluster + massive sub-bass collapse -> total silence
  private spawnImplosionCollapse(): void {
    if (!this.ctx || !this.implosionBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.008;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    // 1. Rapid staggered brittle glass fracture bursts across the curved sphere
    const shardCount = 6;
    for (let i = 0; i < shardCount; i++) {
      const st = t0 + i * randRange(0.012, 0.028);
      const dur = randRange(0.045, 0.14);

      const shardOsc = ctx.createOscillator();
      shardOsc.type = 'triangle';
      const f = randRange(2200, 6200);
      shardOsc.frequency.setValueAtTime(safeFreq(ctx, f), st);
      shardOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, f * 0.65), st + dur);

      const shardGain = ctx.createGain();
      shardGain.gain.setValueAtTime(0.0001, st);
      shardGain.gain.linearRampToValueAtTime(safeExpGain(randRange(0.12, 0.24)), st + 0.003);
      shardGain.gain.exponentialRampToValueAtTime(0.0001, st + dur);

      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(safePan(randRange(-0.95, 0.95)), st);

      shardOsc.connect(shardGain);
      shardGain.connect(pan);
      pan.connect(this.implosionBus);

      shardOsc.start(st);
      shardOsc.stop(st + dur + 0.02);
      nodes.push(shardOsc, shardGain, pan);
      sources.push(shardOsc);
    }

    // 2. Broadband violent glass shatter transient
    const shatterT = t0 + 0.045;
    const shatterDur = 0.28;
    const shatterSrc = ctx.createBufferSource();
    shatterSrc.buffer = this.buffers.white;
    const shatterBp = ctx.createBiquadFilter();
    shatterBp.type = 'bandpass';
    shatterBp.Q.setValueAtTime(0.7, shatterT);
    shatterBp.frequency.setValueAtTime(3400, shatterT);
    shatterBp.frequency.exponentialRampToValueAtTime(900, shatterT + shatterDur);
    const shatterGain = ctx.createGain();
    shatterGain.gain.setValueAtTime(0.0001, shatterT);
    shatterGain.gain.linearRampToValueAtTime(0.55, shatterT + 0.008);
    shatterGain.gain.exponentialRampToValueAtTime(0.0001, shatterT + shatterDur);

    shatterSrc.connect(shatterBp);
    shatterBp.connect(shatterGain);
    shatterGain.connect(this.implosionBus);
    shatterSrc.start(shatterT, randRange(0, 2.0));
    shatterSrc.stop(shatterT + shatterDur + 0.03);
    nodes.push(shatterSrc, shatterBp, shatterGain);
    sources.push(shatterSrc);

    // 3. Visceral sub-bass pressure implosion thud collapsing into dead silence
    const thudT = t0 + 0.04;
    const thudDur = 0.68;
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(98, thudT);
    subOsc.frequency.exponentialRampToValueAtTime(20, thudT + thudDur * 0.82);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, thudT);
    subGain.gain.linearRampToValueAtTime(0.88, thudT + 0.018);
    subGain.gain.exponentialRampToValueAtTime(0.0001, thudT + thudDur);

    const blastSrc = ctx.createBufferSource();
    blastSrc.buffer = this.buffers.brown;
    const blastLp = ctx.createBiquadFilter();
    blastLp.type = 'lowpass';
    blastLp.Q.setValueAtTime(1.8, thudT);
    blastLp.frequency.setValueAtTime(280, thudT);
    blastLp.frequency.exponentialRampToValueAtTime(36, thudT + thudDur);
    const blastGain = ctx.createGain();
    blastGain.gain.setValueAtTime(0.0001, thudT);
    blastGain.gain.linearRampToValueAtTime(0.72, thudT + 0.02);
    blastGain.gain.exponentialRampToValueAtTime(0.0001, thudT + thudDur);

    subOsc.connect(subGain);
    subGain.connect(this.implosionBus);
    blastSrc.connect(blastLp);
    blastLp.connect(blastGain);
    blastGain.connect(this.implosionBus);

    subOsc.start(thudT);
    subOsc.stop(thudT + thudDur + 0.04);
    blastSrc.start(thudT, randRange(0, 2.0));
    blastSrc.stop(thudT + thudDur + 0.04);

    nodes.push(subOsc, subGain, blastSrc, blastLp, blastGain);
    sources.push(subOsc, blastSrc);

    this.registerTransientVoice(nodes, sources, subOsc, thudDur + 0.12);
  }

  // Altitude-differentiated Layer 1 crystalline ammonia ice-hail vs Layer 3 warm torrential water pelting
  private spawnHailOrDrop(rain: number, normSpeed: number, altKm: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const iceRegime = smoothstep(-25.0, 20.0, altKm);
    const hailProb = lerp(0.10, 0.64, iceRegime);
    const isHail = Math.random() < hailProb;
    const panVal = safePan(randRange(-0.92, 0.92));

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(panVal, t0);
    pan.connect(this.worldBus);

    const nodes: AudioNode[] = [pan];
    const sources: AudioScheduledSourceNode[] = [];

    if (isHail) {
      // Layer 1 (-140C): Sharp crystalline dual-modal ammonia ice-hailstone glass ricochet (1550-4400 Hz)
      const dur = randRange(0.020, 0.052);
      const startHz = randRange(1550, 4350) * (0.90 + 0.18 * normSpeed);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(safeFreq(ctx, startHz), t0);
      osc1.frequency.exponentialRampToValueAtTime(safeFreq(ctx, startHz * 0.91), t0 + dur);

      // Inharmonic crystalline quartz-ice chime overtone
      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      const f2 = Math.min(9500, startHz * randRange(2.12, 2.38));
      osc2.frequency.setValueAtTime(safeFreq(ctx, f2), t0);
      osc2.frequency.exponentialRampToValueAtTime(safeFreq(ctx, f2 * 0.88), t0 + dur * 0.65);
      const osc2Mix = ctx.createGain();
      osc2Mix.gain.setValueAtTime(0.32, t0);

      const env = ctx.createGain();
      const peak = safeGain(
        0.035 * (0.45 + 0.55 * rain) * (0.75 + 0.35 * normSpeed) * randRange(0.6, 1.15),
        0.09
      );
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0016);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      // Subtle hollow dome body knock beneath crisp ice ping
      const knock = ctx.createOscillator();
      knock.type = 'sine';
      knock.frequency.setValueAtTime(randRange(480, 780), t0);
      knock.frequency.exponentialRampToValueAtTime(245, t0 + 0.022);
      const knockGain = ctx.createGain();
      knockGain.gain.setValueAtTime(safeExpGain(peak * 0.42), t0);
      knockGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);

      osc1.connect(env);
      osc2.connect(osc2Mix);
      osc2Mix.connect(env);
      env.connect(pan);
      knock.connect(knockGain);
      knockGain.connect(pan);

      osc1.start(t0);
      osc1.stop(t0 + dur + 0.02);
      osc2.start(t0);
      osc2.stop(t0 + dur + 0.015);
      knock.start(t0);
      knock.stop(t0 + 0.03);

      nodes.push(osc1, osc2, osc2Mix, env, knock, knockGain);
      sources.push(osc1, osc2, knock);
      this.registerTransientVoice(nodes, sources, osc1, dur + 0.04);
    } else {
      // Layer 3 (warm deep H2O clouds): Heavier, denser liquid torrential pelting (460-1150 Hz wet thud)
      const isHeavyWater = iceRegime < 0.45;
      const dur = isHeavyWater ? randRange(0.020, 0.038) : randRange(0.013, 0.026);
      const startHz = isHeavyWater ? randRange(460, 1150) : randRange(720, 1520);

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(safeFreq(ctx, startHz), t0);
      osc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, startHz * 0.64), t0 + dur);

      const splashSrc = ctx.createBufferSource();
      splashSrc.buffer = this.buffers.pink;
      const splashBp = ctx.createBiquadFilter();
      splashBp.type = 'bandpass';
      splashBp.Q.setValueAtTime(1.5, t0);
      splashBp.frequency.setValueAtTime(safeFreq(ctx, isHeavyWater ? randRange(820, 1480) : randRange(1250, 2100)), t0);
      const splashMix = ctx.createGain();
      splashMix.gain.setValueAtTime(isHeavyWater ? 0.58 : 0.36, t0);

      const env = ctx.createGain();
      const peak = safeGain(
        (isHeavyWater ? 0.030 : 0.022) * (0.45 + 0.55 * rain) * (0.75 + 0.35 * normSpeed) * randRange(0.6, 1.15),
        0.08
      );
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0022);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

      osc.connect(env);
      splashSrc.connect(splashBp);
      splashBp.connect(splashMix);
      splashMix.connect(env);
      env.connect(pan);

      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
      splashSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.pink.duration - 0.5)));
      splashSrc.stop(t0 + dur + 0.018);

      nodes.push(osc, splashSrc, splashBp, splashMix, env);
      sources.push(osc, splashSrc);
      this.registerTransientVoice(nodes, sources, osc, dur + 0.04);
    }
  }

  // Delicate stereo St. Elmo's fire electrostatic micro-snap cluster + post-flash ozone sizzle
  private spawnStElmoMicroCluster(intensity: number, flashBoost = 0): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const extraSnaps = flashBoost > 0.25 ? (Math.random() < flashBoost ? 2 : 1) : 0;
    const snapCount = (Math.random() < 0.45 ? 1 : Math.random() < 0.78 ? 2 : 3) + extraSnaps;
    const basePan = randRange(-0.9, 0.9);

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    let cursor = 0;
    let lastSrc: AudioBufferSourceNode | null = null;
    let maxEnd = 0.04;

    for (let i = 0; i < snapCount; i++) {
      const st = t0 + cursor;
      const dur = randRange(0.004, 0.013);

      const src = ctx.createBufferSource();
      src.buffer = this.buffers.white;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      // Post-lightning ozone charge shifts snaps slightly crisper & more incisive
      const hpHz = lerp(randRange(4100, 8200), randRange(2900, 6800), clamp(flashBoost, 0, 1));
      hp.frequency.setValueAtTime(safeFreq(ctx, hpHz), st);

      const gain = ctx.createGain();
      const peak = safeGain(
        (0.022 + 0.046 * intensity + 0.024 * flashBoost) * randRange(0.55, 1.15),
        0.105
      );
      gain.gain.setValueAtTime(0.0001, st);
      gain.gain.linearRampToValueAtTime(safeExpGain(peak), st + 0.0012);
      gain.gain.exponentialRampToValueAtTime(0.0001, st + dur);

      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(safePan(basePan + randRange(-0.16, 0.16)), st);

      src.connect(hp);
      hp.connect(gain);
      gain.connect(pan);
      pan.connect(this.worldBus);

      src.start(st, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
      src.stop(st + dur + 0.015);

      nodes.push(src, hp, gain, pan);
      sources.push(src);
      lastSrc = src;
      maxEnd = Math.max(maxEnd, cursor + dur + 0.03);
      cursor += randRange(0.015, 0.058);
    }

    if (lastSrc) {
      this.registerTransientVoice(nodes, sources, lastSrc, maxEnd);
    }
  }

  // Whisper-quiet 7-10ms damped anodized-aluminum ball-detent click on right-hand throttle rail
  private spawnThrottleDetentTick(stepDir: number, isHoverZero: boolean): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.003;
    const dur = randRange(0.0074, 0.0098);
    const pitchScale = (isHoverZero ? 0.92 : 1.0) * (stepDir > 0 ? 1.035 : 0.965);

    const ballOsc = ctx.createOscillator();
    ballOsc.type = 'sine';
    ballOsc.frequency.setValueAtTime(safeFreq(ctx, 2460 * pitchScale), t0);
    ballOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, 1120 * pitchScale), t0 + dur);

    const railOsc = ctx.createOscillator();
    railOsc.type = 'triangle';
    railOsc.frequency.setValueAtTime(safeFreq(ctx, 620 * pitchScale), t0);
    railOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, 295 * pitchScale), t0 + dur);
    const railGain = ctx.createGain();
    railGain.gain.setValueAtTime(isHoverZero ? 0.58 : 0.44, t0);

    const contactSrc = ctx.createBufferSource();
    contactSrc.buffer = this.buffers.white;
    const contactBp = ctx.createBiquadFilter();
    contactBp.type = 'bandpass';
    contactBp.Q.setValueAtTime(2.5, t0);
    contactBp.frequency.setValueAtTime(safeFreq(ctx, 3300 * pitchScale), t0);
    const contactGain = ctx.createGain();
    contactGain.gain.setValueAtTime(0.36, t0);

    const env = ctx.createGain();
    const peak = safeGain((isHoverZero ? 0.036 : 0.032) * randRange(0.92, 1.08), 0.05);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0011);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(0.34, t0);

    ballOsc.connect(env);
    railOsc.connect(railGain);
    railGain.connect(env);
    contactSrc.connect(contactBp);
    contactBp.connect(contactGain);
    contactGain.connect(env);
    env.connect(pan);
    pan.connect(this.worldBus);

    ballOsc.start(t0);
    ballOsc.stop(t0 + dur + 0.015);
    railOsc.start(t0);
    railOsc.stop(t0 + dur + 0.015);
    contactSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
    contactSrc.stop(t0 + dur + 0.012);

    this.registerTransientVoice(
      [ballOsc, railOsc, railGain, contactSrc, contactBp, contactGain, env, pan],
      [ballOsc, railOsc, contactSrc],
      ballOsc,
      dur + 0.025
    );
  }

  // Subtle 18-24ms analog avionics reed-relay latch + magnetic deflection coil micro-thump (pan = 0)
  private spawnRadarZoomRelay(expanding: boolean): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.004;
    const coilDur = randRange(0.019, 0.0235);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(0.0, t0);
    pan.connect(this.worldBus);

    // 1. Sealed metallic reed-relay armature latch + tiny contact bounce
    const latchOsc1 = ctx.createOscillator();
    latchOsc1.type = 'sine';
    const latchF1 = expanding ? 1880 : 1540;
    latchOsc1.frequency.setValueAtTime(safeFreq(ctx, latchF1), t0);
    latchOsc1.frequency.exponentialRampToValueAtTime(safeFreq(ctx, latchF1 * 0.48), t0 + 0.0075);
    const latchGain1 = ctx.createGain();
    latchGain1.gain.setValueAtTime(0.0001, t0);
    latchGain1.gain.linearRampToValueAtTime(0.028, t0 + 0.001);
    latchGain1.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.008);

    const bounceT = t0 + 0.0085;
    const latchOsc2 = ctx.createOscillator();
    latchOsc2.type = 'triangle';
    const latchF2 = expanding ? 1240 : 980;
    latchOsc2.frequency.setValueAtTime(safeFreq(ctx, latchF2), bounceT);
    latchOsc2.frequency.exponentialRampToValueAtTime(safeFreq(ctx, latchF2 * 0.55), bounceT + 0.007);
    const latchGain2 = ctx.createGain();
    latchGain2.gain.setValueAtTime(0.0001, bounceT);
    latchGain2.gain.linearRampToValueAtTime(0.015, bounceT + 0.001);
    latchGain2.gain.exponentialRampToValueAtTime(0.0001, bounceT + 0.0075);

    const switchSrc = ctx.createBufferSource();
    switchSrc.buffer = this.buffers.white;
    const switchBp = ctx.createBiquadFilter();
    switchBp.type = 'bandpass';
    switchBp.Q.setValueAtTime(2.8, t0);
    switchBp.frequency.setValueAtTime(expanding ? 2750 : 2350, t0);
    const switchGain = ctx.createGain();
    switchGain.gain.setValueAtTime(0.0001, t0);
    switchGain.gain.linearRampToValueAtTime(0.018, t0 + 0.0008);
    switchGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.0048);

    // 2. Faint CRT / magnetic deflection coil micro-thump
    const coilOsc = ctx.createOscillator();
    coilOsc.type = 'sine';
    coilOsc.frequency.setValueAtTime(expanding ? 116 : 158, t0);
    coilOsc.frequency.exponentialRampToValueAtTime(expanding ? 168 : 94, t0 + coilDur);
    const coilLp = ctx.createBiquadFilter();
    coilLp.type = 'lowpass';
    coilLp.frequency.setValueAtTime(360, t0);
    const coilGain = ctx.createGain();
    coilGain.gain.setValueAtTime(0.0001, t0);
    coilGain.gain.linearRampToValueAtTime(0.042, t0 + 0.0032);
    coilGain.gain.exponentialRampToValueAtTime(0.0001, t0 + coilDur);

    latchOsc1.connect(latchGain1);
    latchGain1.connect(pan);
    latchOsc2.connect(latchGain2);
    latchGain2.connect(pan);
    switchSrc.connect(switchBp);
    switchBp.connect(switchGain);
    switchGain.connect(pan);
    coilOsc.connect(coilLp);
    coilLp.connect(coilGain);
    coilGain.connect(pan);

    latchOsc1.start(t0);
    latchOsc1.stop(t0 + 0.012);
    latchOsc2.start(bounceT);
    latchOsc2.stop(bounceT + 0.011);
    switchSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
    switchSrc.stop(t0 + 0.008);
    coilOsc.start(t0);
    coilOsc.stop(t0 + coilDur + 0.015);

    this.registerTransientVoice(
      [
        pan,
        latchOsc1,
        latchGain1,
        latchOsc2,
        latchGain2,
        switchSrc,
        switchBp,
        switchGain,
        coilOsc,
        coilLp,
        coilGain,
      ],
      [latchOsc1, latchOsc2, switchSrc, coilOsc],
      coilOsc,
      coilDur + 0.025
    );
  }

  // Warm ~130ms hardbound linen cover + archival paper spread rustle on opening/closing logbook
  private spawnBookOpenCloseRustle(opening: boolean): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const totalDur = randRange(0.124, 0.140);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(0.16, t0);
    pan.connect(this.worldBus);

    // 1. Muted hardbound linen cover flex / settle
    const coverDur = 0.095;
    const coverSrc = ctx.createBufferSource();
    coverSrc.buffer = this.buffers.brown;
    const coverBp = ctx.createBiquadFilter();
    coverBp.type = 'bandpass';
    coverBp.Q.setValueAtTime(1.25, t0);
    coverBp.frequency.setValueAtTime(opening ? 235 : 345, t0);
    coverBp.frequency.exponentialRampToValueAtTime(opening ? 375 : 195, t0 + coverDur);

    const coverGain = ctx.createGain();
    coverGain.gain.setValueAtTime(0.0001, t0);
    coverGain.gain.linearRampToValueAtTime(0.038, t0 + (opening ? 0.022 : 0.014));
    coverGain.gain.exponentialRampToValueAtTime(0.0001, t0 + coverDur);

    // 2. Archival matte paper spread rustle
    const paperT = t0 + 0.008;
    const paperDur = totalDur - 0.008;
    const paperSrc = ctx.createBufferSource();
    paperSrc.buffer = this.buffers.pink;

    const paperHp = ctx.createBiquadFilter();
    paperHp.type = 'highpass';
    paperHp.frequency.setValueAtTime(520, paperT);

    const paperBp = ctx.createBiquadFilter();
    paperBp.type = 'bandpass';
    paperBp.Q.setValueAtTime(1.15, paperT);
    paperBp.frequency.setValueAtTime(opening ? 1420 : 2160, paperT);
    paperBp.frequency.exponentialRampToValueAtTime(opening ? 2320 : 1220, paperT + paperDur);

    const paperLp = ctx.createBiquadFilter();
    paperLp.type = 'lowpass';
    paperLp.frequency.setValueAtTime(4500, paperT);

    const paperGain = ctx.createGain();
    const peak = safeGain(0.050 * randRange(0.92, 1.06), 0.068);
    paperGain.gain.setValueAtTime(0.0001, paperT);
    paperGain.gain.linearRampToValueAtTime(safeExpGain(peak * 0.78), paperT + 0.024);
    paperGain.gain.linearRampToValueAtTime(safeExpGain(peak), paperT + 0.054);
    paperGain.gain.exponentialRampToValueAtTime(0.0001, paperT + paperDur);

    coverSrc.connect(coverBp);
    coverBp.connect(coverGain);
    coverGain.connect(pan);

    paperSrc.connect(paperHp);
    paperHp.connect(paperBp);
    paperBp.connect(paperLp);
    paperLp.connect(paperGain);
    paperGain.connect(pan);

    coverSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.brown.duration - 0.5)));
    coverSrc.stop(t0 + coverDur + 0.015);
    paperSrc.start(paperT, randRange(0, Math.max(0.1, this.buffers.pink.duration - 0.5)));
    paperSrc.stop(t0 + totalDur + 0.02);

    this.registerTransientVoice(
      [pan, coverSrc, coverBp, coverGain, paperSrc, paperHp, paperBp, paperLp, paperGain],
      [coverSrc, paperSrc],
      paperSrc,
      totalDur + 0.03
    );
  }

  // Delicate ~85ms matte paper page-flip brush on spread turn
  private spawnBookPageFlipBrush(): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.004;
    const dur = randRange(0.080, 0.092);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(0.15, t0);
    pan.pan.linearRampToValueAtTime(0.07, t0 + dur);
    pan.connect(this.worldBus);

    const pageSrc = ctx.createBufferSource();
    pageSrc.buffer = this.buffers.pink;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(660, t0);

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.35, t0);
    bp.frequency.setValueAtTime(1320, t0);
    bp.frequency.exponentialRampToValueAtTime(2580, t0 + dur * 0.45);
    bp.frequency.exponentialRampToValueAtTime(1540, t0 + dur);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4700, t0);

    const gain = ctx.createGain();
    const peak = safeGain(0.042 * randRange(0.92, 1.08), 0.058);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    // Subtle soft sheet settle beneath the paper brush
    const settleT = t0 + 0.032;
    const settleDur = dur - 0.032;
    const settleSrc = ctx.createBufferSource();
    settleSrc.buffer = this.buffers.brown;
    const settleBp = ctx.createBiquadFilter();
    settleBp.type = 'bandpass';
    settleBp.Q.setValueAtTime(1.4, settleT);
    settleBp.frequency.setValueAtTime(290, settleT);
    const settleGain = ctx.createGain();
    settleGain.gain.setValueAtTime(0.0001, settleT);
    settleGain.gain.linearRampToValueAtTime(0.020, settleT + 0.012);
    settleGain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    pageSrc.connect(hp);
    hp.connect(bp);
    bp.connect(lp);
    lp.connect(gain);
    gain.connect(pan);

    settleSrc.connect(settleBp);
    settleBp.connect(settleGain);
    settleGain.connect(pan);

    pageSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.pink.duration - 0.5)));
    pageSrc.stop(t0 + dur + 0.02);
    settleSrc.start(settleT, randRange(0, Math.max(0.1, this.buffers.brown.duration - 0.5)));
    settleSrc.stop(t0 + dur + 0.015);

    this.registerTransientVoice(
      [pan, pageSrc, hp, bp, lp, gain, settleSrc, settleBp, settleGain],
      [pageSrc, settleSrc],
      pageSrc,
      dur + 0.03
    );
  }

  // Delicate quartz-glass thermal expansion micro-tick during upper stratospheric entry
  private spawnThermalGlassTick(intensity: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const dur = randRange(0.014, 0.030);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = randRange(2950, 5350);
    osc.frequency.setValueAtTime(safeFreq(ctx, f0), t0);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, f0 * 0.94), t0 + dur);

    const rimOsc = ctx.createOscillator();
    rimOsc.type = 'triangle';
    rimOsc.frequency.setValueAtTime(safeFreq(ctx, randRange(860, 1280)), t0);
    const rimMix = ctx.createGain();
    rimMix.gain.setValueAtTime(0.28, t0);

    const env = ctx.createGain();
    const peak = safeGain((0.016 + 0.020 * intensity) * randRange(0.75, 1.15), 0.045);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0014);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const side = Math.random() < 0.5 ? -1 : 1;
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(side * randRange(0.52, 0.90)), t0);

    osc.connect(env);
    rimOsc.connect(rimMix);
    rimMix.connect(env);
    env.connect(pan);
    pan.connect(this.worldBus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.015);
    rimOsc.start(t0);
    rimOsc.stop(t0 + dur + 0.015);

    this.registerTransientVoice([osc, rimOsc, rimMix, env, pan], [osc, rimOsc], osc, dur + 0.03);
  }

  // Sweeping ~0.9s curved-glass pressure-wall shear whoosh (160 -> 580 -> 210 Hz) on plunging into dense cloud
  private spawnCloudWallWhoosh(strength: number, normSpeed: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.008;
    const dur = randRange(0.84, 0.98);
    const crestT = t0 + dur * 0.30;

    const pinkSrc = ctx.createBufferSource();
    pinkSrc.buffer = this.buffers.pink;
    pinkSrc.loop = true;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.05, t0);
    const peakHz = safeFreq(ctx, 580 * lerp(0.88, 1.18, clamp(normSpeed, 0, 1)));
    bp.frequency.setValueAtTime(160, t0);
    bp.frequency.exponentialRampToValueAtTime(peakHz, crestT);
    bp.frequency.exponentialRampToValueAtTime(210, t0 + dur);

    const subSrc = ctx.createBufferSource();
    subSrc.buffer = this.buffers.brown;
    subSrc.loop = true;
    const subLp = ctx.createBiquadFilter();
    subLp.type = 'lowpass';
    subLp.Q.setValueAtTime(1.4, t0);
    subLp.frequency.setValueAtTime(145, t0);
    const subMix = ctx.createGain();
    subMix.gain.setValueAtTime(0.55, t0);

    const env = ctx.createGain();
    const peak = safeGain((0.11 + 0.11 * strength) * lerp(0.75, 1.1, clamp(normSpeed, 0, 1)), 0.25);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), crestT);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const panStart = randRange(-0.58, 0.58);
    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(panStart), t0);
    pan.pan.linearRampToValueAtTime(safePan(-panStart * 0.65), t0 + dur);

    const nodes: AudioNode[] = [pinkSrc, bp, subSrc, subLp, subMix, env, pan];
    pinkSrc.connect(bp);
    bp.connect(env);
    subSrc.connect(subLp);
    subLp.connect(subMix);
    subMix.connect(env);
    env.connect(pan);
    pan.connect(this.worldBus);

    if (this.reverbSend) {
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.22, t0);
      pan.connect(wet);
      wet.connect(this.reverbSend);
      nodes.push(wet);
    }

    pinkSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.pink.duration - 1.2)));
    pinkSrc.stop(t0 + dur + 0.04);
    subSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.brown.duration - 1.2)));
    subSrc.stop(t0 + dur + 0.04);

    this.registerTransientVoice(nodes, [pinkSrc, subSrc], pinkSrc, dur + 0.06);
  }

  // Sharp stereo crystalline armored-glass fracture-propagation crack synced with integrity drops
  private spawnGlassFractureSnap(severity: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const basePan = randRange(-0.85, 0.85);
    const creepDir = basePan > 0 ? -1 : 1;

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    // 1. Rapid 3-impulse 1.8-6.5 kHz brittle quartz cleavage propagating inward from rim
    let cursor = 0;
    for (let i = 0; i < 3; i++) {
      const st = t0 + cursor;
      const dur = randRange(0.022, 0.046);
      const fStart = randRange(1850, 6400);

      const cleaveOsc = ctx.createOscillator();
      cleaveOsc.type = i === 0 ? 'triangle' : 'sine';
      cleaveOsc.frequency.setValueAtTime(safeFreq(ctx, fStart), st);
      cleaveOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, fStart * 0.78), st + dur);

      const snapNoise = ctx.createBufferSource();
      snapNoise.buffer = this.buffers.white;
      const snapBp = ctx.createBiquadFilter();
      snapBp.type = 'bandpass';
      snapBp.Q.setValueAtTime(3.1, st);
      snapBp.frequency.setValueAtTime(safeFreq(ctx, randRange(3100, 5900)), st);
      const snapMix = ctx.createGain();
      snapMix.gain.setValueAtTime(0.55, st);

      const g = ctx.createGain();
      const impWeight = i === 0 ? 1.0 : i === 1 ? 0.72 : 0.48;
      const peak = safeGain((0.095 + 0.125 * severity) * impWeight, 0.25);
      g.gain.setValueAtTime(0.0001, st);
      g.gain.linearRampToValueAtTime(safeExpGain(peak), st + 0.0018);
      g.gain.exponentialRampToValueAtTime(0.0001, st + dur);

      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(safePan(basePan + creepDir * i * 0.14), st);

      cleaveOsc.connect(g);
      snapNoise.connect(snapBp);
      snapBp.connect(snapMix);
      snapMix.connect(g);
      g.connect(p);
      p.connect(this.worldBus);

      cleaveOsc.start(st);
      cleaveOsc.stop(st + dur + 0.015);
      snapNoise.start(st, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
      snapNoise.stop(st + 0.012);

      nodes.push(cleaveOsc, snapNoise, snapBp, snapMix, g, p);
      sources.push(cleaveOsc, snapNoise);
      cursor += randRange(0.012, 0.026);
    }

    // 2. ~420 Hz thick spherical armored-glass shell ring
    const ringDur = randRange(0.19, 0.26);
    const ringOsc = ctx.createOscillator();
    ringOsc.type = 'sine';
    const ringHz = randRange(398, 448);
    ringOsc.frequency.setValueAtTime(safeFreq(ctx, ringHz), t0);
    ringOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, ringHz * 0.96), t0 + ringDur);

    const ringGain = ctx.createGain();
    const ringPeak = safeGain(0.065 + 0.085 * severity, 0.16);
    ringGain.gain.setValueAtTime(0.0001, t0);
    ringGain.gain.linearRampToValueAtTime(safeExpGain(ringPeak), t0 + 0.005);
    ringGain.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

    const ringPan = ctx.createStereoPanner();
    ringPan.pan.setValueAtTime(safePan(basePan * 0.65), t0);

    ringOsc.connect(ringGain);
    ringGain.connect(ringPan);
    ringPan.connect(this.worldBus);

    ringOsc.start(t0);
    ringOsc.stop(t0 + ringDur + 0.025);

    nodes.push(ringOsc, ringGain, ringPan);
    sources.push(ringOsc);

    // ringOsc (t0 + 0.215..0.285) strictly outlasts all 3 short cleave impulses (max t0 + ~0.115)
    this.registerTransientVoice(nodes, sources, ringOsc, ringDur + 0.04);
  }

  // Dry 2.8-5.5 kHz avionics receiver dropout static tick during UAP electromagnetic interference
  private spawnEmiStaticTick(intensity: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.004;
    const dur = randRange(0.006, 0.016);

    const src = ctx.createBufferSource();
    src.buffer = this.buffers.white;

    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(2.6, t0);
    bp.frequency.setValueAtTime(safeFreq(ctx, randRange(2850, 5450)), t0);

    const gain = ctx.createGain();
    const peak = safeGain((0.014 + 0.022 * intensity) * randRange(0.65, 1.15), 0.042);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.0012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(randRange(-0.48, 0.48)), t0);

    src.connect(bp);
    bp.connect(gain);
    gain.connect(pan);
    pan.connect(this.worldBus);

    src.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
    src.stop(t0 + dur + 0.012);

    this.registerTransientVoice([src, bp, gain, pan], [src], src, dur + 0.025);
  }

  // Visceral ~0.4s direct hull-strike electric discharge crack + heavy glass-dome pressure bang
  private spawnHullStrikeBlackoutBang(): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.004;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    // Soft-clipping limiter stage so the direct strike hits viscerally without speaker distortion
    const strikeClip = ctx.createWaveShaper();
    if (this.hullSatCurve) {
      strikeClip.curve = this.hullSatCurve;
    }
    strikeClip.oversample = 'none';
    const outGain = ctx.createGain();
    outGain.gain.setValueAtTime(0.78, t0);
    strikeClip.connect(outGain);
    outGain.connect(this.worldBus);
    nodes.push(strikeClip, outGain);

    // 1. High-voltage canopy discharge arc snap (0..0.068s)
    const arcDur = 0.068;
    const arcSrc = ctx.createBufferSource();
    arcSrc.buffer = this.buffers.white;
    const arcBp = ctx.createBiquadFilter();
    arcBp.type = 'bandpass';
    arcBp.Q.setValueAtTime(1.15, t0);
    arcBp.frequency.setValueAtTime(2650, t0);
    arcBp.frequency.exponentialRampToValueAtTime(720, t0 + arcDur);
    const arcGain = ctx.createGain();
    arcGain.gain.setValueAtTime(0.0001, t0);
    arcGain.gain.linearRampToValueAtTime(0.62, t0 + 0.0025);
    arcGain.gain.exponentialRampToValueAtTime(0.0001, t0 + arcDur);

    const whipOsc = ctx.createOscillator();
    whipOsc.type = 'triangle';
    whipOsc.frequency.setValueAtTime(3600, t0);
    whipOsc.frequency.exponentialRampToValueAtTime(240, t0 + 0.042);
    const whipGain = ctx.createGain();
    whipGain.gain.setValueAtTime(0.0001, t0);
    whipGain.gain.linearRampToValueAtTime(0.36, t0 + 0.0018);
    whipGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);

    arcSrc.connect(arcBp);
    arcBp.connect(arcGain);
    arcGain.connect(strikeClip);
    whipOsc.connect(whipGain);
    whipGain.connect(strikeClip);

    arcSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
    arcSrc.stop(t0 + arcDur + 0.015);
    whipOsc.start(t0);
    whipOsc.stop(t0 + 0.055);
    nodes.push(arcSrc, arcBp, arcGain, whipOsc, whipGain);
    sources.push(arcSrc, whipOsc);

    // 2. Heavy spherical glass-dome sub-bass pressure bang + shell ring (0..0.41s)
    const subDur = 0.41;
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(86.0, t0);
    subOsc.frequency.exponentialRampToValueAtTime(23.0, t0 + subDur * 0.85);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, t0);
    subGain.gain.linearRampToValueAtTime(0.68, t0 + 0.010);
    subGain.gain.exponentialRampToValueAtTime(0.0001, t0 + subDur);

    const blastDur = 0.36;
    const blastSrc = ctx.createBufferSource();
    blastSrc.buffer = this.buffers.brown;
    const blastLp = ctx.createBiquadFilter();
    blastLp.type = 'lowpass';
    blastLp.Q.setValueAtTime(1.9, t0);
    blastLp.frequency.setValueAtTime(220, t0);
    blastLp.frequency.exponentialRampToValueAtTime(42, t0 + blastDur);
    const blastGain = ctx.createGain();
    blastGain.gain.setValueAtTime(0.0001, t0);
    blastGain.gain.linearRampToValueAtTime(0.54, t0 + 0.012);
    blastGain.gain.exponentialRampToValueAtTime(0.0001, t0 + blastDur);

    const ringDur = 0.34;
    const ringOsc = ctx.createOscillator();
    ringOsc.type = 'sine';
    ringOsc.frequency.setValueAtTime(386, t0);
    ringOsc.frequency.exponentialRampToValueAtTime(366, t0 + ringDur);
    const ringGain = ctx.createGain();
    ringGain.gain.setValueAtTime(0.0001, t0);
    ringGain.gain.linearRampToValueAtTime(0.14, t0 + 0.005);
    ringGain.gain.exponentialRampToValueAtTime(0.0001, t0 + ringDur);

    subOsc.connect(subGain);
    subGain.connect(strikeClip);
    blastSrc.connect(blastLp);
    blastLp.connect(blastGain);
    blastGain.connect(strikeClip);
    ringOsc.connect(ringGain);
    ringGain.connect(strikeClip);

    subOsc.start(t0);
    subOsc.stop(t0 + subDur + 0.03);
    blastSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.brown.duration - 0.8)));
    blastSrc.stop(t0 + blastDur + 0.025);
    ringOsc.start(t0);
    ringOsc.stop(t0 + ringDur + 0.025);

    nodes.push(subOsc, subGain, blastSrc, blastLp, blastGain, ringOsc, ringGain);
    sources.push(subOsc, blastSrc, ringOsc);

    this.registerTransientVoice(nodes, sources, subOsc, subDur + 0.05);
  }

  // Physical heavy contactor / solenoid relay clack during staggered gravity-core reboot flicker
  private spawnRebootRelayClack(powerLevel: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.004;
    const thunkDur = 0.034;

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(randRange(-0.22, 0.22)), t0);
    pan.connect(this.worldBus);

    const snapOsc = ctx.createOscillator();
    snapOsc.type = 'triangle';
    snapOsc.frequency.setValueAtTime(1680, t0);
    snapOsc.frequency.exponentialRampToValueAtTime(660, t0 + 0.012);
    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, t0);
    snapGain.gain.linearRampToValueAtTime(safeExpGain(0.042 * (0.5 + 0.5 * powerLevel)), t0 + 0.0012);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.013);

    const sparkSrc = ctx.createBufferSource();
    sparkSrc.buffer = this.buffers.white;
    const sparkBp = ctx.createBiquadFilter();
    sparkBp.type = 'bandpass';
    sparkBp.Q.setValueAtTime(2.4, t0);
    sparkBp.frequency.setValueAtTime(2950, t0);
    const sparkGain = ctx.createGain();
    sparkGain.gain.setValueAtTime(0.0001, t0);
    sparkGain.gain.linearRampToValueAtTime(0.028, t0 + 0.001);
    sparkGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.007);

    const thunkOsc = ctx.createOscillator();
    thunkOsc.type = 'sine';
    thunkOsc.frequency.setValueAtTime(195, t0);
    thunkOsc.frequency.exponentialRampToValueAtTime(82, t0 + thunkDur);
    const thunkGain = ctx.createGain();
    thunkGain.gain.setValueAtTime(0.0001, t0);
    thunkGain.gain.linearRampToValueAtTime(safeExpGain(0.068 * (0.45 + 0.55 * powerLevel)), t0 + 0.0025);
    thunkGain.gain.exponentialRampToValueAtTime(0.0001, t0 + thunkDur);

    snapOsc.connect(snapGain);
    snapGain.connect(pan);
    sparkSrc.connect(sparkBp);
    sparkBp.connect(sparkGain);
    sparkGain.connect(pan);
    thunkOsc.connect(thunkGain);
    thunkGain.connect(pan);

    snapOsc.start(t0);
    snapOsc.stop(t0 + 0.018);
    sparkSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
    sparkSrc.stop(t0 + 0.011);
    thunkOsc.start(t0);
    thunkOsc.stop(t0 + thunkDur + 0.015);

    this.registerTransientVoice(
      [pan, snapOsc, snapGain, sparkSrc, sparkBp, sparkGain, thunkOsc, thunkGain],
      [snapOsc, sparkSrc, thunkOsc],
      thunkOsc,
      thunkDur + 0.025
    );
  }

  // Lonely submarine-like directional double-ping transponder chirp (1320 -> 1180 Hz) from Li Jun hardware
  private spawnBeaconDoublePing(panVal: number, frontFactor: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.006;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.setValueAtTime(1.1, t0);
    lp.frequency.setValueAtTime(safeFreq(ctx, lerp(1420, 2320, frontFactor)), t0);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(panVal), t0);

    lp.connect(pan);
    pan.connect(this.worldBus);
    nodes.push(lp, pan);

    if (this.reverbSend) {
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.36, t0);
      pan.connect(wet);
      wet.connect(this.reverbSend);
      nodes.push(wet);
    }

    const pings = [
      { offset: 0.0, hz: 1320, dur: 0.055, amp: 0.052 },
      { offset: 0.086, hz: 1180, dur: 0.062, amp: 0.040 },
    ];

    let lastOsc: OscillatorNode | null = null;
    for (const p of pings) {
      const st = t0 + p.offset;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.hz, st);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, st);
      g.gain.linearRampToValueAtTime(safeExpGain(p.amp * (0.72 + 0.28 * frontFactor)), st + 0.0035);
      g.gain.exponentialRampToValueAtTime(0.0001, st + p.dur);

      osc.connect(g);
      g.connect(lp);
      osc.start(st);
      osc.stop(st + p.dur + 0.015);

      nodes.push(osc, g);
      sources.push(osc);
      lastOsc = osc;
    }

    if (lastOsc) {
      this.registerTransientVoice(nodes, sources, lastOsc, 0.19);
    }
  }

  // Quiet FSK telemetry handshake packet tick (960 / 1140 Hz, <= 0.025 gain) while capturing beacon log
  private spawnBeaconFskTick(panVal: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.003;
    const dur = 0.019;
    const hz = Math.random() < 0.5 ? 960 : 1140;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz, t0);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1600, t0);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.020, t0 + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(panVal), t0);

    osc.connect(lp);
    lp.connect(g);
    g.connect(pan);
    pan.connect(this.worldBus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.012);

    this.registerTransientVoice([osc, lp, g, pan], [osc], osc, dur + 0.025);
  }

  // Clean muted two-tone avionics capture-complete chime when black-box handshake reaches >= 0.98
  private spawnBeaconCaptureConfirm(): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.006;
    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1550, t0);
    lp.connect(this.worldBus);
    nodes.push(lp);

    if (this.reverbSend) {
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.22, t0);
      lp.connect(wet);
      wet.connect(this.reverbSend);
      nodes.push(wet);
    }

    const tones = [
      { offset: 0.0, hz: 740, dur: 0.092, amp: 0.034 },
      { offset: 0.095, hz: 988, dur: 0.145, amp: 0.038 },
    ];

    let lastOsc: OscillatorNode | null = null;
    for (const tn of tones) {
      const st = t0 + tn.offset;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(tn.hz, st);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, st);
      g.gain.linearRampToValueAtTime(tn.amp, st + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, st + tn.dur);

      osc.connect(g);
      g.connect(lp);
      osc.start(st);
      osc.stop(st + tn.dur + 0.018);

      nodes.push(osc, g);
      sources.push(osc);
      lastOsc = osc;
    }

    if (lastOsc) {
      this.registerTransientVoice(nodes, sources, lastOsc, 0.28);
    }
  }

  // Sparse ghostly shortwave static burst shaped by dual vocal-tract formant filters (gain <= 0.042)
  private spawnGhostRadioEchoBurst(strength: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.01;
    const sylCount = Math.random() < 0.5 ? 3 : 4;

    // Build syllabic formant trajectory first so totalDur strictly encloses all scheduled ramps
    interface SyllableSpec {
      start: number;
      peakT: number;
      end: number;
      f1Start: number;
      f1End: number;
      f2Start: number;
      f2End: number;
      weight: number;
    }
    const syllables: SyllableSpec[] = [];
    let cursor = 0.16;
    for (let s = 0; s < sylCount; s++) {
      const sDur = randRange(0.20, 0.31);
      const start = t0 + cursor;
      const peakT = start + sDur * 0.36;
      const end = start + sDur;
      syllables.push({
        start,
        peakT,
        end,
        f1Start: randRange(385, 625),
        f1End: randRange(390, 635),
        f2Start: randRange(1060, 1820),
        f2End: randRange(1080, 1840),
        weight: s === 0 ? 0.85 : s === 1 ? 1.0 : randRange(0.55, 0.88),
      });
      cursor += sDur + randRange(0.08, 0.16);
    }
    const totalDur = cursor + 0.26;

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    // Narrowband SSB long-wave radio passband + stereo pan + canyon/abyss reverb send
    const radioHp = ctx.createBiquadFilter();
    radioHp.type = 'highpass';
    radioHp.frequency.setValueAtTime(320, t0);

    const radioLp = ctx.createBiquadFilter();
    radioLp.type = 'lowpass';
    radioLp.frequency.setValueAtTime(2550, t0);

    const masterBurstGain = ctx.createGain();
    const masterPeak = safeGain((0.026 + 0.016 * clamp(strength, 0, 1)) * randRange(0.88, 1.04), 0.042);
    masterBurstGain.gain.setValueAtTime(0.0001, t0);
    masterBurstGain.gain.linearRampToValueAtTime(safeExpGain(masterPeak), t0 + 0.14);
    masterBurstGain.gain.linearRampToValueAtTime(safeExpGain(masterPeak * 0.82), t0 + totalDur - 0.22);
    masterBurstGain.gain.exponentialRampToValueAtTime(0.0001, t0 + totalDur);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(randRange(-0.28, 0.28)), t0);

    radioHp.connect(radioLp);
    radioLp.connect(masterBurstGain);
    masterBurstGain.connect(pan);
    pan.connect(this.worldBus);
    nodes.push(radioHp, radioLp, masterBurstGain, pan);

    if (this.reverbSend) {
      const wet = ctx.createGain();
      wet.gain.setValueAtTime(0.45, t0);
      pan.connect(wet);
      wet.connect(this.reverbSend);
      nodes.push(wet);
    }

    // 1. Shortwave static bed
    const staticSrc = ctx.createBufferSource();
    staticSrc.buffer = this.buffers.white;
    staticSrc.loop = true;
    const staticMix = ctx.createGain();
    staticMix.gain.setValueAtTime(0.48, t0);
    staticSrc.connect(staticMix);
    staticMix.connect(radioHp);
    staticSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.white.duration - 1.0)));
    staticSrc.stop(t0 + totalDur + 0.04);
    nodes.push(staticSrc, staticMix);
    sources.push(staticSrc);

    // 2. Faint drifting SSB heterodyne carrier whistle
    const hetOsc = ctx.createOscillator();
    hetOsc.type = 'sine';
    const hetStart = randRange(1480, 1940);
    hetOsc.frequency.setValueAtTime(safeFreq(ctx, hetStart), t0);
    hetOsc.frequency.linearRampToValueAtTime(safeFreq(ctx, hetStart + randRange(-42, 42)), t0 + totalDur);
    const hetMix = ctx.createGain();
    hetMix.gain.setValueAtTime(0.11, t0);
    hetOsc.connect(hetMix);
    hetMix.connect(radioHp);
    hetOsc.start(t0);
    hetOsc.stop(t0 + totalDur + 0.02);
    nodes.push(hetOsc, hetMix);
    sources.push(hetOsc);

    // 3. Warped glottal + aspiration source shaped by dual vocal-tract formants (F1 & F2)
    const glottalOsc = ctx.createOscillator();
    glottalOsc.type = 'sawtooth';
    const f0Voice = randRange(132, 162);
    glottalOsc.frequency.setValueAtTime(safeFreq(ctx, f0Voice), t0);
    glottalOsc.frequency.linearRampToValueAtTime(safeFreq(ctx, f0Voice * randRange(0.88, 1.08)), t0 + totalDur);
    const glottalMix = ctx.createGain();
    glottalMix.gain.setValueAtTime(0.38, t0);

    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = this.buffers.pink;
    breathSrc.loop = true;
    const breathMix = ctx.createGain();
    breathMix.gain.setValueAtTime(0.65, t0);

    const formantF1 = ctx.createBiquadFilter();
    formantF1.type = 'bandpass';
    formantF1.Q.setValueAtTime(7.5, t0);
    formantF1.frequency.setValueAtTime(syllables[0].f1Start, t0);

    const formantF2 = ctx.createBiquadFilter();
    formantF2.type = 'bandpass';
    formantF2.Q.setValueAtTime(9.0, t0);
    formantF2.frequency.setValueAtTime(syllables[0].f2Start, t0);
    const f2Mix = ctx.createGain();
    f2Mix.gain.setValueAtTime(0.78, t0);

    const sylGate = ctx.createGain();
    sylGate.gain.setValueAtTime(0.0001, t0);

    for (const syl of syllables) {
      formantF1.frequency.setValueAtTime(safeFreq(ctx, syl.f1Start), syl.start);
      formantF1.frequency.exponentialRampToValueAtTime(safeFreq(ctx, syl.f1End), syl.end);
      formantF2.frequency.setValueAtTime(safeFreq(ctx, syl.f2Start), syl.start);
      formantF2.frequency.exponentialRampToValueAtTime(safeFreq(ctx, syl.f2End), syl.end);

      sylGate.gain.setValueAtTime(0.0001, syl.start);
      sylGate.gain.linearRampToValueAtTime(safeExpGain(0.92 * syl.weight), syl.peakT);
      sylGate.gain.exponentialRampToValueAtTime(0.0001, syl.end);
    }

    glottalOsc.connect(glottalMix);
    breathSrc.connect(breathMix);
    glottalMix.connect(formantF1);
    glottalMix.connect(formantF2);
    breathMix.connect(formantF1);
    breathMix.connect(formantF2);

    formantF1.connect(sylGate);
    formantF2.connect(f2Mix);
    f2Mix.connect(sylGate);
    sylGate.connect(radioHp);

    glottalOsc.start(t0);
    glottalOsc.stop(t0 + totalDur + 0.02);
    breathSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.pink.duration - 1.0)));
    breathSrc.stop(t0 + totalDur + 0.02);

    nodes.push(glottalOsc, glottalMix, breathSrc, breathMix, formantF1, formantF2, f2Mix, sylGate);
    sources.push(glottalOsc, breathSrc);

    // staticSrc (t0 + totalDur + 0.04) strictly outlasts all other sources in this voice
    this.registerTransientVoice(nodes, sources, staticSrc, totalDur + 0.06);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unlocked = false;

    this.thunderSynth?.dispose();
    this.thunderSynth = null;

    this.cleanupAllTransients();

    for (const src of this.persistentSources) {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
    this.persistentSources.length = 0;

    for (const node of this.persistentNodes) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    }
    this.persistentNodes.length = 0;

    const ctx = this.ctx;
    this.ctx = null;
    this.buffers = null;
    if (ctx) {
      ctx.onstatechange = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {
          // Ignore close errors during teardown
        });
      }
    }
  }
}
