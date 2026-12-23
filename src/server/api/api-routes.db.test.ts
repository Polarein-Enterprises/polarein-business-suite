/*
 * 7.7 phase 9b: contract tests for the /api/v1 routes, calling the route handlers with Request objects. Scope, mode, idempotency, hidden
 * fields, refused structure operations, other workspaces, attribution. Own workspaces "ZZ api-routes*", deleted at the end. The collab
 * server is replaced by an in-memory doc (no network). Run alone: pnpm exec tsx --env-file=.env --test src/server/api/api-routes.db.test.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { apiCallLog, apiTokens, databaseProps, files, pageOrigins, pages, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/${m}`) as T;
const Y = req("yjs") as typeof import("yjs"); // the same copy the app code loads
const jar: Record<string, string> = {};
const appended: { pageId: string; blocks: unknown[] }[] = [];
const docs = new Map<string, import("yjs").Doc>();
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: (n: string) => (jar[n] === undefined ? undefined : { name: n, value: jar[n] }) }), headers: async () => new Headers() });
stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
// The collab server, in memory: threads written through BlockNote's store land in page_docs like collab would store them.
stub(`${process.cwd()}/src/server/live-doc.ts`, {
  changeLiveDoc: async (pageId: string, _n: string, fn: (d: import("yjs").Doc) => unknown) => {
    const { db } = load<typeof import("../db/index")>("src/server/db/index.ts");
    const { pageDocs } = await import("../db/schema");
    let d = docs.get(pageId);
    if (!d) docs.set(pageId, (d = new Y.Doc()));
    const out = await fn(d);
    const state = Y.encodeStateAsUpdate(d);
    await db.insert(pageDocs).values({ pageId, state: Buffer.from(state) as never }).onConflictDoUpdate({ target: pageDocs.pageId, set: { state: Buffer.from(state) as never } });
    return out;
  },
});
const realAppend = req(`${process.cwd()}/src/server/collab-append.ts`);
stub(`${process.cwd()}/src/server/collab-append.ts`, { ...realAppend, appendBlocks: async (pageId: string, blocks: unknown[]) => void appended.push({ pageId, blocks }), withDoc: async (_id: string, edit: (d: import("yjs").Doc) => void) => edit(new Y.Doc()) });

test("api routes", { skip, timeout: 180_000 }, async () => {
  const { db } = load<typeof import("../db/index")>("src/server/db/index.ts");
  const T0 = load<typeof import("../api-token-actions")>("src/server/api-token-actions.ts");
  // A token is created by an admin for themself; a test that wants a member's token reassigns it afterwards (as the app does).
  const T = { ...T0, createApiToken: async (input: Parameters<typeof T0.createApiToken>[0]) => {
    const { ownerId, ...rest } = input;
    const made = await T0.createApiToken(rest);
    if (ownerId) await T0.reassignApiToken(made.id, ownerId);
    return made;
  } };
  const route = (p: string) => req(`${process.cwd()}/src/app/api/v1/${p}/route.ts`) as Record<string, (r: Request, c?: unknown) => Promise<Response>>;
  const postgres = (await import("postgres")).default;
  const saved = { ...process.env };
  const uploads = mkdtempSync(path.join(tmpdir(), "pbs-api-"));
  const tag = Date.now();
  const [W] = await db.insert(workspaces).values({ name: "ZZ api-routes" }).returning();
  const [W2] = await db.insert(workspaces).values({ name: "ZZ api-routes other" }).returning();
  const person = (name: string, role: "owner" | "admin" | "member" | "guest", ws = W.id) => db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
  const as = (u: { email: string }) => Object.assign(process.env, { PBS_DEV_AUTOLOGIN: "1", PBS_DEV_USER_EMAIL: u.email });
  let n = 0;
  const call = async (method: string, p: string, o: { token?: string | null; body?: unknown; headers?: Record<string, string>; form?: FormData } = {}) => {
    const [dir, id] = p.split("?")[0].replace(/^\/api\/v1\//, "").split("/").reduce<[string[], string | undefined]>((acc, seg) => (/^[0-9a-f-]{36}$/.test(seg) ? [[...acc[0], "[id]"], seg] : [[...acc[0], seg], acc[1]]), [[], undefined]);
    const request = new Request(`http://localhost${p}`, {
      method,
      headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), "x-forwarded-for": `10.8.${tag % 250}.${++n % 250}`, ...o.headers },
      body: o.form ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
    });
    const h = route(dir.join("/"))[method];
    const res = await h(request, { params: Promise.resolve({ id }) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
  };
  const errCode = (r: { json: { error?: { code: string } } | null }) => r.json?.error?.code;
  try {
    process.env.TRUST_PROXY = "true";
    process.env.UPLOAD_DIR = uploads;
    delete process.env.PBS_PLAIN_HTTP;
    const root = await person("root", "owner");
    const adm = await person("adm", "admin");
    const mem = await person("mem", "member");
    const gst = await person("gst", "guest");
    const other = await person("oth", "owner", W2.id);
    const [ts] = await db.insert(teamspaces).values({ workspaceId: W.id, name: `ZZ r ${tag}`, visibility: "open", createdBy: root.id }).returning();
    await db.insert(teamspaceMembers).values([{ teamspaceId: ts.id, userId: root.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: mem.id, sidebarPosition: "a1" }, { teamspaceId: ts.id, userId: adm.id, sidebarPosition: "a2" }]);
    const mkPage = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: W.id, teamspaceId: ts.id, title: "ZZ", position: "a0", createdBy: root.id, ...v }).returning().then((r) => r[0]);
    const tbl = await mkPage({ title: "ZZ routes table", kind: "database" });
    const tbl2 = await mkPage({ title: "ZZ routes other table", kind: "database" });
    const [fNotes, fSecret, fStage] = await db.insert(databaseProps).values([
      { databasePageId: tbl.id, name: "Notes", type: "text", position: "a0" },
      { databasePageId: tbl.id, name: "Secret", type: "text", position: "a1", hiddenFrom: ["member"] },
      { databasePageId: tbl.id, name: "Stage", type: "select", position: "a2", options: [{ id: "s1", name: "Open", color: "blue" }] },
    ]).returning();
    const seeded = await mkPage({ title: "ZZ seeded row", parentId: tbl.id, props: { [fNotes.id]: "visible", [fSecret.id]: "TOP-SECRET" } });
    const standalone = await mkPage({ title: "ZZ standalone" });
    const foreign = await db.insert(pages).values({ workspaceId: W2.id, ownerId: other.id, title: "ZZ foreign", position: "a0", createdBy: other.id }).returning().then((r) => r[0]);

    as(adm);
    const rw = await T.createApiToken({ name: "rw table", mode: "write", scopes: [{ type: "table", id: tbl.id }], ownerId: mem.id });
    const ro = await T.createApiToken({ name: "ro table", mode: "read", scopes: [{ type: "table", id: tbl.id }], ownerId: mem.id });
    const tsw = await T.createApiToken({ name: "rw space", mode: "write", scopes: [{ type: "teamspace", id: ts.id }], ownerId: mem.id });
    const tsAdmin = await T.createApiToken({ name: "admin owned", mode: "read", scopes: [{ type: "teamspace", id: ts.id }] }); // owner: adm, runs as Member
    await assert.rejects(() => T.createApiToken({ name: "g", mode: "read", scopes: [{ type: "table", id: tbl.id }], ownerId: gst.id }), /guest can't own/, "a guest-owned token is impossible");

    // ---- the gate and the shape of every answer ----
    let r = await call("GET", "/api/v1/me");
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("cache-control"), "no-store");
    r = await call("DELETE", "/api/v1/rows/" + seeded.id);
    assert.equal(r.status, 401, "a missing method is still behind the gate");
    r = await call("GET", "/api/v1/me", { token: ro.token });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.json.user.id, mem.id);
    r = await call("GET", "/api/v1/me", { token: tsAdmin.token });
    assert.equal(r.json.user.id, adm.id);

    // ---- reads: scope, hidden fields ----
    r = await call("GET", "/api/v1/tables", { token: ro.token });
    assert.deepEqual(r.json.items.map((t: { id: string }) => t.id), [tbl.id], "only the table in scope");
    r = await call("GET", `/api/v1/tables/${tbl2.id}`, { token: ro.token });
    assert.equal(r.status, 404, "another table is not found, not forbidden");
    r = await call("GET", `/api/v1/pages/${foreign.id}`, { token: tsw.token });
    assert.equal(r.status, 404, "another workspace's id");
    r = await call("GET", `/api/v1/pages/${standalone.id}`, { token: ro.token });
    assert.equal(r.status, 404, "a page outside the table scope");
    r = await call("GET", `/api/v1/pages/${standalone.id}`, { token: tsw.token });
    assert.equal(r.status, 200);
    r = await call("GET", `/api/v1/tables/${tbl.id}`, { token: ro.token });
    assert.deepEqual(r.json.fields.map((f: { name: string }) => f.name), ["Notes", "Stage"], "hidden field is not listed");
    for (const tok of [ro.token, tsAdmin.token]) {
      r = await call("GET", `/api/v1/tables/${tbl.id}/rows`, { token: tok });
      assert.equal(r.status, 200);
      assert.equal(r.text.includes("TOP-SECRET"), false, "no hidden value in rows");
      assert.equal(r.json.items[0].properties[fNotes.id], "visible");
      r = await call("GET", `/api/v1/rows/${seeded.id}`, { token: tok });
      assert.equal(r.text.includes("TOP-SECRET"), false, "no hidden value in a row");
    }
    r = await call("GET", `/api/v1/tables/${tbl.id}/rows?limit=1&cursor=` + "0".repeat(8) + "-0000-0000-0000-000000000000", { token: ro.token });
    assert.equal(r.status, 422);
    r = await call("GET", `/api/v1/rows/${tbl.id}`, { token: ro.token });
    assert.equal(r.status, 404, "a table is not a row");

    // ---- writes: read token, validation, idempotency, attribution ----
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: ro.token, body: { title: "x" } });
    assert.equal(r.status, 403);
    assert.equal(errCode(r), "FORBIDDEN");
    r = await call("POST", `/api/v1/tables/${tbl2.id}/rows`, { token: rw.token, body: { title: "x" } });
    assert.equal(r.status, 404);
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body: { title: "x", extra: 1 } });
    assert.equal(r.status, 422);
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body: { title: "x", properties: { [fSecret.id]: "no" } } });
    assert.equal(r.status, 422, "a hidden field can't be written");
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, tbl.id))).length, 1, "nothing was created by the refused write");
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body: "x".repeat(2_000_000) });
    assert.equal(r.status, 413, "body cap");
    const key = "idem-key-" + tag;
    const body = { title: "ZZ from API", properties: { [fNotes.id]: "hello" } };
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body, headers: { "idempotency-key": key } });
    assert.equal(r.status, 201);
    const rowId = r.json.id;
    const again = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body, headers: { "idempotency-key": key } });
    assert.equal(again.status, 201);
    assert.equal(again.json.id, rowId, "replay returns the first answer");
    assert.equal(again.headers.get("idempotent-replay"), "true");
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, tbl.id))).length, 2, "one row, not two");
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body: { title: "different" }, headers: { "idempotency-key": key } });
    assert.equal(r.status, 422);
    assert.equal(errCode(r), "IDEMPOTENCY_MISMATCH");
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token: rw.token, body, headers: { "idempotency-key": "short" } });
    assert.equal(r.status, 422);
    const [origin] = await db.select().from(pageOrigins).where(eq(pageOrigins.pageId, rowId));
    assert.deepEqual([origin.source, origin.sourceId], ["api", rw.id], "attribution: source api and the token");
    r = await call("GET", `/api/v1/rows/${rowId}`, { token: ro.token });
    assert.equal(r.json.title, "ZZ from API");
    assert.equal(r.json.properties[fNotes.id], "hello");
    r = await call("PATCH", `/api/v1/rows/${rowId}`, { token: rw.token, body: { properties: { [fNotes.id]: "changed" } } });
    assert.equal(r.status, 200);
    r = await call("PATCH", `/api/v1/rows/${rowId}`, { token: rw.token, body: {} });
    assert.equal(r.status, 422);
    r = await call("PATCH", `/api/v1/rows/${rowId}`, { token: ro.token, body: { title: "z" } });
    assert.equal(r.status, 403);
    r = await call("GET", `/api/v1/rows/${rowId}`, { token: ro.token });
    assert.equal(r.json.properties[fNotes.id], "changed");

    // ---- structure operations are refused ----
    for (const [m, p] of [["DELETE", `/api/v1/rows/${rowId}`], ["PUT", `/api/v1/rows/${rowId}`], ["PATCH", `/api/v1/tables/${tbl.id}`], ["DELETE", `/api/v1/tables/${tbl.id}`], ["PATCH", `/api/v1/pages/${standalone.id}`], ["DELETE", `/api/v1/pages/${standalone.id}`], ["DELETE", `/api/v1/fields/${fStage.id}/options`], ["PATCH", `/api/v1/tables/${tbl.id}/fields`], ["DELETE", `/api/v1/files/${tbl.id}`]] as const) {
      r = await call(m, p, { token: tsw.token });
      assert.equal(r.status, 405, `${m} ${p}`);
      assert.equal(errCode(r), "METHOD_NOT_ALLOWED");
      assert.ok(r.headers.get("allow"));
    }
    assert.ok((await db.select().from(pages).where(eq(pages.id, rowId)))[0].deletedAt === null);

    // ---- fields and options ----
    r = await call("POST", `/api/v1/tables/${tbl.id}/fields`, { token: rw.token, body: { name: "ZZ Amount", type: "number" } });
    assert.equal(r.status, 201);
    r = await call("POST", `/api/v1/tables/${tbl.id}/fields`, { token: rw.token, body: { name: "bad", type: "formula" } });
    assert.equal(r.status, 422, "only plain field types");
    r = await call("POST", `/api/v1/fields/${fStage.id}/options`, { token: rw.token, body: { name: "Done", color: "green" } });
    assert.equal(r.status, 201);
    assert.equal((await db.select().from(databaseProps).where(eq(databaseProps.id, fStage.id)))[0].options.some((o) => o.name === "Done"), true);
    r = await call("POST", `/api/v1/fields/${fStage.id}/options`, { token: rw.token, body: { name: "done" } });
    assert.equal(r.status, 409);
    r = await call("POST", `/api/v1/fields/${fNotes.id}/options`, { token: rw.token, body: { name: "x" } });
    assert.equal(r.status, 422);
    r = await call("POST", `/api/v1/fields/${fStage.id}/options`, { token: ro.token, body: { name: "x" } });
    assert.equal(r.status, 403);
    r = await call("POST", `/api/v1/fields/${fStage.id}/options`, { token: tsw.token, body: { name: "Later" } });
    assert.equal(r.status, 201, "a teamspace scope reaches the table's fields");

    // ---- pages, blocks, threads ----
    r = await call("POST", "/api/v1/pages", { token: rw.token, body: { title: "ZZ new", teamspaceId: ts.id } });
    assert.equal(r.status, 404, "a table token can't make pages in the teamspace");
    r = await call("POST", "/api/v1/pages", { token: tsw.token, body: { title: "ZZ new" } });
    assert.equal(r.status, 422, "say where");
    r = await call("POST", "/api/v1/pages", { token: tsw.token, body: { title: "ZZ new page", teamspaceId: ts.id } });
    assert.equal(r.status, 201);
    const pageId = r.json.id;
    assert.deepEqual((await db.select().from(pageOrigins).where(eq(pageOrigins.pageId, pageId))).map((o) => [o.source, o.sourceId]), [["api", tsw.id]]);
    r = await call("POST", `/api/v1/pages/${pageId}/blocks`, { token: tsw.token, body: { blocks: [{ type: "heading", text: "Hi", level: 2 }, { type: "paragraph", text: "body", href: "javascript:alert(1)" }] } });
    assert.equal(r.status, 422, "no links through the API");
    r = await call("POST", `/api/v1/pages/${pageId}/blocks`, { token: tsw.token, body: { blocks: [{ type: "heading", text: "Hi", level: 2 }, { type: "checkListItem", text: "do", checked: false }] } });
    assert.equal(r.status, 201);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].pageId, pageId);
    r = await call("POST", `/api/v1/pages/${pageId}/blocks`, { token: ro.token, body: { blocks: [{ type: "divider" }] } });
    assert.ok([403, 404].includes(r.status));
    r = await call("POST", `/api/v1/pages/${pageId}/threads`, { token: tsw.token, body: { text: "First line\nsecond" } });
    assert.equal(r.status, 201, r.text);
    const threadId = r.json.id;
    assert.ok(threadId);
    r = await call("POST", `/api/v1/threads/${threadId}/comments`, { token: tsw.token, body: { pageId, text: "A reply" } });
    assert.equal(r.status, 201, r.text);
    r = await call("POST", `/api/v1/threads/${crypto.randomUUID()}/comments`, { token: tsw.token, body: { pageId, text: "x" } });
    assert.equal(r.status, 404);
    r = await call("POST", `/api/v1/threads/${threadId}/comments`, { token: tsw.token, body: { pageId: foreign.id, text: "x" } });
    assert.equal(r.status, 404, "another workspace's page");
    r = await call("GET", `/api/v1/pages/${pageId}/threads`, { token: tsAdmin.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.items[0].comments.length, 2);
    assert.equal(r.json.items[0].comments[0].text, "First line\nsecond");

    // ---- files ----
    const form = () => {
      const f = new FormData();
      f.set("file", new File([new TextEncoder().encode("hello file")], "ZZ note.txt", { type: "text/plain" }));
      f.set("pageId", pageId);
      return f;
    };
    r = await call("POST", "/api/v1/files", { token: tsAdmin.token, form: form() });
    assert.equal(r.status, 403, "a read token can't upload");
    r = await call("POST", "/api/v1/files", { token: rw.token, form: form() });
    assert.equal(r.status, 404, "page outside the token's table");
    r = await call("POST", "/api/v1/files", { token: tsw.token, form: form(), headers: { "idempotency-key": "file-key-" + tag } });
    assert.equal(r.status, 201, r.text);
    const fileId = r.json.id;
    r = await call("GET", `/api/v1/files/${fileId}`, { token: tsAdmin.token });
    assert.equal(r.status, 200);
    assert.equal(r.text, "hello file");
    assert.equal(r.headers.get("cache-control"), "no-store");
    r = await call("GET", `/api/v1/files/${fileId}`, { token: ro.token });
    assert.equal(r.status, 404, "file on a page outside the token's table");
    const noPage = new FormData();
    noPage.set("file", new File(["x"], "a.txt"));
    r = await call("POST", "/api/v1/files", { token: tsw.token, form: noPage });
    assert.equal(r.status, 404, "no page means nothing in scope");

    // ---- search ----
    r = await call("GET", "/api/v1/search", { token: tsw.token });
    assert.equal(r.status, 422);
    r = await call("GET", "/api/v1/search?q=ZZ%20from", { token: tsw.token });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json.items));
    assert.equal(r.text.includes("TOP-SECRET"), false);

    // ---- the call log: every call, no bodies ----
    const log = await db.select().from(apiCallLog).where(eq(apiCallLog.workspaceId, W.id));
    assert.ok(log.some((l) => l.operation === "createRow" && l.statusCode === 201 && l.isWrite && l.idempotencyKey === key));
    assert.ok(log.some((l) => l.statusCode === 403 && l.errorCode === "FORBIDDEN"));
    assert.ok(log.some((l) => l.statusCode === 405));
    assert.equal(JSON.stringify(log).includes("TOP-SECRET") || JSON.stringify(log).includes("hello file"), false);
  } finally {
    Object.keys(process.env).forEach((k) => !(k in saved) && delete process.env[k]);
    Object.assign(process.env, saved);
    rmSync(uploads, { recursive: true, force: true });
    const pg = postgres(process.env.DATABASE_URL!, { max: 1 });
    for (const w of [W.id, W2.id]) {
      await pg`update pages set parent_id = null where workspace_id = ${w}`;
      const tokenIds = (await db.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.workspaceId, w))).map((t) => t.id);
      if (tokenIds.length) await pg`delete from api_idempotency where token_id = any(${tokenIds})`;
      await pg`delete from page_origins where page_id in (select id from pages where workspace_id = ${w})`;
      await pg`delete from search_documents where workspace_id = ${w}`.catch(() => {});
      await db.delete(apiCallLog).where(eq(apiCallLog.workspaceId, w));
      await db.delete(apiTokens).where(eq(apiTokens.workspaceId, w));
      await db.delete(files).where(eq(files.workspaceId, w));
      await db.delete(pages).where(eq(pages.workspaceId, w));
      await db.delete(teamspaces).where(eq(teamspaces.workspaceId, w));
      await purgeAuditLog(db, [w]);
      await db.delete(users).where(eq(users.workspaceId, w));
    }
    await db.delete(workspaces).where(inArray(workspaces.id, [W.id, W2.id]));
    await pg.end();
  }
});
