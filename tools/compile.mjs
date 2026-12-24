// What each drawing program costs to compile, one after the other, in a browser that has never seen them: that is
// what the first start waits for (it does several at once, and takes about twice as long as the slowest alone).
//   node tools/compile.mjs [--rows=12]
import { BASE_URL, launch, parseArgs } from './browser.mjs';
const { options } = parseArgs();
const fresh = await launch();
const page = await fresh.open({ width: 320, height: 200, dpr: 1 });
// Listens in while the game hands its programs over.
await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const P = WebGL2RenderingContext.prototype, text = new Map(), of = new Map(), { shaderSource, attachShader, linkProgram } = P;
  window.__pairs = [];
  P.shaderSource = function (s, t) { text.set(s, t); return shaderSource.call(this, s, t); };
  P.attachShader = function (g, s) { of.set(g, [...(of.get(g) ?? []), text.get(s)]); return attachShader.call(this, g, s); };
  P.linkProgram = function (g) { window.__pairs.push(of.get(g)); return linkProgram.call(this, g); };
})()` });
const from = Date.now();
await page.goto(`${BASE_URL}?hold=1`);
await page.ready();
console.log(`first start: ready after ${((Date.now() - from) / 1000).toFixed(1)} s`);
const pairs = await page.eval('window.__pairs');
await fresh.close();

const other = await launch();
const blank = await other.open({ width: 320, height: 200, dpr: 1 });
await blank.goto('about:blank');
const ms = await blank.eval(`(async () => {
  const gl = document.createElement('canvas').getContext('webgl2'), out = [];
  gl.getExtension('EXT_color_buffer_float');
  for (const [v, f] of ${JSON.stringify(pairs)}) {
    const g = gl.createProgram(), from = performance.now();
    for (const [kind, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const h = gl.createShader(kind); gl.shaderSource(h, s); gl.compileShader(h); gl.attachShader(g, h); }
    gl.linkProgram(g);
    if (!gl.getProgramParameter(g, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(g));
    out.push(Math.round(performance.now() - from));
    await new Promise((r) => setTimeout(r));
  }
  return out;
})()`);
await other.close();
const rows = pairs.map(([, f], i) => ({ ms: ms[i], long: f.length, by: [...f.matchAll(/uniform \w+ (\w+)/g)].slice(0, 5).map((m) => m[1]).join(', ') })).sort((a, b) => b.ms - a.ms);
console.log(`${rows.length} programs, together ${(rows.reduce((a, r) => a + r.ms, 0) / 1000).toFixed(1)} s; the slowest, by the names of their first uniforms:`);
for (const r of rows.slice(0, Number(options.rows ?? 12))) console.log(`${String(r.ms).padStart(6)} ms ${String(r.long).padStart(6)} characters  ${r.by}`);
