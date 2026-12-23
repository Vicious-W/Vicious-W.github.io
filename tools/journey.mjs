// The whole journey in one piece, every frame of it drawn, so that everything happens as it does for a
// player: photographs at even intervals, and a list of what happened when.
//   node tools/journey.mjs [--to=560] [--every=8] [--size=960x600] [--query=""] [--throttle=] [--out=captures/journey]
//     [--eval="js before the first frame"] [--cols=6] [--width=320] [--sheet=30]
// It runs as fast as the graphics card allows: some two minutes for ten of the journey.

import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { brightness, makeSheet } from './sheet.mjs';

const { options } = parseArgs();
const to = Number(options.to ?? 560), every = Number(options.every ?? 8), out = options.out ?? 'captures/journey';
const chrome = await launch({ unlocked: true });
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size ?? '960x600'));
await page.goto(`${BASE_URL}?hold=1${options.query ? `&${options.query}` : ''}`);
await page.until('window.__NF', 20);
await page.eval('document.getElementById("fade-curtain").style.display = "none"');
if (options.throttle) await page.eval(`__NF.setThrottle(${options.throttle})`);
if (options.eval) await page.eval(options.eval);
await page.eval(`window.__was = {}; window.__clock = 0;
window.__play = (seconds) => {
  const story = [];
  for (let t = 0; t < seconds - 1e-6; t += 0.1) {
    __NF.advance(0.1, 60, true);
    __clock += 0.1;
    const now = { stage: __NF.stage, layer: __NF.layer, blackout: __NF.blackout > 0.5, calm: __NF.inCalmPocket, imploded: __NF.imploded, radio: __NF.radioEcho > 0.1, ...Object.fromEntries(__NF.entityKinds.map((k) => [k, true])) };
    for (const k of new Set([...Object.keys(now), ...Object.keys(__was)])) if (now[k] !== __was[k]) story.push(__clock.toFixed(1).padStart(7) + ' s ' + __NF.altKm.toFixed(1).padStart(10) + ' km  ' + k + ': ' + (now[k] ?? false));
    window.__was = now;
  }
  __NF.bench(1); __clock += 1 / 60;
  return { story, alt: __NF.altKm, v: __NF.speedKmS, st: __NF.stage, cloud: __NF.cloudDensity, ents: __NF.entityKinds.join('+') };
}`);
const shots = [];
const started = Date.now();
for (let t = 0; t <= to + 1e-6; t += every) {
  if (t > 0) for (let left = every; left > 1e-6; left -= 2) {
    const s = await page.eval(`__play(${Math.min(2, left)})`);
    for (const line of s.story) console.log(line);
  }
  const s = await page.eval('({ alt: __NF.altKm, v: __NF.speedKmS, st: __NF.stage, cloud: __NF.cloudDensity, ents: __NF.entityKinds.join("+") })');
  const file = join(out, `t${String(t).padStart(4, '0')}.png`);
  await page.shot(file);
  const b = await brightness(desk, file);
  shots.push({ file, label: `${+t.toFixed(1)} s  ${+Number(s.alt).toFixed(1)} km  ${s.v} km/s  ${b.p50}/${b.p99}  ${s.ents}` });
}
console.log(`${((Date.now() - started) / 1000).toFixed(0)} s`);
const per = Number(options.sheet ?? 30);
for (let i = 0; i < shots.length; i += per) await makeSheet(desk, shots.slice(i, i + per), join(out, `sheet${i / per + 1}.jpg`), { cols: Number(options.cols ?? 6), width: Number(options.width ?? 320) });
for (const p of page.problems.filter((p) => !/404|READ-usage|too many/.test(p))) console.log('!', p.slice(0, 400));
await chrome.close();
