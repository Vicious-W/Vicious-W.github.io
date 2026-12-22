// Screenshots of the page at the laptop panel's size (2560x1600), headless, on the real graphics card.
//   node tools/shot.mjs [--out=captures/x] [--sheet] [--wait=3] [--size=2560x1600] name "query" name "query" ...
// A query is what follows "?" in the address. "query @8" waits 8 s for that one.
// Prints the state of the flight and the brightness of every picture, and any console problem.

import { join } from 'node:path';
import { BASE_URL, GPU, launch, parseArgs, sizeFrom } from './browser.mjs';
import { brightness, makeSheet } from './sheet.mjs';

const { options, rest } = parseArgs();
const out = options.out ?? 'captures/shot';
const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size)); // Opened last: a page behind another is held to 2 frames a second.
console.log('GPU:', await desk.eval(GPU));

const shots = [];
for (let i = 0; i + 1 < rest.length; i += 2) {
  const name = rest[i];
  const [query, wait] = rest[i + 1].split(' @');
  await page.goto(`${BASE_URL}?${query}`, Number(wait ?? options.wait ?? 3));
  const file = join(out, `${name}.png`);
  await page.shot(file);
  const s = await page.eval('window.__NF && { alt: __NF.altKm, fps: __NF.fps, ms: __NF.frameMs, kmS: __NF.speedKmS, stage: __NF.stage, ents: __NF.entityKinds.join() }').catch(() => null);
  console.log(name.padEnd(16), JSON.stringify(await brightness(desk, file)), JSON.stringify(s));
  for (const p of page.problems) console.log('   !', p.slice(0, 400));
  shots.push({ file, label: `${name}  ${query}` });
}
if (options.sheet) {
  const file = join(out, 'sheet.jpg');
  await makeSheet(desk, shots, file, { cols: Number(options.cols ?? 3), width: Number(options.width ?? 640) });
  console.log('sheet:', file);
}
await chrome.close();
