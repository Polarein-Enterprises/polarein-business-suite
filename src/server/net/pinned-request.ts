/*
 * One outbound HTTPS request that cannot be turned on PBS's own network (7.7 SN-6, SN-17): the name is resolved once, every
 * address it returns must be public, and the socket connects to one of those validated addresses (SNI and Host keep the
 * original name), so a second DNS answer cannot rebind it. Redirects are refused, the time and the body size are capped.
 * `deps` exists for tests (loopback server, fake DNS); production callers pass none.
 */
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { checkPublicUrl, isPublicIp, type UrlCheck } from "../../lib/net/public-host";

export class OutboundError extends Error {
  constructor(readonly code: "BLOCKED" | "REDIRECT" | "TIMEOUT" | "TOO_LARGE" | "NETWORK", message: string) {
    super(message);
  }
}

export type PinnedOptions = { method?: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs?: number; maxBytes?: number; signal?: AbortSignal };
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
  let addrs: string[];
  try {
    addrs = await (deps.resolve ?? defaultResolve)(chk.hostname);
  } catch {
    throw new OutboundError("NETWORK", "host did not resolve");
  }
  // Every address must pass, not just the one used: a mixed answer is how rebinding tricks are staged.
  if (!addrs.length || !addrs.every(isPublic)) throw new OutboundError("BLOCKED", "resolves to a private or reserved address");
  const ip = addrs[0];
  const { timeoutMs = 10_000, maxBytes = 1_000_000 } = opts;
  const mod = deps.transport === "http" ? http : https;

  return new Promise<PinnedResponse>((resolve, reject) => {
    let done = false;
    const fail = (e: OutboundError) => {
      if (done) return;
      done = true;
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
          return fail(new OutboundError("REDIRECT", "redirects are not followed"));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) return fail(new OutboundError("TOO_LARGE", "response too large"));
          chunks.push(c);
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
    const timer = setTimeout(() => fail(new OutboundError("TIMEOUT", "request timed out")), timeoutMs);
    req.on("error", () => fail(new OutboundError("NETWORK", "connection error")));
    const stop = () => fail(new OutboundError("TIMEOUT", "stopped"));
    if (opts.signal?.aborted) return stop();
    opts.signal?.addEventListener("abort", stop, { once: true });
    req.end(opts.body);
  });
}
