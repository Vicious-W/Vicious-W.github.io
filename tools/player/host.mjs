// For letting someone play who knows nothing of the game, a fresh agent say: a frozen build, real mouse and
// keys, the clock standing still between the moves. The player gets a folder with HOW.md, play.mjs, a sealed list
// of the controls and the pictures; what was really going on goes to a log of our own (captures/player/log.txt).
//   node tools/player/host.mjs --folder=<an empty folder for the player>     (in the background)
//   node tools/player/host.mjs --folder=.. --keep --step=158 --kept='{"written":[..],..}'
//     (to go on after something broke: the same build, the count of steps, and what the notebook held)
//   node tools/player/host.mjs stop
// Leave the graphics card some air while someone plays: once a heavy test beside it took the player's window away.
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, parseArgs, save } from '../browser.mjs';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..', '..');
const { options } = parseArgs();
const OURS = join(root, 'captures', 'player');
const SITE = join(OURS, 'site'), LOG = join(OURS, 'log.txt');
const FOLDER = resolve(options.folder ?? join(OURS, 'folder')), PICTURES = join(FOLDER, 'pictures');
const WEB = 5191, MOVES = 5192;

if (process.argv[2] === 'stop') {
  await fetch(`http://127.0.0.1:${MOVES}/`, { method: 'POST', body: JSON.stringify({ moves: '__stop' }) }).then((r) => r.text()).then(console.log);
  process.exit(0);
}

mkdirSync(PICTURES, { recursive: true });
for (const f of ['HOW.md', 'play.mjs', 'controls.md']) copyFileSync(join(here, f), join(FOLDER, f));
// A copy of the game as it is now: what is changed in the meantime does not disturb the player.
if (!options.keep) {
  const built = spawnSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', SITE, '--emptyOutDir'], { cwd: root, encoding: 'utf8' });
  if (built.status !== 0) throw new Error(built.stderr);
}
const note = (s) => appendFileSync(LOG, `${s}\n`);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[\\/]+/, '') || 'index.html';
  const file = join(SITE, path);
  if (!file.startsWith(SITE) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}).listen(WEB, '127.0.0.1');

const W = 1280, H = 800;
let chrome, desk, page;
/** The browser and its two pages: the game, and a desk for putting the pictures together. */
async function openWindow(kept) {
  chrome = await launch({ unlocked: true });
  desk = await chrome.open({ width: 800, height: 600, dpr: 1 });
  page = await chrome.open({ width: W, height: H, dpr: 2 });
  if (!kept) return;
  await page.goto(`http://127.0.0.1:${WEB}/?hold=1`);
  await page.ready();
  await page.eval(`localStorage.setItem('night-flight/voyages', ${JSON.stringify(kept)})`);
}
await openWindow(options.kept);

let clock = 0, step = Number(options.step ?? 0), next = Infinity, every = 1, tiles = [], extras = [];
let kept = options.kept ?? null;
let pointer = { x: 1010, y: 90, at: -99 }, held = new Set(), dragging = false;

const STATE = `({ alt: __NF.altKm, v: __NF.speedKmS, auto: __NF.autoNav, st: __NF.stage, sig: __NF.signalKm, thr: __NF.throttle, cloud: __NF.cloudDensity, ents: __NF.entityKinds.join('+'), roll: __NF.horizonRollDeg, fwd: __NF.craftForward, vel: __NF.vel, warn: __NF.warningLevel, dark: __NF.blackout, broken: __NF.imploded, book: __NF.logbookOpen, map: __NF.mapZoomed, zoom: __NF.mapZoomScale, scan: __NF.beaconScan })`;

// A pointer of our own: a picture of the page does not show the mouse.
const POINTER = `(() => {
  const el = document.createElement('div');
  el.id = '__pointer';
  el.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;left:0;top:0;width:24px;height:24px;display:none';
  document.documentElement.appendChild(el);
  const arrow = '<path d="M2 1 L2 17 L6.2 13.2 L9 19.6 L11.8 18.4 L9 12.2 L14.6 12 Z" fill="#fff" stroke="#000" stroke-width="1.2"/>';
  const hand = '<path d="M7 11 V3.5 a1.6 1.6 0 0 1 3.2 0 V9 l5 1.2 a2 2 0 0 1 1.5 2.2 L15.6 19 H8.4 L4 13.4 a1.5 1.5 0 0 1 2.2 -2 Z" fill="#fff" stroke="#000" stroke-width="1.2"/>';
  const glass = '<circle cx="9" cy="9" r="6" fill="#0006" stroke="#fff" stroke-width="2"/><path d="M13.5 13.5 L20 20 M6 9 H12 M9 6 V12" stroke="#fff" stroke-width="2"/>';
  const updown = '<path d="M9 1 L13 6 H10.2 V14 H13 L9 19 L5 14 H7.8 V6 H5 Z" fill="#fff" stroke="#000" stroke-width="1"/>';
  const shapes = { default: arrow, auto: arrow, pointer: hand, grab: hand, grabbing: hand, 'zoom-in': glass, 'zoom-out': glass, 'ns-resize': updown };
  window.__pointer = (x, y, shown) => {
    document.getElementById('gl-canvas').classList.remove('idle');
    const under = document.elementFromPoint(x, y);
    const kind = under ? getComputedStyle(under).cursor : 'default';
    el.style.display = shown && kind !== 'none' ? 'block' : 'none';
    el.style.transform = 'translate(' + (kind in shapes && shapes[kind] !== arrow ? x - 9 : x - 2) + 'px,' + (kind in shapes && shapes[kind] !== arrow ? y - 9 : y - 1) + 'px)';
    el.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24">' + (shapes[kind] ?? arrow) + '</svg>';
    return kind;
  };
})()`;

/** What moves by the browser's own clock (pages turning, things fading in) comes to its end. */
const settle = () => page.eval(`Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => 0))), new Promise((r) => setTimeout(r, 1800))]).then(() => 0)`);

async function start() {
  // Only the clock is in our hands: chance, the weather and the notebook that is kept are as for any player.
  await page.goto(`http://127.0.0.1:${WEB}/?hold=play`);
  await page.ready();
  await page.eval(POINTER);
  await settle();
  await page.eval('document.getElementById("fade-curtain").style.display = "none"; __NF.advance(0.1, 60, true)');
  clock = 0.1;
  pointer.at = -99;
  held.clear();
}

async function picture(file, options) {
  const shown = !dragging && clock - pointer.at < 2.6;
  const kind = await page.eval(`__pointer(${pointer.x}, ${pointer.y}, ${shown})`);
  await page.shot(file, options);
  return kind;
}

/** Lets the time run, drawing every frame. */
async function live(seconds) {
  for (let left = seconds; left > 1e-6;) {
    const d = Math.min(0.1, left, Math.max(next - clock, 1 / 60));
    await page.eval(`__NF.advance(${d}, 60, true)`);
    clock += d;
    left -= d;
    if (clock >= next - 1e-6) {
      const file = join(PICTURES, 'parts', `${step}-${tiles.length}.jpg`);
      await picture(file, { scale: 0.5, quality: 90 });
      tiles.push({ file, label: `${clock.toFixed(1)} s` });
      next += every;
      note(`${clock.toFixed(1).padStart(7)} ${JSON.stringify(await page.eval(STATE))}`);
    }
  }
}

const KEYS = { space: 'Space', esc: 'Escape', escape: 'Escape', enter: 'Enter', return: 'Enter', tab: 'Tab', shift: 'ShiftLeft', ctrl: 'ControlLeft', control: 'ControlLeft', alt: 'AltLeft', backspace: 'Backspace', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', '/': 'Slash', '?': 'Slash', '.': 'Period', ',': 'Comma', '-': 'Minus', '=': 'Equal', '+': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '`': 'Backquote', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert', delete: 'Delete' };
const VK = { Space: 32, Tab: 9, Escape: 27, Enter: 13, ShiftLeft: 16, ControlLeft: 17, AltLeft: 18, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
function keyInfo(name) {
  const n = String(name);
  let code = KEYS[n.toLowerCase()] ?? n;
  if (/^[a-z]$/i.test(n)) code = `Key${n.toUpperCase()}`;
  else if (/^[0-9]$/.test(n)) code = `Digit${n}`;
  else if (/^f\d+$/i.test(n)) code = n.toUpperCase();
  else if (/^key[a-z]$/i.test(n)) code = `Key${n.slice(3).toUpperCase()}`;
  const letter = /^Key([A-Z])$/.exec(code)?.[1], digit = /^Digit(\d)$/.exec(code)?.[1], f = /^F(\d+)$/.exec(code)?.[1];
  const key = letter ? letter.toLowerCase() : digit ?? ({ Space: ' ', ShiftLeft: 'Shift', ControlLeft: 'Control', AltLeft: 'Alt', Slash: '/' }[code] ?? code);
  const vk = letter ? letter.charCodeAt(0) : digit ? digit.charCodeAt(0) : f ? 111 + Number(f) : VK[code] ?? 0;
  return { code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
}
const modifiers = () => (held.has('AltLeft') ? 1 : 0) | (held.has('ControlLeft') ? 2 : 0) | (held.has('ShiftLeft') ? 8 : 0);
async function keyDown(name) {
  const k = keyInfo(name);
  held.add(k.code);
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k, modifiers: modifiers() });
}
async function keyUp(name) {
  const k = keyInfo(name);
  held.delete(k.code);
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k, modifiers: modifiers() });
}
const BUTTONS = { left: 1, right: 2, middle: 4 };
async function mouse(type, x, y, o = {}) {
  pointer = { x, y, at: clock };
  await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'none', buttons: 0, clickCount: 0, deltaX: 0, deltaY: 0, modifiers: modifiers(), ...o });
}
const num = (v, what) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`"${what}" needs a number, got "${v}"`); return n; };
const button = (b) => { if (!(b in BUTTONS)) throw new Error(`which button? left, right or middle, got "${b}"`); return b; };

const does = {
  wait: (s) => live(num(s, 'wait')),
  press: async (keys, s = 0.1) => {
    if (!keys) throw new Error('press which key?');
    const list = String(keys).split('+').filter(Boolean);
    for (const k of list) await keyDown(k);
    await live(num(s, 'press'));
    for (const k of list) await keyUp(k);
    await settle();
  },
  down: async (key) => { await keyDown(key); await live(1 / 60); },
  up: async (key) => { await keyUp(key); await live(1 / 60); },
  move: async (x, y) => { await mouse('mouseMoved', num(x, 'move'), num(y, 'move')); await live(0.05); },
  click: async (x, y, b = 'left') => {
    [x, y] = [num(x, 'click'), num(y, 'click')];
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, { button: button(b), buttons: BUTTONS[b], clickCount: 1 });
    await live(0.06);
    await mouse('mouseReleased', x, y, { button: b, clickCount: 1 });
    await live(0.05);
    await settle();
  },
  double: async (x, y) => {
    [x, y] = [num(x, 'double'), num(y, 'double')];
    await mouse('mouseMoved', x, y);
    for (const n of [1, 2]) {
      await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: n });
      await live(0.05);
      await mouse('mouseReleased', x, y, { button: 'left', clickCount: n });
      await live(0.05);
    }
    await settle();
  },
  drag: async (b, x1, y1, x2, y2, s = 0.8) => {
    button(b);
    [x1, y1, x2, y2, s] = [x1, y1, x2, y2, s].map((v) => num(v, 'drag'));
    await mouse('mouseMoved', x1, y1);
    await mouse('mousePressed', x1, y1, { button: b, buttons: BUTTONS[b], clickCount: 1 });
    dragging = true;
    const n = Math.max(3, Math.round(s * 30));
    for (let i = 1; i <= n; i++) {
      const k = i / n, e = k * k * (3 - 2 * k); // a hand starts and stops gently
      await mouse('mouseMoved', x1 + (x2 - x1) * e, y1 + (y2 - y1) * e, { button: b, buttons: BUTTONS[b] });
      await live(s / n);
    }
    dragging = false;
    await mouse('mouseReleased', x2, y2, { button: b, clickCount: 1 });
  },
  wheel: async (n) => {
    for (let i = 0; i < Math.abs(num(n, 'wheel')); i++) {
      await mouse('mouseWheel', pointer.x, pointer.y, { deltaY: Number(n) > 0 ? -100 : 100 });
      await live(0.05);
    }
  },
  snap: async () => {
    const file = join(PICTURES, `${step}-snap${extras.length + 1}.jpg`);
    await picture(file, { scale: 0.5, quality: 92 });
    extras.push(file);
  },
  closeup: async (x, y, w, h) => {
    [x, y, w, h] = [x, y, w, h].map((v) => num(v, 'closeup'));
    const file = join(PICTURES, `${step}-closeup${extras.length + 1}.jpg`);
    await picture(file, { clip: { x: Math.max(0, x), y: Math.max(0, y), width: Math.min(w, W), height: Math.min(h, H) }, scale: Math.min(1, 1280 / 2 / w), quality: 94 });
    extras.push(file);
  },
  reload: () => start(),
};

/** How long a list of moves takes on the game's clock, roughly. */
const lasts = (list) => list.reduce((s, [verb, ...a]) => s + ({ wait: Number(a[0]), press: Number(a[1] ?? 0.1), drag: Number(a[5] ?? 0.8) }[verb] || 0.1), 0);

async function compose(last) {
  // The last moment in full, its pixels being the pointer's; the moments before it in small, underneath.
  const { readFileSync } = await import('node:fs');
  const url = (f) => `data:image/jpeg;base64,${readFileSync(f).toString('base64')}`;
  await desk.eval('window.__tiles = []');
  for (const f of [last, ...tiles.map((t) => t.file)]) await desk.eval(`(async () => { const i = new Image(); i.src = ${JSON.stringify(url(f))}; await i.decode(); window.__tiles.push(i); })()`);
  const data = await desk.eval(`(() => {
    const [last, ...parts] = window.__tiles, labels = ${JSON.stringify(tiles.map((t) => t.label))};
    const cols = 3, w = Math.floor(${W} / cols) - 3, h = Math.round(w * ${H / W}), bar = 18, rows = Math.ceil(parts.length / cols);
    const c = document.createElement('canvas');
    c.width = ${W}; c.height = ${H} + (rows ? 10 : 0) + rows * (h + bar);
    const g = c.getContext('2d');
    g.fillStyle = '#3a3a3a'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(last, 0, 0, ${W}, ${H});
    g.font = '13px sans-serif'; g.imageSmoothingQuality = 'high';
    parts.forEach((t, i) => {
      const x = (i % cols) * (w + 4), y = ${H} + 10 + Math.floor(i / cols) * (h + bar);
      g.drawImage(t, x, y + bar - 2, w, h);
      g.fillStyle = '#fff'; g.fillText(labels[i], x + 4, y + 11);
    });
    return c.toDataURL('image/jpeg', 0.92);
  })()`);
  await desk.eval('window.__tiles = []');
  const file = join(PICTURES, `${step}.jpg`);
  save(file, Buffer.from(data.split(',')[1], 'base64'));
  return file;
}

async function act({ moves, every: asked }) {
  const list = String(moves ?? '').split(';').map((m) => m.trim().split(/\s+/)).filter((m) => m[0]);
  for (const [verb] of list) if (!(verb in does)) return `There is no move "${verb}". Moves: ${Object.keys(does).join(', ')}.`;
  const seconds = lasts(list);
  if (seconds > 61) return `That is ${seconds.toFixed(0)} seconds at once; at most 60 per command, please.`;
  step++;
  tiles = [];
  extras = [];
  every = Number(asked) > 0 ? Math.max(0.05, Number(asked)) : Math.max(0.5, seconds / 7);
  next = clock + every;
  note(`--- ${step}: ${moves}${asked ? `   (every ${asked})` : ''}`);
  let trouble = '';
  try {
    for (const [verb, ...args] of list) await does[verb](...args);
  } catch (e) {
    trouble = `Stopped there: ${e.message}`;
    note(`!! ${e.stack}`);
  }
  await settle();
  const last = join(PICTURES, 'parts', `${step}-last.jpg`);
  const kind = await picture(last, { scale: 0.5, quality: 93 });
  if (tiles.length && Number(tiles.at(-1).label.split(' ')[0]) > clock - 0.051) tiles.pop(); // the same moment again
  if (tiles.length > 9) { const n = tiles.length; tiles = tiles.filter((_, i) => i % Math.ceil(n / 9) === 0); }
  const file = await compose(last);
  note(`${clock.toFixed(1).padStart(7)} ${JSON.stringify(await page.eval(STATE))}  END`);
  kept = await page.eval(`localStorage.getItem('night-flight/voyages')`);
  for (const p of page.problems.splice(0).filter((p) => !/404 \(|READ-usage|too many active/.test(p))) note(`!! ${p.slice(0, 600)}`);
  const names = { default: 'an arrow', auto: 'an arrow', none: 'hidden', 'zoom-in': 'a magnifier with a plus', grab: 'an open hand', grabbing: 'a closed hand', 'ns-resize': 'an up-and-down arrow', pointer: 'a pointing hand' };
  return [
    `step ${step}, game clock ${clock.toFixed(1)} s`,
    `picture: ${file}`,
    ...extras.map((f) => `also: ${f}`),
    `mouse at ${Math.round(pointer.x)},${Math.round(pointer.y)}, the pointer is ${names[kind] ?? kind}${held.size ? `; still held down: ${[...held].join(', ')}` : ''}`,
    trouble,
  ].filter(Boolean).join('\n');
}

await start();
note(`=== started ${new Date().toISOString()}`);
let busy = Promise.resolve();
createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    busy = busy.then(async () => {
      try {
        const asked = JSON.parse(body);
        if (asked.moves === '__stop') { res.end('stopped'); await chrome.close(); process.exit(0); }
        if (asked.moves === '__js') { res.end(JSON.stringify(await page.eval(asked.code))); return; }
        let late;
        const answer = await Promise.race([act(asked), new Promise((r) => { late = setTimeout(() => r(null), 230000); })]);
        clearTimeout(late);
        if (answer !== null) { res.end(answer); return; }
        // It hangs: another window, with the notebook as it was last seen.
        note('!! no answer; the window is opened anew');
        await Promise.race([chrome.close().catch(() => 0), new Promise((r) => setTimeout(r, 5000))]);
        await openWindow(kept);
        await start();
        res.end("The game's window had stopped answering and was opened anew: it is at its beginning, the notebook as it was. Go on from there.");
      } catch (e) {
        note(`!! ${e.stack}`);
        res.end(`The game did not answer (${e.message.slice(0, 200)}). Try: reload`);
      }
    });
  });
}).listen(MOVES, '127.0.0.1', () => console.log('ready'));
