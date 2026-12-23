// The giant's face from many heights over many places, one sheet:
//   node tools/ground.mjs [--name=ground] [--over=30000,12000,5000,2000,900,350] [--sites=dive,red,east,...]
//     [--size=1280x800] [--width=480] [--cols=6] [--time=0]
import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { makeSheet } from './sheet.mjs';

const SITES = {
  dive: [0, 1, 0], red: [-0.34, 0.80, 0.49], east: [0.55, 0.78, -0.28], south: [0.80, 0.45, 0.40],
  pearls: [0.24, 0.86, 0.45], front: [0.10, 0.55, 0.83], day: [-0.74, -0.10, -0.58], dusk: [-0.78, 0.55, 0.10], polar: [0.25, 0.25, 0.93],
};
const { options } = parseArgs();
const overs = (options.over ?? '30000,12000,5000,2000,900,350').split(',').map(Number);
const names = (options.sites ?? 'dive,east,south,front').split(',');
const out = options.out ?? 'captures/ground';
const name = options.name ?? 'ground';
const chrome = await launch({ unlocked: true });
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size ?? '1280x800', 1));
await page.goto(`${BASE_URL}?hold=1&cabin=0&entities=0`);
await page.until('window.__NF', 30);
await page.eval('document.getElementById("fade-curtain").style.display = "none"; __NF.advance(0.1, 60, true)');
const shots = [];
for (const n of names) for (const over of overs) {
  const tilt = over > 20000 ? -90 : over > 8000 ? -65 : over > 3000 ? -48 : over > 1500 ? -38 : over > 600 ? -28 : -18;
  await page.eval(`__NF.visit([${SITES[n]}], ${over}, ${options.head ?? 20}, ${options.tilt ?? tilt}); __NF.advance(${over > 1200 ? 0.05 : 0.7}, 60, true)`);
  const file = join(out, `${name}-${n}-${over}.png`);
  await page.shot(file);
  shots.push({ file, label: `${n}  ${over} km` });
}
await makeSheet(desk, shots, join(out, `${name}.jpg`), { cols: Number(options.cols ?? overs.length), width: Number(options.width ?? 480) });
for (const p of page.problems.filter((p) => !/404|READ-usage|too many/.test(p))) console.log('!', p.slice(0, 900));
await chrome.close();
