// Opens a page of tools/lab/ in headless Chrome, waits until it says window.done, saves its canvas or
// prints an expression.   node tools/lab.mjs noise.html --print=stats | field.html?x --out=captures/lab/a.png
import { BASE_URL, launch, parseArgs, save } from './browser.mjs';
const { options, rest } = parseArgs();
const chrome = await launch();
const page = await chrome.open({ width: Number(options.width ?? 1280), height: Number(options.height ?? 800), dpr: 1 });
for (const item of rest) {
  const [path, out] = item.split(' > ');
  await page.goto(`${BASE_URL}tools/lab/${path}`);
  if (!(await page.until('window.done', 40))) console.log('! never finished');
  if (options.print) console.log(JSON.stringify(await page.eval(options.print), null, 1).replace(/\n\s{3,}/g, ' '));
  if (out) save(out, Buffer.from((await page.eval('document.querySelector("canvas").toDataURL("image/png")')).split(',')[1], 'base64'));
  for (const p of page.problems.filter((p) => !p.includes('404'))) console.log('!', p.slice(0, 1500));
}
await chrome.close();
