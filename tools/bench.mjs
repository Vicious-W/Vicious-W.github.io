// Milliseconds per frame at the panel's size, waiting for the graphics card after every frame.
//   node tools/bench.mjs [--size=2560x1600] [--frames=90] [--skip=30] "query" "query @40" ...
// "query @40": the simulation runs 40 s ahead first. Prints mean, median, 95th percentile, worst.

import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';

const { options, rest } = parseArgs();
const frames = Number(options.frames ?? 90);
const skip = Number(options.skip ?? 30);
const chrome = await launch();
const page = await chrome.open(sizeFrom(options.size ?? '2560x1600'));
for (const item of rest) {
  const [query, ahead] = item.split(' @');
  await page.goto(`${BASE_URL}?hold=1&${query}`);
  await page.until('window.__NF', 20);
  if (options.eval) await page.eval(options.eval);
  if (ahead) for (let left = Number(ahead); left > 0; left -= 20) await page.eval(`__NF.advance(${Math.min(20, left)}, 60, false)`);
  await page.eval(`__NF.bench(${skip}) && 0`);
  const ms = await page.eval(`__NF.bench(${frames})`);
  const sorted = [...ms].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(1);
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  console.log(item.padEnd(26), `mean ${mean.toFixed(1)} ms (${(1000 / mean).toFixed(0)} fps)  median ${at(0.5)}  p95 ${at(0.95)}  worst ${sorted.at(-1).toFixed(1)}`);
  for (const p of page.problems) console.log('  !', p.slice(0, 300));
}
await chrome.close();
