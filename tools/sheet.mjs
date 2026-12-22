// Contact sheets and brightness figures of captured images, made inside Chrome (no image library).
//   node tools/sheet.mjs out.jpg [--cols=3] [--width=640] [--gain=1] a.png b.png ...
// --gain lifts the dark parts (4 = four times as bright) to see what hides there.

import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { launch, parseArgs, save } from './browser.mjs';

const mime = (f) => (/\.jpe?g$/.test(f) ? 'image/jpeg' : 'image/png');
const dataUrl = (f) => `data:${mime(f)};base64,${readFileSync(f).toString('base64')}`;

/** One picture of many: `images` are { file, label }. */
export async function makeSheet(page, images, out, { cols = 3, width = 640, gain = 1 } = {}) {
  await page.eval('window.__tiles = []');
  for (const { file } of images) {
    await page.eval(`(async () => { const i = new Image(); i.src = ${JSON.stringify(dataUrl(file))}; await i.decode(); window.__tiles.push(i); })()`);
  }
  const url = await page.eval(`(() => {
    const tiles = window.__tiles, labels = ${JSON.stringify(images.map((i) => i.label ?? basename(i.file)))};
    const cols = Math.min(${cols}, tiles.length), w = ${width}, gap = 4, bar = 20;
    const h = Math.round(Math.max(...tiles.map((t) => t.height / t.width)) * w);
    const rows = Math.ceil(tiles.length / cols);
    const c = document.createElement('canvas');
    c.width = cols * (w + gap) - gap; c.height = rows * (h + bar + gap) - gap;
    const g = c.getContext('2d');
    g.fillStyle = '#333'; g.fillRect(0, 0, c.width, c.height);
    g.font = '13px sans-serif'; g.imageSmoothingQuality = 'high';
    tiles.forEach((t, i) => {
      const x = (i % cols) * (w + gap), y = Math.floor(i / cols) * (h + bar + gap);
      g.filter = ${gain} === 1 ? 'none' : 'brightness(${gain})';
      g.drawImage(t, x, y + bar, w, Math.round((t.height / t.width) * w));
      g.filter = 'none'; g.fillStyle = '#fff'; g.fillText(labels[i], x + 4, y + 14);
    });
    return c.toDataURL('image/jpeg', 0.92);
  })()`);
  save(out, Buffer.from(url.split(',')[1], 'base64'));
  await page.eval('window.__tiles = []');
}

/** How bright an image is, 0-255: median, 90th and 99th percentile, share of clipped pixels. */
export async function brightness(page, file) {
  return page.eval(`(async () => {
    const i = new Image(); i.src = ${JSON.stringify(dataUrl(file))}; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, h = new Uint32Array(256);
    for (let k = 0; k < d.length; k += 4) h[Math.round(0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2])]++;
    const n = d.length / 4, at = (p) => { let s = 0; for (let v = 0; v < 256; v++) { s += h[v]; if (s >= p * n) return v; } return 255; };
    return { p50: at(0.5), p90: at(0.9), p99: at(0.99), white: +(100 * (h[254] + h[255]) / n).toFixed(2) };
  })()`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const { options, rest } = parseArgs();
  const [out, ...files] = rest;
  const chrome = await launch();
  const page = await chrome.open({ width: 800, height: 600, dpr: 1 });
  await makeSheet(page, files.map((file) => ({ file })), out, {
    cols: Number(options.cols ?? 3), width: Number(options.width ?? 640), gain: Number(options.gain ?? 1),
  });
  for (const f of files) console.log(basename(f).padEnd(32), JSON.stringify(await brightness(page, f)));
  await chrome.close();
}
