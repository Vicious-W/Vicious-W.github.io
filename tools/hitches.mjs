// Times every single frame of the journey (waiting for the graphics card each time) and lists those that
// took far longer than their neighbours: stutters one would feel.
//   node tools/hitches.mjs [--to=560] [--size=1600x1000] [--over=30]      (some minutes: run it in the background)
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
const { options } = parseArgs();
const to = Number(options.to ?? 560), over = Number(options.over ?? 30);
const chrome = await launch({ unlocked: true });
const page = await chrome.open(sizeFrom(options.size ?? '1600x1000'));
await page.goto(`${BASE_URL}?hold=1${options.query ? `&${options.query}` : ''}`);
await page.until('window.__NF', 20);
const all = [];
for (let t = 0; t < to; t += 2) {
  const { ms, alt, ents } = await page.eval('({ ms: __NF.bench(120), alt: __NF.altKm, ents: __NF.entityKinds.join("+") })');
  ms.forEach((m, i) => { if (m > over) console.log(`${(t + i / 60).toFixed(2).padStart(7)} s  ${m.toFixed(0).padStart(4)} ms   ${alt} km  ${ents}`); });
  all.push(...ms);
}
const s = [...all].sort((a, b) => a - b), q = (p) => s[Math.floor(p * s.length)].toFixed(1);
console.log(`${all.length} frames: median ${q(0.5)} ms, 95% ${q(0.95)}, 99% ${q(0.99)}, 99.9% ${q(0.999)}, worst ${s.at(-1).toFixed(0)}`);
await chrome.close();
