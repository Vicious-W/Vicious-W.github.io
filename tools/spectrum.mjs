// What a sound looks like: levels by octave, tones that stand out, a picture of its spectrum over time.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { save } from './browser.mjs';

function wav(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return b;
}

const N = 8192;
const window_ = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
function power(x, at) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) re[i] = (x[at + i] ?? 0) * window_[i];
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k);
      for (let i = k; i < N; i += len) {
        const j = i + len / 2;
        const xr = re[j] * c - im[j] * s, xi = re[j] * s + im[j] * c;
        re[j] = re[i] - xr; im[j] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
  const p = new Float64Array(N / 2);
  const norm = 1 / (N * N * 0.375 * 0.5);
  for (let i = 0; i < N / 2; i++) p[i] = (re[i] * re[i] + im[i] * im[i]) * norm;
  return p;
}
const dB = (p) => 10 * Math.log10(Math.max(p, 1e-14));

/** Figures of a recording, and its picture and WAV into a folder. "r": { name, query?, rate, samples: left, right, left ... } */
export async function show(page, r, out) {
  mkdirSync(out, { recursive: true });
  const n = r.samples.length / 2;
  if (!n) return console.log(`${r.name}: nothing came.`);
  const mono = new Float32Array(n);
  let left = 0, right = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    const l = r.samples[i * 2], q = r.samples[i * 2 + 1];
    mono[i] = (l + q) / 2;
    left += l * l; right += q * q;
    peak = Math.max(peak, Math.abs(l), Math.abs(q));
  }
  const hop = Math.max(512, Math.floor(n / 900));
  const cols = [];
  for (let at = 0; at + N < n; at += hop) cols.push(power(mono, at));
  const mean = new Float64Array(N / 2);
  for (const c of cols) for (let i = 0; i < mean.length; i++) mean[i] += c[i] / cols.length;
  const hz = r.rate / N;
  const bands = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f) => {
    let s = 0;
    for (let i = Math.max(1, Math.round(f / 1.414 / hz)); i < Math.min(mean.length, f * 1.414 / hz); i++) s += mean[i];
    return `${f}:${dB(s).toFixed(0)}`;
  });
  // Tones: narrow peaks far over what is around them.
  const tones = [];
  for (let i = 4; i < mean.length - 60; i++) {
    if (mean[i] < mean[i - 1] || mean[i] < mean[i + 1]) continue;
    const w = Math.max(6, Math.round(i * 0.12));
    const around = [...mean.slice(Math.max(1, i - w), i + w)].sort((a, b) => a - b);
    const over = dB(mean[i]) - dB(around[around.length >> 1]);
    if (over > 13 && dB(mean[i]) > -82) tones.push([Math.round(i * hz), +over.toFixed(0), +dB(mean[i]).toFixed(0)]);
  }
  const loud = [];
  for (let s = 0; s + 1 <= n / r.rate; s++) {
    let e = 0;
    for (let i = s * r.rate; i < (s + 1) * r.rate; i++) e += mono[i] * mono[i];
    loud.push(dB(e / r.rate).toFixed(0));
  }
  console.log(`  peak ${dB(peak * peak).toFixed(1)} dB   mean ${dB((left + right) / 2 / n).toFixed(1)} dB   left-right ${(dB(left) - dB(right)).toFixed(1)} dB`);
  console.log(`  octaves  ${bands.join('  ')}`);
  console.log(`  tones (Hz, dB over, dB)  ${tones.sort((a, b) => b[1] - a[1]).slice(0, 9).map((t) => t.join('/')).join('  ') || 'none'}`);
  console.log(`  by second  ${loud.join(' ')}`);
  // The picture: 20 Hz to 20 kHz, an octave to an equal height.
  const H = 320;
  const rows = Array.from({ length: H }, (_, y) => 20 * 1000 ** (1 - y / (H - 1)));
  const px = cols.map((c) => rows.map((f, y) => {
    const a = f / hz, b = rows[Math.max(0, y - 1)] / hz;
    let m = 0;
    for (let i = Math.floor(a); i <= Math.max(Math.floor(a), Math.ceil(b)); i++) m = Math.max(m, c[Math.min(i, c.length - 1)] * Math.sqrt(Math.max(i, 1)));
    return Math.max(0, Math.min(255, Math.round((dB(m) + 88) * 3.4)));
  }));
  const url = await page.eval(`(() => {
    const px = ${JSON.stringify(px)}, W = px.length, H = ${H}, c = document.createElement('canvas');
    c.width = W + 46; c.height = H + 34;
    const g = c.getContext('2d'); g.fillStyle = '#111'; g.fillRect(0, 0, c.width, c.height);
    const im = g.createImageData(W, H);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      const v = px[x][y] / 255, o = (y * W + x) * 4;
      im.data[o] = 255 * Math.min(1, v * 1.9 - 0.25); im.data[o + 1] = 255 * Math.max(0, v * 1.7 - 0.7); im.data[o + 2] = 255 * Math.max(v < 0.5 ? v * 1.4 : 1.2 - v, v * 3 - 2.1); im.data[o + 3] = 255;
    }
    g.putImageData(im, 46, 16);
    g.fillStyle = '#ccc'; g.font = '11px sans-serif';
    for (const f of [30, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) g.fillText(f < 1000 ? f : f / 1000 + 'k', 6, 16 + H * (1 - Math.log(f / 20) / Math.log(1000)) + 4);
    const T = ${n / r.rate};
    for (let s = 0; s <= T; s += T > 30 ? 5 : 2) g.fillText(s + 's', 46 + (s / T) * W, H + 29);
    g.fillText(${JSON.stringify(`${r.name}   ${r.query ?? ''}`)}, 50, 12);
    return c.toDataURL('image/png');
  })()`);
  save(join(out, `${r.name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  writeFileSync(join(out, `${r.name}.wav`), wav(r.samples, r.rate));
}
