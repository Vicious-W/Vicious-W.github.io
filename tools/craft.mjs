// The sound that goes on all the time (src/audio/craftSound.ts), made without the game in chosen
// circumstances, with its figures and spectrum: for setting its levels.
//   node tools/craft.mjs [--seconds=8] [--out=captures/audio/craft] name "air=.8,thick=.6,rough=.5" [name "..."]

import { launch, parseArgs } from './browser.mjs';
import { show } from './spectrum.mjs';
import { CRAFT_ORDER, craftMain } from '../src/audio/craftSound.ts';

const { options, rest } = parseArgs();
const seconds = Number(options.seconds ?? 8);
globalThis.sampleRate = 48000;
let Craft;
globalThis.AudioWorkletProcessor = class { port = {}; };
globalThis.registerProcessor = (_, c) => (Craft = c);
craftMain();
const chrome = await launch();
const page = await chrome.open({ width: 400, height: 300, dpr: 1 });
for (let i = 0; i + 1 < rest.length; i += 2) {
  const set = Object.fromEntries(rest[i + 1].split(',').filter(Boolean).map((s) => s.split('=')).map(([k, v]) => [k, Number(v)]));
  const craft = new Craft();
  craft.port.onmessage({ data: { levels: CRAFT_ORDER.map((k) => set[k] ?? (k === 'drive' ? 1 : 0)), jump: true } });
  const blocks = Math.floor((seconds * 48000) / 128);
  const samples = new Float32Array(blocks * 256);
  const t0 = performance.now();
  for (let b = -200; b < blocks; b++) {
    const out = [new Float32Array(128), new Float32Array(128)];
    if (set.sparks && b > 0 && b % 260 === 0) craft.port.onmessage({ data: { sparks: [[Math.random(), Math.random() * 1.6 - 0.8, 0]] } });
    craft.process([], [out]);
    if (b >= 0) for (let k = 0; k < 128; k++) { samples[(b * 128 + k) * 2] = out[0][k]; samples[(b * 128 + k) * 2 + 1] = out[1][k]; }
  }
  const load = (performance.now() - t0) / (seconds * 10);
  console.log(`${rest[i]}   ${rest[i + 1]}   ${load.toFixed(1)}% of a processor`);
  await show(page, { name: rest[i], query: rest[i + 1], rate: 48000, samples }, options.out ?? 'captures/audio/craft');
}
await chrome.close();
