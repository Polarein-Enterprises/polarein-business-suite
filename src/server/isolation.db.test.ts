/*
 * 7.8 GP-1: can someone in one organisation read or change anything belonging to another? Nothing in the database separates them
 * (plan §9 Q1), so this is the proof. Every entry point (test-support/isolation-cases.ts; completeness: isolation-coverage.test.ts)
 * is called as an owner of organisation A with organisation B's ids, once all B's and once per id swapped into an A call, both by
 * someone who is only in A and by someone who is in A and B with A active. After every call B's rows are compared, the answer is
 * searched for B's text and ids, and A's rows and documents for B's ids. The same call then runs inside a third organisation C to
 * show it is well formed. A change to B counts when the same call does it again to a second, untouched B. Run alone: pnpm exec tsx --env-file=.env --test src/server/isolation.db.test.ts
 * ISOLATION_REPORT=<file> writes what every call answered; ISOLATION_ONLY=<regex> runs some cases.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { gunzipSync, inflateRawSync } from "node:zlib";
import type * as YT from "yjs";
import { ALL_CASES, ACTION_CASES, MCP_CASES, PAGE_CASES, ROUTE_CASES, V1_CASES, type Case, type Req } from "./test-support/isolation-cases";
import { clearLimits, marker, parkJobs, purgeWorlds, seedWorld, snapshot, type Code, type Ids, type World } from "./test-support/isolation-world";
import { FOLDER, fakeDrive } from "./google/_fake-drive";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  // Some app modules keep a timer alive once imported; the verdict is in by now.
  setTimeout(() => process.exit(), 5000).unref();
});
const skip = !process.env.DATABASE_URL;

const STORED = /: stored B's [0-9a-f-]{36} in A's rows$/;
const DOC = /: wrote a document with B's ids: /;
/**
 * Leaks found by this suite and not yet fixed (each needs its own reviewed change). Only findings matching `is` are excused, so a
 * new kind of finding on the same entry point still fails; an entry that no longer reproduces fails until it is removed.
 */
const KNOWN_LEAKS: Record<string, { why: string; is: RegExp }> = {
  "src/server/meeting-actions#sendActionItems": { why: "MEDIUM, writes B: the failure handler sets send_error on any organisation's action item by id (meetings/summary.ts, no meeting_id in the where)", is: /changed B's rows: -meeting_action_items\t/ },
  "src/server/meeting-actions#confirmActionItems": { why: "MEDIUM, writes B and reads a name: same unscoped send_error update (meetings/tasks.ts), and an assignee of another organisation is named in the refusal", is: /changed B's rows: -meeting_action_items\t|: read B: ZZQB in |: stored B's ZZQB in A's rows$/ },
  "src/server/component-actions#addComponentRow": { why: "low: a person cell accepts another organisation's user id (stored, never resolved)", is: STORED },
  "src/server/dashboard-actions#addDashboardWidget": { why: "low: a widget keeps another organisation's view or table id (stored, masked when read)", is: STORED },
  "src/server/database-actions#updateProp": { why: "low: a rollup keeps another organisation's column id as its target (stored, never resolved)", is: STORED },
  "src/server/form-actions#updateDatabaseForm": { why: "low: a form keeps another organisation's column id as a field (stored, never asked)", is: STORED },
  "src/server/meeting-actions#createMeetingTemplate": { why: "low: a meeting template keeps another organisation's task destination id (stored, filtered when used)", is: STORED },
  "src/server/share-actions#commentOp": { why: "low: a comment keeps a mention of another organisation's user id (stored, no notification)", is: DOC },
};

const root = process.cwd();
const req = createRequire(`${root}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith("/") ? id : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const jar: Record<string, string> = {};
/** What was written to live documents during the current call: page id and the text written. */
let docWrites: string[] = [];
// The app loads yjs through require; a second (ESM) copy would break its type checks.
const Y = createRequire(`${process.cwd()}/src/server/x.ts`)("yjs") as typeof YT;
const docs = new Map<string, YT.Doc>();
const readDoc = (d: YT.Doc) => JSON.stringify([d.getXmlFragment("document-store").toString(), d.getMap("threads").toJSON()]);

function stubs() {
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
        const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("./db");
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
function text(value: unknown): string {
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
async function call(key: string, args: unknown[], tokens: Ids): Promise<Out | null> {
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
function build(cs: Case, pick: (k: string) => World) {
  const used = new Set<string>();
  const owner = new Set<World>();
  const o = new Proxy({} as Ids, { get: (_t, k: string) => { used.add(k); const w = pick(k); owner.add(w); assert.ok(k in w.o || k === "tsPrivatePage", `no id called ${k}`); return w.o[k]; } });
  const t = new Proxy({} as World["emails"] & { M: string }, { get: (_t, k: string) => { const w = pick(k); return k === "M" ? w.M : w.emails[k as keyof World["emails"]]; } });
  const args = cs.args(o, t);
  return { args, used: [...used] };
}

const SECRETS = ["linkToken", "formToken", "invitationToken"];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

test("no organisation can read or change another's data", { skip, timeout: 3_600_000 }, async (t) => {
  for (const k of Object.keys(process.env)) if (/^(VAPID|NEXT_PUBLIC_VAPID|VEXA|NOTETAKER|GOOGLE|ANTHROPIC|SENTRY|NEXT_PUBLIC_SENTRY|RECKON|TRUST_PROXY|SMTP)/.test(k)) delete process.env[k];
  const uploads = mkdtempSync(path.join(tmpdir(), "pbs-iso-"));
  Object.assign(process.env, { APP_SECRET: "zz-isolation-test-secret-0123456789abcdef", APP_URL: "http://localhost:3100", UPLOAD_DIR: uploads, PBS_DEV_AUTOLOGIN: "1", NEXT_PUBLIC_COLLAB_URL: "ws://127.0.0.1:9", COLLAB_URL: "ws://127.0.0.1:9", COLLAB_PORT: "9" });
  // No outside call leaves this process: every fetch is answered by the in-memory Drive (which answers 400 to anything else).
  const drive = fakeDrive();
  for (const code of ["A", "B", "C"]) {
    drive.add({ id: `folder${code}001`, name: `${marker(code as Code)} google folder`, mimeType: FOLDER, acl: [`tok-${code}`] });
    drive.add({ id: `file${code}0001`, name: `${marker(code as Code)} google file`, parents: [`folder${code}001`], acl: [`tok-${code}`] });
  }
  globalThis.fetch = drive.fetch;
  Object.assign(process.env, { GOOGLE_CLIENT_ID: "zz-test-client", GOOGLE_CLIENT_SECRET: "zz-test-secret" });
  stubs();
  const { db } = req(`${root}/src/server/db/index.ts`) as typeof import("./db");

  const worlds: World[] = [];
  const made: string[] = [];
  const leaks = new Map<string, string[]>();
  const badControls: string[] = [];
  const report: Record<string, string[]> = {};
  const note = (key: string, line: string) => (report[key] ??= []).push(line);
  const only = process.env.ISOLATION_ONLY ? new RegExp(process.env.ISOLATION_ONLY) : null;
  let calls = 0;
  const skipped: string[] = [];
  try {
    // A run that was killed left its organisations behind; an hour is far longer than any run.
    const stale = (await db.$client`select id from workspaces where name like 'ZZ ZZQ_ org' and created_at < now() - interval '1 hour'`) as unknown as { id: string }[];
    await purgeWorlds(db, stale.map((w) => w.id));
    const dual = `zz-both-${Date.now()}@example.com`;
    for (const code of ["A", "B", "C"] as Code[]) worlds.push(await seedWorld(db, code, dual, uploads, made));
    const [A, B, C] = worlds;
    let bRows = await snapshot(db, B.o);
    const bIds = new Set(bRows.join("\n").match(UUID) ?? []);
    for (const v of Object.values(A.o)) assert.ok(!bIds.has(v), "A and B share an id");
    const bNeedles = [marker("B"), ...Object.values(B.emails).filter((e) => e !== dual), B.o.linkToken, B.o.formToken, B.o.invitationToken];
    const inA = (rows: string[]) => new Set(rows.filter((r) => !r.startsWith("api_call_log\t")).flatMap((r) => [...(r.match(UUID) ?? []).filter((id) => bIds.has(id)), ...bNeedles.filter((n) => r.includes(n))]));
    let aPlanted = inA(await snapshot(db, A.o));
    assert.deepEqual([...aPlanted], [], "A starts with nothing of B's");

    const session = (w: World, who: "owner" | "solo" | "guest") => {
      for (const k of Object.keys(jar)) delete jar[k];
      jar.pbs_ws = w.o.ws;
      process.env.PBS_DEV_USER_EMAIL = w.emails[who];
      docWrites = [];
      docs.clear(); // each call starts from what is stored, so one finding is not reported again by the next
    };
    // Between calls: forget this suite's own rate-limit windows and leave no queued work behind.
    const unlimit = async () => {
      const ids = worlds.map((w) => w.o.ws);
      await clearLimits(db, ids, worlds.flatMap((w) => Object.values(w.emails)));
      await parkJobs(db, ids);
    };

    /* 1. Attacks. */
    const cases = Object.entries(ALL_CASES).filter(([k]) => !only || only.test(k));
    // Ids of B already reported as stored in A: later answers from A showing them are that same leak, not a new one.
    for (const who of ["solo", "owner"] as const) {
      for (const [key, cs] of cases) {
        if (who === "owner" && (cs.dualOk || cs.as)) continue;
        const ids = build(cs, () => B).used.filter((k) => k in B.o);
        const variants: [string, (k: string) => World][] = [["all B", () => B]];
        if (ids.length > 1) for (const one of ids) variants.push([`A with B's ${one}`, (k) => (k === one ? B : A)]);
        for (const [label, pick] of variants) {
          if (cs.link && ids.some((k) => SECRETS.includes(k) && pick(k) === B)) continue;
          session(A, cs.as ?? who);
          await unlimit();
          const { args } = build(cs, pick);
          const out = await call(key, args, A.o);
          if (!out) { skipped.push(key); break; }
          calls++;
          const found: string[] = [];
          const after = await snapshot(db, B.o);
          let wrote = after.join("\n") !== bRows.join("\n");
          if (wrote) {
            // A worker of another process on this database (a dev server, another test's sweep) can touch B's rows mid-call. A write
            // the call makes happens again against an untouched B; anything else does not.
            const again = await seedWorld(db, "B", dual, uploads, made);
            worlds.push(again);
            const before = await snapshot(db, again.o);
            const written_ = docWrites;
            session(A, cs.as ?? who);
            await unlimit();
            await call(key, build(cs, (k) => (pick(k) === B ? again : pick(k))).args, A.o);
            docWrites = written_;
            wrote = (await snapshot(db, again.o)).join("\n") !== before.join("\n");
            if (!wrote) {
              note(key, `${who} ${label}: B's rows changed once and not on repeat (another process)`);
              bRows = after;
            }
          }
          if (wrote) {
            const was = new Set(bRows), is = new Set(after);
            found.push(`changed B's rows: -${bRows.filter((r) => !is.has(r)).map((r) => r.slice(0, 160)).join(" | -")} +${after.filter((r) => !was.has(r)).map((r) => r.slice(0, 160)).join(" | +")}`);
            bRows = after;
            for (const id of after.join("\n").match(UUID) ?? []) bIds.add(id);
          }
          // What the caller typed may be echoed back; anything else of B's in the answer was read from B.
          const sent = `${text(args)} ${args.map((a) => (a instanceof FormData ? text([...a]) : "")).join(" ")}`;
          let answer = out.text;
          for (const v of new Set([...ids.map((k) => B.o[k]), B.emails.member, B.o.ws])) if (v && sent.includes(v)) answer = answer.split(v).join("«sent»");
          const read = [...new Set([...bNeedles.filter((n) => answer.includes(n)), ...(answer.match(UUID) ?? []).filter((id) => bIds.has(id) && !aPlanted.has(id))])];
          if (read.length) {
            const at = answer.indexOf(read[0]);
            found.push(`read B: ${read.slice(0, 4).join(", ")} in …${answer.slice(Math.max(0, at - 120), at + 120)}…`);
          }
          const aNow = inA(await snapshot(db, A.o));
          const planted = [...aNow].filter((x) => !aPlanted.has(x));
          if (planted.length && !cs.echoes) found.push(`stored B's ${planted.join(", ")} in A's rows`);
          aPlanted = aNow;
          const written = docWrites.filter((w) => bNeedles.some((n) => w.includes(n)) || (w.match(UUID) ?? []).some((id) => bIds.has(id)));
          if (written.length) found.push(`wrote a document with B's ids: ${written[0].slice(0, 200)}`);
          note(key, `${who} ${label}: ${out.ok ? "OK " : "no "} ${out.detail}`);
          if (/too many|rate limit/i.test(out.detail)) badControls.push(`${key} (${who}, ${label}): rate limited, proves nothing`);
          if (found.length) leaks.set(key, [...(leaks.get(key) ?? []), ...found.map((f) => `${who === "solo" ? "person only in A" : "person in A and B"}, ${label}: ${f}`)]);
        }
      }
    }

    /* 2. Controls: the same calls with an organisation's own ids must work. One that fails in C is tried once more in an untouched
     * organisation, since an earlier control may have deleted or changed what it needs. */
    let controls = 0;
    const control = async (w: World, key: string, cs: Case) => {
      session(w, cs.as ?? "owner");
      await unlimit();
      const out = await call(key, build(cs, () => w).args, w.o);
      if (out) note(key, `control: ${out.ok ? "OK " : "no "} ${out.detail}`);
      return out;
    };
    for (const [key, cs] of cases) {
      let out = await control(C, key, cs);
      if (!out) continue;
      controls++;
      if (out.ok || cs.noControl) continue;
      const fresh = await seedWorld(db, "C", `zz-both-c-${Date.now()}-${worlds.length}@example.com`, uploads, made);
      worlds.push(fresh);
      out = (await control(fresh, key, cs))!;
      if (!out.ok) badControls.push(`${key}: ${out.detail}`);
    }
    t.diagnostic(`${Object.keys(ALL_CASES).length} cases (${Object.keys(ACTION_CASES).length} actions, ${Object.keys(ROUTE_CASES).length} routes, ${Object.keys(V1_CASES).length} v1, ${Object.keys(MCP_CASES).length} MCP tools, ${Object.keys(PAGE_CASES).length} pages); ${calls} attacking calls, ${controls} controls, ${Object.values(ALL_CASES).filter((c) => c.noControl).length} without a control`);
    if (skipped.length) t.diagnostic(`not on this branch yet: ${[...new Set(skipped)].join(", ")}`);
  } finally {
    if (process.env.ISOLATION_REPORT) writeFileSync(process.env.ISOLATION_REPORT, JSON.stringify({ leaks: Object.fromEntries(leaks), badControls, report }, null, 1));
    await purgeWorlds(db, made, worlds.map((w) => w.o.clientId));
    rmSync(uploads, { recursive: true, force: true });
  }

  const fresh: Record<string, string[]> = {};
  for (const [key, found] of leaks) {
    const rest = found.filter((f) => !KNOWN_LEAKS[key]?.is.test(f));
    if (rest.length) fresh[key] = rest;
  }
  const ran = Object.entries(KNOWN_LEAKS).filter(([k]) => !only || only.test(k));
  for (const [key, known] of ran) await t.test(`KNOWN LEAK ${key}: ${known.why}`, { todo: true }, () => assert.fail((leaks.get(key) ?? []).join("\n")));
  assert.deepEqual(fresh, {}, "one organisation reached another");
  assert.deepEqual(ran.map(([k]) => k).filter((k) => !leaks.has(k)), [], "fixed: remove from KNOWN_LEAKS");
  assert.deepEqual(badControls, [], "calls that fail with their own ids, so their refusal of B's ids proves nothing");
});
