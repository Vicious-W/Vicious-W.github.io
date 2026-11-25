// Physically inspired speed-of-sound delayed Jovian thunder & lightning crack synthesizer.
// Pure procedural Web Audio API synthesis with shared seamlessly looped noise buffers,
// distance-dependent air absorption, stereo azimuth panning, canyon-wall rolling echoes,
// and strict leak-free node lifecycle cleanup.

import { clamp } from '../core/math';
import { LightningAudioEvent } from '../world/shipState';

export interface SharedNoiseBuffers {
  pink: AudioBuffer;
  brown: AudioBuffer;
  white: AudioBuffer;
  reverbIR: AudioBuffer;
}

// Fast deterministic-friendly PRNG with per-call variation (seeded from performance/Math.random).
function randRange(lo: number, hi: number): number {
  return lo + (hi - lo) * Math.random();
}

export function safeFinite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function safeFreq(ctx: AudioContext, hz: number): number {
  const maxHz = Math.max(1000, ctx.sampleRate * 0.46);
  return clamp(safeFinite(hz, 200), 12, maxHz);
}

export function safeGain(g: number, maxGain = 2.0): number {
  return clamp(safeFinite(g, 0), 0, maxGain);
}

export function safeExpGain(g: number, maxGain = 2.0): number {
  return clamp(safeFinite(g, 0.0001), 0.0001, maxGain);
}

export function safePan(p: number): number {
  return clamp(safeFinite(p, 0), -1, 1);
}

// Crossfade buffer tail into head using equal-power cosine blend so looping is click-free.
function applySeamlessLoopCrossfade(data: Float32Array, fadeSamples: number): void {
  const len = data.length;
  const n = Math.min(fadeSamples, Math.floor(len * 0.25));
  if (n <= 1) return;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const fadeIn = Math.sin(t * Math.PI * 0.5);
    const fadeOut = Math.cos(t * Math.PI * 0.5);
    const tailIdx = len - n + i;
    data[i] = data[i] * fadeIn + data[tailIdx] * fadeOut;
  }
}

// Normalize a Float32Array to target peak without introducing NaN.
function normalizePeak(data: Float32Array, targetPeak: number): void {
  let maxAbs = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-6) return;
  const scale = targetPeak / maxAbs;
  for (let i = 0; i < data.length; i++) {
    data[i] *= scale;
  }
}

// Generate reusable stereo noise buffers & darkened cloud-chasm impulse response.
export function createSharedNoiseBuffers(ctx: AudioContext): SharedNoiseBuffers {
  const sr = ctx.sampleRate;

  // 1. Uncorrelated stereo white noise (5.0 s)
  const whiteLen = Math.floor(sr * 5.0);
  const white = ctx.createBuffer(2, whiteLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = white.getChannelData(ch);
    for (let i = 0; i < whiteLen; i++) {
      out[i] = Math.random() * 2 - 1;
    }
    applySeamlessLoopCrossfade(out, Math.floor(sr * 0.15));
  }

  // 2. Uncorrelated stereo pink noise via Paul Kellet 7-stage filter (7.0 s)
  const pinkLen = Math.floor(sr * 7.0);
  const pink = ctx.createBuffer(2, pinkLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = pink.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    // Pre-warm filter state to avoid startup transient
    for (let w = 0; w < 2048; w++) {
      const wn = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + wn * 0.0555179;
      b1 = 0.99332 * b1 + wn * 0.0750759;
      b2 = 0.96900 * b2 + wn * 0.1538520;
      b3 = 0.86650 * b3 + wn * 0.3104856;
      b4 = 0.55000 * b4 + wn * 0.5329522;
      b5 = -0.7616 * b5 - wn * 0.0168980;
      b6 = wn * 0.115926;
    }
    for (let i = 0; i < pinkLen; i++) {
      const wn = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + wn * 0.0555179;
      b1 = 0.99332 * b1 + wn * 0.0750759;
      b2 = 0.96900 * b2 + wn * 0.1538520;
      b3 = 0.86650 * b3 + wn * 0.3104856;
      b4 = 0.55000 * b4 + wn * 0.5329522;
      b5 = -0.7616 * b5 - wn * 0.0168980;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + wn * 0.5362;
      b6 = wn * 0.115926;
    }
    normalizePeak(out, 0.85);
    applySeamlessLoopCrossfade(out, Math.floor(sr * 0.25));
  }

  // 3. Uncorrelated stereo brown/red noise with gentle DC-blocker (8.0 s)
  const brownLen = Math.floor(sr * 8.0);
  const brown = ctx.createBuffer(2, brownLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = brown.getChannelData(ch);
    let last = 0;
    let dcPrevIn = 0;
    let dcPrevOut = 0;
    for (let w = 0; w < 2048; w++) {
      last = (last + 0.024 * (Math.random() * 2 - 1)) * 0.994;
    }
    for (let i = 0; i < brownLen; i++) {
      const wn = Math.random() * 2 - 1;
      last = (last + 0.024 * wn) * 0.994;
      // 1st-order DC-blocking highpass (~10 Hz)
      const hp = last - dcPrevIn + 0.9985 * dcPrevOut;
      dcPrevIn = last;
      dcPrevOut = hp;
      out[i] = hp;
    }
    normalizePeak(out, 0.88);
    applySeamlessLoopCrossfade(out, Math.floor(sr * 0.35));
  }

  // 4. Procedural darkened cloud-chasm diffuse reverb impulse response (2.6 s)
  // High frequencies absorb quickly while deep cavern sub-rumble lingers smoothly.
  const irLen = Math.floor(sr * 2.6);
  const reverbIR = ctx.createBuffer(2, irLen, sr);
  for (let ch = 0; ch < 2; ch++) {
    const out = reverbIR.getChannelData(ch);
    let lpState = 0;
    for (let i = 0; i < irLen; i++) {
      const t = i / sr;
      // Smooth pre-delay fade-in over 28 ms so early reflections sit naturally behind direct hits
      const onset = clamp(t / 0.028, 0, 1);
      const decay = Math.exp(-t * 1.45);
      // Progressive air-absorption lowpass darkening over tail duration
      const alpha = clamp(0.42 * Math.exp(-t * 1.65) + 0.022, 0.02, 0.45);
      const wn = (Math.random() * 2 - 1) * onset * decay;
      lpState += alpha * (wn - lpState);
      out[i] = lpState;
    }
    normalizePeak(out, 0.55);
  }

  return { pink, brown, white, reverbIR };
}

// Subtle soft-clip curve for close high-voltage crackle/shockwave body.
function createSoftSaturationCurve(drive = 2.4): Float32Array<ArrayBuffer> {
  const n = 512;
  const buf = new ArrayBuffer(n * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buf);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return curve;
}

interface ActiveThunderVoice {
  nodes: AudioNode[];
  sources: AudioScheduledSourceNode[];
  masterGain: GainNode;
  cleanupTimer: number | null;
  cleaned: boolean;
}

const MAX_PENDING_STRIKES = 12;
const MAX_ACTIVE_VOICES = 12;

export class ThunderSynth {
  private readonly ctx: AudioContext;
  private readonly destination: AudioNode;
  private readonly reverbSend: AudioNode | null;
  private readonly buffers: SharedNoiseBuffers;
  private readonly satCurve: Float32Array<ArrayBuffer>;

  private pendingTimers = new Set<number>();
  private activeVoices = new Set<ActiveThunderVoice>();
  private disposed = false;

  constructor(
    ctx: AudioContext,
    destination: AudioNode,
    buffers: SharedNoiseBuffers,
    reverbSend?: AudioNode
  ) {
    this.ctx = ctx;
    this.destination = destination;
    this.buffers = buffers;
    this.reverbSend = reverbSend ?? null;
    this.satCurve = createSoftSaturationCurve(2.5);
  }

  scheduleStrike(event: LightningAudioEvent, altKm: number): void {
    if (this.disposed || this.ctx.state !== 'running') return;

    const safeAlt = safeFinite(altKm, 50);
    // Sound cannot propagate through outer-space vacuum (> 185 km).
    const airCoupling = clamp((185.0 - safeAlt) / (185.0 - 115.0), 0, 1);
    const smoothAir = airCoupling * airCoupling * (3 - 2 * airCoupling);
    if (smoothAir < 0.015) return;

    // Prevent backlog overload during dense storm bursts.
    if (this.pendingTimers.size >= MAX_PENDING_STRIKES) return;

    const distKm = Math.max(0, safeFinite(event.distKm, 60));
    const intensity = clamp(safeFinite(event.intensity, 0.6), 0.05, 1.0);
    const azimuthRad = safeFinite(event.azimuthRad, 0);
    const isDeep = Boolean(event.isDeep);

    // Realistic speed-of-sound propagation delay: flash first, thunder rolls in later.
    const delaySec = clamp(distKm * 0.065, 0.18, 6.2);
    const leadSec = 0.055;
    const waitMs = Math.max(0, (delaySec - leadSec) * 1000);

    const clonedEvent: LightningAudioEvent = {
      id: event.id,
      distKm,
      azimuthRad,
      intensity,
      isDeep,
    };

    const timerId = window.setTimeout(() => {
      this.pendingTimers.delete(timerId);
      if (this.disposed || this.ctx.state !== 'running') return;
      this.spawnThunderVoice(clonedEvent, smoothAir, leadSec);
    }, waitMs);

    this.pendingTimers.add(timerId);
  }

  private spawnThunderVoice(
    event: LightningAudioEvent,
    airCoupling: number,
    leadSec: number
  ): void {
    if (this.disposed) return;

    // Cap concurrent active voices gracefully by retiring the oldest if full.
    if (this.activeVoices.size >= MAX_ACTIVE_VOICES) {
      const oldest = this.activeVoices.values().next().value;
      if (oldest) {
        this.retireVoiceSmooth(oldest);
      }
    }

    const ctx = this.ctx;
    const distKm = event.distKm;
    const intensity = event.intensity;
    const isVeryClose = distKm < 32.0;
    const veryCloseFrac = clamp(1.0 - distKm / 32.0, 0, 1);
    const isClose = distKm < 45.0;
    const closeFrac = clamp(1.0 - distKm / 45.0, 0, 1);
    const farFrac = clamp((distKm - 45.0) / 130.0, 0, 1);
    const deepBoost = event.isDeep ? 1.24 : 1.0;

    // Schedule dry leader pre-snap ~36ms ahead of main detonation for very close strikes (<32 km)
    const tLeader = ctx.currentTime + 0.015;
    const t0 = isVeryClose ? tLeader + 0.036 : ctx.currentTime + Math.max(0.015, leadSec);

    // Distance attenuation curve tuned for monumental Jupiter-scale cloud chasms.
    const distAtten = clamp(1.0 / (1.0 + Math.pow(distKm / 56.0, 1.12)), 0.15, 1.0);
    const baseLevel = safeGain(distAtten * (0.42 + 0.58 * intensity) * airCoupling * deepBoost, 1.25);

    // Stereo panning directly from azimuthRad (-PI..PI, 0 ahead, +PI/2 right, -PI/2 left).
    const basePan = safePan(Math.sin(event.azimuthRad) * 0.92);
    // Subtle rear-hemisphere pinna darkening when lightning fires behind the pilot.
    const behindFactor = clamp(-Math.cos(event.azimuthRad), 0, 1);
    const rearDarken = 1.0 - 0.24 * behindFactor;

    const nodes: AudioNode[] = [];
    const sources: AudioScheduledSourceNode[] = [];

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(1.0, tLeader);
    voiceGain.connect(this.destination);
    nodes.push(voiceGain);

    // Separate body bus feeds both dry output and wet canyon reverb; dry leader pre-snap bypasses wet!
    const bodyBus = ctx.createGain();
    bodyBus.gain.setValueAtTime(1.0, tLeader);
    bodyBus.connect(voiceGain);
    nodes.push(bodyBus);

    // Wet canyon-chasm reverb send (distant strikes sit deeper in atmospheric reflection).
    let wetSend: GainNode | null = null;
    if (this.reverbSend) {
      wetSend = ctx.createGain();
      const wetAmt = safeGain((0.26 + 0.44 * farFrac) * (event.isDeep ? 1.15 : 1.0), 0.85);
      wetSend.gain.setValueAtTime(wetAmt, tLeader);
      bodyBus.connect(wetSend);
      wetSend.connect(this.reverbSend);
      nodes.push(wetSend);
    }

    let maxEndTime = t0;
    let longestSrc: AudioScheduledSourceNode | null = null;
    const trackSource = (src: AudioScheduledSourceNode, endTime: number) => {
      sources.push(src);
      if (endTime >= maxEndTime || longestSrc === null) {
        maxEndTime = Math.max(maxEndTime, endTime);
        longestSrc = src;
      }
    };

    // -------------------------------------------------------------------------
    // LAYER 0 (Very close strikes distKm < 32): Dry leader pre-snap (~36ms early)
    // + Visceral glass-dome sub-bass pressure chest-thump (28-55 Hz) at t0!
    // -------------------------------------------------------------------------
    if (isVeryClose) {
      // 0A. Crisp dry electrostatic stepped-leader snap right outside the glass dome
      const leaderDur = 0.020;
      const leaderSrc = ctx.createBufferSource();
      leaderSrc.buffer = this.buffers.white;
      const leaderHp = ctx.createBiquadFilter();
      leaderHp.type = 'highpass';
      leaderHp.frequency.setValueAtTime(2200, tLeader);
      const leaderBp = ctx.createBiquadFilter();
      leaderBp.type = 'bandpass';
      leaderBp.Q.setValueAtTime(2.6, tLeader);
      leaderBp.frequency.setValueAtTime(safeFreq(ctx, 4300 * rearDarken), tLeader);

      const leaderSpark = ctx.createOscillator();
      leaderSpark.type = 'triangle';
      leaderSpark.frequency.setValueAtTime(safeFreq(ctx, 3200), tLeader);
      leaderSpark.frequency.exponentialRampToValueAtTime(880, tLeader + 0.011);
      const leaderSparkGain = ctx.createGain();
      leaderSparkGain.gain.setValueAtTime(0.45, tLeader);

      const leaderGain = ctx.createGain();
      const leaderPeak = safeGain((0.12 + 0.24 * veryCloseFrac) * (0.6 + 0.4 * intensity), 0.38);
      leaderGain.gain.setValueAtTime(0.0001, tLeader);
      leaderGain.gain.linearRampToValueAtTime(safeExpGain(leaderPeak), tLeader + 0.0014);
      leaderGain.gain.exponentialRampToValueAtTime(0.0001, tLeader + leaderDur);

      const leaderPan = ctx.createStereoPanner();
      leaderPan.pan.setValueAtTime(basePan, tLeader);

      leaderSrc.connect(leaderHp);
      leaderHp.connect(leaderBp);
      leaderBp.connect(leaderGain);
      leaderSpark.connect(leaderSparkGain);
      leaderSparkGain.connect(leaderGain);
      leaderGain.connect(leaderPan);
      leaderPan.connect(voiceGain); // 100% dry exterior snap

      leaderSrc.start(tLeader, randRange(0, Math.max(0.1, this.buffers.white.duration - 0.5)));
      leaderSrc.stop(tLeader + leaderDur + 0.01);
      leaderSpark.start(tLeader);
      leaderSpark.stop(tLeader + 0.016);

      nodes.push(
        leaderSrc,
        leaderHp,
        leaderBp,
        leaderSpark,
        leaderSparkGain,
        leaderGain,
        leaderPan
      );
      trackSource(leaderSrc, tLeader + leaderDur + 0.01);
      trackSource(leaderSpark, tLeader + 0.016);

      // 0B. Visceral spherical glass-dome sub-bass pressure thump (28-55 Hz chest-hit)
      const thumpDur = randRange(0.24, 0.34);
      const domeOsc = ctx.createOscillator();
      domeOsc.type = 'sine';
      domeOsc.frequency.setValueAtTime(55.0, t0);
      domeOsc.frequency.exponentialRampToValueAtTime(28.0, t0 + thumpDur);

      const domeSubSrc = ctx.createBufferSource();
      domeSubSrc.buffer = this.buffers.brown;
      const domeSubLp = ctx.createBiquadFilter();
      domeSubLp.type = 'lowpass';
      domeSubLp.Q.setValueAtTime(2.6, t0);
      domeSubLp.frequency.setValueAtTime(64.0, t0);
      domeSubLp.frequency.exponentialRampToValueAtTime(32.0, t0 + thumpDur);
      const domeSubMix = ctx.createGain();
      domeSubMix.gain.setValueAtTime(0.55, t0);

      const domeThumpGain = ctx.createGain();
      const thumpPeak = safeGain(baseLevel * (0.34 + 0.46 * veryCloseFrac), 0.78);
      domeThumpGain.gain.setValueAtTime(0.0001, t0);
      domeThumpGain.gain.linearRampToValueAtTime(safeExpGain(thumpPeak), t0 + 0.008);
      domeThumpGain.gain.exponentialRampToValueAtTime(0.0001, t0 + thumpDur);

      const domePan = ctx.createStereoPanner();
      domePan.pan.setValueAtTime(safePan(basePan * 0.38), t0);

      domeOsc.connect(domeThumpGain);
      domeSubSrc.connect(domeSubLp);
      domeSubLp.connect(domeSubMix);
      domeSubMix.connect(domeThumpGain);
      domeThumpGain.connect(domePan);
      domePan.connect(bodyBus);

      domeOsc.start(t0);
      domeOsc.stop(t0 + thumpDur + 0.03);
      domeSubSrc.start(t0, randRange(0, Math.max(0.1, this.buffers.brown.duration - 0.8)));
      domeSubSrc.stop(t0 + thumpDur + 0.03);

      nodes.push(domeOsc, domeSubSrc, domeSubLp, domeSubMix, domeThumpGain, domePan);
      trackSource(domeOsc, t0 + thumpDur + 0.03);
      trackSource(domeSubSrc, t0 + thumpDur + 0.03);
    }

    // -------------------------------------------------------------------------
    // LAYER A (Close strikes distKm < 45): High-voltage tearing snap / leader crack
    // -------------------------------------------------------------------------
    if (isClose) {
      const crackDuration = randRange(0.28, 0.52);
      const crackSrc = ctx.createBufferSource();
      crackSrc.buffer = this.buffers.white;
      crackSrc.loop = true;

      const crackHp = ctx.createBiquadFilter();
      crackHp.type = 'highpass';
      crackHp.frequency.setValueAtTime(safeFreq(ctx, 420 + 520 * closeFrac), t0);

      const crackBp = ctx.createBiquadFilter();
      crackBp.type = 'bandpass';
      crackBp.Q.setValueAtTime(0.85 + 0.65 * closeFrac, t0);
      crackBp.frequency.setValueAtTime(
        safeFreq(ctx, (1350 + 1500 * closeFrac) * rearDarken),
        t0
      );
      crackBp.frequency.exponentialRampToValueAtTime(
        safeFreq(ctx, (380 + 280 * closeFrac) * rearDarken),
        t0 + crackDuration
      );

      const crackShaper = ctx.createWaveShaper();
      crackShaper.curve = this.satCurve;
      crackShaper.oversample = 'none';

      const crackGain = ctx.createGain();
      const crackPeak = safeGain(baseLevel * (0.28 + 0.56 * closeFrac), 0.95);
      crackGain.gain.setValueAtTime(0.0001, t0);
      // Violent supersonic tearing onset + 2-3 forked-leader micro-snaps
      crackGain.gain.linearRampToValueAtTime(safeExpGain(crackPeak), t0 + 0.006);
      crackGain.gain.exponentialRampToValueAtTime(safeExpGain(crackPeak * 0.24), t0 + 0.048);
      const snap2T = t0 + randRange(0.055, 0.095);
      crackGain.gain.linearRampToValueAtTime(safeExpGain(crackPeak * randRange(0.55, 0.88)), snap2T);
      crackGain.gain.exponentialRampToValueAtTime(safeExpGain(crackPeak * 0.14), snap2T + 0.065);
      const snap3T = snap2T + randRange(0.075, 0.13);
      crackGain.gain.linearRampToValueAtTime(safeExpGain(crackPeak * randRange(0.25, 0.52)), snap3T);
      crackGain.gain.exponentialRampToValueAtTime(0.0001, t0 + crackDuration);

      const crackPan = ctx.createStereoPanner();
      crackPan.pan.setValueAtTime(basePan, t0);

      crackSrc.connect(crackHp);
      crackHp.connect(crackBp);
      crackBp.connect(crackShaper);
      crackShaper.connect(crackGain);
      crackGain.connect(crackPan);
      crackPan.connect(bodyBus);

      const whiteOffset = randRange(0, Math.max(0.1, this.buffers.white.duration - 1.0));
      crackSrc.start(t0, whiteOffset);
      crackSrc.stop(t0 + crackDuration + 0.04);

      nodes.push(crackSrc, crackHp, crackBp, crackShaper, crackGain, crackPan);
      trackSource(crackSrc, t0 + crackDuration + 0.04);

      // -----------------------------------------------------------------------
      // LAYER B (Close strikes): Chest-shaking sub-bass detonation shockwave
      // -----------------------------------------------------------------------
      const boomDur = randRange(1.35, 2.35) * (event.isDeep ? 1.2 : 1.0);
      const boomOsc = ctx.createOscillator();
      boomOsc.type = 'sine';
      const startHz = event.isDeep ? randRange(46, 58) : randRange(58, 76);
      const endHz = event.isDeep ? randRange(19, 24) : randRange(24, 31);
      boomOsc.frequency.setValueAtTime(safeFreq(ctx, startHz), t0);
      boomOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, endHz), t0 + boomDur * 0.72);

      const boomGain = ctx.createGain();
      const boomPeak = safeGain(baseLevel * (0.42 + 0.48 * closeFrac), 0.92);
      boomGain.gain.setValueAtTime(0.0001, t0);
      boomGain.gain.linearRampToValueAtTime(safeExpGain(boomPeak), t0 + 0.022);
      boomGain.gain.exponentialRampToValueAtTime(safeExpGain(boomPeak * 0.45), t0 + 0.24);
      boomGain.gain.exponentialRampToValueAtTime(0.0001, t0 + boomDur);

      const boomPan = ctx.createStereoPanner();
      boomPan.pan.setValueAtTime(safePan(basePan * 0.55), t0);

      boomOsc.connect(boomGain);
      boomGain.connect(boomPan);
      boomPan.connect(bodyBus);

      boomOsc.start(t0);
      boomOsc.stop(t0 + boomDur + 0.05);

      nodes.push(boomOsc, boomGain, boomPan);
      trackSource(boomOsc, t0 + boomDur + 0.05);
    } else if (event.isDeep) {
      // Distant deep-layer infrasonic superbolt sub-throb
      const subDur = randRange(2.4, 3.8);
      const subOsc = ctx.createOscillator();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(safeFreq(ctx, randRange(36, 44)), t0);
      subOsc.frequency.exponentialRampToValueAtTime(safeFreq(ctx, randRange(20, 25)), t0 + subDur);

      const subGain = ctx.createGain();
      const subPeak = safeGain(baseLevel * 0.34, 0.55);
      subGain.gain.setValueAtTime(0.0001, t0);
      subGain.gain.linearRampToValueAtTime(safeExpGain(subPeak), t0 + randRange(0.28, 0.55));
      subGain.gain.exponentialRampToValueAtTime(0.0001, t0 + subDur);

      const subPan = ctx.createStereoPanner();
      subPan.pan.setValueAtTime(safePan(basePan * 0.45), t0);

      subOsc.connect(subGain);
      subGain.connect(subPan);
      subPan.connect(bodyBus);

      subOsc.start(t0);
      subOsc.stop(t0 + subDur + 0.05);

      nodes.push(subOsc, subGain, subPan);
      trackSource(subOsc, t0 + subDur + 0.05);
    }

    // -------------------------------------------------------------------------
    // LAYER C (All distances): Multi-band rolling canyon thunder echoes
    // Models acoustic arrival along a 16-68 km lightning channel + cloud-wall reflections.
    // -------------------------------------------------------------------------
    const waveCount = isClose ? 4 : 3;
    const sweepDir = Math.random() < 0.5 ? 1 : -1;
    let waveCursor = isClose ? 0.015 : 0.0;

    for (let w = 0; w < waveCount; w++) {
      const wStart = t0 + waveCursor;
      const waveAttack = isClose
        ? w === 0
          ? randRange(0.025, 0.055)
          : randRange(0.14, 0.34)
        : randRange(0.22 + w * 0.12, 0.48 + w * 0.18);
      const waveHold = randRange(0.15, 0.45);
      const waveDecay =
        (isClose ? randRange(1.2, 2.2) : randRange(1.8, 3.1)) *
        (1.0 + w * 0.16) *
        (event.isDeep ? 1.18 : 1.0);
      const waveDur = waveAttack + waveHold + waveDecay;

      // Primary rolling waves use brown noise; earliest close/mid wave blends pink for body.
      const usePink = w === 0 && distKm < 80;
      const buf = usePink ? this.buffers.pink : this.buffers.brown;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;

      // Air absorption & progressive cloud-wall darkening per reflection wave
      const distCutoffScale = clamp(1.0 - farFrac * 0.58, 0.36, 1.0);
      const waveDarken = Math.pow(0.68, w);
      const deepDarken = event.isDeep ? 0.78 : 1.0;
      const startCutoff = safeFreq(
        ctx,
        (isClose ? 480 : 260) * distCutoffScale * waveDarken * deepDarken * rearDarken
      );
      const endCutoff = safeFreq(ctx, Math.max(46, startCutoff * 0.34));

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.setValueAtTime(w === 0 ? 1.55 : 0.95, wStart);
      lp.frequency.setValueAtTime(startCutoff, wStart);
      lp.frequency.exponentialRampToValueAtTime(endCutoff, wStart + waveDur);

      // Gentle sub-rumble highpass to keep speaker excursion clean (< 18 Hz cut)
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(event.isDeep ? 18 : 24, wStart);

      const gain = ctx.createGain();
      const waveWeight = w === 0 ? 1.0 : w === 1 ? randRange(0.55, 0.82) : Math.pow(0.58, w);
      const peak = safeGain(baseLevel * (isClose ? 0.62 : 0.72) * waveWeight, 0.92);

      gain.gain.setValueAtTime(0.0001, wStart);
      gain.gain.linearRampToValueAtTime(safeExpGain(peak), wStart + waveAttack);
      // Secondary internal undulation inside the rolling canyon tail
      const midT = wStart + waveAttack + waveHold * 0.5 + waveDecay * 0.25;
      gain.gain.linearRampToValueAtTime(safeExpGain(peak * randRange(0.58, 0.86)), midT);
      gain.gain.exponentialRampToValueAtTime(0.0001, wStart + waveDur);

      // Stereo drift: thunder rolls spatially across the massive cloud wall!
      const panStart = safePan(basePan + sweepDir * w * 0.14);
      const panEnd = safePan(panStart + sweepDir * randRange(0.14, 0.32));
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panStart, wStart);
      panner.pan.linearRampToValueAtTime(panEnd, wStart + waveDur);

      src.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      gain.connect(panner);
      panner.connect(bodyBus);

      const offset = randRange(0, Math.max(0.1, buf.duration - 1.0));
      src.start(wStart, offset);
      src.stop(wStart + waveDur + 0.05);

      nodes.push(src, hp, lp, gain, panner);
      trackSource(src, wStart + waveDur + 0.05);

      // Irregular staggered echo spacing along the sprawling multi-kilometer bolt
      waveCursor += isClose ? randRange(0.28, 0.72) : randRange(0.45, 1.05);
    }

    // -------------------------------------------------------------------------
    // LAYER D (Distant strikes distKm > 42): Staggered opposite-azimuth
    // cloud-canyon reflection echoes rolling across 5-8 seconds!
    // -------------------------------------------------------------------------
    if (distKm > 42.0) {
      const echoCount = intensity > 0.42 || event.isDeep ? 3 : 2;
      let echoCursor = waveCursor + randRange(0.45, 0.85);

      for (let e = 0; e < echoCount; e++) {
        const eStart = t0 + echoCursor;
        const eAttack = randRange(0.38 + e * 0.12, 0.68 + e * 0.16);
        const eDecay =
          randRange(1.75 + e * 0.25, 2.45 + e * 0.35) * (event.isDeep ? 1.15 : 1.0);
        const eDur = eAttack + eDecay;

        const echoSrc = ctx.createBufferSource();
        echoSrc.buffer = this.buffers.brown;
        echoSrc.loop = true;

        const eHp = ctx.createBiquadFilter();
        eHp.type = 'highpass';
        eHp.frequency.setValueAtTime(event.isDeep ? 17 : 22, eStart);

        const baseEchoHz =
          168.0 * Math.pow(0.66, e) * clamp(1.0 - farFrac * 0.32, 0.55, 1.0) * (event.isDeep ? 0.82 : 1.0);
        const eLp = ctx.createBiquadFilter();
        eLp.type = 'lowpass';
        eLp.Q.setValueAtTime(0.88, eStart);
        eLp.frequency.setValueAtTime(safeFreq(ctx, baseEchoHz), eStart);
        eLp.frequency.exponentialRampToValueAtTime(
          safeFreq(ctx, Math.max(34, baseEchoHz * 0.42)),
          eStart + eDur
        );

        const eGain = ctx.createGain();
        const echoPeak = safeGain(baseLevel * 0.38 * Math.pow(0.62, e), 0.55);
        eGain.gain.setValueAtTime(0.0001, eStart);
        eGain.gain.linearRampToValueAtTime(safeExpGain(echoPeak), eStart + eAttack);
        eGain.gain.exponentialRampToValueAtTime(0.0001, eStart + eDur);

        // Reflect back and forth across opposite walls of the 60-115 km cloud chasm
        const wallParity = e % 2 === 0 ? -1 : 1;
        const rawEchoPan =
          Math.abs(basePan) > 0.18
            ? wallParity * basePan * randRange(0.58, 0.88) + randRange(-0.15, 0.15)
            : wallParity * sweepDir * randRange(0.38, 0.74);
        const ePanStart = safePan(rawEchoPan);
        const ePanEnd = safePan(ePanStart * -0.32 + randRange(-0.14, 0.14));

        const ePanner = ctx.createStereoPanner();
        ePanner.pan.setValueAtTime(ePanStart, eStart);
        ePanner.pan.linearRampToValueAtTime(ePanEnd, eStart + eDur);

        echoSrc.connect(eHp);
        eHp.connect(eLp);
        eLp.connect(eGain);
        eGain.connect(ePanner);
        ePanner.connect(bodyBus);

        const eOffset = randRange(0, Math.max(0.1, this.buffers.brown.duration - 1.0));
        echoSrc.start(eStart, eOffset);
        echoSrc.stop(eStart + eDur + 0.05);

        nodes.push(echoSrc, eHp, eLp, eGain, ePanner);
        trackSource(echoSrc, eStart + eDur + 0.05);

        echoCursor += randRange(1.15, 1.75);
      }
    }

    const voice: ActiveThunderVoice = {
      nodes,
      sources,
      masterGain: voiceGain,
      cleanupTimer: null,
      cleaned: false,
    };
    this.activeVoices.add(voice);

    // Attach onended to the true longest-running source AND a failsafe timer for leak-proof cleanup.
    if (longestSrc !== null) {
      (longestSrc as AudioScheduledSourceNode).onended = () => {
        this.cleanupVoice(voice);
      };
    }

    const totalMs = Math.max(300, (maxEndTime - ctx.currentTime + 0.25) * 1000);
    voice.cleanupTimer = window.setTimeout(() => {
      voice.cleanupTimer = null;
      this.cleanupVoice(voice);
    }, totalMs);
  }

  private retireVoiceSmooth(voice: ActiveThunderVoice): void {
    if (voice.cleaned) return;
    const now = this.ctx.currentTime;
    try {
      voice.masterGain.gain.cancelScheduledValues(now);
      voice.masterGain.gain.setTargetAtTime(0.0001, now, 0.04);
    } catch {
      // Ignore if context is closing
    }
    if (voice.cleanupTimer !== null) {
      window.clearTimeout(voice.cleanupTimer);
    }
    voice.cleanupTimer = window.setTimeout(() => {
      voice.cleanupTimer = null;
      this.cleanupVoice(voice);
    }, 220);
  }

  private cleanupVoice(voice: ActiveThunderVoice): void {
    if (voice.cleaned) return;
    voice.cleaned = true;

    if (voice.cleanupTimer !== null) {
      window.clearTimeout(voice.cleanupTimer);
      voice.cleanupTimer = null;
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
    this.activeVoices.delete(voice);
  }

  // Immediately cancel all in-flight delayed strikes and silence active thunder (e.g. hull implosion).
  silenceImmediate(): void {
    for (const tid of this.pendingTimers) {
      window.clearTimeout(tid);
    }
    this.pendingTimers.clear();

    const voices = Array.from(this.activeVoices);
    for (const v of voices) {
      this.cleanupVoice(v);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.silenceImmediate();
  }
}
