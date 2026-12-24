/*
 * 7.3 MT-23: one Google Meet call: opens the link, asks to be let in, records what is heard, notes who speaks and what is
 * written in the chat, and leaves when the call is over. It joins as what it is: no hidden automation, no faked hardware,
 * no microphone or camera. Everything it learns goes to `files`; nothing of a call's content is logged.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from './browser.ts';
import { read } from './wire.ts';

export type CallState = { state: 'joining' | 'lobby' | 'active' | 'left' | 'failed'; reason?: string };
type Look = { host: string; inCall: boolean; waiting: boolean; refused: boolean; over: boolean; removed: boolean; count: number; text: string };

const PAGE = readFileSync(new URL('./page.js', import.meta.url), 'utf8');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const minutes = (env: string, or: number) => Number(process.env[env] || or) * 60_000;
/** Not let in within this time: it gives up (PBS tries again). */
const LOBBY_MS = minutes('NOTETAKER_LOBBY_MINUTES', 15);
/** Alone after others were there, alone from the start, and nobody speaking: it leaves. */
const ALONE_MS = minutes('NOTETAKER_ALONE_MINUTES', 1);
const NOBODY_MS = minutes('NOTETAKER_NOBODY_MINUTES', 15);
const SILENT_MS = minutes('NOTETAKER_SILENT_MINUTES', 15);
const LONGEST_MS = minutes('NOTETAKER_LONGEST_MINUTES', 240);

export class Call {
  status: CallState = { state: 'joining' };
  dir: string;
  url: string;
  name: string;
  notice: string;
  page?: Page;
  private browser: Browser;
  private names = new Map<string, string>();
  private sources = new Map<number, string>();
  private chat = new Set<string>();
  private stopping = false;
  private lastVoice = Date.now();
  private soundAt = 0;
  private deaf = 0;
  /** The first and the last piece of sound: the clock, and the sound's own time. They run apart in a real call (placeOnto in lib/meetings/call-names.ts). */
  private pieces: [number, number][] = [];
  onChange?: () => void;

  constructor(browser: Browser, o: { dir: string; url: string; name: string; notice?: string }) {
    this.browser = browser;
    this.dir = o.dir;
    this.url = o.url;
    this.name = o.name;
    this.notice = o.notice ?? '';
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  }

  private set(state: CallState['state'], reason?: string) {
    if (['left', 'failed'].includes(this.status.state) || (this.status.state === state && this.status.reason === reason)) return;
    this.status = { state, reason };
    this.onChange?.();
  }

  private note(e: object) {
    appendFileSync(path.join(this.dir, 'events.jsonl'), `${JSON.stringify(e)}\n`, { mode: 0o600 });
  }

  /** What the page tells. */
  private hear(payload: string) {
    const e = JSON.parse(payload) as { type: string; at: number; data?: string; label?: string; on?: number[]; loud?: boolean; sec?: number };
    if (e.type === 'sound') {
      this.soundAt = Date.now();
      this.pieces[this.pieces.length ? 1 : 0] = [e.at / 1000, e.sec ?? 0];
      appendFileSync(path.join(this.dir, 'audio.webm'), Buffer.from(e.data!, 'base64'), { mode: 0o600 });
    } else if (e.type === 'started') this.note({ type: 'started', at: e.at });
    else if (e.type === 'voice') {
      this.lastVoice = Date.now();
      this.deaf = e.loud ? 0 : this.deaf + 1;
      const names = [...new Set(e.on!.map((id) => this.names.get(this.sources.get(id) ?? '')).filter(Boolean))];
      this.note({ type: 'voice', at: e.at, names, ...(process.env.NOTETAKER_DEBUG ? { on: e.on, loud: e.loud } : {}) });
    } else if (e.type === 'channel') {
      const bytes = Buffer.from(e.data!, 'base64');
      if (process.env.NOTETAKER_DEBUG) this.note({ ...e, label: String(e.label) });
      const got = read(bytes);
      for (const [device, name] of got.names) this.names.set(device, name);
      for (const [source, device] of got.sources) this.sources.set(source, device);
      for (const { id, ...c } of got.chat) {
        if (this.chat.has(id) || c.text === this.notice) continue;
        this.chat.add(id);
        this.note({ type: 'chat', ...c, at: c.at || e.at });
      }
    }
  }

  async run() {
    try {
      this.page = await this.browser.page();
      await this.page.send('Runtime.addBinding', { name: 'pbsNotetaker' });
      this.page.on('Runtime.bindingCalled', (p) => p.name === 'pbsNotetaker' && this.hear(p.payload as string));
      await this.page.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
      await this.join();
      if (this.status.state === 'active') await this.stay();
      else this.set('left'); // told to leave before it was let in
    } catch (e) {
      // Not "left": the call itself goes on, and PBS offers to send the notetaker again.
      this.set('failed', e instanceof Error ? e.message.split('\n')[0].slice(0, 200) : 'The notetaker stopped.');
    } finally {
      await this.page?.close().catch(() => undefined);
    }
    return this.status;
  }

  /** For the log. */
  get clocks() {
    const [a, b] = this.pieces;
    return b ? `${(b[0] - a[0]).toFixed(1)} s by the clock, ${(b[1] - a[1]).toFixed(1)} s of sound` : '';
  }

  look() {
    return this.page!.eval<Look>('window.__pbs ? __pbs.look() : ({ host: location.host, text: "" })');
  }

  async press(re: string) {
    const at = await this.page!.eval<[number, number] | null>(`window.__pbs ? __pbs.spot(${JSON.stringify(re)}) : null`);
    if (at) await this.page!.click(at[0], at[1]);
    return Boolean(at);
  }

  private async join() {
    const page = this.page!;
    const link = new URL(this.url);
    link.searchParams.set('hl', 'en'); // the buttons are found by their English names
    await page.send('Page.navigate', { url: link.href });
    const from = Date.now();
    let asked = false;
    while (!this.stopping) {
      await wait(1000);
      const see = await this.look().catch(() => null); // between two pages there is nothing to see
      if (!see) continue;
      if (see.host === 'accounts.google.com') return this.set('failed', "The notetaker's Google account is signed out. An Admin signs it in again.");
      if (see.inCall) return this.set('active');
      if (see.refused || see.removed) return this.set('failed', asked ? 'Nobody let the notetaker in.' : 'Google Meet refused the notetaker. The link may be wrong, or the host has to let it in.');
      if (see.waiting) this.set('lobby');
      if (Date.now() - from > (see.waiting ? LOBBY_MS : 60_000)) return this.set('failed', see.waiting ? 'Nobody let the notetaker in.' : "The notetaker couldn't find its way into the call.");
      if (see.waiting) continue;
      // A guest gives a name; the signed-in account already has one.
      await page.eval(`(() => { const i = document.querySelector('input[type=text][aria-label*="name" i], input[type=text][placeholder*="name" i]'); if (i && !i.value) i.focus(); return Boolean(i && !i.value); })()`).then(async (ask) => ask && (await page.type(this.name)));
      if (await this.press('(^| )(got it|dismiss|continue without (microphone|camera|audio))')) continue; // hints lie over the buttons
      if (await this.press('(^| )(join now|ask to join|join here too)')) {
        asked = true;
        await wait(1500);
        continue;
      }
      // The same account is already in the call. "Switch here" would throw that person out, so it is never pressed.
      await this.press('^other ways to join');
    }
  }

  private async stay() {
    const page = this.page!;
    await page.eval('__pbs.record()');
    const from = (this.lastVoice = Date.now());
    let met = false;
    let aloneSince = Date.now();
    if (this.notice) await this.say(this.notice).catch(() => undefined);
    while (!this.stopping) {
      await wait(2000);
      const see = await this.look();
      if (see.removed) return this.set('left', 'The notetaker was removed from the call.');
      if (see.over || !see.inCall) return this.set('left');
      const now = Date.now();
      if (see.count > 1) [met, aloneSince] = [true, now];
      if (now - aloneSince > (met ? ALONE_MS : NOBODY_MS)) break;
      if (now - this.lastVoice > SILENT_MS || now - from > LONGEST_MS) break;
      if (this.soundAt && now - this.soundAt > 60_000) throw new Error('The recording stopped.');
      if (this.deaf > 240) throw new Error('People speak, but no sound reaches the recording.'); // four a second: a minute long
    }
    await page.eval('__pbs.stop()').catch(() => undefined);
    await this.press('^leave call');
    await wait(500);
    this.set('left');
  }

  /** Writes into the call's chat. */
  async say(line: string) {
    const page = this.page!;
    const box = `document.querySelector('textarea[aria-label*="message" i], [contenteditable=true][aria-label*="message" i]')`;
    if (!(await page.eval(`Boolean(${box})`))) await this.press('chat with everyone');
    for (let i = 0; i < 10 && !(await page.eval(`Boolean(${box}?.getClientRects().length)`)); i++) await wait(300);
    await page.eval(`${box}.focus()`);
    await page.type(line);
    await page.enter();
  }

  stop() {
    this.stopping = true;
  }
}
