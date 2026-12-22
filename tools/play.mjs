// Plays the journey at a fixed step and photographs it: the same moment every time, however busy the
// graphics card is. Between pictures only the simulation runs, so long stretches pass quickly.
//   node tools/play.mjs [--query="layer=entry"] --at=0,20,40 | --from=0 --to=300 --every=20
//     [--out=captures/play] [--size=1280x800] [--dpr=1] [--warm=24] [--log] [--cols=4] [--width=640]
//     [--eval="js run before the first step"] [--clip=x,y,w,h (css px)]
// --warm: frames drawn before each picture, so the clouds' temporal filter has settled.
// --log: prints when encounters, stages and layers begin and end.

import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { brightness, makeSheet } from './sheet.mjs';

const { options } = parseArgs();
const out = options.out ?? 'captures/play';
const warm = Number(options.warm ?? 24);
const HZ = 60;
let times;
if (options.at) times = options.at.split(',').map(Number);
else {
  const [from, to, every] = [Number(options.from ?? 0), Number(options.to ?? 60), Number(options.every ?? 10)];
  times = [];
  for (let t = from; t <= to + 1e-6; t += every) times.push(+t.toFixed(3));
}

const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size ?? '1280x800', Number(options.dpr ?? 1)));
await page.goto(`${BASE_URL}?hold=1${options.query ? `&${options.query}` : ''}`);
await page.until('window.__NF', 20);
await page.eval('document.getElementById("fade-curtain").style.transition = "none"; document.getElementById("fade-curtain").style.opacity = 0');
if (options.eval) await page.eval(options.eval);

// The simulation's own story, sampled ten times a second.
await page.eval(`window.__story = []; window.__seen = {};
window.__ff = (seconds) => {
  for (let t = 0; t < seconds - 1e-6; t += 0.1) {
    const d = Math.min(0.1, seconds - t);
    __NF.advance(d, ${HZ}, false);
    window.__clock = (window.__clock ?? 0) + d;
    const now = { stage: __NF.stage, layer: __NF.layer, blackout: __NF.blackout > 0.5, calm: __NF.inCalmPocket, ...Object.fromEntries(__NF.entityKinds.map((k) => [k, true])) };
    for (const k of new Set([...Object.keys(now), ...Object.keys(__seen)])) if (now[k] !== __seen[k]) __story.push(__clock.toFixed(1).padStart(7) + ' s  ' + __NF.altKm.toFixed(1).padStart(9) + ' km  ' + k + ': ' + (now[k] ?? false));
    window.__seen = now;
  }
}`);

let clock = 0;
const shots = [];
for (const at of times) {
  const lead = at - warm / HZ - clock;
  // In pieces, so one call never holds the page for long.
  for (let left = lead; left > 1e-6; left -= 20) await page.eval(`__ff(${Math.min(20, left)})`);
  await page.eval(`__NF.advance(${warm / HZ}, ${HZ}, true); window.__clock = ${at}`);
  clock = at;
  const file = join(out, `t${String(at).padStart(4, '0')}.png`);
  const [x, y, width, height] = (options.clip ?? '').split(',').map(Number);
  await page.shot(file, options.clip ? { clip: { x, y, width, height } } : {});
  const s = await page.eval('({ alt: __NF.altKm, v: __NF.speedKmS, st: __NF.stage, ents: __NF.entityKinds.join("+") })');
  console.log(String(at).padStart(6), JSON.stringify(await brightness(desk, file)), JSON.stringify(s));
  shots.push({ file, label: `${at} s   ${s.alt} km   ${s.v} km/s   ${s.ents}` });
}
if (options.log) console.log((await page.eval('__story')).join('\n'));
const sheet = join(out, `${options.name ?? 'sheet'}.jpg`);
await makeSheet(desk, shots, sheet, { cols: Number(options.cols ?? 4), width: Number(options.width ?? 640), gain: Number(options.gain ?? 1) });
console.log('sheet:', sheet);
for (const p of page.problems) console.log('!', p.slice(0, 500));
await chrome.close();
