// Master procedural Web Audio engine for Night Flight (M3 Immersive Physical Soundscape).
// Zero background music, 100% Web Audio procedural synthesis driven continuously by ShipTelemetry:
//   1. Spherical glass-bubble aerodynamic wind rush (vacuum silence -> stratospheric whistle -> storm roar)
//   2. Grounded gravity core deep infrasonic hum (strains under load, cuts dead on blackout w/ droop & reboot)
//   3. Glass shell structural pressure creaks, restrained pressure warning double-thump, and implosion collapse
//   4. Realistic speed-of-sound distance-delayed thunder via ThunderSynth
//   5. Ammonia rain wash & stochastic stereo ice hailstone pings on curved glass
//   6. St. Elmo's fire delicate electrostatic corona hiss & stereo micro-snaps
//   7. 360-degree directional mystery signal pulse & deep planetary abyssal infrasound

import { Vec3, clamp, dot3, lerp, smoothstep } from '../core/math';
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
const MAX_TRANSIENT_VOICES = 28;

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

  // Lifecycle tracking for leak-free disposal
  private persistentSources: AudioScheduledSourceNode[] = [];
  private persistentNodes: AudioNode[] = [];
  private transientVoices = new Set<TransientVoice>();

  // Edge detection & stochastic event timers
  private prevCorePower = 1.0;
  private prevImploded = false;
  private edgeInitialized = false;
  private creakCooldown = 2.2;
  private warningPulseCooldown = 0.6;
  private hailCooldown = 0.2;
  private staticCooldown = 0.15;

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
  }

  update(telemetry: ShipTelemetry, camRight: Vec3, camForward: Vec3): void {
    if (this.disposed) return;

    const corePower = clamp(safeFinite(telemetry.gravityCorePower, 1.0), 0, 1);
    const imploded = Boolean(telemetry.pressure?.imploded);

    if (!this.ctx || !this.unlocked || this.ctx.state !== 'running') {
      // Keep edge trackers in sync so unlocking mid-flight causes no spurious triggers.
      this.prevCorePower = corePower;
      this.prevImploded = imploded;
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
      this.edgeInitialized = true;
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
      // Pilot rebooted to safe depth or orbit — smoothly restore soundscape
      if (this.worldBus) {
        this.worldBus.gain.cancelScheduledValues(now);
        this.worldBus.gain.setTargetAtTime(1.0, now, 0.32);
      }
    }
    this.prevImploded = imploded;

    if (imploded) {
      this.prevCorePower = corePower;
      if (this.worldBus) {
        this.worldBus.gain.setTargetAtTime(0.0, now, 0.02);
      }
      return;
    }

    // Extract & sanitize telemetry parameters
    const altKm = safeFinite(telemetry.altKm, 100);
    const speedKmS = Math.max(0, safeFinite(telemetry.speedKmS, 0));
    const cloudDensity = clamp(safeFinite(telemetry.localCloudDensity, 0), 0, 1);
    const turbulence = clamp(safeFinite(telemetry.turbulence, 0), 0, 1);
    const rainRaw = clamp(safeFinite(telemetry.rainIntensity, 0), 0, 1);
    const stElmoRaw = clamp(safeFinite(telemetry.stElmoIntensity, 0), 0, 1);
    const shieldLoad = Math.max(0, safeFinite(telemetry.pressure?.shieldLoad, 0));
    const warningLevel = clamp(safeFinite(telemetry.pressure?.warningLevel, 0), 0, 1);
    const integrity = clamp(safeFinite(telemetry.pressure?.integrity, 1), 0, 1);
    const inCalmPocket = Boolean(telemetry.pressure?.inCalmAnomalyPocket);
    const calmScale = inCalmPocket ? 0.28 : 1.0;

    // Logarithmic airspeed normalization: 0 hover -> ~0.62 cruise -> ~0.91 max atmo -> ~1.25 high-speed
    const normSpeed = clamp(Math.log1p(speedKmS * 4.5) / Math.log1p(5.0), 0, 1.32);

    // -------------------------------------------------------------------------
    // LAYER 1: Spherical Glass-Bubble Aerodynamic Wind Rush
    // -------------------------------------------------------------------------
    // Completely silent in outer space vacuum (altKm > 180 km).
    const atmoFactor = smoothstep(180.0, 88.0, altKm);
    const superFluidShift = smoothstep(-140.0, -3500.0, altKm); // Gaseous storm -> dense supercritical H2 fluid

    // High-altitude thin stratospheric whistle (peaks 175 -> 90 km, eases into dense depths)
    const stratoEntry = smoothstep(180.0, 128.0, altKm) * (1.0 - 0.62 * smoothstep(94.0, 34.0, altKm));
    const whistleEnv =
      atmoFactor *
      (stratoEntry * (0.45 + 0.55 * normSpeed) + (1.0 - stratoEntry) * 0.24 * normSpeed * (1.0 - cloudDensity * 0.55)) *
      (1.0 - 0.85 * superFluidShift) *
      calmScale;

    if (this.windWhistleGain && this.windWhistleL && this.windWhistleR) {
      this.windWhistleGain.gain.setTargetAtTime(safeGain(whistleEnv * 0.145, 0.22), now, 0.16);
      const baseWhistleHz = lerp(560, 1120, clamp(normSpeed * 0.72 + stratoEntry * 0.28, 0, 1));
      this.windWhistleL.frequency.setTargetAtTime(safeFreq(ctx, baseWhistleHz), now, 0.25);
      this.windWhistleR.frequency.setTargetAtTime(safeFreq(ctx, baseWhistleHz * 1.11), now, 0.25);
    }

    // Mid-band turbulent cloud shear around curved dome
    const stormBed = smoothstep(138.0, 74.0, altKm);
    const midEnv =
      atmoFactor *
      (0.18 * stormBed + 0.42 * cloudDensity + 0.34 * turbulence + 0.32 * normSpeed * stormBed) *
      (1.0 - 0.58 * superFluidShift) *
      calmScale;

    if (this.windMidGain && this.windMidBp && this.windMidLp) {
      this.windMidGain.gain.setTargetAtTime(safeGain(midEnv * 0.24, 0.36), now, 0.14);
      const midCenterHz = lerp(230, 690, clamp(normSpeed * 0.62 + turbulence * 0.38, 0, 1)) * (1.0 - 0.42 * superFluidShift);
      const midLpHz = lerp(1850, 520, superFluidShift) * lerp(0.82, 1.15, normSpeed);
      this.windMidBp.frequency.setTargetAtTime(safeFreq(ctx, midCenterHz), now, 0.18);
      this.windMidLp.frequency.setTargetAtTime(safeFreq(ctx, midLpHz), now, 0.22);
    }

    // Deep curved-glass dome roar (thickens with clouds, turbulence, and supercritical fluid density)
    const lowEnv =
      atmoFactor *
      (0.22 * stormBed + 0.48 * cloudDensity + 0.38 * turbulence + 0.28 * normSpeed * stormBed + 0.26 * superFluidShift) *
      calmScale;

    if (this.windLowGain && this.windLowLp) {
      this.windLowGain.gain.setTargetAtTime(safeGain(lowEnv * 0.34, 0.48), now, 0.14);
      const lowCutoffHz =
        lerp(105, 315, clamp(cloudDensity * 0.42 + turbulence * 0.38 + normSpeed * 0.28, 0, 1)) *
        (1.0 - 0.36 * superFluidShift);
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
    // LAYER 2: Gravity Core Deep Infrasonic Hum + Blackout / Restart Transients
    // -------------------------------------------------------------------------
    const coreActive = corePower >= 0.05;
    const prevCoreActive = this.prevCorePower >= 0.05;
    if (prevCoreActive && !coreActive) {
      this.spawnCorePowerDown();
    } else if (!prevCoreActive && coreActive) {
      this.spawnCoreReboot();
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
    // LAYER 5: Ammonia Rain & Ice Hail on Curved Glass
    // -------------------------------------------------------------------------
    const rain = rainRaw * smoothstep(118.0, 90.0, altKm) * (inCalmPocket ? 0.22 : 1.0);
    if (this.rainHighGain && this.rainBodyGain && this.rainBp) {
      const speedBright = 0.72 + 0.42 * normSpeed;
      this.rainHighGain.gain.setTargetAtTime(safeGain(rain * 0.14 * speedBright, 0.24), now, 0.14);
      this.rainBodyGain.gain.setTargetAtTime(safeGain(rain * 0.085, 0.15), now, 0.16);
      this.rainBp.frequency.setTargetAtTime(
        safeFreq(ctx, lerp(1650, 2950, clamp(normSpeed * 0.7 + rain * 0.3, 0, 1))),
        now,
        0.18
      );
    }

    this.hailCooldown -= dt;
    if (rain > 0.06 && this.hailCooldown <= 0) {
      this.spawnHailOrDrop(rain, normSpeed);
      const rateScale = clamp(rain * (0.62 + 0.72 * normSpeed), 0.08, 1.4);
      this.hailCooldown = randRange(0.075, 0.34) / rateScale;
    }

    // -------------------------------------------------------------------------
    // LAYER 6: St. Elmo's Fire Electrostatic Crackle
    // -------------------------------------------------------------------------
    const stElmo = stElmoRaw * smoothstep(130.0, 95.0, altKm);
    if (this.stElmoGain) {
      const coronaFlicker = 0.72 + 0.28 * Math.sin(t * 11.7) * Math.cos(t * 4.3);
      this.stElmoGain.gain.setTargetAtTime(safeGain(stElmo * 0.036 * coronaFlicker, 0.06), now, 0.08);
    }

    this.staticCooldown -= dt;
    if (stElmo > 0.05 && this.staticCooldown <= 0) {
      this.spawnStElmoMicroCluster(stElmo);
      this.staticCooldown = randRange(0.09, 0.48) / clamp(stElmo * 1.15, 0.12, 1.3);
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
      const targetAbyssGain = (abyssDepth * 0.14 + ultraDepth * 0.085) * slowBreath;
      this.abyssGain.gain.setTargetAtTime(safeGain(targetAbyssGain, 0.26), now, 0.25);
      this.abyssOsc3Gain.gain.setTargetAtTime(safeGain(0.14 + ultraDepth * 0.26, 0.45), now, 0.30);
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

  // Ice hailstone crisp ping & heavy ammonia raindrop impact on curved glass
  private spawnHailOrDrop(rain: number, normSpeed: number): void {
    if (!this.ctx || !this.worldBus) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const isHail = Math.random() < 0.36;
    const dur = isHail ? randRange(0.018, 0.048) : randRange(0.012, 0.026);

    const osc = ctx.createOscillator();
    osc.type = isHail ? 'sine' : 'triangle';
    const startHz = isHail
      ? randRange(1850, 3950) * (0.92 + 0.18 * normSpeed)
      : randRange(720, 1550);
    osc.frequency.setValueAtTime(safeFreq(ctx, startHz), t0);
    osc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, startHz * (isHail ? 0.91 : 0.72)), t0 + dur);

    const env = ctx.createGain();
    const peak = safeGain(
      (isHail ? 0.032 : 0.022) * (0.45 + 0.55 * rain) * (0.75 + 0.35 * normSpeed) * randRange(0.55, 1.15),
      0.085
    );
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(safeExpGain(peak), t0 + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    const pan = ctx.createStereoPanner();
    pan.pan.setValueAtTime(safePan(randRange(-0.92, 0.92)), t0);

    const nodes: AudioNode[] = [osc, env, pan];
    const sources: AudioScheduledSourceNode[] = [osc];

    if (isHail) {
      // Subtle hollow dome body knock beneath the crisp ice ping
      const knock = ctx.createOscillator();
      knock.type = 'sine';
      knock.frequency.setValueAtTime(randRange(460, 740), t0);
      knock.frequency.exponentialRampToValueAtTime(240, t0 + 0.022);
      const knockGain = ctx.createGain();
      knockGain.gain.setValueAtTime(safeExpGain(peak * 0.45), t0);
      knockGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.024);
      knock.connect(knockGain);
      knockGain.connect(pan);
      knock.start(t0);
      knock.stop(t0 + 0.03);
      nodes.push(knock, knockGain);
      sources.push(knock);
    }

    osc.connect(env);
    env.connect(pan);
    pan.connect(this.worldBus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.02);

    this.registerTransientVoice(nodes, sources, osc, dur + 0.04);
  }

  // Delicate stereo St. Elmo's fire electrostatic micro-snap cluster crawling on glass
  private spawnStElmoMicroCluster(intensity: number): void {
    if (!this.ctx || !this.worldBus || !this.buffers) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.005;
    const snapCount = Math.random() < 0.45 ? 1 : Math.random() < 0.78 ? 2 : 3;
    const basePan = randRange(-0.9, 0.9);

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];
    let cursor = 0;
    let lastSrc: AudioBufferSourceNode | null = null;
    let maxEnd = 0.04;

    for (let i = 0; i < snapCount; i++) {
      const st = t0 + cursor;
      const dur = randRange(0.004, 0.012);

      const src = ctx.createBufferSource();
      src.buffer = this.buffers.white;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(safeFreq(ctx, randRange(4100, 8200)), st);

      const gain = ctx.createGain();
      const peak = safeGain((0.022 + 0.046 * intensity) * randRange(0.55, 1.15), 0.09);
      gain.gain.setValueAtTime(0.0001, st);
      gain.gain.linearRampToValueAtTime(safeExpGain(peak), st + 0.0012);
      gain.gain.exponentialRampToValueAtTime(0.0001, st + dur);

      const pan = ctx.createStereoPanner();
      pan.pan.setValueAtTime(safePan(basePan + randRange(-0.14, 0.14)), st);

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
      cursor += randRange(0.018, 0.068);
    }

    if (lastSrc) {
      this.registerTransientVoice(nodes, sources, lastSrc, maxEnd);
    }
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
