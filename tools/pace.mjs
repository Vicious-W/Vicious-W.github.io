// How evenly it runs in a window one can see, on the laptop's own panel: the pictures really drawn, real vsync.
// (The page itself draws no more than one in 9.4 ms.)
//   node tools/pace.mjs [--at=-1707,-39] [--seconds=4] "query" ["query" ...]
import { BASE_URL, launch, parseArgs } from './browser.mjs';
const { options, rest } = parseArgs();
const at = (options.at ?? '-1707,-39').split(',').map(Number);
const chrome = await launch({ visible: true, at, args: ['--start-fullscreen', `--app=${BASE_URL}?hold=1`] });
const { targetInfos } = await chrome.session.send('Target.getTargets');
const { targetId } = targetInfos.find((t) => t.type === 'page' && t.url.startsWith(BASE_URL));
const { sessionId } = await chrome.session.send('Target.attachToTarget', { targetId, flatten: true });
const send = (method, params) => chrome.session.send(method, params, sessionId);
const run = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
for (const query of rest) {
  await send('Page.navigate', { url: `${BASE_URL}?${query}` });
  for (let i = 0; i < 100 && !(await run('!!window.__NF').catch(() => false)); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1500));
  const r = await run(`new Promise((done) => { const d = []; let last = performance.now(), n = __NF.pictures; const end = last + ${Number(options.seconds ?? 4) * 1000};
    const f = (t) => { if (__NF.pictures !== n) { n = __NF.pictures; d.push(t - last); last = t; } t < end ? requestAnimationFrame(f) : done({ d: d.slice(2), size: innerWidth * devicePixelRatio + 'x' + innerHeight * devicePixelRatio, res: __NF.resolution, seen: document.visibilityState }); };
    requestAnimationFrame(f); })`);
  const s = [...r.d].sort((a, b) => a - b), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  console.log(query.padEnd(26), r.res, r.seen, `${(1000 * r.d.length / r.d.reduce((a, b) => a + b, 0)).toFixed(0)} fps   median ${q(0.5)}  p95 ${q(0.95)}  p99 ${q(0.99)}  worst ${s.at(-1).toFixed(0)} ms`);
}
await chrome.close();
