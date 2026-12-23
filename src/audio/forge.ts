// Makes single sounds, sample by sample, away from the main thread: thunder from the shape of its channel,
// breaking glass, the strike, the ship's metal, relays and paper, a voice on a badly tuned radio, and
// something that has no name.
//
// "forgeMain" runs inside a worker made from its own source text, so it must not use anything from outside.

export type ForgeKind =
  | 'thunder' | 'faraway' | 'crack' | 'strike' | 'implode' | 'thump' | 'groan' | 'relay' | 'tick' | 'paper'
  | 'being' | 'voice' | 'ping';

export interface ForgeRequest {
  id: number;
  kind: ForgeKind;
  seed: number;
  /** Meaning depends on the kind; see each. */
  a?: number;
  b?: number;
  c?: number;
}
export interface ForgeAnswer {
  id: number;
  rate: number;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

export function forgeMain(): void {
  const PI2 = Math.PI * 2;
  let state = 1;
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a: number, b: number) => a + (b - a) * rand();
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(PI2 * rand());
  const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
  const smooth = (a: number, b: number, x: number) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  // ---- small tools --------------------------------------------------------------------------------------

  /** One pole down, in place, "n" times over. */
  const lowpass = (x: Float32Array, hz: number, rate: number, n = 1) => {
    const k = 1 - Math.exp((-PI2 * hz) / rate);
    for (let j = 0; j < n; j++) {
      let y = 0;
      for (let i = 0; i < x.length; i++) x[i] = y += (x[i] - y) * k;
    }
    return x;
  };
  const highpass = (x: Float32Array, hz: number, rate: number, n = 1) => {
    const k = 1 - Math.exp((-PI2 * hz) / rate);
    for (let j = 0; j < n; j++) {
      let y = 0;
      for (let i = 0; i < x.length; i++) {
        y += (x[i] - y) * k;
        x[i] -= y;
      }
    }
    return x;
  };
  /** Rings a mode of something: a decaying tone added from a sample on. */
  const ring = (out: Float32Array, at: number, hz: number, decay: number, gain: number, rate: number, phase = 0) => {
    const w = (PI2 * hz) / rate;
    const r = Math.exp(-1 / (decay * rate));
    let c = Math.cos(phase) * gain;
    let s = Math.sin(phase) * gain;
    const cw = Math.cos(w) * r;
    const sw = Math.sin(w) * r;
    const end = Math.min(out.length, at + Math.ceil(decay * rate * 9));
    for (let i = Math.max(0, at); i < end; i++) {
      out[i] += s;
      const c1 = c * cw - s * sw;
      s = c * sw + s * cw;
      c = c1;
    }
  };
  /** A burst of noise that dies away. */
  const puff = (out: Float32Array, at: number, decay: number, gain: number, rate: number, attack = 0) => {
    const end = Math.min(out.length, at + Math.ceil((attack + decay * 8) * rate));
    for (let i = Math.max(0, at); i < end; i++) {
      const t = (i - at) / rate;
      const env = t < attack ? t / attack : Math.exp(-(t - attack) / decay);
      out[i] += (rand() * 2 - 1) * env * gain;
    }
  };
  /** Heard inside a small ball of glass: a few early echoes, dull. */
  const cabin = (l: Float32Array, r: Float32Array, rate: number, much = 0.3) => {
    const taps = [[0.0041, 0.62], [0.0067, -0.5], [0.0093, 0.42], [0.0131, 0.33], [0.0177, -0.25], [0.0236, 0.19], [0.031, 0.13]];
    const src = new Float32Array(l.length);
    for (let i = 0; i < l.length; i++) src[i] = (l[i] + r[i]) * 0.5;
    lowpass(src, 3800, rate);
    taps.forEach(([t, g], k) => {
      const d1 = Math.round(t * rate);
      const d2 = Math.round(t * rate * 1.13);
      for (let i = l.length - 1; i >= d2; i--) {
        l[i] += src[i - (k & 1 ? d2 : d1)] * g * much;
        r[i] += src[i - (k & 1 ? d1 : d2)] * g * much;
      }
    });
  };
  const level = (l: Float32Array, r: Float32Array, peak: number) => {
    let m = 1e-9;
    for (let i = 0; i < l.length; i++) m = Math.max(m, Math.abs(l[i]), Math.abs(r[i]));
    const g = peak / m;
    for (let i = 0; i < l.length; i++) {
      l[i] *= g;
      r[i] *= g;
    }
  };
  const fadeOut = (x: Float32Array, seconds: number, rate: number) => {
    const n = Math.min(x.length, Math.round(seconds * rate));
    for (let i = 0; i < n; i++) x[x.length - 1 - i] *= i / n;
  };
  /** Like tape driven too hard. */
  const press = (x: Float32Array, drive: number) => {
    const g = 1 / Math.tanh(drive);
    for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * drive) * g;
  };

  // ---- thunder ------------------------------------------------------------------------------------------

  type P = [number, number, number];
  /** A line broken again and again: how a channel of lightning runs. */
  const channel = (a: P, b: P, times: number, bend: number): P[] => {
    let pts: P[] = [a, b];
    for (let k = 0; k < times; k++) {
      const next: P[] = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1];
        const q = pts[i];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
        const off = len * bend;
        next.push([(p[0] + q[0]) / 2 + gauss() * off, (p[1] + q[1]) / 2 + gauss() * off, (p[2] + q[2]) / 2 + gauss() * off], q);
      }
      pts = next;
    }
    return pts;
  };

  /**
   * a: distance of its nearest part, km. b: the speed of sound, km/s. c: how strong, 0..1.
   * Every piece of the channel sends out one short pressure wave when the lightning runs through it. They
   * all start at once; what is heard is their arriving one after another, each duller the farther it came,
   * and later once more by way of the clouds. Claps are where a stretch of channel lies square to the ear.
   */
  const thunder = (rate: number, d: number, c: number, strong: number, longest = 24): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * longest);
    const BINS = 5;
    const bins = Array.from({ length: BINS + 1 }, () => [new Float32Array(n), new Float32Array(n)]);
    const reach = 6 + 1.1 * d;
    const dull = (r: number) => 9500 / (1 + (r / 1.1) ** 1.25);
    const far = d + reach * 1.6;
    // The channel passes at its nearest a little above or below, running mostly level and away.
    const slope = gauss() * 0.35;
    const course = between(0, PI2);
    const dir: P = [Math.cos(course), slope, Math.sin(course)];
    const side = between(0, PI2);
    const near: P = [Math.cos(side) * d, between(-0.4, 0.5) * d, Math.sin(side) * d];
    const back = between(0.15, 0.6) * reach;
    const on = between(0.5, 1.3) * reach;
    const lines: { pts: P[]; gain: number }[] = [];
    const main = channel([near[0] - dir[0] * back, near[1] - dir[1] * back, near[2] - dir[2] * back], [near[0] + dir[0] * on, near[1] + dir[1] * on, near[2] + dir[2] * on], 10, 0.115);
    lines.push({ pts: main, gain: 1 });
    for (let k = 0; k < 5; k++) {
      const from = main[Math.floor(rand() * main.length)];
      const l = reach * between(0.1, 0.45);
      const w = course + gauss() * 1.1;
      lines.push({ pts: channel(from, [from[0] + Math.cos(w) * l, from[1] + gauss() * l * 0.5, from[2] + Math.sin(w) * l], 7, 0.13), gain: between(0.25, 0.55) });
    }
    let first = 1e9;
    for (const { pts } of lines) for (const p of pts) first = Math.min(first, Math.hypot(...p));
    const send = (bin: number, t: number, wide: number, gain: number, pan: number) => {
      const at = Math.floor(t * rate);
      if (at < 0 || at + 2 >= n) return;
      const w = Math.max(3, Math.round(wide * rate));
      const [l, r] = bins[bin];
      const gl = gain * Math.sqrt(0.5 * (1 - pan));
      const gr = gain * Math.sqrt(0.5 * (1 + pan));
      // The ears hear it a fraction of a millisecond apart.
      const late = Math.round(pan * 0.0004 * rate);
      for (let i = 0; i < w; i++) {
        const v = 1 - (2 * i) / (w - 1);
        const a1 = at + i + Math.max(0, late);
        const a2 = at + i + Math.max(0, -late);
        if (a1 < n) l[a1] += v * gl;
        if (a2 < n) r[a2] += v * gr;
      }
    };
    for (const { pts, gain } of lines) {
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1];
        const q = pts[i];
        const m: P = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
        const r = Math.max(0.05, Math.hypot(...m));
        const len = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
        const along = Math.abs((m[0] * (q[0] - p[0]) + m[1] * (q[1] - p[1]) + m[2] * (q[2] - p[2])) / (r * Math.max(len, 1e-6)));
        const square = 0.12 + 0.88 * (1 - along * along);
        const t = 0.02 + (r - first) / c;
        const bin = clamp(Math.floor(((r - d) / (far - d)) * BINS), 0, BINS - 1);
        const wide = (0.0052 + 0.0016 * Math.sqrt(r)) * between(0.7, 1.4) * (0.8 + 0.5 * strong);
        const g = (gain * square * Math.sqrt(len) * between(0.5, 1.5)) / r;
        const pan = clamp((m[0] / r) * 0.75, -0.75, 0.75);
        send(bin, t, wide, g, pan);
        // By way of the clouds, all around.
        for (let e = 0; e < 3; e++) {
          const lag = -Math.log(1 - rand() * 0.98) * (0.5 + 0.055 * d) + 0.03;
          send(BINS, t + lag, wide * 1.6, g * between(0.10, 0.36), between(-0.8, 0.8));
        }
      }
    }
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    bins.forEach(([bl, br], k) => {
      const hz = dull(k < BINS ? d + ((far - d) * k) / BINS : d * 1.25 + reach * 0.35);
      for (const [x, y] of [[bl, l], [br, r]]) {
        lowpass(x, hz * 1.6, rate);
        lowpass(x, Math.max(90, hz * 2.6), rate);
        for (let i = 0; i < n; i++) y[i] += x[i];
      }
    });
    if (d < 5) {
      // Close by, the forerunners tear the air first.
      const tear = Math.floor(0.02 * rate);
      const many = Math.floor(260 * (1 - d / 5));
      for (let k = 0; k < many; k++) {
        const at = tear + Math.floor((rand() ** 2 - 0.02) * 0.30 * rate);
        if (at < 0) continue;
        const g = between(0.02, 0.10) / (0.4 + d);
        for (let i = 0; i < 9; i++) {
          l[at + i] += (rand() * 2 - 1) * g;
          r[at + i] += (rand() * 2 - 1) * g;
        }
      }
    }
    highpass(l, 24, rate);
    highpass(r, 24, rate);
    level(l, r, 1);
    press(l, 1.3);
    press(r, 1.3);
    fadeOut(l, 3, rate);
    fadeOut(r, 3, rate);
    return [l, r];
  };

  /** Storms all round the horizon: many thunders far off, laid one over another in a loop. */
  const faraway = (rate: number, seconds: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * seconds);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let k = 0; k < 13; k++) {
      const [tl, tr] = thunder(rate, between(28, 75), 1.1, rand(), 26);
      const g = 0.3 + 0.7 * rand() ** 2;
      const at = Math.floor(((k + rand()) / 13) * n);
      const swap = rand() < 0.5;
      for (let i = 0; i < tl.length; i++) {
        l[(at + i) % n] += (swap ? tr[i] : tl[i]) * g;
        r[(at + i) % n] += (swap ? tl[i] : tr[i]) * g;
      }
    }
    level(l, r, 0.9);
    return [l, r];
  };

  // ---- glass, metal -------------------------------------------------------------------------------------

  /** a: how long the run, 0..1. Thick glass lets go: a snap, its ringing, and smaller ones after it. */
  const crack = (rate: number, size: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * (0.6 + 0.9 * size));
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    const snap = (at: number, g: number, pan: number, big: boolean) => {
      const mono = new Float32Array(Math.min(n - at, Math.floor(rate * 0.5)));
      for (let i = 0; i < 4; i++) mono[i] += (i & 1 ? -1 : 1) * 1.6;
      puff(mono, 0, 0.0007, 1.4, rate);
      puff(mono, 0, 0.006, 0.28, rate);
      const modes = big ? 13 : 7;
      for (let k = 0; k < modes; k++) {
        const hz = (big ? 1150 : 2600) * (1 + k * between(0.32, 0.52)) * between(0.93, 1.08);
        if (hz < rate * 0.45) ring(mono, 0, hz, between(0.006, big ? 0.052 : 0.018) * (2600 / (1500 + hz)) * 1.6, between(0.10, 0.34) / (1 + k * 0.12), rate, rand() * PI2);
      }
      if (big) {
        ring(mono, 0, between(96, 138), 0.055, 0.85, rate);
        ring(mono, 0, between(210, 330), 0.03, 0.5, rate, 1);
      }
      for (let i = 0; i < mono.length; i++) {
        l[at + i] += mono[i] * g * Math.sqrt(0.5 * (1 - pan));
        r[at + i] += mono[i] * g * Math.sqrt(0.5 * (1 + pan));
      }
    };
    snap(0, 1, between(-0.2, 0.2), true);
    let t = 0;
    const more = Math.floor(3 + size * 13);
    for (let k = 0; k < more; k++) {
      t += -Math.log(1 - rand() * 0.97) * 0.035;
      const at = Math.floor(t * rate);
      if (at < n - 400) snap(at, between(0.05, 0.42) * (1 - k / (more + 2)), between(-0.7, 0.7), rand() < 0.12);
    }
    cabin(l, r, rate, 0.34);
    level(l, r, 1);
    fadeOut(l, 0.1, rate);
    fadeOut(r, 0.1, rate);
    return [l, r];
  };

  /** Lightning into the hull. */
  const strike = (rate: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 4.5);
    const make = () => {
      const x = new Float32Array(n);
      puff(x, 0, 0.0015, 3.2, rate);
      puff(x, 0, 0.045, 1.5, rate);
      for (let k = 0; k < 60; k++) puff(x, Math.floor(rand() ** 2 * 0.22 * rate), between(0.0004, 0.004), between(0.2, 1.3), rate);
      const low = new Float32Array(n);
      puff(low, 0, 0.42, 5, rate, 0.004);
      lowpass(low, 210, rate, 2);
      for (let i = 0; i < n; i++) x[i] += low[i] * 3.2;
      for (let k = 0; k < 16; k++) ring(x, Math.floor(rand() * 0.004 * rate), between(240, 5200), between(0.03, 0.26), between(0.03, 0.12), rate, rand() * PI2);
      return x;
    };
    const l = make();
    const r = make();
    let phase = 0;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      phase += (PI2 * (27 + 48 * Math.exp(-t / 0.11))) / rate;
      const v = Math.sin(phase) * Math.exp(-t / 0.55) * 1.7 * Math.min(1, t / 0.003);
      l[i] += v;
      r[i] += v;
    }
    press(l, 1.4);
    press(r, 1.4);
    level(l, r, 1);
    fadeOut(l, 1, rate);
    fadeOut(r, 1, rate);
    return [l, r];
  };

  /** The ball gives way: faster and faster breaking, one blow, nothing. */
  const implode = (rate: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 2.4);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    for (let k = 0; k < 9; k++) {
      const [cl, cr] = crack(rate, between(0.2, 0.9));
      const at = Math.floor((1 - (1 - k / 9) ** 2) * 0.30 * rate);
      for (let i = 0; i < cl.length && at + i < n; i++) {
        l[at + i] += cl[i] * (0.4 + 0.07 * k);
        r[at + i] += cr[i] * (0.4 + 0.07 * k);
      }
    }
    const [sl, sr] = strike(rate);
    const at = Math.floor(0.31 * rate);
    for (let i = 0; i + at < n; i++) {
      // Water-hammer: all of it stops at once.
      const t = i / rate;
      const cut = 1 - smooth(0.62, 0.80, t);
      l[at + i] = (l[at + i] + sl[i] * 1.6) * cut;
      r[at + i] = (r[at + i] + sr[i] * 1.6) * cut;
    }
    level(l, r, 1);
    return [l, r];
  };

  /** a: how hard, 0..1. A pocket of air under the hull. */
  const thump = (rate: number, power: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 0.9);
    const make = () => {
      const x = new Float32Array(n);
      puff(x, 0, 0.10 + 0.10 * power, 5, rate, 0.012);
      lowpass(x, 130 + 120 * power, rate, 3);
      return x;
    };
    const l = make();
    const r = make();
    let phase = 0;
    const f = between(31, 44);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      phase += (PI2 * f * (1 + 0.9 * Math.exp(-t / 0.05))) / rate;
      const v = Math.sin(phase) * Math.min(1, t / 0.010) * Math.exp(-t / (0.11 + 0.08 * power)) * 0.55;
      l[i] += v;
      r[i] += v;
    }
    for (let k = 0; k < 5; k++) {
      const hz = between(95, 420);
      const g = between(0.01, 0.05) * power;
      ring(l, 300, hz, 0.09, g, rate);
      ring(r, 300, hz * 1.007, 0.09, g, rate);
    }
    level(l, r, 1);
    return [l, r];
  };

  /** a: the strain, 0..1. Metal and glass moving on each other, sticking and slipping. */
  const groan = (rate: number, strain: number): [Float32Array, Float32Array] => {
    const seconds = between(0.9, 2.2 + 1.4 * strain);
    const n = Math.floor(rate * (seconds + 0.7));
    const x = new Float32Array(n);
    // How often it slips: gliding, never steady.
    let rateHz = between(9, 26);
    let drift = gauss() * 0.4;
    let t = 0.02;
    const modes = Array.from({ length: 9 }, () => [between(75, 760), between(0.012, 0.075), between(0.3, 1)]);
    while (t < seconds) {
      const u = t / seconds;
      const env = Math.sin(Math.PI * Math.min(1, u * 1.15)) ** 0.7 * between(0.45, 1);
      const at = Math.floor(t * rate);
      for (const [hz, decay, g] of modes) ring(x, at, hz * (1 + 0.10 * (rateHz / 20 - 1)), decay, g * env * 0.2, rate, rand() * 0.6);
      puff(x, at, 0.0016, 0.05 * env, rate);
      drift = drift * 0.96 + gauss() * 0.10;
      rateHz = clamp(rateHz * Math.exp(drift * 0.05), 5, 62);
      t += (1 / rateHz) * between(0.86, 1.16);
      if (rand() < 0.012) t += between(0.05, 0.22);
    }
    highpass(x, 60, rate);
    lowpass(x, 1500 + 1800 * strain, rate);
    const l = x.slice();
    const r = x.slice();
    // From somewhere under the floor.
    const lag = Math.floor(between(0.0001, 0.0006) * rate);
    for (let i = n - 1; i >= lag; i--) r[i] = r[i - lag] * 0.9;
    cabin(l, r, rate, 0.5);
    level(l, r, 1);
    fadeOut(l, 0.3, rate);
    fadeOut(r, 0.3, rate);
    return [l, r];
  };

  /** a: 0 small .. 1 heavy. A contact closes; its spring lets it close twice. */
  const relay = (rate: number, heavy: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 0.28);
    const l = new Float32Array(n);
    const clicks = [[0, 1], [between(0.0035, 0.0065), 0.55], [between(0.010, 0.016), 0.22 + 0.3 * heavy]];
    for (const [t, g] of clicks) {
      const at = Math.floor(t * rate);
      puff(l, at, 0.0005, g * 0.9, rate);
      ring(l, at, between(1050, 1400) * (1 - 0.4 * heavy), 0.0045, g * 0.6, rate);
      ring(l, at, between(2400, 3100), 0.0028, g * 0.42, rate);
      ring(l, at, between(4300, 5600), 0.0016, g * 0.3, rate);
      ring(l, at, between(150, 210) * (1 - 0.35 * heavy), 0.012 + 0.02 * heavy, g * (0.35 + 0.9 * heavy), rate);
    }
    const r = l.slice();
    cabin(l, r, rate, 0.42);
    level(l, r, 1);
    return [l, r];
  };

  /** A detent in a machined rail. */
  const tick = (rate: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 0.12);
    const l = new Float32Array(n);
    puff(l, 0, 0.0003, 0.8, rate);
    ring(l, 0, between(1800, 2500), 0.0032, 0.5, rate);
    ring(l, 0, between(3900, 5100), 0.0019, 0.35, rate);
    ring(l, 0, between(310, 420), 0.006, 0.3, rate);
    const r = l.slice();
    cabin(l, r, rate, 0.4);
    level(l, r, 1);
    return [l, r];
  };

  /** a: 0 a page .. 1 the whole book. */
  const paper = (rate: number, much: number): [Float32Array, Float32Array] => {
    const seconds = 0.34 + 0.30 * much;
    const n = Math.floor(rate * (seconds + 0.12));
    const make = (lead: number) => {
      const x = new Float32Array(n);
      let f = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate - lead;
        if (i % 48 === 0) f = f * 0.86 + (rand() < 0.25 ? between(0.3, 1) : 0.05) * 0.5;
        const u = clamp(t / seconds, 0, 1);
        const env = Math.sin(Math.PI * u) ** 1.4 * (0.55 + 0.45 * Math.sin(u * 9 + 1));
        x[i] = (rand() * 2 - 1) * f * env;
      }
      highpass(x, 750, rate, 2);
      lowpass(x, 6800, rate, 2);
      return x;
    };
    const l = make(0);
    const r = make(0.03);
    if (much > 0.5) {
      // The cover comes down on the stack.
      const low = new Float32Array(n);
      puff(low, Math.floor(seconds * 0.72 * rate), 0.018, 2.6, rate, 0.002);
      lowpass(low, 340, rate, 2);
      for (let i = 0; i < n; i++) {
        l[i] += low[i] * 1.5;
        r[i] += low[i] * 1.5;
      }
    }
    cabin(l, r, rate, 0.25);
    level(l, r, 1);
    fadeOut(l, 0.05, rate);
    fadeOut(r, 0.05, rate);
    return [l, r];
  };

  // ---- voices -------------------------------------------------------------------------------------------

  /** a: how near, 0..1. What is out there in the hollow, when it makes itself heard. */
  const being = (rate: number, near: number): [Float32Array, Float32Array] => {
    const seconds = 7 + 5 * near;
    const n = Math.floor(rate * seconds);
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    // One long breath from far off, three close by, each lower than the last; two voices not quite together.
    const breaths = 1 + Math.round(near * 2);
    let at = 0.15;
    let f0 = between(47, 56);
    for (let b = 0; b < breaths; b++) {
      const len = between(1.7, 2.8);
      for (let v = 0; v < 2; v++) {
        const detune = v ? between(1.009, 1.021) : 1;
        const lead = at + v * between(0.03, 0.12);
        const phases = Array.from({ length: 12 }, () => rand() * PI2);
        const wob = between(3.1, 4.9);
        const start = Math.floor(lead * rate);
        const count = Math.floor(len * rate);
        let growl = 0;
        for (let i = 0; i < count && start + i < n; i++) {
          const t = i / rate;
          const u = t / len;
          const env = smooth(0, 0.22, u) * (1 - smooth(0.42, 1, u));
          if ((i & 31) === 0) growl = growl * 0.985 + gauss() * 0.17;
          const f = f0 * detune * (1 + 0.16 * smooth(0, 0.3, u) - 0.34 * smooth(0.25, 1, u)) * (1 + 0.006 * Math.sin(PI2 * wob * t) + 0.010 * growl);
          // A throat the size of a hall: two broad resonances that open and close.
          const open = smooth(0, 0.35, u) * (1 - 0.6 * smooth(0.5, 1, u));
          const r1 = 95 + 70 * open;
          const r2 = 230 + 190 * open;
          let s = 0;
          for (let k = 0; k < 12; k++) {
            const hz = f * (k + 1);
            phases[k] += (PI2 * hz) / rate;
            const g = (Math.exp(-(((hz - r1) / 60) ** 2)) + 0.40 * Math.exp(-(((hz - r2) / 90) ** 2)) + 0.10) / (1 + 0.22 * k);
            s += Math.sin(phases[k]) * g;
          }
          s *= env * (0.85 + 0.15 * growl) * (1 - 0.1 * b);
          l[start + i] += s * (v ? 0.5 : 0.85);
          r[start + i] += s * (v ? 0.85 : 0.5);
        }
      }
      at += len * between(0.72, 0.98);
      f0 *= between(0.80, 0.93);
    }
    // The hollow answers for a long time.
    const wet = (x: Float32Array, spread: number) => {
      const out = new Float32Array(n);
      for (let k = 0; k < 46; k++) {
        const d = Math.floor((0.12 + rand() * 4.2 * spread) * rate);
        const g = Math.exp((-d / rate) * 0.72) * between(-1, 1) * 0.34;
        for (let i = d; i < n; i++) out[i] += x[i - d] * g;
      }
      return lowpass(out, 420, rate, 2);
    };
    const wl = wet(l, 1);
    const wr = wet(r, 0.93);
    for (let i = 0; i < n; i++) {
      l[i] = l[i] * (0.30 + 0.7 * near) + wl[i] * 1.1;
      r[i] = r[i] * (0.30 + 0.7 * near) + wr[i] * 1.1;
    }
    lowpass(l, 380 + 700 * near, rate);
    lowpass(r, 380 + 700 * near, rate);
    level(l, r, 1);
    fadeOut(l, 1.5, rate);
    fadeOut(r, 1.5, rate);
    return [l, r];
  };

  /**
   * Someone calling, on long wave, with the set tuned a little off: every partial of the voice is moved by
   * the same amount, so it is a voice and no longer in tune with itself. No word can be made out.
   */
  const voice = (rate: number): [Float32Array, Float32Array] => {
    const seconds = between(2.6, 4.2);
    const n = Math.floor(rate * (seconds + 0.5));
    const x = new Float32Array(n);
    const off = between(90, 260) * (rand() < 0.4 ? -1 : 1);
    const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [300, 870, 2240], [390, 1990, 2550], [570, 840, 2410], [440, 1020, 2240]];
    const PART = 30;
    const phases = new Float64Array(PART).map(() => rand() * PI2);
    let from = VOWELS[0];
    let to = VOWELS[Math.floor(rand() * 6)];
    let t0 = 0;
    let len = 0.2;
    let voiced = 1;
    let f0 = between(98, 124);
    let aim = f0;
    let loud = 0;
    for (let i = 0; i < seconds * rate; i++) {
      const t = i / rate;
      if (t > t0 + len) {
        from = to;
        to = VOWELS[Math.floor(rand() * 6)];
        t0 = t;
        len = between(0.09, 0.26);
        const pause = rand();
        voiced = pause < 0.16 ? 0 : pause < 0.30 ? 0.12 : 1;
        aim = between(92, 142);
      }
      const u = smooth(0, 1, (t - t0) / len);
      f0 += (aim - f0) * 0.00035;
      loud += (voiced - loud) * 0.0045;
      let s = 0;
      if (loud > 0.01) {
        const f1 = from[0] + (to[0] - from[0]) * u;
        const f2 = from[1] + (to[1] - from[1]) * u;
        const f3 = from[2] + (to[2] - from[2]) * u;
        for (let k = 0; k < PART; k++) {
          const hz = f0 * (k + 1);
          phases[k] += (PI2 * Math.max(20, hz + off)) / rate;
          const g = Math.exp(-(((hz - f1) / 95) ** 2)) + 0.55 * Math.exp(-(((hz - f2) / 130) ** 2)) + 0.28 * Math.exp(-(((hz - f3) / 190) ** 2)) + 0.02;
          s += Math.sin(phases[k]) * g;
        }
      }
      const fade = 0.55 + 0.45 * Math.sin(t * 2.3 + off) * Math.sin(t * 0.9 + 1);
      x[i] = s * loud * fade * smooth(0, 0.35, t) * (1 - smooth(seconds - 0.6, seconds, t));
    }
    const noise = new Float32Array(n);
    let crackle = 0;
    for (let i = 0; i < n; i++) {
      if (rand() < 0.0009) crackle = between(0.4, 2.2) * (rand() < 0.5 ? -1 : 1);
      crackle *= 0.90;
      const t = i / rate;
      noise[i] = ((rand() * 2 - 1) * 0.34 + crackle) * smooth(0, 0.25, t) * (1 - smooth(seconds, seconds + 0.5, t));
    }
    // And the whistle of another station.
    let ph = 0;
    const het = between(620, 1500);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      ph += (PI2 * (het + 60 * Math.sin(t * 0.7))) / rate;
      x[i] += noise[i] + Math.sin(ph) * 0.07 * smooth(0, 0.6, t) * (1 - smooth(seconds - 0.3, seconds + 0.3, t));
    }
    highpass(x, 420, rate, 3);
    lowpass(x, 2100, rate, 3);
    press(x, 1.6);
    const l = x.slice();
    const r = x.slice();
    cabin(l, r, rate, 0.5);
    level(l, r, 1);
    fadeOut(l, 0.2, rate);
    fadeOut(r, 0.2, rate);
    return [l, r];
  };

  /** Li Jun's transponder: two short notes. */
  const ping = (rate: number): [Float32Array, Float32Array] => {
    const n = Math.floor(rate * 0.8);
    const l = new Float32Array(n);
    for (const [t, hz, g] of [[0, 1318, 1], [0.18, 1245, 0.8]]) {
      const at = Math.floor(t * rate);
      let ph = 0;
      for (let i = 0; i < 0.16 * rate && at + i < n; i++) {
        const s = i / rate;
        ph += (PI2 * hz * (1 + 0.012 * Math.exp(-s / 0.012))) / rate;
        l[at + i] += (Math.sin(ph) + 0.16 * Math.sin(ph * 2.01)) * g * Math.min(1, s / 0.003) * Math.exp(-s / 0.040);
      }
    }
    puff(l, 0, 0.2, 0.012, rate, 0.01);
    lowpass(l, 3600, rate);
    const r = l.slice();
    cabin(l, r, rate, 0.55);
    level(l, r, 1);
    return [l, r];
  };

  self.onmessage = (e: MessageEvent) => {
    const { id, kind, seed, a = 0.5, b = 1, c = 0.5, rate: full } = e.data;
    state = (seed * 7919 + 13) | 0;
    let rate = full as number;
    let out: [Float32Array, Float32Array];
    if (kind === 'thunder') {
      // The far ones are dull anyway.
      rate = a < 6 ? full : a < 18 ? 24000 : 12000;
      out = thunder(rate, a, b, c, Math.min(28, 9 + a * 0.6));
    } else if (kind === 'faraway') {
      rate = 10000;
      out = faraway(rate, 48);
    } else if (kind === 'crack') out = crack(rate, a);
    else if (kind === 'strike') out = strike(rate);
    else if (kind === 'implode') out = implode(rate);
    else if (kind === 'thump') out = thump((rate = 16000), a);
    else if (kind === 'groan') out = groan((rate = 24000), a);
    else if (kind === 'relay') out = relay(rate, a);
    else if (kind === 'tick') out = tick(rate);
    else if (kind === 'paper') out = paper(rate, a);
    else if (kind === 'being') out = being((rate = 8000), a);
    else if (kind === 'voice') out = voice((rate = 16000));
    else out = ping(rate);
    const answer = { id, rate, left: out[0], right: out[1] };
    (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(answer, [out[0].buffer as ArrayBuffer, out[1].buffer as ArrayBuffer]);
  };
}
