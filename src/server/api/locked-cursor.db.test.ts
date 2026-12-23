/*
 * Review round 6, P3 and P4: a locked page's body is not written through the REST API or MCP, and the row cursor survives rows
 * that change, stop matching or are deleted. Own workspaces "ZZ search A/B" (test-world). No collab server: a write that gets
 * past the checks ends in "couldn't be reached". Run alone: pnpm exec tsx --env-file=.env --test src/server/api/locked-cursor.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { generateToken, MCP_TOKEN_PREFIX } from "@/lib/api/token";
import { apiCallLog, apiTokens, mcpGrants, mcpOauthClients, pages, platformSettings } from "../db/schema";
import { as, makeWorld } from "../search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
process.env.APP_URL = "https://pbs.example";
process.env.COLLAB_INTERNAL_URL = "ws://127.0.0.1:9";
process.env.COLLAB_APPEND_TIMEOUT_MS = "300";
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const { currentActor } = req(`${process.cwd()}/src/server/api/actor.ts`) as typeof import("./actor");
let signedIn: unknown = null;
const sessionFile = `${process.cwd()}/src/server/session.ts`;
req.cache[sessionFile] = { id: sessionFile, filename: sessionFile, loaded: true, exports: { getCurrentUser: async () => currentActor() ?? signedIn, getSignedInUser: async () => currentActor() ?? signedIn } } as never;

test("locked pages and the row cursor", { skip, timeout: 180_000 }, async () => {
  const w = await makeWorld();
  const { db } = w;
  const T = req(`${process.cwd()}/src/server/api-token-actions.ts`) as typeof import("../api-token-actions");
  const route = (p: string) => req(`${process.cwd()}/src/app/api/v1/${p}/route.ts`) as Record<string, (r: Request, c?: unknown) => Promise<Response>>;
  const mcp = req(`${process.cwd()}/src/app/mcp/route.ts`) as typeof import("../../app/mcp/route");
  const clientId = `mcpc_zz${Date.now()}`;
  let n = 0;
  try {
    as(w.admin); signedIn = w.admin;
    const { token } = await T.createApiToken({ name: "ZZ r6", mode: "write", scopes: [{ type: "teamspace", id: w.home.id }], expiresInDays: null, rateLimitPerMin: 600 });
    const call = async (method: string, path: string, body?: unknown) => {
      const url = new URL(`http://localhost${path}`);
      const parts = url.pathname.replace("/api/v1/", "").split("/");
      const id = parts.find((p) => /^[0-9a-f-]{36}$/.test(p));
      const request = new Request(url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}), "x-forwarded-for": `10.8.0.${++n % 250}` }, body: body ? JSON.stringify(body) : undefined });
      const res = await route(parts.map((p) => (p === id ? "[id]" : p)).join("/"))[method](request, { params: Promise.resolve({ id }) });
      const text = await res.text();
      return { status: res.status, text, json: text ? JSON.parse(text) : null };
    };

    // ---- P3: a locked page ----
    await db.insert(mcpOauthClients).values({ clientId, clientName: "ZZ client", redirectUris: ["https://claude.example/cb"] });
    await db.insert(platformSettings).values({ workspaceId: w.A.id, mcpEnabled: true, mcpAllowWrite: true });
    const t = generateToken(MCP_TOKEN_PREFIX);
    await db.insert(mcpGrants).values({ workspaceId: w.A.id, userId: w.member.id, clientId, scopes: ["read", "write"], status: "active", accessHash: t.hash, accessExpiresAt: new Date(Date.now() + 3_600_000) });
    const tool = async (name: string, args: unknown) => {
      const r = await mcp.POST(new Request("http://localhost:3100/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${t.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }));
      const j = (await r.json()) as { result?: { isError?: boolean; content: { text: string }[] } };
      return { error: Boolean(j.result?.isError), text: j.result?.content[0].text ?? "" };
    };
    const blocks = [{ type: "paragraph", text: "ZZ" }];
    const locked = await w.mk({ title: "ZZ locked", pageOptions: { locked: true } });
    const open = await w.mk({ title: "ZZ open" });

    let r = await call("POST", `/api/v1/pages/${locked.id}/blocks`, { blocks });
    assert.deepEqual([r.status, r.json.error.message], [403, "This page is locked."], r.text);
    r = await call("PUT", `/api/v1/pages/${locked.id}/blocks`, { blocks, baseVersion: "x" });
    assert.deepEqual([r.status, r.json.error.message], [403, "This page is locked."], r.text);
    const m = await tool("append_to_page", { page_id: locked.id, blocks });
    assert.ok(m.error && m.text.includes("This page is locked."), m.text);
    r = await call("POST", `/api/v1/pages/${open.id}/blocks`, { blocks });
    assert.equal(r.status, 409, "an open page goes on to the collab server");

    // The lock is on the page's body, as on screen: a locked row page's cells (title column included) and comments stay open.
    const tbl = await w.mk({ title: "ZZ rows", kind: "database" });
    const num = await w.prop(tbl.id, "N", "number");
    const lockedRow = await w.mk({ title: "ZZ row", parentId: tbl.id, pageOptions: { locked: true } });
    r = await call("PATCH", `/api/v1/rows/${lockedRow.id}`, { title: "ZZ row renamed", properties: { N: 2 } });
    assert.equal(r.status, 200, r.text);
    r = await call("POST", `/api/v1/pages/${lockedRow.id}/blocks`, { blocks });
    assert.equal(r.status, 403, "but its body is locked");

    // ---- P4: the cursor ----
    const table = await w.mk({ title: "ZZ cursor", kind: "database" });
    const N = await w.prop(table.id, "N", "number", { position: "a1" });
    const S = await w.prop(table.id, "S", "text", { position: "a2" });
    const reset = async (values: (i: number) => Record<string, unknown>, count = 12) => {
      await db.delete(pages).where(eq(pages.parentId, table.id));
      const made = [];
      // Rows 3 and 4 share a position: ties must still be walked once.
      for (let i = 0; i < count; i++) made.push(await w.mk({ title: `ZZ ${String(i).padStart(2, "0")}`, parentId: table.id, position: `a${String(i === 4 ? 3 : i).padStart(2, "0")}`, props: values(i) }));
      return made.map((p) => p.id);
    };
    const get = async (q: Record<string, string>) => {
      const res = await call("GET", `/api/v1/tables/${table.id}/rows?${new URLSearchParams(q)}`);
      assert.equal(res.status, 200, res.text);
      return { ids: (res.json.items as { id: string }[]).map((x) => x.id), next: res.json.nextCursor as string | null };
    };
    const walk = async (q: Record<string, string>, afterFirst?: (first: string[]) => Promise<unknown>) => {
      let page = await get(q);
      await afterFirst?.(page.ids);
      const all = [...page.ids];
      while (page.next) all.push(...(page = await get({ ...q, cursor: page.next })).ids);
      return all;
    };
    const filtered = { filter: JSON.stringify({ op: "and", children: [{ propId: "N", op: "eq", value: 1 }] }), limit: "5" };
    const setN = (ids: string[], v: number) => db.update(pages).set({ props: sql`${pages.props} || ${JSON.stringify({ [N.id]: v })}::jsonb` }).where(inArray(pages.id, ids));
    const trash = (ids: string[]) => db.update(pages).set({ deletedAt: new Date() }).where(inArray(pages.id, ids));
    const sorted = (ids: string[]) => [...ids].sort();

    // Rows already returned stop matching (the sync loop).
    let ids = await reset(() => ({ [N.id]: 1 }));
    let got = await walk(filtered, (first) => setN(first, 2));
    assert.deepEqual(sorted(got), sorted(ids), "all 12, once each");
    // The last row read is deleted, sorted and unsorted.
    for (const sort of [{}, { sort: JSON.stringify([{ propId: "S", dir: "desc" }]) }] as Record<string, string>[]) {
      ids = await reset((i) => ({ [N.id]: 1, ...(i % 4 === 3 ? {} : { [S.id]: `s${i % 3}` }) }));
      const before = await walk({ ...filtered, ...sort });
      got = await walk({ ...filtered, ...sort }, (first) => trash([first[4]]));
      assert.deepEqual(got, before, `the same order, the deleted row only in the page already read ${sort.sort ?? ""}`);
    }
    // The cursor row's own sort value changes: paging goes on from where it was.
    ids = await reset((i) => ({ [N.id]: i }));
    const bySort = { sort: JSON.stringify([{ propId: "N", dir: "asc" }]), limit: "5" };
    got = await walk(bySort, (first) => setN([first[4]], 100));
    assert.deepEqual(got, [...ids, ids[4]], "moved later, so seen again; nothing skipped");
    ids = await reset((i) => ({ [N.id]: i }));
    got = await walk(bySort, (first) => setN([first[4]], -1));
    assert.deepEqual(got, ids, "moved earlier: not repeated");
    // Long text in the sort column: the cursor stays short and exact, also when the cursor row stops matching.
    const long = (i: number) => "x".repeat(5000) + String(20 - i).padStart(2, "0");
    ids = await reset((i) => ({ [N.id]: 1, [S.id]: long(i) }));
    const byText = { ...filtered, sort: JSON.stringify([{ propId: "S", dir: "asc" }]) };
    assert.ok((await get(byText)).next!.length < 1000);
    got = await walk(byText, (first) => setN([first[4]], 2));
    assert.deepEqual(got, [...ids].reverse());
    // MCP query_rows: the same cursor, so a row that stops matching skips nothing; an offset from an open connection still works.
    ids = await reset(() => ({ [N.id]: 1 }));
    const query = async (args: Record<string, unknown>) => {
      const m = await tool("query_rows", { table_id: table.id, where: { [N.id]: 1 }, limit: 5, ...args });
      if (m.error) return { error: m.text, ids: [] as string[], next: null };
      const j = JSON.parse(m.text) as { rows: { id: string }[]; next_cursor: string | null };
      return { error: "", ids: j.rows.map((x) => x.id), next: j.next_cursor };
    };
    let page = await query({});
    assert.deepEqual((await query({ cursor: "5" })).ids, ids.slice(5, 10), "an offset still works");
    await setN(page.ids, 2);
    const seen = [...page.ids];
    while (page.next) seen.push(...(page = await query({ cursor: page.next })).ids);
    assert.deepEqual(sorted(seen), sorted(ids), "all 12, once each");
    assert.match((await query({ cursor: "nonsense" })).error, /cursor isn't valid/);

    // A cursor from another sort, or garbage, is refused.
    for (const cursor of ["nonsense", (await get(bySort)).next!]) {
      r = await call("GET", `/api/v1/tables/${table.id}/rows?${new URLSearchParams({ cursor })}`);
      assert.equal(r.status, 422, r.text);
    }
  } finally {
    await db.delete(apiCallLog).where(eq(apiCallLog.workspaceId, w.A.id));
    await db.delete(apiTokens).where(eq(apiTokens.workspaceId, w.A.id));
    await db.delete(mcpGrants).where(eq(mcpGrants.workspaceId, w.A.id));
    await db.delete(mcpOauthClients).where(eq(mcpOauthClients.clientId, clientId));
    await db.delete(platformSettings).where(eq(platformSettings.workspaceId, w.A.id));
    await w.cleanup();
  }
});
