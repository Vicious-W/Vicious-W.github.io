// What is heard all the time, made on the audio thread sample by sample: the air on the glass, in gusts
// that never repeat; the ball's own hollow resonance; ice and rain, grain by grain; St. Elmo's fire; the
// drive's hum; the signal from below.
//
// "craftMain" runs in the audio worklet from its own source text: nothing from outside may be used in it.

/** Smoothly followed settings, all 0..1 unless said. */
export interface CraftLevels {
  air: number;        // how hard the air goes past
  thick: number;      // cloud around the craft
  rough: number;      // turbulence
  deep: number;       // 0: gas, 1: the heavy fluid below the clouds
  thin: number;       // the whistle of thin air at the top
  rain: number;
  ice: number;        // 1: grains of ice, 0: water
  charge: number;     // St. Elmo's fire
  drive: number;      // the drive's hum
  load: number;       // the strain on it
  hush: number;       // 1: something takes the sound out of the air
  signal: number;     // the beat from below, as it comes
  signalPan: number;  // -1..1
  signalClear: number;// 0 far and dull .. 1 near
  whirr: number;      // the gyros turning the craft
  static: number;     // instruments disturbed
}

export const CRAFT_ORDER: (keyof CraftLevels)[] = [
  'air', 'thick', 'rough', 'deep', 'thin', 'rain', 'ice', 'charge', 'drive', 'load', 'hush', 'signal', 'signalPan',
  'signalClear', 'whirr', 'static',
];

export function craftMain(): void {
  const g = globalThis as unknown as {
    sampleRate: number;
    registerProcessor(name: string, ctor: unknown): void;
    AudioWorkletProcessor: { new (): { port: MessagePort } };
  };
  const SR = g.sampleRate;
  const PI2 = Math.PI * 2;

  let seed = 987654321;
  /** -1..1, quick. */
  const white = () => {
    seed = (Math.imul(seed, 196314165) + 907633515) | 0;
    return seed / 2147483648;
  };
  const rand = () => (white() + 1) * 0.5;
  const gauss = () => white() + white() + white();
  const pole = (hz: number) => 1 - Math.exp((-PI2 * hz) / SR);

  /** Pink noise (P. Kellet's filter). */
  const pinkState = () => new Float64Array(7);
  const pink = (s: Float64Array) => {
    const w = white();
    s[0] = 0.99886 * s[0] + w * 0.0555179;
    s[1] = 0.99332 * s[1] + w * 0.0750759;
    s[2] = 0.969 * s[2] + w * 0.153852;
    s[3] = 0.8665 * s[3] + w * 0.3104856;
    s[4] = 0.55 * s[4] + w * 0.5329522;
    s[5] = -0.7616 * s[5] - w * 0.016898;
    const out = s[0] + s[1] + s[2] + s[3] + s[4] + s[5] + s[6] + w * 0.5362;
    s[6] = w * 0.115926;
    return out * 0.11;
  };

  /** Something that wanders about zero with a spread of one, taking "tau" seconds to forget. */
  const wander = (x: number, tau: number, dt: number) => {
    const k = Math.min(1, dt / tau);
    return x - x * k + Math.sqrt(2 * k) * gauss();
  };

  const DROPS = 72;
  const MODES = [47, 71, 104, 139, 186, 233, 301, 377, 468, 590, 733, 911, 1140, 1420];

  class Craft extends g.AudioWorkletProcessor {
    constructor() {
      super();
      const me = this as unknown as Record<string, unknown> & { port: MessagePort };
      me.aim = new Float64Array(16);
      me.now = new Float64Array(16);
      me.pinks = [pinkState(), pinkState(), pinkState()];
      // [channel][filter] states of the four bands
      me.f = [new Float64Array(24), new Float64Array(24)];
      me.gust = new Float64Array(16);
      me.modes = MODES.map((hz, k) => {
        const r = Math.exp((-Math.PI * hz) / (14 + k * 3.4) / SR);
        return { c1: 2 * r * Math.cos((PI2 * hz) / SR), c2: -r * r, y1: 0, y2: 0, in: (1 - r) * 2 * Math.sin((PI2 * hz) / SR) * (0.55 + 0.05 * k), l: 0.35 + 0.65 * rand(), r: 0.35 + 0.65 * rand() };
      });
      me.drops = Array.from({ length: DROPS }, () => ({ on: 0, y1: 0, y2: 0, c1: 0, c2: 0, z1: 0, z2: 0, d1: 0, d2: 0, n: 0, nd: 0, lp: 0, k: 0, l: 0, r: 0 }));
      // Small clicks are written ahead of time into these, and read once.
      me.aheadL = new Float32Array(1 << 16);
      me.aheadR = new Float32Array(1 << 16);
      me.at = 0;
      me.phase = new Float64Array(12);
      me.t = 0;
      me.buzz = 0;
      me.port.onmessage = (e: MessageEvent) => {
        const m = e.data;
        if (m.levels) (me.aim as Float64Array).set(m.levels);
        if (m.sparks) for (const s of m.sparks) this.spark(s[0], s[1], s[2]);
        if (m.jump) (me.now as Float64Array).set(me.aim as Float64Array);
      };
    }

    click(delay: number, gain: number, pan: number, bright: number) {
      const me = this as any;
      const p = (me.at + 64 + Math.floor(delay * SR)) & 65535;
      const l = gain * Math.sqrt(0.5 * (1 - pan));
      const r = gain * Math.sqrt(0.5 * (1 + pan));
      // One sharp edge and its return; the duller, the longer.
      const n = 2 + Math.floor((1 - bright) * 9);
      for (let i = 0; i < n; i++) {
        const v = (i === 0 ? 1 : -1 / (n - 1)) * (0.8 + 0.4 * rand());
        me.aheadL[(p + i) & 65535] += v * l;
        me.aheadR[(p + i) & 65535] += v * r;
      }
    }

    /** A streamer runs over the glass: a rip of tiny discharges, thick at first. */
    spark(power: number, pan: number, again: number) {
      const n = Math.floor((again ? 9 : 26) + 95 * power);
      const long = (again ? 0.018 : 0.028) + 0.055 * power;
      for (let i = 0; i < n; i++) {
        const u = rand() ** 1.7;
        const big = rand() < 0.10 ? 2.6 : 1;
        this.click(u * long, (0.020 + 0.050 * power) * big * (1 - 0.6 * u) * (0.3 + 0.7 * rand()), Math.max(-0.95, Math.min(0.95, pan + 0.3 * white())), 0.55 + 0.45 * rand());
      }
    }

    process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
      const me = this as any;
      const L = outputs[0][0];
      const R = outputs[0][1] ?? outputs[0][0];
      const N = L.length;
      const dt = N / SR;
      const now = me.now as Float64Array;
      const aim = me.aim as Float64Array;
      const follow = 1 - Math.exp(-dt / 0.09);
      for (let i = 0; i < 16; i++) now[i] += (aim[i] - now[i]) * (i === 11 ? 1 - Math.exp(-dt / 0.02) : follow);
      const [air0, thick, rough, deep, thin, rain0, ice, charge, drive, load, hush, signal, signalPan, clear, whirr, stat] = now;
      const quiet = 1 - 0.93 * hush;
      const air = 0.56 * air0 * quiet;
      const rain = rain0 * quiet;
      me.t += dt;

      // Gusts: slow swells, quicker buffets on top, each ear a little its own. What they multiply is never
      // below nothing, and now and then it is several times the usual.
      const w = me.gust as Float64Array;
      w[0] = wander(w[0], 3.6, dt);
      w[1] = wander(w[1], 0.62, dt);
      w[2] = wander(w[2], 0.62, dt);
      w[3] = wander(w[3], 0.17, dt);
      w[4] = wander(w[4], 0.17, dt);
      w[5] = wander(w[5], 0.075, dt);
      w[6] = wander(w[6], 0.075, dt);
      w[7] = wander(w[7], 1.9, dt);
      w[8] = wander(w[8], 7.0, dt);
      w[9] = wander(w[9], 0.9, dt);
      const swell = 0.20 + 0.12 * rough;
      const quick = 0.15 + 0.30 * rough;
      const slow = Math.exp(swell * w[0] - 0.5 * swell * swell);
      const gl = slow * Math.exp(quick * (0.7 * w[1] + 0.5 * w[3]) - 0.37 * quick * quick);
      const gr = slow * Math.exp(quick * (0.7 * w[2] + 0.5 * w[4]) - 0.37 * quick * quick);
      const tl = 0.8 + 0.2 * Math.exp(0.5 * w[5]);
      const tr = 0.8 + 0.2 * Math.exp(0.5 * w[6]);

      // How the four bands stand to one another.
      const gas = 1 - deep;
      const aLow = air * (0.62 + 0.55 * thick + 0.5 * rough) * (0.8 + 0.3 * deep);
      const aBody = air * (0.42 + 0.50 * thick + 0.25 * rough) * (1 - 0.80 * deep);
      const aRush = air * (0.27 + 0.20 * thick) * gas * gas;
      const aHiss = air * (0.075 + 0.05 * thick) * gas * gas * gas + thin * quiet * 0.055;
      const fLow = pole((58 + 46 * air0 + 14 * w[7] * 0.4) * (1 - 0.25 * deep));
      const fBody = Math.min(0.9, (PI2 * (190 + 120 * air0 + 26 * w[7]) * (1 - 0.35 * deep)) / SR);
      const fRush = Math.min(0.9, (PI2 * (820 + 620 * air0 + 90 * w[9])) / SR);
      const kHissHp = pole(2600);
      const kHissLp = pole(4600);
      // A thin, unsteady whistle somewhere on the ring; it comes and goes.
      const wh = Math.max(0, w[8] * 0.6 + w[9] * 0.35 - 0.85) * (thin * 0.9 + air * air * 0.35 * gas) * quiet;
      const fWh1 = (PI2 * (610 + 480 * air0 + 420 * thin + 55 * w[7])) / SR;
      const fWh2 = (PI2 * (1430 + 700 * air0 + 660 * thin + 120 * w[9])) / SR;

      // The drive: three deep tones that beat slowly against one another, almost lost in the rest.
      const ph = me.phase as Float64Array;
      const f0 = 41.5 - 2.6 * load + 0.5 * w[7] * 0.2;
      const hum = drive * (0.0105 + 0.022 * load);
      const inc = [f0, f0 * 1.0117, f0 * 2.003, f0 * 3.011, f0 * 4.98].map((h) => (PI2 * h) / SR);

      // Ice and rain: how many grains strike in this block.
      const rate = rain * (45 + 330 * rain);
      let strikes = 0;
      for (let p = rate * dt; p > 0; p -= 1) if (rand() < p) strikes++;
      for (let k = 0; k < strikes; k++) this.drop(ice, rain);
      const wash = rain * rain * 0.050 * (0.6 + 0.4 * gl);
      const kWash = pole(1500 + 3300 * ice);

      // St. Elmo's fire between its runs: a very fine fizz.
      if (charge > 0.02 && rand() < charge * charge * 34 * dt * quiet) this.click(rand() * dt, 0.012 * (0.3 + rand()), white() * 0.9, 0.8);

      const sigGain = signal * (0.030 + 0.050 * clear);
      const kSig = pole(420 + 1500 * clear);
      const sl = sigGain * Math.sqrt(0.5 * (1 - 0.8 * signalPan));
      const sr = sigGain * Math.sqrt(0.5 * (1 + 0.8 * signalPan));
      const sInc = [217.3, 218.1, 329.6, 541.0].map((h) => (PI2 * h) / SR);

      const [p0, p1, p2] = me.pinks as Float64Array[];
      const f = me.f as Float64Array[];
      const modes = me.modes as { c1: number; c2: number; y1: number; y2: number; in: number; l: number; r: number }[];
      const drops = me.drops as any[];

      for (let i = 0; i < N; i++) {
        const c = pink(p2);
        let push = 0;
        let l = 0;
        let r = 0;
        for (let ch = 0; ch < 2; ch++) {
          const s = f[ch];
          const own = pink(ch ? p1 : p0);
          const gust = ch ? gr : gl;
          const x = own * 0.75 + c * 0.65;
          // weight
          s[0] += (x - s[0]) * fLow;
          s[1] += (s[0] - s[1]) * fLow;
          s[2] += (s[1] - s[2]) * 0.0022;
          const low = (s[1] - s[2]) * 0.72 * aLow * gust * Math.sqrt(gust);
          // body
          s[3] += fBody * s[4];
          const h1 = own * 0.85 + c * 0.45 - s[3] - 1.35 * s[4];
          s[4] += fBody * h1;
          const body = s[4] * 1.35 * aBody * gust;
          // rush
          s[5] += fRush * s[6];
          const h2 = own - s[5] - 1.5 * s[6];
          s[6] += fRush * h2;
          const rush = s[6] * 0.92 * aRush * gust * (ch ? tr : tl);
          // hiss
          const n = white();
          s[7] += (n - s[7]) * kHissHp;
          s[8] += (n - s[7] - s[8]) * kHissLp;
          s[15] += (s[8] - s[15]) * kHissLp;
          const hiss = s[15] * 1.1 * aHiss * gust * (ch ? tr : tl);
          // whistle
          s[9] += fWh1 * s[10];
          s[10] += fWh1 * (n * 0.16 - s[9] - 0.075 * s[10]);
          s[11] += fWh2 * s[12];
          s[12] += fWh2 * (n * 0.10 - s[11] - 0.060 * s[12]);
          // the wash of the grains one does not hear singly
          s[13] += (n - s[13]) * kWash;
          s[14] += (s[13] - s[14]) * 0.05;
          const v = low + body + rush + hiss + (s[10] + 0.6 * s[12]) * wh * 0.26 + (s[13] - s[14]) * wash;
          push += low * 0.35 + body * 0.5;
          if (ch) r = v; else l = v;
        }
        // grains
        for (let k = 0; k < DROPS; k++) {
          const d = drops[k];
          if (d.on <= 0) continue;
          d.on--;
          const y = d.c1 * d.y1 + d.c2 * d.y2;
          d.y2 = d.y1; d.y1 = y;
          const z = d.d1 * d.z1 + d.d2 * d.z2;
          d.z2 = d.z1; d.z1 = z;
          d.n *= d.nd;
          d.lp += (white() * d.n - d.lp) * d.k;
          const v = y + z + d.lp;
          push += v * 0.6;
          l += v * d.l;
          r += v * d.r;
        }
        // clicks
        const p = me.at & 65535;
        const cl = me.aheadL[p];
        const cr = me.aheadR[p];
        me.aheadL[p] = 0;
        me.aheadR[p] = 0;
        me.at = (me.at + 1) & 65535;
        l += cl;
        r += cr;
        push += (cl + cr) * 0.5;
        // the hollow ball
        for (let k = 0; k < modes.length; k++) {
          const m = modes[k];
          const y = m.c1 * m.y1 + m.c2 * m.y2 + push * m.in;
          m.y2 = m.y1; m.y1 = y;
          l += y * m.l;
          r += y * m.r;
        }
        // drive and gyros
        for (let k = 0; k < 5; k++) ph[k] += inc[k];
        const d = (Math.sin(ph[0]) + 0.8 * Math.sin(ph[1]) + 0.42 * Math.sin(ph[2]) + (0.13 + 0.3 * load) * Math.sin(ph[3]) + 0.10 * load * Math.sin(ph[4])) * hum;
        ph[5] += (PI2 * (118 + 150 * whirr)) / SR;
        const gyro = whirr * 0.010 * (Math.sin(ph[5]) + 0.5 * Math.sin(ph[5] * 2.02) + 0.35 * Math.sin(ph[5] * 5.03)) * (0.8 + 0.2 * w[3]);
        l += d + gyro;
        r += d + gyro;
        // the signal
        if (signal > 0.002) {
          for (let k = 0; k < 4; k++) ph[6 + k] += sInc[k];
          const x = Math.sin(ph[6]) + 0.7 * Math.sin(ph[7]) + 0.5 * Math.sin(ph[8]) + 0.28 * clear * Math.sin(ph[9]);
          me.sig = (me.sig ?? 0) + (x - (me.sig ?? 0)) * kSig;
          l += me.sig * sl;
          r += me.sig * sr;
        }
        // instruments that lose their hold: mains hum in the wrong place, and hash
        if (stat > 0.02) {
          me.buzz = (me.buzz + 52.7 / SR) % 1;
          if (me.at % 1900 === 0) me.gate = rand() < 0.35 + 0.5 * stat ? 1 : 0.12;
          const b = (me.buzz < 0.06 ? 1 : -0.06) * 0.35 + (rand() < 0.012 * stat ? white() * 2.2 : 0);
          me.hash = (me.hash ?? 0) + (b * (me.gate ?? 0) - (me.hash ?? 0)) * 0.32;
          l += me.hash * stat * 0.030;
          r += me.hash * stat * 0.026;
        }
        L[i] = l;
        R[i] = r;
      }
      return true;
    }

    drop(ice: number, rain: number) {
      const me = this as any;
      let slot = me.drops[0];
      for (const d of me.drops) if (d.on < slot.on) slot = d;
      // Many are faint and far off to the side; few are close and hard.
      const hard = Math.min(1, 0.05 / Math.max(0.02, rand())) * (0.35 + 0.65 * rand());
      const icy = rand() < ice;
      const f1 = icy ? 2300 + 5200 * rand() * rand() : 520 + 1500 * rand();
      const f2 = f1 * (icy ? 1.41 + 0.5 * rand() : 1.8 + 0.9 * rand());
      const t1 = icy ? 0.0012 + 0.0042 * rand() : 0.003 + 0.007 * rand();
      const t2 = t1 * 0.6;
      const pan = white() * 0.9;
      const gain = hard * (icy ? 0.20 : 0.17) * (0.6 + 0.4 * rain);
      const set = (hz: number, t: number, a: number) => {
        const rr = Math.exp(-1 / (t * SR));
        const wv = (PI2 * Math.min(hz, SR * 0.42)) / SR;
        return [2 * rr * Math.cos(wv), -rr * rr, -Math.sin(wv) * a];
      };
      [slot.c1, slot.c2, slot.y2] = set(f1, t1, gain);
      slot.y1 = 0;
      [slot.d1, slot.d2, slot.z2] = set(f2, t2, gain * 0.55);
      slot.z1 = 0;
      // Water also spreads: a small splash.
      slot.n = gain * (icy ? 0.5 : 1.1);
      slot.nd = Math.exp(-1 / ((icy ? 0.0009 : 0.0060) * SR));
      slot.lp = 0;
      slot.k = icy ? 0.7 : 0.22;
      slot.l = Math.sqrt(0.5 * (1 - pan));
      slot.r = Math.sqrt(0.5 * (1 + pan));
      slot.on = Math.floor(SR * Math.max(t1 * 8, icy ? 0.008 : 0.045));
    }
  }

  g.registerProcessor('craft', Craft);
}
