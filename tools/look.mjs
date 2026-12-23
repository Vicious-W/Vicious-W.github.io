// Stills of several situations, each set up by a line of code (window.__NF, and __dev: the running parts), and a
// sheet of them. Only with the development server, or __dev is not there.
//   node tools/look.mjs captures/x.jpg [--query=..] [--secs=0.3] [--cols=3] [--width=640] [--dpr=1] [--gain=1]
//     "name" "__NF.visit([0,1,0], 800, 20, -28)"  "name" "code" ...
import { BASE_URL, launch, parseArgs } from './browser.mjs';
import { makeSheet } from './sheet.mjs';
const { options: o, rest } = parseArgs();
const [out, ...pairs] = rest;
const c = await launch({ unlocked: true });
const desk = await c.open({ width: 800, height: 600, dpr: 1 });
const p = await c.open({ width: 1280, height: 800, dpr: Number(o.dpr ?? 1) });
await p.goto(`${BASE_URL}?hold=1${o.query ? '&' + o.query : ''}`); await p.ready();
await p.eval('document.getElementById("fade-curtain").style.display = "none"; __NF.advance(0.1, 60, true)');
const shots = [];
for (let i = 0; i + 1 < pairs.length; i += 2) {
  const r = await p.eval(`(async () => { ${pairs[i + 1]} })()`);
  if (r !== undefined) console.log(pairs[i], JSON.stringify(r));
  for (let t = Number(o.secs ?? 0.3); t > 1e-6; t -= 0.1) await p.eval(`__NF.advance(${Math.min(0.1, t)}, 60, true)`);
  const file = out.replace(/\.jpg$/, `-${i / 2}.png`);
  await p.shot(file, { scale: 1 });
  shots.push({ file, label: pairs[i] });
}
await makeSheet(desk, shots, out, { cols: Number(o.cols ?? 3), width: Number(o.width ?? 640), gain: Number(o.gain ?? 1) });
for (const q of p.problems.filter((q) => !/404|READ-usage|too many/.test(q))) console.log('!', q.slice(0, 700));
await c.close();
