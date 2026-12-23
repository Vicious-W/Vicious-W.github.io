// Everything one hears. No music, no recordings: what sounds all the time is made on the audio thread
// (craftSound.ts), what happens once is made in a worker (forge.ts) and played when, and from where, it
// happens in the picture. Thunder comes as late as it is far.
//
// The first click or key starts it, since browsers ask for that.

import { Vec3, clamp, dot3, len3, normalize3, smoothstep, sub3 } from '../core/math';
import { ShipTelemetry } from '../world/shipState';
import { CRAFT_ORDER, CraftLevels, craftMain } from './craftSound';
import { ForgeAnswer, ForgeKind, forgeMain } from './forge';

/** Sound in hydrogen and helium, km/s: faster the warmer it gets on the way down. */
function soundSpeed(altKm: number): number {
  return 0.93 + 0.55 * smoothstep(70, -130, altKm);
}

interface Playing {
  gain: number;
  pan?: number;
  /** In seconds from now. */
  after?: number;
  /** Outside sounds are what a blow deafens one to. */
  inside?: boolean;
  /** From far off in the clouds. */
  far?: boolean;
  /** Dull it, Hz. */
  under?: number;
  /** 1: as made. */
  pitch?: number;
}

const FADE_IN = 2.2;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private outside!: GainNode;
  /** Thunder, and what else comes from far off in the clouds. */
  private sky!: GainNode;
  private muffle!: BiquadFilterNode;
  private inside!: GainNode;
  private craft: AudioWorkletNode | null = null;
  private smith: Worker | null = null;
  private asked = new Map<number, (b: AudioBuffer) => void>();
  private nextId = 1;
  private seed = Math.floor(Math.random() * 1e6);
  private stock = new Map<string, AudioBuffer[]>();
  private far: GainNode | null = null;
  private farDull: BiquadFilterNode | null = null;
  private ringing: GainNode | null = null;
  private muted = false;
  private startedAt = -1;

  private thunders = 0;
  private deaf = 0;
  private last = { power: 1, notch: 0, zoom: 0, book: false, page: 0, strike: false, imploded: false, being: -1, echo: false, scan: 0, turns: -1 };
  private chirp = { high: 0, done: true };
  private wait = { groan: 6, thump: 2, warn: 0.5, tick: 1, scan: 0, crack: 0 };

  // ---- starting ---------------------------------------------------------------------------------------

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // Nothing may ever be louder than the loudest thing: a limiter at the end.
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -7;
    limit.knee.value = 6;
    limit.ratio.value = 14;
    limit.attack.value = 0.002;
    limit.release.value = 0.22;
    limit.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(limit);
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.4;
    this.muffle.connect(this.master);
    this.outside = ctx.createGain();
    this.outside.connect(this.muffle);
    this.sky = ctx.createGain();
    this.sky.connect(this.outside);
    this.inside = ctx.createGain();
    this.inside.connect(this.master);

    this.ringing = ctx.createGain();
    this.ringing.gain.value = 0;
    this.ringing.connect(this.master);
    for (const hz of [5230, 5268, 7110]) {
      const o = ctx.createOscillator();
      o.frequency.value = hz;
      o.connect(this.ringing);
      o.start();
    }

    const asUrl = (fn: () => void) => URL.createObjectURL(new Blob([`(${fn.toString()})()`], { type: 'text/javascript' }));
    this.smith = new Worker(asUrl(forgeMain));
    this.smith.onmessage = (e: MessageEvent<ForgeAnswer>) => {
      const { id, rate, left, right } = e.data;
      const b = ctx.createBuffer(2, left.length, rate);
      b.copyToChannel(left, 0);
      b.copyToChannel(right, 1);
      this.asked.get(id)?.(b);
      this.asked.delete(id);
    };
    this.keep('strike');
    this.keep('relay', 0.15);
    this.keep('relay', 0.8);
    this.keep('tick');
    this.keep('tick');
    for (const size of [0.15, 0.35, 0.6, 1]) this.keep('crack', size);
    for (const p of [0.3, 0.5, 0.7, 1]) this.keep('thump', p);
    this.keep('paper', 0);
    this.keep('paper', 1);
    this.keep('ping');
    for (const s of [0.2, 0.5, 0.8]) this.keep('groan', s);
    this.keep('implode');
    this.forge('faraway', (b) => {
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.loop = true;
      this.farDull = ctx.createBiquadFilter();
      this.farDull.type = 'lowpass';
      this.farDull.frequency.value = 900;
      this.far = ctx.createGain();
      this.far.gain.value = 0;
      s.connect(this.farDull).connect(this.far).connect(this.sky);
      s.start();
    });

    void ctx.audioWorklet.addModule(asUrl(craftMain)).then(() => {
      this.craft = new AudioWorkletNode(ctx, 'craft', { numberOfInputs: 0, outputChannelCount: [2] });
      this.craft.connect(this.outside);
      this.startedAt = ctx.currentTime;
    });
    if (ctx.state === 'suspended') void ctx.resume();
  }

  isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }
  /** Nobody is looking: time stands still out there, so nothing is heard either. */
  setAway(away: boolean): void {
    const { ctx } = this;
    if (!ctx) return;
    if (!away) void ctx.resume();
    else {
      this.master.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      setTimeout(() => document.hidden && void ctx.suspend(), 250);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  // ---- single sounds ----------------------------------------------------------------------------------

  private forge(kind: ForgeKind, then: (b: AudioBuffer) => void, a?: number, b?: number, c?: number): void {
    const id = this.nextId++;
    this.asked.set(id, then);
    this.smith?.postMessage({ id, kind, seed: ++this.seed, a, b, c, rate: this.ctx!.sampleRate });
  }
  /** Makes one to have at hand. */
  private keep(kind: ForgeKind, a?: number): void {
    this.forge(kind, (b) => {
      const list = this.stock.get(kind) ?? [];
      list.push(b);
      this.stock.set(kind, list);
    }, a);
  }
  /** One of those at hand: "which" 0..1 among them, or any. */
  private play(kind: ForgeKind, how: Playing, which = Math.random()): void {
    const list = this.stock.get(kind);
    if (list?.length) this.start(list[Math.min(list.length - 1, Math.floor(which * list.length))], how);
  }
  private start(b: AudioBuffer, { gain, pan = 0, after = 0, inside = false, far = false, under, pitch = 1 }: Playing, ended?: () => void): void {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.playbackRate.value = pitch;
    const g = ctx.createGain();
    g.gain.value = gain;
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    let from: AudioNode = s;
    if (under) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = under;
      f.Q.value = 0.5;
      from = s.connect(f);
    }
    from.connect(g).connect(p).connect(inside ? this.inside : far ? this.sky : this.outside);
    s.onended = () => {
      p.disconnect();
      ended?.();
    };
    s.start(ctx.currentTime + Math.max(0, after));
  }

  // ---- every frame ------------------------------------------------------------------------------------

  update(tel: ShipTelemetry, camRight: Vec3, camForward: Vec3): void {
    const ctx = this.ctx;
    const last = this.last;
    const notch = Math.round((clamp(tel.throttle, -0.25, 1) + 0.25) * 9.6);
    if (!ctx || ctx.state !== 'running' || !this.craft) {
      Object.assign(last, { power: tel.gravityCorePower, notch, zoom: tel.mapZoom, book: tel.logbookOpen, page: tel.bookPageTurnSeq, turns: tel.turns });
      return;
    }
    const now = ctx.currentTime;
    const dt = clamp(tel.dt, 0, 0.1);
    const alt = tel.altKm;
    const { pressure } = tel;
    const calm = pressure.inCalmAnomalyPocket;
    const power = clamp(tel.gravityCorePower, 0, 1);
    const panOf = (world: Vec3) => clamp(dot3(world, camRight) * 0.9, -0.9, 0.9);
    const fromCraft = (d: Vec3): Vec3 => [0, 1, 2].map((i) => tel.craftRight[i] * d[0] + tel.craftUp[i] * d[1] - tel.craftForward[i] * d[2]) as Vec3;

    // The whole of it: in slowly at first; out for a moment on the way through the source.
    if (last.turns !== tel.turns) {
      if (last.turns >= 0) this.startedAt = now + 1.1;
      last.turns = tel.turns;
    }
    const in_ = smoothstep(0, FADE_IN, now - this.startedAt);
    this.master.gain.setTargetAtTime(this.muted ? 0 : in_, now, 0.04);

    // The end of the ball.
    if (pressure.imploded !== last.imploded) {
      last.imploded = pressure.imploded;
      if (pressure.imploded) this.play('implode', { gain: 0.95, inside: true });
      this.outside.gain.setTargetAtTime(pressure.imploded ? 0 : 1, now, pressure.imploded ? 0.12 : 0.6);
    }
    if (pressure.imploded) {
      this.craft.port.postMessage({ levels: new Array(16).fill(0) });
      return;
    }

    // ---- what goes on all the time
    const speed = clamp(Math.log1p(tel.speedKmS * 4.5) / Math.log1p(5), 0, 1.15);
    const gas = smoothstep(180, 88, alt);
    const deep = smoothstep(-132, -420, alt);
    const strangeness = smoothstep(0.22, 0.75, tel.instrumentDistortion);
    const hush = calm ? 1 : 0.86 * strangeness;
    const push = clamp(Math.hypot(...tel.thrustInput), 0, 1);
    const load = clamp(pressure.shieldLoad * 0.7 + tel.turbulence * 0.22 + (tel.braking ? 0.3 : 0) + push * 0.35, 0, 1);
    const signalNear = 1 / (1 + (tel.signalDistanceKm / 160) ** 0.6);
    const levels: CraftLevels = {
      air: gas * (0.20 + 0.72 * speed) * (1 - 0.30 * deep) * (1 - 0.35 * smoothstep(-6000, -30000, alt)),
      thick: tel.localCloudDensity,
      rough: clamp(tel.turbulence * 1.1 + 0.25 * deep, 0, 1),
      deep,
      thin: smoothstep(185, 122, alt) * (1 - 0.8 * smoothstep(96, 60, alt)) * clamp(speed, 0.3, 1),
      rain: tel.rainIntensity * smoothstep(118, 92, alt),
      ice: smoothstep(-28, 18, alt),
      charge: tel.stElmoIntensity,
      drive: power,
      load,
      hush,
      signal: clamp(tel.signalPulse, 0, 1) ** 1.35 * (0.42 + 0.58 * signalNear) * (power > 0.05 ? 1 : 0.4),
      signalPan: panOf(tel.signalDirWorld),
      signalClear: clamp(signalNear * (0.7 + 0.3 * dot3(tel.signalDirWorld, camForward)), 0, 1),
      whirr: power * smoothstep(0.04, 1.8, Math.hypot(...tel.angularVelLocal) + (tel.levelingHorizon ? 0.3 : 0)),
      static: power * tel.instrumentDistortion ** 1.4 * (calm ? 0.35 : 1),
    };
    const sparks: number[][] = tel.corona.events.map((e) => [e.power, panOf(fromCraft(e.dir)), e.again ? 1 : 0]);

    // ---- lightning
    const c = soundSpeed(alt);
    for (const e of tel.newLightningEvents) {
      const pan = clamp(Math.sin(e.azimuthRad) * 0.8, -0.8, 0.8);
      // It is on every set at once, as a scratch; the thunder walks.
      if (power > 0.05 && e.distKm < 90) sparks.push([0.05 * e.intensity, pan * 0.4, 1]);
      if (this.thunders >= (e.distKm < 15 ? 10 : 7) || e.distKm > 85) continue;
      this.thunders++;
      const heardAt = now + e.distKm / c;
      const gain = ((0.5 + 0.5 * e.intensity) * 1.5) / (1 + (e.distKm / 5) ** 0.95);
      this.forge('thunder', (b) => this.start(b, { gain, pan: pan * 0.55, far: true, after: heardAt - ctx.currentTime }, () => this.thunders--), Math.max(0.4, e.distKm), c, e.intensity);
    }
    if (this.far && this.farDull) {
      const storms = 0.10 * smoothstep(112, 84, alt) + 0.05 * smoothstep(40, 10, alt) + 0.11 * smoothstep(-20, -60, alt);
      const above = Math.exp(-Math.max(0, -140 - alt) / 260);
      this.far.gain.setTargetAtTime(storms, now, 0.6);
      this.farDull.frequency.setTargetAtTime(120 + 800 * above, now, 0.6);
      // Left behind overhead, it dies away; and nothing of it reaches the still place.
      this.sky.gain.setTargetAtTime(above * smoothstep(190, 120, alt) * (1 - 0.85 * hush) * (calm ? 0 : 1), now, 0.5);
    }

    // The blow: louder than anything, and then one hears next to nothing for a while.
    const struck = tel.blackoutFlash > 0.4;
    if (struck && !last.strike) {
      this.play('strike', { gain: 1, inside: true });
      this.deaf = 1;
    }
    last.strike = struck;
    this.deaf = this.deaf < 0.004 ? 0 : this.deaf * Math.exp(-dt / 2.9);
    this.muffle.frequency.setTargetAtTime(20000 * (330 / 20000) ** Math.min(1, this.deaf * 1.25), now, 0.05);
    this.outside.gain.setTargetAtTime(1 - 0.72 * Math.min(1, this.deaf * 1.2), now, 0.05);
    this.ringing!.gain.setTargetAtTime(0.0042 * this.deaf * smoothstep(1, 0.9, this.deaf), now, 0.1);

    // The drive comes back in steps, with its contactors.
    if (power > last.power + 0.10 && last.power < 0.92) {
      this.play('relay', { gain: 0.20, inside: true }, power > 0.6 ? 0.9 : 0.1);
      last.power = power;
    } else if (power < last.power) {
      if (last.power > 0.5 && power <= 0.5) this.play('relay', { gain: 0.26, inside: true }, 0.9);
      last.power = power;
    } else if (power > 0.99) last.power = power;

    // ---- the hull
    const { wait } = this;
    const strain = Math.max(0.55 * gas * (1 - deep) * smoothstep(0.35, 1, tel.turbulence), smoothstep(0.02, 1, pressure.shieldLoad) * 0.85, pressure.warningLevel) * (1 - 0.9 * (calm ? 1 : 0));
    wait.groan -= dt;
    if (strain > 0.05 && wait.groan <= 0) {
      this.play('groan', { gain: (0.05 + 0.20 * strain) * (0.6 + 0.6 * Math.random()), pan: Math.random() * 0.8 - 0.4, inside: true, pitch: 0.8 + 0.35 * Math.random() }, strain * 0.7 + 0.3 * Math.random());
      if (Math.random() < 0.5) this.keepFresh('groan', strain);
      wait.groan = (3.0 + 9 * (1 - strain)) * (0.4 - 0.8 * Math.log(1 - 0.95 * Math.random()));
    }
    wait.thump -= dt * tel.turbulence * tel.turbulence * 1.9 * (1 - hush);
    if (wait.thump <= 0) {
      const hard = Math.random() ** 2;
      this.play('thump', { gain: 0.12 + 0.42 * hard, pan: Math.random() * 0.8 - 0.4, pitch: 0.85 + 0.4 * Math.random() }, hard);
      wait.thump = -Math.log(1 - 0.98 * Math.random());
    }
    if (pressure.warningLevel > 0.02 && power > 0.05 && !calm) {
      wait.warn -= dt;
      if (wait.warn <= 0) {
        for (const [after, gain] of [[0, 0.26], [0.23, 0.18]]) this.play('thump', { gain, after, inside: true, under: 300, pitch: 1.35 }, 0.2);
        wait.warn = 2.4 - 1.4 * pressure.warningLevel;
      }
    }
    wait.crack -= dt;
    for (const e of tel.crackEvents) {
      if (wait.crack > 0 && e.size < 0.75) continue;
      this.play('crack', { gain: 0.34 + 0.5 * e.size, pan: panOf(fromCraft(e.dir)), inside: true, pitch: 0.9 + 0.2 * Math.random() }, e.size);
      wait.crack = 0.06 + 0.26 * Math.random() ** 2;
    }
    // Glass and metal tick as the air heats them, and in the calm as they settle.
    const heat = smoothstep(182, 140, alt) * smoothstep(70, 104, alt) * smoothstep(0.8, 3, tel.speedKmS);
    wait.tick -= dt * (heat * 1.3 + (calm ? 0.22 : 0));
    if (wait.tick <= 0) {
      this.play('tick', { gain: 0.03 + 0.09 * Math.random() ** 2, pan: Math.random() * 1.4 - 0.7, inside: true, pitch: 0.7 + 0.9 * Math.random() });
      wait.tick = 0.15 - Math.log(1 - 0.98 * Math.random());
    }

    // ---- what is out there
    const being = tel.being ? tel.being.step : -1;
    if (being !== last.being) {
      last.being = being;
      if (being >= 0) {
        const k = being % 3;
        const pan = panOf(tel.leviathanDirWorld);
        this.forge('being', (b) => this.start(b, { gain: [0.24, 0.34, 0.47][k], pan: pan * 0.8, far: true, after: [2.4, 1.8, 0.9][k] }), [0.25, 0.55, 1][k]);
      }
    }
    // Li Jun's two notes, when the lamp blinks: told by how high it gets, a moment after its top.
    const { chirp } = this;
    if (tel.beaconChirpPulse > chirp.high) Object.assign(chirp, { high: tel.beaconChirpPulse, done: false });
    else if (!chirp.done && chirp.high > 0.2) {
      this.play('ping', { gain: 0.004 + 0.085 * chirp.high ** 2.2, pan: panOf(tel.beaconDirWorld), inside: true, under: 1500 + 3500 * chirp.high });
      chirp.done = true;
    }
    if (tel.beaconChirpPulse < 0.05) chirp.high = 0;
    wait.scan -= dt;
    if (tel.beaconScanProgress > last.scan && tel.beaconScanProgress < 0.98 && wait.scan <= 0) {
      this.play('tick', { gain: 0.022, inside: true, pitch: 1.5 + 0.5 * Math.random() });
      wait.scan = 0.09 + 0.09 * Math.random();
    }
    if (tel.beaconScanProgress >= 0.98 && last.scan < 0.98) this.play('relay', { gain: 0.12, inside: true }, 0);
    last.scan = tel.beaconScanProgress;
    const echo = tel.radioEchoActive > 0.12;
    if (echo && !last.echo && power > 0.05) this.forge('voice', (b) => this.start(b, { gain: calm ? 0.055 : 0.085, pan: 0.25, inside: true }));
    last.echo = echo;

    // ---- under one's hands
    if (notch !== last.notch) this.play('tick', { gain: notch === 2 ? 0.09 : 0.05, pan: 0.35, inside: true });
    last.notch = notch;
    if ((last.zoom < 0.15 && tel.mapZoom >= 0.15) || (last.zoom > 0.85 && tel.mapZoom <= 0.85)) this.play('relay', { gain: 0.09, inside: true }, 0);
    last.zoom = tel.mapZoom;
    if (tel.logbookOpen !== last.book) this.play('paper', { gain: 0.20, inside: true }, 0.9);
    else if (tel.logbookOpen && tel.bookPageTurnSeq > last.page) this.play('paper', { gain: 0.15, pan: 0.15, inside: true, pitch: 0.9 + 0.2 * Math.random() }, 0);
    last.book = tel.logbookOpen;
    last.page = tel.bookPageTurnSeq;

    this.craft.port.postMessage({ levels: CRAFT_ORDER.map((k) => levels[k]), sparks: sparks.length ? sparks : undefined });
  }

  /** Makes a new one in place of one at hand, so that nothing is heard too often. */
  private keepFresh(kind: ForgeKind, a: number): void {
    this.forge(kind, (b) => {
      const list = this.stock.get(kind);
      if (list) list[Math.floor(Math.random() * list.length)] = b;
    }, a);
  }

  dispose(): void {
    this.smith?.terminate();
    void this.ctx?.close();
    this.ctx = null;
  }
}
