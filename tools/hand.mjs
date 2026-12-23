// Plays by hand: real mouse and keys, with the clock standing still between one's moves, so there is
// time to look at the picture and think, as if one reacted at once.
//   node tools/hand.mjs serve [--query="layer=storm"] [--port=5190] [--log=captures/hand/log.txt]   (in the background)
//   node tools/hand.mjs "turn 300 -80 1; hold KeyW 3; wait 5" [--every=1] [--name=first] [--cols=3] [--width=640]
//   node tools/hand.mjs stop
// Moves, one after another, separated by ";" :
//   wait s | hold KeyW+Space s | tap KeyG | turn dx dy s (left drag) | look dx dy s (right drag)
//   roll dx s (middle drag) | wheel notches | click x y | dbl x y | drag x y dx dy s | move x y | js code
// Pictures: a contact sheet of the moves, one picture every so many seconds, and the last one in full.
// What the craft was really doing goes to the log only: the pictures must be enough to find one's way.

import { appendFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { BASE_URL, PANEL, launch, parseArgs } from './browser.mjs';
import { makeSheet } from './sheet.mjs';

const { options, rest } = parseArgs();
const port = Number(options.port ?? 5190);
const out = options.out ?? 'captures/hand';

if (rest[0] !== 'serve') {
  const r = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: JSON.stringify({ moves: rest[0], ...options }) });
  console.log(await r.text());
  process.exit(r.ok ? 0 : 1);
}

mkdirSync(out, { recursive: true });
const log = options.log ?? join(out, 'log.txt');
const chrome = await launch({ unlocked: true });
const desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
const page = await chrome.open(PANEL);
await page.goto(`${BASE_URL}?hold=1${options.query ? `&${options.query}` : ''}`);
if (!(await page.until('window.__NF', 60))) throw new Error('the page did not start');
await page.eval('document.getElementById("fade-curtain").style.display = "none"');

let clock = 0;
let next = 0; // when the next picture is due
let shots = [];
let every = 1;
let run = 0;
let was = {};

const STATE = `({ alt: __NF.altKm, v: __NF.speedKmS, auto: __NF.autoNav, st: __NF.stage, sig: __NF.signalKm, thr: __NF.throttle, cloud: __NF.cloudDensity, ents: __NF.entityKinds.join('+'), roll: __NF.horizonRollDeg, warn: __NF.warningLevel, dark: __NF.blackout, broken: __NF.imploded, book: __NF.logbookOpen, map: __NF.mapZoomed })`;

async function picture() {
  const file = join(out, `r${run}-${String(shots.length).padStart(2, '0')}.jpg`);
  await page.shot(file, { scale: 0.5, quality: 92 });
  shots.push({ file, label: `${clock.toFixed(1)} s` });
}

/** Lets the time run, drawing every frame, in steps small enough for the clouds' answers to come back. */
async function live(seconds) {
  for (let left = seconds; left > 1e-6;) {
    const d = Math.min(0.1, left, Math.max(next - clock, 1 / 60));
    await page.eval(`__NF.advance(${d}, 60, true)`);
    clock += d;
    left -= d;
    if (clock >= next - 1e-6) {
      await picture();
      next += every;
      const s = await page.eval(STATE);
      const changed = Object.keys(s).filter((k) => ['auto', 'st', 'ents', 'broken', 'book', 'map'].includes(k) && s[k] !== was[k]).map((k) => `${k}=${s[k]}`);
      was = s;
      appendFileSync(log, `${clock.toFixed(1).padStart(7)} ${JSON.stringify(s)}${changed.length ? `   <- ${changed.join(' ')}` : ''}\n`);
    }
  }
}

async function dragging(button, x, y, dx, dy, seconds) {
  const buttons = { left: 1, right: 2, middle: 4 }[button];
  await page.mouse('mouseMoved', x, y);
  await page.mouse('mousePressed', x, y, { button, buttons, clickCount: 1 });
  const n = Math.max(2, Math.round(seconds * 30));
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    const s = k * k * (3 - 2 * k); // a hand starts and stops gently
    await page.mouse('mouseMoved', x + dx * s, y + dy * s, { button, buttons });
    await live(seconds / n);
  }
  await page.mouse('mouseReleased', x + dx, y + dy, { button, clickCount: 1 });
}

const does = {
  wait: (s) => live(Number(s)),
  hold: async (keys, s) => {
    const list = keys.split('+');
    for (const k of list) await page.keyDown(k);
    await live(Number(s));
    for (const k of list) await page.keyUp(k);
  },
  tap: async (key) => {
    await page.keyDown(key);
    await live(0.1);
    await page.keyUp(key);
  },
  // A long pull takes several strokes, as on a real desk; from the middle of the window it is far enough here.
  turn: (dx, dy, s) => dragging('left', 640 - Number(dx) / 2, 300 - Number(dy) / 2, Number(dx), Number(dy), Number(s ?? 1)),
  look: (dx, dy, s) => dragging('right', 640 - Number(dx) / 2, 300 - Number(dy) / 2, Number(dx), Number(dy), Number(s ?? 1)),
  roll: (dx, s) => dragging('middle', 640 - Number(dx) / 2, 300, Number(dx), 0, Number(s ?? 1)),
  drag: (x, y, dx, dy, s) => dragging('left', Number(x), Number(y), Number(dx), Number(dy), Number(s ?? 1)),
  wheel: async (n) => {
    for (let i = 0; i < Math.abs(Number(n)); i++) {
      await page.wheel(640, 300, Number(n) > 0 ? -100 : 100);
      await live(0.05);
    }
  },
  click: async (x, y) => {
    await page.click(Number(x), Number(y));
    await live(0.05);
  },
  dbl: async (x, y) => {
    await page.click(Number(x), Number(y));
    await page.mouse('mousePressed', Number(x), Number(y), { button: 'left', buttons: 1, clickCount: 2 });
    await page.mouse('mouseReleased', Number(x), Number(y), { button: 'left', clickCount: 2 });
    await live(0.05);
  },
  move: async (x, y) => {
    await page.mouse('mouseMoved', Number(x), Number(y));
    await live(0.05);
  },
};

async function act({ moves, name, cols = 3, width = 640, full, ...o }) {
  run++;
  shots = [];
  every = Number(o.every ?? 1);
  next = clock + every;
  appendFileSync(log, `--- ${run} ${name ?? ''}: ${moves}\n`);
  for (const move of moves.split(';').map((m) => m.trim()).filter(Boolean)) {
    const [verb, ...args] = move.split(/\s+/);
    if (verb === 'js') console.log(await page.eval(move.slice(3)));
    else if (does[verb]) await does[verb](...args);
    else return `unknown move: ${verb}`;
  }
  const label = name ?? `r${run}`;
  if (!shots.length || Math.abs(next - every - clock) > 1e-3) await picture();
  const sheet = join(out, `${label}-sheet.jpg`);
  if (shots.length > 1) await makeSheet(desk, shots, sheet, { cols: Number(cols), width: Number(width) });
  const last = join(out, `${label}.jpg`);
  await page.shot(last, { scale: full ? 1 : 0.5, quality: 93 });
  const problems = page.problems.splice(0).filter((p) => !/404|READ-usage|too many/.test(p));
  const cursor = await page.eval('getComputedStyle(document.getElementById("gl-canvas")).cursor');
  return [`clock ${clock.toFixed(1)} s   cursor ${cursor}`, shots.length > 1 ? `sheet ${sheet}` : '', `last ${last}`, ...problems.map((p) => `! ${p.slice(0, 300)}`)].filter(Boolean).join('\n');
}

await page.eval('__NF.advance(0.1, 60, true)');
clock = 0.1;
let busy = Promise.resolve();
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    busy = busy.then(async () => {
      const asked = JSON.parse(body);
      if (asked.moves === 'stop') {
        res.end('stopped');
        await chrome.close();
        process.exit(0);
      }
      res.end(await act(asked).catch((e) => `failed: ${e.stack}`));
    });
  });
});
server.listen(port, '127.0.0.1', () => console.log(`ready on ${port}`));
