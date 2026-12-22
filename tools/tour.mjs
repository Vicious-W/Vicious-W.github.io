// A stretch of the journey, photographed by several browsers side by side (each runs ahead on its own).
//   node tools/tour.mjs --query="layer=abyss" --from=0 --to=60 --every=5 [--jobs=3] [--throttle=0.62] ...
// Everything else is passed on to play.mjs. The pictures land in captures/tour, with one sheet.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { launch, parseArgs } from './browser.mjs';
import { makeSheet } from './sheet.mjs';
const { options } = parseArgs();
const { from = 0, to = 60, every = 5, jobs = 3, throttle, out = 'captures/tour', cols = 4, width = 480, query = '', ...others } = options;
const times = [];
for (let t = Number(from); t <= Number(to) + 1e-6; t += Number(every)) times.push(+t.toFixed(3));
const n = Math.min(Number(jobs), times.length);
const parts = Array.from({ length: n }, (_, i) => times.slice(Math.floor((i * times.length) / n), Math.floor(((i + 1) * times.length) / n)));
const lines = await Promise.all(parts.map((p, i) => new Promise((done) => {
  const args = ['tools/play.mjs', `--query=${query}`, `--at=${p.join(',')}`, `--out=${join(out, String(i))}`, ...Object.entries(others).map(([k, v]) => (v === true ? `--${k}` : `--${k}=${v}`))];
  if (throttle) args.push(`--eval=__NF.setThrottle(${throttle})`);
  if (i > 0) args.splice(args.indexOf('--log'), args.includes('--log') ? 1 : 0);
  const child = spawn(process.execPath, args);
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  child.stderr.on('data', (d) => (text += d));
  child.on('close', () => done(text));
})));
const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const all = lines.join('').split('\n').filter((l) => l && !/404|READ-usage|^sheet/.test(l));
console.log(all.join('\n'));
const shots = parts.flatMap((p, i) => p.map((t) => {
  const line = all.find((l) => l.trim().startsWith(`${t} {`)) ?? '';
  const s = /"alt":([-\d.]+),"v":([-\d.]+)/.exec(line);
  return { file: join(out, String(i), `t${String(t).padStart(4, '0')}.png`), label: `${t} s   ${s?.[1]} km   ${s?.[2]} km/s` };
}));
await makeSheet(desk, shots, join(out, 'sheet.jpg'), { cols: Number(cols), width: Number(width) });
await chrome.close();
