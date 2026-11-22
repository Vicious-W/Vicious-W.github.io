/**
 * The radio (PLAN.md 5.4: in the later storms, calls in the radio's noise). From the second
 * storm on, the radio in the cabin hisses with static that crackles with every flash, and now
 * and then a voice comes through it, too broken to make out: a few phrases with the rise and
 * fall of speech, its strength fading in and out, cut off by the squelch. Every call begins the
 * same way, as if calling the same name. All made with nodes: a buzzing source through three
 * formant filters that move from vowel to vowel, bursts of noise for the consonants, all through
 * a radio's narrow band and a small speaker, driven a little hard.
 */

// Formants of vowels (Hz): a, e, i, o, u, and the neutral one.
const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [270, 2290, 3010], [570, 840, 2410], [300, 870, 2240], [500, 1500, 2500]];
// Levels (linear): the static as it idles, as the squelch opens, its burst as it closes; the voice.
const LEVEL = Object.freeze({ idle: 0.016, open: 0.03, burst: 0.09, voice: 0.11, fric: 0.05 });

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Static: a hiss with pops and crackle in it, mono, looping (made once). */
function staticBuffer(ctx, seconds, seed) {
  const rand = rng(seed);
  const sr = ctx.sampleRate;
  const n = Math.floor(seconds * sr);
  const buffer = ctx.createBuffer(1, n, sr);
  const d = buffer.getChannelData(0);
  let lp = 0;
  let pop = 0;
  for (let i = 0; i < n; i++) {
    const w = rand() * 2 - 1;
    lp += (w - lp) * 0.35;
    // Pops, a few a second, and now and then a run of crackle.
    if (rand() < 9 / sr) pop = (rand() < 0.5 ? -1 : 1) * (0.6 + rand());
    if (rand() < 0.4 / sr) pop = (rand() < 0.5 ? -1 : 1) * 2.2;
    pop *= 0.985;
    d[i] = 0.5 * lp + 0.25 * w + pop;
  }
  // No seam where it loops.
  const f = Math.floor(0.05 * sr);
  for (let i = 0; i < f; i++) d[i] = d[i] * (i / f) + d[n - f + i] * (1 - i / f);
  return buffer;
}

function driveCurve(k) {
  const c = new Float32Array(1025);
  for (let i = 0; i < c.length; i++) {
    const x = (i / (c.length - 1)) * 2 - 1;
    c[i] = Math.tanh(k * x) / Math.tanh(k);
  }
  return c;
}

/**
 * The radio, into bus. noise: a looping noise buffer (for the consonants). update(view, now,
 * toAudio): each frame; call(at, seed): a transmission at audio time at; sferic(at, k): a
 * flash's crackle.
 *
 * Each transmission is of its own kind, by its seed: most are a voice, and never the same one
 * (its pitch, the length of its throat, its pace, how breathy, how it shakes); some are a voice
 * that only whispers, two voices in turn, a flat voice reading out groups of syllables like a
 * numbers station, one far too slow and too deep to be a man's, a heterodyne's whistle sliding
 * up and down, breathing, Morse. The name is called only now and then, not always by the same
 * voice. (PLAN.md: the owner found the calls far too much alike.)
 */
export function createRadio(ctx, bus, noise) {
  // The set: its band, its small speaker over to the left, a little overdriven.
  const input = new GainNode(ctx, { gain: 1 });
  const level = new GainNode(ctx, { gain: 0 });
  input
    .connect(new BiquadFilterNode(ctx, { type: "highpass", frequency: 380, Q: 0.7 }))
    .connect(new BiquadFilterNode(ctx, { type: "lowpass", frequency: 2900, Q: 0.9 }))
    .connect(new BiquadFilterNode(ctx, { type: "peaking", frequency: 1700, Q: 1.2, gain: 5 }))
    .connect(new WaveShaperNode(ctx, { curve: driveCurve(2.4) }))
    .connect(level)
    .connect(new StereoPannerNode(ctx, { pan: -0.3 }))
    .connect(bus);

  // The static.
  const hiss = new AudioBufferSourceNode(ctx, { buffer: staticBuffer(ctx, 6, 53), loop: true });
  const hissLevel = new GainNode(ctx, { gain: LEVEL.idle });
  hiss.connect(hissLevel).connect(input);
  hiss.start();

  // The voice: a buzz through three formants (with a tremor, for a voice that shakes), or noise
  // through them for a whisper; the noise of consonants; how strong it comes through (fade)
  // wanders.
  const glottis = new OscillatorNode(ctx, { type: "sawtooth", frequency: 120 });
  const tremor = new OscillatorNode(ctx, { frequency: 5.5 });
  const tremorDepth = new GainNode(ctx, { gain: 0 });
  tremor.connect(tremorDepth).connect(glottis.frequency);
  const voice = new GainNode(ctx, { gain: 0 });
  const breath = new AudioBufferSourceNode(ctx, { buffer: noise, loop: true, playbackRate: 0.93 });
  const whisper = new GainNode(ctx, { gain: 0 });
  breath.connect(whisper);
  // (The buzz is cut for a whisper: only breath goes through the throat then.)
  const buzz = new GainNode(ctx, { gain: 1 });
  glottis.connect(buzz);
  const formants = [0, 1, 2].map(i => {
    const f = new BiquadFilterNode(ctx, { type: "bandpass", frequency: VOWELS[5][i], Q: [5, 8, 10][i] });
    buzz.connect(f);
    whisper.connect(f);
    f.connect(new GainNode(ctx, { gain: [1.0, 0.75, 0.4][i] })).connect(voice);
    return f;
  });
  const fric = new GainNode(ctx, { gain: 0 });
  const fricBand = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 3000, Q: 1.3 });
  breath.connect(fricBand).connect(fric);
  // Breathing: the same noise, dull.
  const lungs = new GainNode(ctx, { gain: 0 });
  const lungsBand = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 900, Q: 0.6 });
  breath.connect(lungsBand).connect(lungs);
  // A tone: the heterodyne's whistle, Morse.
  const tone = new OscillatorNode(ctx, { type: "sine", frequency: 800 });
  const toneLevel = new GainNode(ctx, { gain: 0 });
  tone.connect(toneLevel);
  const fade = new GainNode(ctx, { gain: 0 });
  for (const n of [voice, fric, lungs, toneLevel]) n.connect(fade);
  fade.connect(input);
  for (const n of [glottis, tremor, breath, tone]) n.start();

  let busyUntil = 0;
  let calls = 0;

  /** A speaker, from r: pitch, the scale of the throat's formants, pace, breathiness, tremor. */
  function speaker(r, kind = "any") {
    if (kind === "slow") return { base: 52 + 14 * r(), tract: 0.78 + 0.06 * r(), pace: 2.1 + 0.6 * r(), breathy: 0.2, shake: 0 };
    const woman = kind === "woman" || (kind === "any" && r() < 0.35);
    return {
      base: woman ? 175 + 45 * r() : 92 + 40 * r(),
      tract: woman ? 1.1 + 0.1 * r() : 0.9 + 0.14 * r(),
      pace: 0.75 + 0.6 * r(),
      breathy: 0.3 + 0.6 * r(),
      shake: r() < 0.25 ? 2 + 7 * r() : 0
    };
  }

  /**
   * Speech-like syllables from audio time t: returns its end. words: syllables in each word;
   * flat: a monotone (the numbers' voice); hush: whispered.
   */
  function phrase(r, t, who, words, last, { flat = false, hush = false } = {}) {
    const total = words.reduce((a, w) => a + w, 0);
    tremorDepth.gain.setTargetAtTime(who.shake, t, 0.1);
    if (hush) {
      buzz.gain.setValueAtTime(0, t);
      voice.gain.setTargetAtTime(LEVEL.voice * 0.9, t, 0.01);
    }
    let k = 0;
    for (const syllables of words) {
      for (let s = 0; s < syllables; s++, k++) {
        const v = VOWELS[Math.floor(r() * VOWELS.length)];
        const dur = (flat ? 0.2 : 0.08 + r() * 0.15) * who.pace;
        // A consonant first, often: a hiss or a burst.
        if (r() < 0.55) {
          const len = (0.03 + r() * 0.05) * Math.sqrt(who.pace);
          fricBand.frequency.setValueAtTime(2200 + r() * 2600, t);
          fric.gain.setTargetAtTime(LEVEL.fric * (0.5 + r()) * (0.6 + who.breathy), t, 0.006);
          fric.gain.setTargetAtTime(0, t + len, 0.012);
          t += len * 0.8;
        }
        // The vowel: formants glide to it; the pitch falls through the phrase, the stressed
        // syllables a little higher, and a question rises at its end.
        for (let i = 0; i < 3; i++) formants[i].frequency.setTargetAtTime(v[i] * who.tract * (0.93 + 0.14 * r()), t, 0.02 * who.pace);
        const along = k / Math.max(total - 1, 1);
        let pitch = flat ? who.base : who.base * (1.15 - 0.3 * along) * (r() < 0.3 ? 1.12 : 1);
        if (!flat && last && along > 0.8 && r() < 0.5) pitch *= 1.25;
        glottis.frequency.setTargetAtTime(pitch, t, 0.03);
        const gain = hush ? whisper : voice;
        gain.gain.setTargetAtTime(hush ? 2.2 : LEVEL.voice * (0.7 + 0.3 * r()), t, 0.012);
        gain.gain.setTargetAtTime(0, t + dur, 0.022 * who.pace);
        t += dur + 0.02 * who.pace;
      }
      t += (0.04 + r() * 0.14) * who.pace;
    }
    if (hush) {
      voice.gain.setTargetAtTime(0, t, 0.05);
      buzz.gain.setValueAtTime(1, t + 0.3);
    }
    return t;
  }

  // The name: its syllables, always the same ones.
  const NAME = [2, 1, 2];
  const nameRand = () => rng(424242);
  const words = r => Array.from({ length: 2 + Math.floor(r() * 4) }, () => 1 + Math.floor(r() * 3));

  // Each kind: from t (the squelch open), returns when it ends.
  const KINDS = {
    voice(r, t) {
      const who = speaker(r);
      const phrases = 1 + Math.floor(r() * 4);
      const named = r() < 0.3;
      for (let p = 0; p < phrases; p++) {
        fade.gain.setTargetAtTime(0.25 + 0.75 * r(), t, 0.15);
        const end = p === 0 && named ? phrase(nameRand(), t, who, NAME, phrases === 1) : phrase(r, t, who, words(r), p === phrases - 1);
        fade.gain.setTargetAtTime(0.2 + 0.8 * r(), (t + end) / 2, 0.2);
        t = end + (0.35 + 0.6 * r()) * who.pace;
      }
      return t;
    },
    whisper(r, t) {
      // (A clean carrier: the static drops, and the breath of it is close.)
      hissLevel.gain.setTargetAtTime(LEVEL.idle * 0.5, t, 0.2);
      const who = speaker(r);
      const phrases = 1 + Math.floor(r() * 3);
      for (let p = 0; p < phrases; p++) {
        fade.gain.setTargetAtTime(0.6 + 0.4 * r(), t, 0.15);
        const end = p === 0 && r() < 0.5 ? phrase(nameRand(), t, who, NAME, false, { hush: true }) : phrase(r, t, who, words(r), false, { hush: true });
        t = end + 0.5 + 0.9 * r();
      }
      return t;
    },
    exchange(r, t) {
      const a = speaker(r, "man");
      const b = speaker(r, r() < 0.5 ? "woman" : "man");
      const turns = 2 + Math.floor(r() * 3);
      for (let k = 0; k < turns; k++) {
        fade.gain.setTargetAtTime(k % 2 ? 0.2 + 0.4 * r() : 0.5 + 0.5 * r(), t, 0.1);
        t = phrase(r, t, k % 2 ? b : a, words(r), true) + 0.6 + 0.8 * r();
        // Between the turns, the squelch's click.
        hissLevel.gain.setTargetAtTime(LEVEL.burst * 0.6, t - 0.3, 0.004);
        hissLevel.gain.setTargetAtTime(LEVEL.open, t - 0.2, 0.03);
      }
      return t;
    },
    numbers(r, t) {
      const who = { ...speaker(r, r() < 0.5 ? "woman" : "man"), shake: 0, pace: 1 };
      const groups = 3 + Math.floor(r() * 3);
      for (let g = 0; g < groups; g++) {
        fade.gain.setTargetAtTime(0.6 + 0.3 * r(), t, 0.2);
        t = phrase(r, t, who, [1, 1, 1, 1, 1].slice(0, 4 + Math.floor(r() * 2)), false, { flat: true }) + 0.55;
      }
      return t;
    },
    slow(r, t) {
      const who = speaker(r, "slow");
      fade.gain.setTargetAtTime(0.7, t, 0.4);
      return phrase(r, t, who, words(r).slice(0, 3), false) + 0.8;
    },
    whistle(r, t) {
      // A heterodyne: a tone that slides up and down as the set drifts against a carrier.
      const len = 2 + 3 * r();
      tone.frequency.setValueAtTime(300 + 400 * r(), t);
      tone.frequency.exponentialRampToValueAtTime(1400 + 1400 * r(), t + len * 0.55);
      tone.frequency.exponentialRampToValueAtTime(200 + 500 * r(), t + len);
      fade.gain.setTargetAtTime(0.8, t, 0.1);
      toneLevel.gain.setTargetAtTime(0.05, t, 0.3);
      toneLevel.gain.setTargetAtTime(0, t + len, 0.15);
      return t + len + 0.2;
    },
    breathing(r, t) {
      hissLevel.gain.setTargetAtTime(LEVEL.idle * 0.5, t, 0.2);
      const n = 3 + Math.floor(r() * 3);
      fade.gain.setTargetAtTime(0.9, t, 0.2);
      for (let k = 0; k < n; k++) {
        const inhale = 0.9 + 0.5 * r();
        const exhale = 1.2 + 0.8 * r();
        lungsBand.frequency.setTargetAtTime(1300, t, 0.2);
        lungs.gain.setTargetAtTime(0.09, t, inhale * 0.35);
        lungs.gain.setTargetAtTime(0.02, t + inhale, 0.08);
        lungsBand.frequency.setTargetAtTime(700, t + inhale, 0.2);
        lungs.gain.setTargetAtTime(0.13, t + inhale + 0.15, 0.12);
        lungs.gain.setTargetAtTime(0, t + inhale + exhale, exhale * 0.12);
        t += inhale + exhale + 0.6 + 0.8 * r();
      }
      return t;
    },
    morse(r, t) {
      tone.frequency.setValueAtTime(650 + 250 * r(), t);
      fade.gain.setTargetAtTime(0.7, t, 0.1);
      const unit = 0.07 + 0.04 * r();
      const letters = 5 + Math.floor(r() * 9);
      for (let k = 0; k < letters; k++) {
        const marks = 1 + Math.floor(r() * 4);
        for (let m = 0; m < marks; m++) {
          const on = r() < 0.5 ? unit : 3 * unit;
          toneLevel.gain.setTargetAtTime(0.045, t, 0.004);
          toneLevel.gain.setTargetAtTime(0, t + on, 0.004);
          t += on + unit;
        }
        t += (r() < 0.25 ? 7 : 3) * unit;
        // It fades in and out as it goes.
        if (r() < 0.3) fade.gain.setTargetAtTime(0.2 + 0.8 * r(), t, 0.3);
      }
      return t;
    }
  };
  // How often each comes (the first two calls are voices).
  const ODDS = [["voice", 44], ["whisper", 12], ["exchange", 10], ["numbers", 9], ["slow", 8], ["whistle", 7], ["breathing", 5], ["morse", 5]];
  const ODDS_SUM = ODDS.reduce((a, [, w]) => a + w, 0);

  return {
    /**
     * A transmission at audio time at (if none is under way), its kind by seed: returns when it
     * ends. first: the first of the journey (a voice calling the name); early: one of the first
     * few (a voice).
     */
    call(at, seed = calls, { first = calls === 0, early = calls < 2 } = {}) {
      if (at < busyUntil) return busyUntil;
      const r = rng(1009 + 7919 * seed);
      let kind = "voice";
      if (!early) {
        let pick = r() * ODDS_SUM;
        for (const [k, w] of ODDS) {
          pick -= w;
          if (pick < 0) {
            kind = k;
            break;
          }
        }
      }
      calls++;
      // The squelch opens (by a different amount each time).
      let t = at;
      hissLevel.gain.setTargetAtTime(LEVEL.open * (0.7 + 0.6 * r()), t, 0.01);
      t += 0.25 + 0.3 * r();
      if (first) {
        // The first is a voice calling the name.
        const who = speaker(r, "man");
        fade.gain.setTargetAtTime(0.6, t, 0.15);
        t = phrase(nameRand(), t, who, NAME, false) + 0.5;
        t = phrase(r, t, who, words(r), true) + 0.4;
      } else {
        t = KINDS[kind](r, t);
      }
      // The squelch closes: a burst of static, then the hiss again; or it is cut off.
      if (r() < 0.75) {
        hissLevel.gain.setTargetAtTime(LEVEL.burst * (0.6 + 0.6 * r()), t, 0.004);
        hissLevel.gain.setTargetAtTime(LEVEL.idle, t + 0.08 + 0.15 * r(), 0.03);
      } else {
        hissLevel.gain.setTargetAtTime(LEVEL.idle, t, 0.004);
      }
      fade.gain.setTargetAtTime(0, t, 0.02);
      busyUntil = t + 0.5;
      return busyUntil;
    },

    /** A flash's crackle in the static (lightning is heard on the radio before its thunder). */
    sferic(at, k) {
      if (at < busyUntil) return;
      hissLevel.gain.setTargetAtTime(LEVEL.idle + 0.05 * Math.min(k, 1.5), at, 0.003);
      hissLevel.gain.setTargetAtTime(LEVEL.idle, at + 0.05 + 0.1 * Math.min(k, 1), 0.05);
    },

    /** How loud the set is (0: off), now. */
    set(on, now) {
      level.gain.setTargetAtTime(on, now, 0.8);
    }
  };
}
