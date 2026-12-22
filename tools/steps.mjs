// How many steps the cloud march takes, pixel by pixel (blue few .. red all 84), and the mean.
//   node tools/steps.mjs name "query" ...        Works by editing the shader in the served copy only.
import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { makeSheet } from './sheet.mjs';
const { options, rest } = parseArgs();
const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size ?? '1280x800', 1));
await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
  const compile = WebGL2RenderingContext.prototype.shaderSource;
  WebGL2RenderingContext.prototype.shaderSource = function (shader, text) {
    if (text.includes('uFlashVol') && text.includes('outDepth')) {
      text = text.replace('for (int i = 0; i < 84; i++) {', 'int steps = 0; for (int i = 0; i < 84; i++) { steps++;')
        .replace('  outCloud = mix(vec4(0.0, 0.0, 0.0, 1.0), outCloud, uFade);', '  { float x = float(steps) / 84.0; outCloud = vec4(vec3(smoothstep(0.4, 1.0, x), 0.8 - abs(x - 0.5) * 1.6, smoothstep(0.6, 0.0, x)) * 0.25, 0.0); }');
    }
    return compile.call(this, shader, text);
  };` });
const shots = [];
for (let i = 0; i + 1 < rest.length; i += 2) {
  await page.goto(`${BASE_URL}?hold=1&cabin=0&entities=0&${rest[i + 1]}`);
  await page.until('window.__NF', 20);
  await page.eval('document.getElementById("fade-curtain").style.display = "none"; __NF.advance(4, 60, false); __NF.advance(0.3, 60, true)');
  const file = join('captures/steps', `${rest[i]}.png`);
  await page.shot(file);
  shots.push({ file, label: rest[i] });
  for (const p of page.problems.filter((p) => !p.includes('404'))) console.log('!', p.slice(0, 600));
}
await makeSheet(desk, shots, 'captures/steps/sheet.jpg', { cols: 3, width: 640 });
await chrome.close();
