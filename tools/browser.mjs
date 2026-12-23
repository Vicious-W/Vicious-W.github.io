// Drives a real Chrome over the DevTools protocol, with no dependency beyond Node 22+.
// Everything the checking tools need: open a page at an exact size and pixel ratio, run code in it,
// press keys, move the mouse, take screenshots, collect console errors.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CHROMES = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
];

export const BASE_URL = process.env.NF_URL ?? 'http://127.0.0.1:5180/';
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The laptop's own panel: 2560x1600 at 200% scaling. */
export const PANEL = Object.freeze({ width: 1280, height: 800, dpr: 2 });

export function save(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

class Session {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.listeners = [];
    socket.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.waiting.has(m.id)) {
        const { resolve, reject, method } = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) reject(new Error(`${method}: ${m.error.message}`));
        else resolve(m.result);
      } else if (m.method) {
        for (const l of this.listeners) l(m);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}

export class Page {
  constructor(session, sessionId, targetId, size) {
    this.session = session;
    this.id = sessionId;
    this.targetId = targetId;
    this.size = size;
    /** Console messages of the page that matter: warnings, errors, exceptions. */
    this.problems = [];
    session.listeners.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.problems.push(`exception: ${d.exception?.description ?? d.text}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
        this.problems.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ')}`);
      } else if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) {
        this.problems.push(`${m.params.entry.level}: ${m.params.entry.text}`);
      }
    });
  }

  send(method, params) {
    return this.session.send(method, params, this.id);
  }

  async goto(url, settle = 0) {
    this.problems.length = 0;
    await this.send('Page.navigate', { url });
    for (let i = 0; i < 400; i++) {
      await sleep(50);
      if (await this.eval('document.readyState === "complete"').catch(() => false)) break;
    }
    if (settle) await sleep(settle * 1000);
  }

  /** Runs an expression (promises are awaited) and returns its value. */
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }

  /** Waits until an expression is truthy; false when it never was. */
  async until(expression, seconds = 30, every = 0.1) {
    for (let t = 0; t < seconds; t += every) {
      if (await this.eval(expression).catch(() => false)) return true;
      await sleep(every * 1000);
    }
    return false;
  }

  /** Waits until the game runs; says at once why it does not (a shader that fails to compile, say). */
  async ready(seconds = 40) {
    for (let t = 0; t < seconds; t += 0.1) {
      if (await this.eval('!!window.__NF').catch(() => false)) return;
      const broken = this.problems.find((p) => p.startsWith('exception'));
      if (broken) throw new Error(broken.slice(0, 900));
      await sleep(100);
    }
    throw new Error(`the page did not start\n${this.problems.join('\n').slice(0, 900)}`);
  }

  async shot(file, { clip, quality, scale = 1 } = {}) {
    const jpeg = /\.jpe?g$/.test(file);
    const full = { x: 0, y: 0, width: this.size.width, height: this.size.height };
    const r = await this.send('Page.captureScreenshot', {
      format: jpeg ? 'jpeg' : 'png',
      quality: jpeg ? (quality ?? 90) : undefined,
      clip: { ...(clip ?? full), scale },
    });
    const data = Buffer.from(r.data, 'base64');
    save(file, data);
    return data;
  }

  async key(code, seconds = 0.05) {
    await this.keyDown(code);
    await sleep(seconds * 1000);
    await this.keyUp(code);
  }

  keyDown(code) {
    return this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...keyInfo(code) });
  }

  keyUp(code) {
    return this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...keyInfo(code) });
  }

  mouse(type, x, y, { button = 'none', buttons = 0, clickCount = 0, deltaY = 0 } = {}) {
    return this.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount, deltaX: 0, deltaY });
  }

  async click(x, y, button = 'left') {
    await this.mouse('mouseMoved', x, y);
    await this.mouse('mousePressed', x, y, { button, buttons: button === 'right' ? 2 : 1, clickCount: 1 });
    await sleep(40);
    await this.mouse('mouseReleased', x, y, { button, clickCount: 1 });
  }

  /** Drags from a to b over some seconds, in small steps, as a hand does. */
  async drag(from, to, { button = 'left', seconds = 0.5 } = {}) {
    const buttons = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    await this.mouse('mouseMoved', ...from);
    await this.mouse('mousePressed', ...from, { button, buttons, clickCount: 1 });
    const n = Math.max(4, Math.round(seconds * 60));
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      await this.mouse('mouseMoved', from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k, { button, buttons });
      await sleep(1000 / 60);
    }
    await this.mouse('mouseReleased', ...to, { button, clickCount: 1 });
  }

  wheel(x, y, deltaY) {
    return this.mouse('mouseWheel', x, y, { deltaY });
  }

  close() {
    return this.session.send('Target.closeTarget', { targetId: this.targetId });
  }
}

const NAMED = { Space: [' ', 32], Tab: ['Tab', 9], Escape: ['Escape', 27], ShiftLeft: ['Shift', 16], AltLeft: ['Alt', 18], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40] };

function keyInfo(code) {
  const [key, vk] = NAMED[code] ?? (code.startsWith('Key') ? [code.slice(3).toLowerCase(), code.charCodeAt(3)] : [code, 0]);
  return { code, key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: code === 'ShiftLeft' ? 8 : code === 'AltLeft' ? 1 : 0 };
}

/**
 * Starts Chrome. Headless by default (nothing appears on the desktop); `visible` opens a
 * window, `at` places it ([x, y] in desktop units), `unlocked` lifts the display's frame-rate limit.
 */
export async function launch({ visible = false, at, unlocked = false, args = [] } = {}) {
  const exe = CHROMES.find((p) => p && existsSync(p));
  if (!exe) throw new Error('Chrome not found: set CHROME to its path');
  const profile = mkdtempSync(join(tmpdir(), 'nightflight-'));
  const child = spawn(exe, [
    ...(visible ? [] : ['--headless=new']),
    ...(at ? [`--window-position=${at[0]},${at[1]}`] : []),
    ...(unlocked ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--force_high_performance_gpu',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    ...args,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const endpoint = await new Promise((resolve, reject) => {
    let text = '';
    child.stderr.on('data', (d) => {
      text += d;
      const m = text.match(/ws:\/\/[^\s]+/);
      if (m) resolve(m[0]);
    });
    child.on('exit', (code) => reject(new Error(`Chrome exited (${code})\n${text}`)));
    setTimeout(() => reject(new Error(`Chrome did not start\n${text}`)), 20000);
  });

  const socket = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  const session = new Session(socket);

  return {
    session,
    async open(size = PANEL) {
      const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
      const page = new Page(session, sessionId, targetId, size);
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      await page.send('Log.enable');
      await page.send('Page.bringToFront');
      if (!visible) {
        await page.send('Emulation.setDeviceMetricsOverride', {
          width: size.width, height: size.height, deviceScaleFactor: size.dpr, mobile: false,
        });
      }
      return page;
    },
    async close() {
      await session.send('Browser.close').catch(() => {});
      await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.on('exit', resolve)));
      await sleep(300);
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still in use: the system's temp cleanup takes it */ }
    },
  };
}

/** The graphics card the page draws with. */
export const GPU = `(() => { const gl = document.createElement('canvas').getContext('webgl2', { powerPreference: 'high-performance' }); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER); })()`;

/** Splits "--name=value" options from the other arguments. */
export function parseArgs(argv = process.argv.slice(2)) {
  const options = {};
  const rest = [];
  for (const a of argv) {
    const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
    if (m) options[m[1]] = m[2] ?? true;
    else rest.push(a);
  }
  return { options, rest };
}

/** "2560x1600" (real pixels) at a pixel ratio, as the size of a page. */
export function sizeFrom(text, dpr = 2) {
  if (!text || text === true) return PANEL;
  const [w, h] = text.split('x').map(Number);
  return { width: Math.round(w / dpr), height: Math.round(h / dpr), dpr };
}
