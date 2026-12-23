/*
 * One outbound HTTPS request that cannot be turned on PBS's own network (7.7 SN-6, SN-17): the name is resolved once, every
 * address it returns must be public, and the socket connects to one of those validated addresses (SNI and Host keep the
 * original name), so a second DNS answer cannot rebind it. Redirects are refused, the time and the body size are capped.
 * `deps` exists for tests (loopback server, fake DNS); production callers pass none.
 */
import { createWriteStream } from "node:fs";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { checkPublicUrl, isPublicIp, type UrlCheck } from "../../lib/net/public-host";

export class OutboundError extends Error {
  /** REDIRECT only: the Location header, for a caller that follows hops itself (each one through pinnedRequest again). */
  constructor(readonly code: "BLOCKED" | "REDIRECT" | "TIMEOUT" | "TOO_LARGE" | "NETWORK", message: string, readonly location?: string) {
    super(message);
  }
}

export type PinnedOptions = { method?: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal; /** A 2xx body is written to this file (made new) as it arrives and `body` comes back empty, so a large download is never held in memory. The caller removes the file, also after a failure. */ toFile?: string; /** Past maxBytes: stop reading and return the status with the cut body, instead of TOO_LARGE. */ truncate?: boolean };
export type PinnedDeps = {
  resolve?: (host: string) => Promise<string[]>;
  checkUrl?: (raw: string) => UrlCheck;
  isPublic?: (ip: string) => boolean;
  transport?: "https" | "http";
};
export type PinnedResponse = { status: number; headers: http.IncomingHttpHeaders; body: Buffer };

const defaultResolve = async (host: string) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export async function pinnedRequest(rawUrl: string, opts: PinnedOptions = {}, deps: PinnedDeps = {}): Promise<PinnedResponse> {
  const chk = (deps.checkUrl ?? checkPublicUrl)(rawUrl);
  if (!chk.ok) throw new OutboundError("BLOCKED", chk.reason);
  const isPublic = deps.isPublic ?? isPublicIp;
  const { timeoutMs = 10_000, maxBytes = 1_000_000 } = opts;
  // The time limit is for the whole call, the name lookup included: a resolver that hangs must not hold the caller.
  const deadline = Date.now() + timeoutMs;
  let addrs: string[];
  let late: NodeJS.Timeout | undefined;
  try {
    addrs = await Promise.race([
      (deps.resolve ?? defaultResolve)(chk.hostname),
      new Promise<never>((_, reject) => (late = setTimeout(() => reject(new OutboundError("TIMEOUT", "request timed out")), timeoutMs))),
    ]);
  } catch (e) {
    throw e instanceof OutboundError ? e : new OutboundError("NETWORK", "host did not resolve");
  } finally {
    clearTimeout(late);
  }
  // Every address must pass, not just the one used: a mixed answer is how rebinding tricks are staged.
  if (!addrs.length || !addrs.every(isPublic)) throw new OutboundError("BLOCKED", "resolves to a private or reserved address");
  const ip = addrs[0];
  const mod = deps.transport === "http" ? http : https;

  return new Promise<PinnedResponse>((resolve, reject) => {
    let done = false;
    let sink: ReturnType<typeof createWriteStream> | undefined;
    const fail = (e: OutboundError) => {
      if (done) return;
      done = true;
      sink?.destroy();
      clearTimeout(timer);
      req.destroy();
      reject(e);
    };
    const req = mod.request(
      {
        host: ip,
        port: chk.url.port ? Number(chk.url.port) : deps.transport === "http" ? 80 : 443,
        path: chk.url.pathname + chk.url.search,
        method: opts.method ?? "GET",
        headers: { ...opts.headers, host: chk.url.host },
        servername: chk.hostname, // ignored by http
        agent: false,
      } as https.RequestOptions,
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          return fail(new OutboundError("REDIRECT", "redirects are not followed", res.headers.location));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        if (opts.toFile && status >= 200 && status < 300) {
          const file = createWriteStream(opts.toFile, { flags: "w", mode: 0o600 });
          file.on("error", () => fail(new OutboundError("NETWORK", "the file could not be written")));
          sink = file; // closed by fail(); nothing else: the request can close while the last bytes are still being written
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) return (file.destroy(), fail(new OutboundError("TOO_LARGE", "response too large")));
            if (!file.write(c)) (res.pause(), file.once("drain", () => res.resume()));
          });
          res.on("end", () => {
            if (done) return;
            if (!res.complete) return fail(new OutboundError("NETWORK", "connection error"));
            file.end(() => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
            });
          });
          res.on("error", () => (file.destroy(), fail(new OutboundError("NETWORK", "connection error"))));
          return;
        }
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size <= maxBytes) return void chunks.push(c);
          if (!opts.truncate) return fail(new OutboundError("TOO_LARGE", "response too large"));
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
          req.destroy();
        });
        res.on("end", () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
        });
        res.on("error", () => fail(new OutboundError("NETWORK", "connection error")));
      },
    );
    const timer = setTimeout(() => fail(new OutboundError("TIMEOUT", "request timed out")), Math.max(1, deadline - Date.now()));
    req.on("error", () => fail(new OutboundError("NETWORK", "connection error")));
    const stop = () => fail(new OutboundError("TIMEOUT", "stopped"));
    if (opts.signal?.aborted) return stop();
    opts.signal?.addEventListener("abort", stop, { once: true });
    req.end(opts.body);
  });
}
