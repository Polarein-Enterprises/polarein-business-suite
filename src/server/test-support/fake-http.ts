/* A local stand-in for an outside service (not a test itself). `deps` points pinnedRequest at it: nothing leaves the machine. */
import http from "node:http";
import type { PinnedDeps } from "../net/pinned-request";

export type Got = { method: string; path: string; headers: http.IncomingHttpHeaders; body: string; /** The body as sent, for encrypted ones. */ raw: Buffer };
export type Answer = { status?: number; body?: unknown; delayMs?: number; headers?: Record<string, string>; /** Sent as it is (bytes), instead of `body`. */ raw?: Buffer };

export async function fakeHttp(answer: (got: Got) => Answer | Promise<Answer>) {
  const calls: Got[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const got = { method: req.method!, path: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString("utf8"), raw: Buffer.concat(chunks) };
      calls.push(got);
      const a = await answer(got);
      if (a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs).unref());
      res.writeHead(a.status ?? 200, { "content-type": "application/json", ...a.headers });
      res.end(a.raw ? a.raw : typeof a.body === "string" ? a.body : JSON.stringify(a.body ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const deps: PinnedDeps = {
    transport: "http",
    resolve: async () => ["127.0.0.1"],
    isPublic: () => true,
    checkUrl: (raw) => {
      const url = new URL(raw);
      url.port = String(port);
      return { ok: true, url, hostname: url.hostname } as ReturnType<NonNullable<PinnedDeps["checkUrl"]>>;
    },
  };
  return { calls, deps, port, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}
