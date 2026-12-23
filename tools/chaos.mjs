// Someone who presses everything: real keys and mouse at random, from several places at once. Reports what
// breaks (exceptions, numbers that are none), and leaves a sheet of pictures to look through.
//   node tools/chaos.mjs [--seconds=60] [--seed=1] [--from="layer=storm;layer=deep;..."] [--every=6]
import { join } from 'node:path';
import { BASE_URL, launch, parseArgs, sizeFrom } from './browser.mjs';
import { makeSheet } from './sheet.mjs';

const { options } = parseArgs();
const seconds = Number(options.seconds ?? 60), every = Number(options.every ?? 6);
const starts = (options.from ?? 'layer=deep;layer=storm;layer=chasm;layer=abyss').split(';');
const out = options.out ?? 'captures/chaos';
const shots = [];
// Each in a browser of its own: of several pages in one browser only the foremost gets on.
await Promise.all(starts.map(async (query, n) => {
  const chrome = await launch({ unlocked: true });
  let seed = Number(options.seed ?? 1) * 7919 + n * 104729 + 1;
  const rand = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const page = await chrome.open(sizeFrom(options.size ?? '640x400', 1));
  await page.goto(`${BASE_URL}?hold=1&${query}`);
  await page.ready();
  await page.eval('document.getElementById("fade-curtain").style.display = "none"');
  const { width: W, height: H } = page.size;
  const story = [];
  let t = 0, next = every;
  const live = async (s) => {
    for (let left = s; left > 1e-6; left -= 0.1) {
      await page.eval('__NF.advance(0.1, 30, true)');
      t += 0.1;
      if (t >= next) {
        next += every;
        const file = join(out, `s${n}-${String(Math.round(t)).padStart(3, '0')}.jpg`);
        await page.shot(file, { quality: 88 });
        const s = await page.eval('({ alt: __NF.altKm, v: __NF.speedKmS, st: __NF.stage, w: __NF.warningLevel, dead: __NF.imploded, book: __NF.logbookOpen, map: __NF.mapZoomed, auto: __NF.autoNav })');
        if (![s.alt, s.v].every(Number.isFinite)) story.push(`${t.toFixed(1)} s: not a number: ${JSON.stringify(s)}`);
        shots.push({ n, t, file, label: `${query}  ${t.toFixed(0)} s  ${Math.round(s.alt)} km ${s.dead ? 'BROKEN' : ''}${s.book ? 'book' : ''}${s.map ? 'map' : ''}${s.auto ? ' auto' : ''}` });
      }
    }
  };
  while (t < seconds) {
    const kind = rand();
    if (kind < 0.42) {
      const keys = [...new Set([pick(['KeyW', 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'Space', 'ShiftLeft', 'KeyQ', 'KeyE', 'ArrowUp']), pick(['KeyW', 'KeyD', 'Space', 'KeyE', 'ShiftLeft'])])];
      for (const k of keys) await page.keyDown(k);
      await live(0.2 + 2.6 * rand());
      for (const k of keys) await page.keyUp(k);
    } else if (kind < 0.66) {
      const button = pick(['left', 'left', 'right', 'middle']);
      const buttons = { left: 1, right: 2, middle: 4 }[button];
      const [x, y] = [rand() * W, rand() * H];
      await page.mouse('mousePressed', x, y, { button, buttons, clickCount: 1 });
      const [dx, dy] = [(rand() - 0.5) * W, (rand() - 0.5) * H];
      for (let i = 1; i <= 6; i++) { await page.mouse('mouseMoved', x + (dx * i) / 6, y + (dy * i) / 6, { button, buttons }); await live(0.1); }
      await page.mouse('mouseReleased', x + dx, y + dy, { button, clickCount: 1 });
    } else if (kind < 0.90) {
      const k = pick(['KeyG', 'KeyX', 'KeyF', 'KeyR', 'KeyV', 'Tab', 'KeyL', 'KeyM', 'Escape', 'KeyG', 'KeyV']);
      await page.keyDown(k); await page.keyUp(k);
      await live(0.1 + 0.9 * rand());
    } else if (kind < 0.96) {
      for (let i = 0; i < 4; i++) { await page.wheel(rand() * W, rand() * H, rand() < 0.7 ? -100 : 100); await live(0.1); }
    } else {
      await page.click(rand() * W, rand() * H);
      await live(0.2);
    }
  }
  const bad = page.problems.filter((p) => !/404 \(|READ-usage|too many active/.test(p));
  console.log(`${query}: ${t.toFixed(0)} s, ${bad.length} problems${story.length ? `, ${story.join('; ')}` : ''}`);
  for (const p of [...new Set(bad)].slice(0, 5)) console.log('  !', p.slice(0, 500));
  await chrome.close();
}));
const chrome = await launch();
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
shots.sort((a, b) => a.n - b.n || a.t - b.t);
await makeSheet(desk, shots, join(out, 'sheet.jpg'), { cols: Math.ceil(seconds / every), width: Number(options.width ?? 300) });
await chrome.close();
