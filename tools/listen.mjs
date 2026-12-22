// Records what the journey sounds like, in real time, and shows it: a WAV, a picture of its spectrum over
// time, levels by octave, and tones that stand out (a machine's hum, a whistle).
//   node tools/listen.mjs [--seconds=20] [--lead=3] [--out=captures/audio] name "query" [name "query" ...]
//     [--eval="js run once it plays"]
// Several are recorded side by side (each its own browser). --lead: seconds of play before the recording.

import { mkdirSync } from 'node:fs';
import { BASE_URL, launch, parseArgs } from './browser.mjs';
import { show } from './spectrum.mjs';

const { options, rest } = parseArgs();
const seconds = Number(options.seconds ?? 20);
const lead = Number(options.lead ?? 3);
const out = options.out ?? 'captures/audio';
mkdirSync(out, { recursive: true });

// Everything that goes to the loudspeakers is written down as well.
const TAP = `(() => {
  const connect = AudioNode.prototype.connect;
  window.__pcm = []; window.__rec = false;
  AudioNode.prototype.connect = function (to, ...more) {
    if (to instanceof AudioDestinationNode && !this.__tap) {
      const ctx = this.context, tap = ctx.createScriptProcessor(4096, 2, 2);
      tap.__tap = true;
      tap.onaudioprocess = (e) => {
        if (!window.__rec) return;
        window.__rate = ctx.sampleRate;
        window.__pcm.push([e.inputBuffer.getChannelData(0).slice(), e.inputBuffer.getChannelData(1).slice()]);
      };
      connect.call(this, tap);
      connect.call(tap, to);
    }
    return connect.call(this, to, ...more);
  };
})()`;

async function record(name, query) {
  const chrome = await launch();
  const page = await chrome.open({ width: 640, height: 400, dpr: 1 });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: TAP });
  await page.goto(`${BASE_URL}?${query}`);
  await page.until('window.__NF', 20);
  await page.click(20, 200);
  if (options.eval) await page.eval(options.eval);
  await new Promise((r) => setTimeout(r, lead * 1000));
  const from = await page.eval('({ alt: __NF.altKm, fps: __NF.fps, on: __NF.audioUnlocked })');
  await page.eval('window.__rec = true');
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const rate = await page.eval('window.__rec = false, window.__rate');
  const to = await page.eval('({ alt: __NF.altKm, fps: __NF.fps })');
  // As 16-bit text, a piece at a time.
  const blocks = await page.eval('__pcm.length');
  const parts = [];
  for (let i = 0; i < blocks; i += 60) {
    parts.push(Buffer.from(await page.eval(`(() => {
      const p = __pcm.slice(${i}, ${i + 60}), n = p.reduce((s, b) => s + b[0].length, 0), d = new Float32Array(n * 2);
      let k = 0;
      for (const [l, r] of p) for (let j = 0; j < l.length; j++) { d[k++] = l[j]; d[k++] = r[j]; }
      const u = new Uint8Array(d.buffer); let s = '';
      for (let j = 0; j < u.length; j += 32768) s += String.fromCharCode(...u.subarray(j, j + 32768));
      return btoa(s);
    })()`), 'base64'));
  }
  const problems = page.problems.filter((p) => !/404|READ-usage/.test(p));
  await chrome.close();
  const raw = Buffer.concat(parts);
  const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  return { name, query, rate, samples, from, to, problems };
}

const jobs = [];
for (let i = 0; i + 1 < rest.length; i += 2) jobs.push(record(rest[i], rest[i + 1]));
const done = await Promise.all(jobs);
const chrome = await launch();
const page = await chrome.open({ width: 400, height: 300, dpr: 1 });
for (const r of done) {
  console.log(`${r.name}   ?${r.query}   ${r.from.alt} -> ${r.to.alt} km, ${r.to.fps} fps, sound ${r.from.on ? 'on' : 'OFF'}`);
  await show(page, r, out);
  for (const p of r.problems) console.log('  !', p.slice(0, 300));
}
await chrome.close();
