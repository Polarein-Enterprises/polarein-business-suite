/*
 * What the two entry-point suites share (isolation.db.test.ts and guest-sweep.db.test.ts): the Next stubs, and calling any case
 * of isolation-cases.ts as the current session. No app code is imported at load: stubs() first, then call().
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { gunzipSync, inflateRawSync } from "node:zlib";
import type * as YT from "yjs";
import { MCP_CASES, ROUTE_CASES, V1_CASES, type Case, type Req } from "./isolation-cases";
import type { Ids, World } from "./isolation-world";

export const root = process.cwd();
export const req = createRequire(`${root}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith("/") ? id : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
export const jar: Record<string, string> = {};
/** What was written to live documents during the current call: page id and the text written. */
export let docWrites: string[] = [];
export const setDocWrites = (w: string[]) => void (docWrites = w);
// The app loads yjs through require; a second (ESM) copy would break its type checks.
const Y = createRequire(`${process.cwd()}/src/server/x.ts`)("yjs") as typeof YT;
export const docs = new Map<string, YT.Doc>();
const readDoc = (d: YT.Doc) => JSON.stringify([d.getXmlFragment("document-store").toString(), d.getMap("threads").toJSON()]);

export function stubs() {
  req.extensions[".css"] = () => {};
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, refresh: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", {
    cookies: async () => ({
      get: (n: string) => (jar[n] === undefined ? undefined : { name: n, value: jar[n] }),
      set: (n: string | { name: string; value: string }, v?: string) => void (typeof n === "string" ? (jar[n] = v!) : (jar[n.name] = n.value)),
      delete: (n: string) => void delete jar[n],
      getAll: () => Object.entries(jar).map(([name, value]) => ({ name, value })),
      has: (n: string) => jar[n] !== undefined,
    }),
    headers: async () => new Headers({ host: "localhost:3100", origin: "http://localhost:3100" }),
  });
  stub("next/navigation", {
    redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
    permanentRedirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
    notFound: () => { throw new Error("NOT_FOUND"); },
    forbidden: () => { throw new Error("FORBIDDEN"); },
    useRouter: () => ({}), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useParams: () => ({}),
  });
  stub("next-intl/server", { getTranslations: async () => Object.assign((k: string) => k, { rich: (k: string) => k }), getLocale: async () => "en", getMessages: async () => ({}), getFormatter: async () => ({ dateTime: String, number: String }), getTimeZone: async () => "Asia/Kolkata", getNow: async () => new Date(), getRequestConfig: (f: unknown) => f });
  const server = req("next/server") as Record<string, unknown>;
  stub("next/server", { ...server, after: () => {}, connection: async () => {} });
  stub(`${root}/src/server/live-doc.ts`, {
    changeLiveDoc: async (pageId: string, _n: string, fn: (d: YT.Doc) => unknown) => {
      let d = docs.get(pageId);
      if (!d) {
        docs.set(pageId, (d = new Y.Doc()));
        const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("../db");
        const [row] = (await db.$client`select state from page_docs where page_id = ${pageId}`) as unknown as { state: Uint8Array }[];
        if (row) Y.applyUpdate(d, row.state);
      }
      const before = readDoc(d);
      const out = await fn(d);
      if (readDoc(d) !== before) docWrites.push(`${pageId} ${readDoc(d)}`);
      return out;
    },
    FRAGMENT: "document-store",
    replaceBody: () => {},
  });
  const append = req(`${root}/src/server/collab-append.ts`) as Record<string, unknown>;
  stub(`${root}/src/server/collab-append.ts`, Object.fromEntries(Object.entries(append).map(([k, v]) => [k, typeof v === "function" && /^(append|restore|replace|write|insert|set)/.test(k) ? async (...a: unknown[]) => void docWrites.push(JSON.stringify(a)) : v])));
}

/** Everything a value holds, as text: what a browser would be sent. */
export function text(value: unknown): string {
  const seen = new WeakSet<object>();
  return (
    JSON.stringify(value, (_k, v) => {
      if (typeof v === "bigint") return String(v);
      if (typeof v !== "object" || v === null) return v;
      if (v instanceof Uint8Array) return Buffer.from(v).toString("latin1");
      if (seen.has(v)) return undefined;
      seen.add(v);
      if (v instanceof Map) return [...v];
      if (v instanceof Set) return [...v];
      return v;
    }) ?? ""
  );
}

/** Response bytes as searchable text, unpacking the zip and gzip downloads. */
function bytesText(b: Buffer): string {
  if (b[0] === 0x1f && b[1] === 0x8b) return gunzipSync(b).toString("utf8");
  if (b[0] !== 0x50 || b[1] !== 0x4b) return b.toString("utf8");
  let out = b.toString("latin1");
  for (let i = 0; (i = b.indexOf("PK\x03\x04", i, "latin1")) >= 0; i += 4) {
    const method = b.readUInt16LE(i + 8), size = b.readUInt32LE(i + 18), start = i + 30 + b.readUInt16LE(i + 26) + b.readUInt16LE(i + 28);
    if (method === 8) try { out += inflateRawSync(b.subarray(start, size ? start + size : undefined)).toString("utf8"); } catch {}
  }
  return out;
}

async function body(res: Response) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  const stream = res.headers.get("content-type")?.includes("event-stream");
  for (let size = 0; size < 4_000_000; ) {
    const r = await Promise.race([reader.read(), new Promise<null>((ok) => setTimeout(ok, stream ? 250 : 10_000, null).unref())]);
    if (!r || r.done) break;
    chunks.push(r.value);
    size += r.value.length;
  }
  await reader.cancel().catch(() => {});
  return bytesText(Buffer.concat(chunks));
}

/** A server component tree as text: props of every element, with async (server) components run. */
async function tree(node: unknown, depth = 0): Promise<string> {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (Array.isArray(node)) return (await Promise.all(node.map((n) => tree(n, depth)))).join(" ");
  if (typeof node !== "object") return String(node);
  const el = node as { $$typeof?: symbol; type?: unknown; props?: Record<string, unknown> };
  if (!el.$$typeof) return text(node);
  const props = el.props ?? {};
  if (depth < 12 && typeof el.type === "function" && el.type.constructor.name === "AsyncFunction") return tree(await (el.type as (p: unknown) => Promise<unknown>)(props), depth + 1);
  const parts = await Promise.all(Object.entries(props).map(async ([k, v]) => (k === "children" || (v as { $$typeof?: symbol } | null)?.$$typeof ? tree(v, depth + 1) : text(v))));
  return parts.join(" ");
}

type Out = { ok: boolean; text: string; detail: string };
const load = (file: string) => {
  for (const ext of [".ts", ".tsx"]) {
    try {
      return req(`${root}/${file}${ext}`) as Record<string, unknown>;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND" || !(e as Error).message.includes(`${file}${ext}`)) throw e;
    }
  }
  return null;
};

function request(r: Req & { method?: string }, token?: string) {
  const headers: Record<string, string> = { host: "localhost:3100", origin: "http://localhost:3100", ...r.headers };
  if (token) headers.authorization = `Bearer ${token}`;
  let data: BodyInit | undefined = r.body;
  if (r.json !== undefined) {
    data = JSON.stringify(r.json);
    headers["content-type"] = "application/json";
  }
  if (r.form) {
    const f = new FormData();
    for (const [k, v] of Object.entries(r.form)) if (Array.isArray(v)) f.set(k, new File([v[1]], v[0], { type: v[2] })); else if (v) f.set(k, v);
    data = f;
  }
  return new Request(`http://localhost:3100${r.path}`, { method: r.method, headers, body: r.method === "GET" ? undefined : data });
}

/** Calls one entry point as the current session, with these arguments. `tokens` are the caller's own API and MCP tokens. */
export function call(key: string, args: unknown[], tokens: Ids): Promise<Out | null> {
  // With PBS_RLS=1 each call gets what a web request gets: a holder that sees nothing until the app says whose it is.
  const { inRequest } = req(`${root}/src/server/db/tenant.ts`) as typeof import("../db/tenant");
  return inRequest(() => answer(key, args, tokens));
}

async function answer(key: string, args: unknown[], tokens: Ids): Promise<Out | null> {
  const [file, name] = key.split("#");
  try {
    if (key in MCP_CASES) {
      const route = load("src/app/mcp/route")!;
      const res = await (route.POST as (r: Request) => Promise<Response>)(request({ method: "POST", path: "/mcp", headers: { accept: "application/json, text/event-stream" }, json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args[0] } } }, tokens.mcpSecret));
      const t = await body(res);
      const json = JSON.parse(t.startsWith("{") ? t : (/^data: (.*)$/m.exec(t)?.[1] ?? "{}")) as { error?: unknown; result?: { isError?: boolean } };
      return { ok: res.status < 400 && !json.error && !json.result?.isError, text: t, detail: `${res.status} ${t.slice(0, 200)}` };
    }
    const mod = load(file);
    if (!mod) return null;
    if (name === "page") {
      const page = mod.default as (p: unknown) => Promise<unknown>;
      const t = await tree(await page({ params: Promise.resolve(args[0]), searchParams: Promise.resolve({}) }));
      return { ok: true, text: t, detail: "rendered" };
    }
    const fn = mod[name] as (...a: unknown[]) => Promise<unknown>;
    assert.equal(typeof fn, "function", `${key} is not exported`);
    if (key in ROUTE_CASES || key in V1_CASES) {
      const [r, params] = args as [Req, Record<string, string>];
      const res = (await fn(request(r, key in V1_CASES ? tokens.apiSecret : undefined), { params: Promise.resolve(params) })) as Response;
      const t = await body(res);
      return { ok: res.status < 400, text: `${[...res.headers].join(" ")} ${t}`, detail: `${res.status} ${t.slice(0, 200)}` };
    }
    const out = await fn(...args);
    const refused = out === null || (typeof out === "object" && (out as { ok?: boolean }).ok === false);
    // saveShortcuts and friends answer nothing at all; that is success, not refusal.
    return { ok: !refused, text: text(out), detail: text(out).slice(0, 200) || "(nothing)" };
  } catch (e) {
    const err = e as Error & { cause?: Error };
    if (process.env.ISOLATION_DEBUG) console.log("DEBUG", key, err.stack);
    return { ok: false, text: `${err.message} ${err.cause?.message ?? ""}`, detail: `threw ${err.constructor.name}: ${err.message.slice(0, 200)}${err.cause ? ` / ${err.cause.message.slice(0, 120)}` : ""}` };
  }
}

/** The ids `make` reads, and its arguments built with `pick` choosing each id's organisation. */
export function build(cs: Case, pick: (k: string) => World) {
  const used = new Set<string>();
  const owner = new Set<World>();
  const o = new Proxy({} as Ids, { get: (_t, k: string) => { used.add(k); const w = pick(k); owner.add(w); assert.ok(k in w.o || k === "tsPrivatePage", `no id called ${k}`); return w.o[k]; } });
  const t = new Proxy({} as World["emails"] & { M: string }, { get: (_t, k: string) => { const w = pick(k); return k === "M" ? w.M : w.emails[k as keyof World["emails"]]; } });
  const args = cs.args(o, t);
  return { args, used: [...used] };
}

