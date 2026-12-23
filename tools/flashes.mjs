// How often and how hard the whole picture flashes: its mean brightness thirty times a second, while the craft
// flies straight on. More than three or four flashes within a second are hard on the eyes.
//   node tools/flashes.mjs "layer=abyss" ["site=...&over=-62"] [--go=1.6] [--seconds=40]
import { BASE_URL, launch, parseArgs } from './browser.mjs';
const { options, rest } = parseArgs();
const chrome = await launch();
for (const q of rest) {
  const page = await chrome.open({ width: 640, height: 400, dpr: 1 });
  await page.goto(`${BASE_URL}?hold=1&${q}`);
  await page.ready();
  await page.eval('document.getElementById("fade-curtain").style.display = "none"');
  const r = await page.eval(`(async () => {
    const small = document.createElement('canvas'); small.width = 32; small.height = 20;
    const c = small.getContext('2d', { willReadFrequently: true });
    const view = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const out = [], cloud = [];
    __NF.advance(1, 60, true);
    if (${options.go ?? 1.6} > 0) __NF.go(${options.go ?? 1.6});
    for (let i = 0; i < ${(options.seconds ?? 40) * 30}; i++) {
      __NF.advance(1 / 30, 30, true);
      c.drawImage(view, 0, 0, 32, 20);
      const d = c.getImageData(0, 0, 32, 20).data;
      let s = 0; for (let k = 0; k < d.length; k += 4) s += 0.21 * d[k] + 0.72 * d[k + 1] + 0.07 * d[k + 2];
      await new Promise((r) => setTimeout(r)); // the probes' answers come between tasks
      out.push(s / 640 / 255); cloud.push(__NF.cloudDensity);
    }
    return { out, cloud, alt: __NF.altKm };
  })()`);
  const l = r.out, n = l.length;
  // A flash: brightness up by a tenth or more within three frames, and it had come down before.
  const ups = []; let low = l[0];
  for (let i = 1; i < n; i++) { low = Math.min(low, l[i]); if (l[i] - low > 0.1) { ups.push(i / 30); low = 1; } if (l[i] < l[i - 1] - 0.02) low = Math.min(low, l[i]); }
  let most = 0; for (const t of ups) most = Math.max(most, ups.filter((u) => u >= t && u < t + 1).length);
  const s = [...l].sort((a, b) => a - b);
  console.log(`${q}: in cloud ${(r.cloud.filter((c) => c > 0.5).length / n * 100).toFixed(0)} %, brightness median ${s[n >> 1].toFixed(2)}, 95% ${s[Math.floor(n * 0.95)].toFixed(2)}, most ${s[n - 1].toFixed(2)}; ${ups.length} flashes in ${n / 30} s, at most ${most} within a second; over 0.6 for ${(l.filter((v) => v > 0.6).length / 30).toFixed(1)} s, ends at ${r.alt} km`);
}
await chrome.close();
