// Stills from chosen places, a sheet of them:  node tools/views.mjs [--size=1600x1000] [--dpr=1]
//   [--time=6] [--warm=40] [--extra="cabin=0"] [--flash] name "at=x,alt,z&head=..&tilt=.." ...
import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { brightness, makeSheet } from './sheet.mjs';
const { options, rest } = parseArgs();
const out = options.out ?? 'captures/views';
const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(sizeFrom(options.size ?? '1600x1000', Number(options.dpr ?? 1)));
const shots = [];
for (let i = 0; i + 1 < rest.length; i += 2) {
  await page.goto(`${BASE_URL}?hold=1&${options.extra ?? 'cabin=0&entities=0'}&${rest[i + 1]}`);
  await page.until('window.__NF', 20);
  await page.eval('document.getElementById("fade-curtain").style.display = "none"');
  const time = Number(options.time ?? 6), warm = Number(options.warm ?? 40);
  await page.eval(`__NF.advance(${time}, 60, false); __NF.advance(${warm / 60}, 60, true)`);
  const file = join(out, `${rest[i]}.png`);
  await page.shot(file);
  console.log(rest[i].padEnd(16), JSON.stringify(await brightness(desk, file)));
  shots.push({ file, label: `${rest[i]}   ${rest[i + 1]}` });
  for (const p of page.problems.filter((p) => !p.includes('404'))) console.log('!', p.slice(0, 1200));
}
await makeSheet(desk, shots, join(out, 'sheet.jpg'), { cols: Number(options.cols ?? 3), width: Number(options.width ?? 850), gain: Number(options.gain ?? 1) });
await chrome.close();
