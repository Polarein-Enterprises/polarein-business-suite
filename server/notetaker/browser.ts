/*
 * 7.3 MT-23: a small Chromium driven by Node alone, over a pipe (no open port, no Playwright).
 * Used by meet.ts. Plain Node runs this file as it is (types are stripped), so only erasable TypeScript here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string }; sessionId?: string };

const FLAGS = [
  '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', '--window-size=1280,720', '--lang=en-US',
  '--autoplay-policy=no-user-gesture-required', // the sound is read without a click
  '--disable-background-networking', '--disable-sync', '--disable-extensions', '--disable-component-update', '--disk-cache-size=1048576', '--password-store=basic',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--mute-audio',
];

export class Browser {
  child: ChildProcess;
  private profile: string;
  private temporary: boolean;
  private next = 1;
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private listeners: ((m: Msg) => void)[] = [];
  gone: Promise<void>;

  constructor(o: { bin?: string; profile?: string; flags?: string[] } = {}) {
    this.temporary = !o.profile;
    this.profile = o.profile ?? mkdtempSync(path.join(tmpdir(), 'pbs-nt-'));
    // The lock of a container that is gone names another machine, and Chromium would refuse to start.
    for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) rmSync(path.join(this.profile, f), { force: true });
    this.child = spawn(o.bin ?? process.env.NOTETAKER_CHROMIUM ?? 'chromium-headless-shell', [...FLAGS, ...(o.flags ?? []), `--user-data-dir=${this.profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', process.env.NOTETAKER_DEBUG === 'browser' ? 'inherit' : 'ignore', 'pipe', 'pipe'] });
    let held = Buffer.alloc(0);
    (this.child.stdio[4] as Readable).on('data', (b: Buffer) => {
      held = Buffer.concat([held, b]);
      for (let end; (end = held.indexOf(0)) >= 0; held = held.subarray(end + 1)) this.take(JSON.parse(held.toString('utf8', 0, end)) as Msg);
    });
    (this.child.stdio[3] as Writable).on('error', () => undefined); // it closed: `gone` tells
    this.gone = new Promise((resolve) => {
      const over = () => {
        for (const w of this.waiting.values()) w.reject(new Error('The browser closed.'));
        this.waiting.clear();
        if (this.temporary) rmSync(this.profile, { recursive: true, force: true });
        resolve();
      };
      this.child.once('exit', over);
      this.child.once('error', over);
    });
  }

  private take(m: Msg) {
    const w = m.id ? this.waiting.get(m.id) : undefined;
    if (!w) return this.listeners.forEach((l) => l(m));
    this.waiting.delete(m.id!);
    if (m.error) w.reject(new Error(m.error.message));
    else w.resolve(m.result as never);
  }

  send<T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string, ms = 20_000): Promise<T> {
    if (this.child.exitCode !== null || this.child.signalCode) return Promise.reject(new Error('The browser closed.'));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => (this.waiting.delete(id), reject(new Error(`The browser did not answer (${method}).`))), ms);
      this.waiting.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)), reject: (e) => (clearTimeout(t), reject(e)) });
      (this.child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  on(l: (m: Msg) => void) {
    this.listeners.push(l);
  }

  /** A tab of its own. */
  async page(): Promise<Page> {
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(this, sessionId, targetId);
    await Promise.all([p.send('Page.enable'), p.send('Runtime.enable')]);
    return p;
  }

  async close() {
    await this.send('Browser.close', {}, undefined, 3000).catch(() => undefined);
    const late = setTimeout(() => this.child.kill('SIGKILL'), 3000);
    await this.gone;
    clearTimeout(late);
  }
}

export class Page {
  browser: Browser;
  sessionId: string;
  targetId: string;
  constructor(browser: Browser, sessionId: string, targetId: string) {
    this.targetId = targetId;
    this.browser = browser;
    this.sessionId = sessionId;
  }
  send<T = Record<string, unknown>>(method: string, params: object = {}, ms?: number) {
    return this.browser.send<T>(method, params, this.sessionId, ms);
  }
  on(method: string, l: (params: Record<string, unknown>) => void) {
    this.browser.on((m) => m.sessionId === this.sessionId && m.method === method && l(m.params ?? {}));
  }
  /** Runs an expression in the page (a promise is waited for). */
  async eval<T>(expression: string, ms?: number): Promise<T> {
    const r = await this.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  async click(x: number, y: number) {
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  close() {
    return this.browser.send('Target.closeTarget', { targetId: this.targetId });
  }
  /** Types into what has the focus. */
  type(text: string) {
    return this.send('Input.insertText', { text });
  }
  async enter() {
    for (const type of ['keyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  }
  async screenshot() {
    return Buffer.from((await this.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  }
}
