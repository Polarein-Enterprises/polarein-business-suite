/*
 * 7.3 MT-23: the notetaker's own small service. PBS (src/server/meetings/notetaker-bot.ts) asks it to join a call, how it is
 * doing, to leave, and for what it recorded. One browser serves all calls, a tab each, and is closed when none is left.
 * Everything of a call lies in its own folder until PBS has taken it over and has it deleted, at the latest after two days.
 * Env: NOTETAKER_TOKEN (required, shared with PBS), NOTETAKER_CALLS (at once, default 3), PORT (8180).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Browser } from './browser.ts';
import { Call, type CallState } from './meet.ts';

const KEEP_MS = 48 * 3600_000;
const hash = (s: string) => createHash('sha256').update(s).digest();
const over = (s: CallState) => s.state === 'left' || s.state === 'failed';

/** Only Google Meet's own address: the service must not be made to open anything else with the account it is signed in to. */
export function meetLink(url: unknown, test = process.env.NOTETAKER_TEST): string | null {
  if (typeof url !== 'string' || !URL.canParse(url)) return null;
  const u = new URL(url);
  if (test && u.origin === test) return u.href;
  return u.protocol === 'https:' && u.host === 'meet.google.com' && /^\/([a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[\w-]{1,80})$/.test(u.pathname) ? `https://meet.google.com${u.pathname}` : null;
}

export function service(o: { token: string; data: string; profile: string; calls?: number; open?: () => Browser }) {
  if (o.token.length < 24) throw new Error('NOTETAKER_TOKEN must have at least 24 characters.');
  const most = o.calls ?? 3;
  const calls = new Map<number, Call>();
  let browser: Browser | null = null;
  const dir = (id: number) => path.join(o.data, String(id));
  const save = (id: number, url: string, s: CallState) => writeFileSync(path.join(dir(id), 'call.json'), JSON.stringify({ url, ...s }), { mode: 0o600 });
  const saved = (id: number) => JSON.parse(readFileSync(path.join(dir(id), 'call.json'), 'utf8')) as CallState & { url: string };

  mkdirSync(o.data, { recursive: true, mode: 0o700 });
  const ids = () => readdirSync(o.data).map(Number).filter((n) => n && existsSync(path.join(dir(n), 'call.json')));
  // A call that was running when the service stopped is over; what it recorded is still there.
  for (const id of ids()) if (!over(saved(id))) save(id, saved(id).url, { state: 'failed', reason: 'The notetaker was restarted during the call.' });
  const sweep = () => ids().forEach((id) => !calls.has(id) && Date.now() - statSync(path.join(dir(id), 'call.json')).mtimeMs > KEEP_MS && rmSync(dir(id), { recursive: true, force: true }));
  sweep();
  setInterval(sweep, 3600_000).unref();

  const join = (url: string, name: string, notice?: string) => {
    let id = Date.now();
    while (existsSync(dir(id))) id++;
    const own = (browser ??= o.open?.() ?? new Browser({ profile: o.profile, flags: ['--deny-permission-prompts'] })); // no microphone, no camera
    void own.gone.then(() => browser === own && (browser = null));
    const call = new Call(own, { dir: dir(id), url, name, notice });
    save(id, url, call.status);
    call.onChange = () => {
      if (existsSync(dir(id))) save(id, url, call.status);
      console.log(`call ${id}: ${call.status.state}${call.status.reason ? ` (${call.status.reason})` : ''}${over(call.status) && call.clocks ? `, ${call.clocks}` : ''}`);
    };
    calls.set(id, call);
    void call.run().finally(async () => {
      calls.delete(id);
      if (calls.size || browser !== own) return;
      browser = null; // the next call opens a new one, once this has let go of the profile
      closing = own.close();
      await closing;
    });
    return id;
  };
  let closing: Promise<void> = Promise.resolve();

  const events = (id: number) => {
    const spoke: { name: string; startMs: number; endMs: number }[] = [];
    const chat: { name: string; text: string; at: number }[] = [];
    let startedAt = 0;
    const file = path.join(dir(id), 'events.jsonl');
    for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // the last line of a call that broke off
      }
      if (e.type === 'started') startedAt ||= e.at;
      else if (e.type === 'chat') chat.push({ name: e.name, text: e.text, at: e.at });
      else if (e.type === 'voice')
        for (const name of e.names) {
          const last = spoke.findLast((s) => s.name === name);
          if (last && e.at - last.endMs < 1000) last.endMs = e.at;
          else spoke.push({ name, startMs: e.at - 250, endMs: e.at });
        }
    }
    return { startedAt, spoke, chat };
  };

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown = {}) => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/health') return json(200, { calls: calls.size });
    if (!timingSafeEqual(hash(req.headers.authorization ?? ''), hash(`Bearer ${o.token}`))) return json(401);
    if (req.method === 'POST' && pathname === '/calls') {
      let raw = '';
      for await (const c of req) if ((raw += c).length > 10_000) return json(413);
      const b = JSON.parse(raw || '{}') as { url?: string; name?: string; notice?: string };
      const url = meetLink(b.url);
      if (!url) return json(400, { error: 'The notetaker can only join Google Meet links.' });
      if ([...calls.values()].some((c) => c.url === url)) return json(409, { error: 'A notetaker is already in this call.' });
      if (calls.size >= most) return json(503, { error: `The notetaker is already in ${calls.size} calls, as many as this server allows.` });
      await closing;
      return json(201, { id: join(url, String(b.name ?? 'Polarein Notetaker').slice(0, 60), b.notice?.slice(0, 300)) });
    }
    const m = /^\/calls\/(\d{1,16})(\/audio|\/events)?$/.exec(pathname);
    const id = Number(m?.[1]);
    if (!m || !existsSync(path.join(dir(id), 'call.json'))) return json(404);
    const call = calls.get(id);
    if (req.method === 'GET' && !m[2]) return json(200, { state: saved(id).state, reason: saved(id).reason });
    if (req.method === 'GET' && m[2] === '/events') return json(200, events(id));
    if (req.method === 'GET') {
      const file = path.join(dir(id), 'audio.webm');
      if (call && !searchParams.has('sofar')) return json(409, { error: 'The call is still running.' });
      if (!existsSync(file)) return json(404);
      const size = statSync(file).size; // it grows while the call runs: what is there now is sent
      if (!size) return json(404);
      res.writeHead(200, { 'content-type': 'audio/webm', 'content-length': size });
      return void createReadStream(file, { end: size - 1 }).on('error', () => res.destroy()).pipe(res);
    }
    if (req.method === 'POST' && !m[2]) return call?.stop(), json(200); // leave
    if (req.method === 'DELETE' && !m[2]) {
      if (call) return json(409, { error: 'The call is still running.' });
      rmSync(dir(id), { recursive: true, force: true });
      return json(200);
    }
    return json(405);
  };
  const server = createServer((req, res) => void answer(req, res).catch((e) => (console.error('notetaker:', e instanceof Error ? e.message : e), res.headersSent ? res.destroy() : res.writeHead(500).end())));
  const stop = async () => {
    server.close();
    calls.forEach((c) => c.stop());
    for (let i = 0; i < 40 && calls.size; i++) await new Promise((r) => setTimeout(r, 200));
    await browser?.close();
  };
  return { server, stop };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = service({ token: process.env.NOTETAKER_TOKEN ?? '', data: process.env.NOTETAKER_DATA ?? '/data', profile: process.env.NOTETAKER_PROFILE ?? '/profile', calls: Number(process.env.NOTETAKER_CALLS) || undefined });
  s.server.listen(Number(process.env.PORT) || 8180, () => console.log('The notetaker is ready.'));
  for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => void s.stop().then(() => process.exit(0)));
}
