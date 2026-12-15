// Shared plumbing for the real adapters: an injectable WebSocket (ws-shaped) and fetch, HTTP error
// mapping, and one LiveSession implementation driven by a pure per-provider message parser.
import { BYTES_PER_MS, SttError, type LiveSession, type SttSegment } from './types';

/** The subset of the `ws` WebSocket API we use. Tests pass a fake. */
export interface Sock {
  send(data: string | Uint8Array): void;
  close(code?: number): void;
  on(event: 'open', cb: () => void): unknown;
  on(event: 'message', cb: (data: unknown, isBinary?: boolean) => void): unknown;
  on(event: 'close', cb: (code: number, reason?: unknown) => void): unknown;
  on(event: 'error', cb: (e: Error) => void): unknown;
}
export type SocketFactory = (url: string, headers: Record<string, string>) => Sock | Promise<Sock>;
export type FetchLike = typeof fetch;

export interface AdapterOptions {
  apiKey?: string;
  socket?: SocketFactory;
  fetch?: FetchLike;
}

export const wsSocket: SocketFactory = async (url, headers) => {
  // `ws` (not Node's global WebSocket) because we need a custom auth header on the handshake.
  const { default: WebSocket } = await import('ws');
  return new WebSocket(url, { headers }) as unknown as Sock;
};

export function requireKey(key: string | undefined, envName: string): string {
  if (!key) throw new SttError('not_configured', `${envName} is not set`, false);
  return key;
}

export function httpError(status: number, message: string): SttError {
  const code =
    status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limited' : status >= 500 ? 'provider_unavailable' : 'bad_request';
  return new SttError(code, `HTTP ${status}: ${message}`.slice(0, 300), status === 408 || status === 429 || status >= 500);
}

/** fetch that throws SttError (network -> retryable, HTTP status mapped) and returns the Response when ok. */
export async function call(f: FetchLike, url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await f(url, init);
  } catch (e) {
    throw new SttError('network', `Request failed: ${(e as Error).message}`, true);
  }
  if (res.ok) return res;
  const body = await res.text().catch(() => '');
  let msg = res.statusText;
  try {
    const j = JSON.parse(body);
    msg = j.err_msg ?? j.error?.message ?? j.message ?? msg;
  } catch {}
  throw httpError(res.status, String(msg));
}

/** Connect; reject with SttError if the handshake fails (ws reports "Unexpected server response: 401"). */
export function openSocket(factory: SocketFactory, url: string, headers: Record<string, string>): Promise<Sock> {
  return new Promise(async (resolve, reject) => {
    let sock: Sock;
    try {
      sock = await factory(url, headers);
    } catch (e) {
      return reject(e instanceof SttError ? e : new SttError('network', (e as Error).message, true));
    }
    sock.on('open', () => resolve(sock));
    sock.on('error', (e) => {
      const status = Number(/Unexpected server response: (\d+)/.exec(e.message)?.[1]);
      reject(status ? httpError(status, 'WebSocket handshake rejected') : new SttError('network', e.message, true));
    });
  });
}

export interface LiveCtx {
  sentMs: number; // stream time of audio sent so far
  lastEndMs: number; // end of the last final segment
}
export interface LiveEvent {
  partial?: { text: string; startMs?: number };
  finals?: SttSegment[];
  error?: SttError; // fatal only; the socket is expected to close after it
}

/** Close codes that mean "do not just reconnect with the same settings". */
const permanentClose = (code: number) => code === 1008 || (code >= 4000 && code < 5000);

export function liveSession(
  sock: Sock,
  o: {
    encode(pcm: Uint8Array): string | Uint8Array;
    parse(msg: any, ctx: LiveCtx): LiveEvent;
    endMessage: string;
    keepAlive: { message: string; everyMs: number };
  },
): LiveSession {
  let onPartial: (t: string, s: number) => void = () => {};
  let onFinal: (s: SttSegment[]) => void = () => {};
  let onError: (e: SttError) => void = () => {};
  let onClose: (i: { clean: boolean }) => void = () => {};
  const ctx: LiveCtx = { sentMs: 0, lastEndMs: 0 };
  let lastSend = Date.now();
  let closed = false;
  let byUs = false;
  let failed = false;
  let finishing: (() => void) | undefined;

  const send = (d: string | Uint8Array) => {
    if (closed) return;
    lastSend = Date.now();
    sock.send(d);
  };
  const timer = setInterval(() => Date.now() - lastSend >= o.keepAlive.everyMs && send(o.keepAlive.message), o.keepAlive.everyMs);
  timer.unref?.();

  sock.on('message', (data, isBinary) => {
    if (isBinary) return;
    let ev: LiveEvent;
    try {
      ev = o.parse(JSON.parse(String(data)), ctx);
    } catch {
      return; // not JSON / unknown shape: ignore
    }
    if (ev.partial?.text) onPartial(ev.partial.text, ev.partial.startMs ?? ctx.lastEndMs);
    if (ev.finals?.length) {
      ctx.lastEndMs = Math.max(ctx.lastEndMs, ...ev.finals.map((s) => s.endMs));
      onFinal(ev.finals);
    }
    if (ev.error) {
      failed = true;
      onError(ev.error);
    }
  });
  sock.on('error', (e) => {
    if (closed) return;
    failed = true;
    onError(new SttError('network', e.message, true));
  });
  sock.on('close', (code) => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    const clean = !failed && (byUs || code === 1000);
    if (!clean && !failed) onError(new SttError('closed', `Socket closed (${code})`, !permanentClose(code)));
    onClose({ clean });
    finishing?.();
  });

  return {
    sendAudio(pcm) {
      ctx.sentMs += pcm.byteLength / BYTES_PER_MS;
      send(o.encode(pcm));
    },
    onPartial: (cb) => void (onPartial = cb),
    onFinal: (cb) => void (onFinal = cb),
    onError: (cb) => void (onError = cb),
    onClose: (cb) => void (onClose = cb),
    finish() {
      if (closed) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const t = setTimeout(() => ((byUs = true), sock.close(1000)), 10_000); // provider never closed: give up
        finishing = () => (clearTimeout(t), resolve());
        send(o.endMessage);
      });
    },
    close() {
      if (closed) return;
      byUs = true;
      sock.close(1000);
    },
  };
}
