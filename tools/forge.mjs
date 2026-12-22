// Makes single sounds of src/audio/forge.ts without the game, times them, and shows their spectra.
//   node tools/forge.mjs [--out=captures/audio/forge] [--rate=48000] kind[:a[:b[:c]]][@seed] ...
//   node tools/forge.mjs thunder:2:1 thunder:15:1 crack:0.8 being:0.7

import { launch, parseArgs } from './browser.mjs';
import { show } from './spectrum.mjs';
import { forgeMain } from '../src/audio/forge.ts';

const { options, rest } = parseArgs();
const answers = [];
globalThis.self = { postMessage: (m) => answers.push(m) };
forgeMain();
const chrome = await launch();
const page = await chrome.open({ width: 400, height: 300, dpr: 1 });
for (const item of rest) {
  const [what, seed = '1'] = item.split('@');
  const [kind, a, b, c] = what.split(':');
  const t0 = performance.now();
  const num = (v) => (v === undefined ? undefined : Number(v));
  self.onmessage({ data: { id: 0, kind, seed: Number(seed), a: num(a), b: num(b), c: num(c), rate: Number(options.rate ?? 48000) } });
  const ms = performance.now() - t0;
  const { rate, left, right } = answers.pop();
  const samples = new Float32Array(left.length * 2);
  for (let i = 0; i < left.length; i++) { samples[i * 2] = left[i]; samples[i * 2 + 1] = right[i]; }
  console.log(`${item}   ${(left.length / rate).toFixed(1)} s at ${rate} Hz, made in ${ms.toFixed(0)} ms`);
  await show(page, { name: item.replace(/[:@]/g, '_'), rate, samples }, options.out ?? 'captures/audio/forge');
}
await chrome.close();
