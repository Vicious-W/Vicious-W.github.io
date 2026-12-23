// A flight laid down beforehand, with real keys and mouse, and what the craft really did all the while: speed in
// metres a second, what is beside it and how far, the autopilot's next place. Pictures: captures/fly/<name>.jpg.
//   node tools/fly.mjs name "event=beacon" "wait 5; hold KeyD 3; drag left 640 300 460 300 0.6; tap KeyG; js __NF.altKm"
//     [--every=1] [--cols=4] [--width=480] [--dry]      Several can run at once.
import { BASE_URL, launch, parseArgs } from './browser.mjs';
import { makeSheet } from './sheet.mjs';
const { options: o, rest: [name, query, moves] } = parseArgs();
const every = Number(o.every ?? 1);
const c = await launch({ unlocked: true });
const desk = await c.open({ width: 800, height: 600, dpr: 1 });
const p = await c.open({ width: 1280, height: 800, dpr: Number(o.dpr ?? 1) });
await p.goto(`${BASE_URL}?hold=1&${query}`); await p.ready();
await p.eval('document.getElementById("fade-curtain").style.display = "none"; __NF.advance(0.1, 60, true)');
let t = 0, next = every; const shots = [], lines = [];
const S = `(() => { const f = __dev.flight, b = f.beside?.[0]; return { alt: __NF.altKm, v: +(__NF.speedKmS*1000).toFixed(1), thr: __NF.throttle, auto: f.autoNav, wp: f.routeIndex, hold: +(f.waypointHoldTimer ?? 0).toFixed(1), st: __NF.stage, sig: __NF.signalKm, near: b ? b.kind + ' ' + (b.gap*1000).toFixed(1) + ' m' : '', turn: +(f.turning ?? 0).toFixed(2), book: __NF.logbookOpen, ents: __NF.entityKinds.join('+'), roll: __NF.horizonRollDeg }; })()`;
async function live(s) {
  for (let left = s; left > 1e-6;) {
    const d = Math.min(0.1, left, Math.max(next - t, 1 / 60));
    await p.eval(`__NF.advance(${d}, 60, true)`); t += d; left -= d;
    if (t >= next - 1e-6) {
      const file = `captures/fly/${name}-${String(shots.length).padStart(3, '0')}.jpg`;
      if (!o.dry) await p.shot(file, { quality: 90 });
      const s = await p.eval(S);
      shots.push({ file, label: `${t.toFixed(1)} s  ${s.near}` });
      lines.push(`${t.toFixed(1).padStart(6)} ${Object.entries(s).filter(([, v]) => v !== '' && v !== false).map(([k, v]) => `${k}=${v}`).join(' ')}`);
      next += every;
    }
  }
}
const B = { left: 1, right: 2, middle: 4 };
for (const m of moves.split(';').map((x) => x.trim().split(/\s+/)).filter((x) => x[0])) {
  const [v, ...a] = m; lines.push(`   > ${m.join(' ')}`);
  if (v === 'wait') await live(+a[0]);
  else if (v === 'hold') { const ks = a[0].split('+'); for (const k of ks) await p.keyDown(k); await live(+a[1]); for (const k of ks) await p.keyUp(k); }
  else if (v === 'tap') { await p.keyDown(a[0]); await live(0.08); await p.keyUp(a[0]); }
  else if (v === 'drag') {
    const [b, x1, y1, x2, y2, s] = [a[0], ...a.slice(1).map(Number)];
    await p.mouse('mouseMoved', x1, y1); await p.mouse('mousePressed', x1, y1, { button: b, buttons: B[b], clickCount: 1 });
    const n = Math.max(3, Math.round(s * 30));
    for (let i = 1; i <= n; i++) { const k = i / n, e = k * k * (3 - 2 * k); await p.mouse('mouseMoved', x1 + (x2 - x1) * e, y1 + (y2 - y1) * e, { button: b, buttons: B[b] }); await live(s / n); }
    await p.mouse('mouseReleased', x2, y2, { button: b, clickCount: 1 });
  } else if (v === 'click') { await p.click(+a[0], +a[1]); await live(0.05); }
  else if (v === 'js') { const r = await p.eval(m.slice(1).join(' ')); if (r !== undefined) lines.push('     ' + JSON.stringify(r)); }
}
console.log(lines.join('\n'));
if (!o.dry && shots.length) await makeSheet(desk, shots.slice(0, 60), `captures/fly/${name}.jpg`, { cols: Number(o.cols ?? 4), width: Number(o.width ?? 480) });
for (const q of p.problems.filter((q) => !/404|READ-usage|too many/.test(q))) console.log('!', q.slice(0, 600));
await c.close();
