/*
 * 7.7 SN-12 MCP endpoint against Postgres, with raw JSON-RPC requests sent to the route handler in-process (no network, no Claude).
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/mcp/mcp-endpoint.db.test.ts. Workspaces "ZZ search A/B" (test-world), purged at the end.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { generateToken, hashToken, MCP_TOKEN_PREFIX } from "@/lib/api/token";
import { apiCallLog, mcpGrants, mcpOauthClients, pages, platformSettings } from "../db/schema";
import { makeWorld } from "../search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const ORIGIN = "https://pbs.example";
process.env.APP_URL = ORIGIN;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
// The app's session module needs cookies; here "who is signed in" is what withActor says, exactly as for a real /mcp request.
const { currentActor } = req(`${process.cwd()}/src/server/api/actor.ts`) as typeof import("../api/actor");
const sessionFile = `${process.cwd()}/src/server/session.ts`;
req.cache[sessionFile] = { id: sessionFile, filename: sessionFile, loaded: true, exports: { getCurrentUser: async () => currentActor(), getSignedInUser: async () => currentActor() } } as never;

test("MCP endpoint: tools by scope, gates, hidden fields, origin, logging, allowlist", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  const { db } = w;
  const route = req(`${process.cwd()}/src/app/mcp/route.ts`) as typeof import("../../app/mcp/route");
  const tools = req(`${process.cwd()}/src/server/mcp/tools.ts`) as typeof import("./tools");
  const clientId = `mcpc_zz${Date.now()}`;
  try {
    await db.insert(mcpOauthClients).values({ clientId, clientName: "ZZ client", redirectUris: ["https://claude.example/cb"] });
    const flags = (mcpEnabled: boolean, mcpAllowWrite = true) => db.insert(platformSettings).values({ workspaceId: w.A.id, mcpEnabled, mcpAllowWrite }).onConflictDoUpdate({ target: platformSettings.workspaceId, set: { mcpEnabled, mcpAllowWrite } });
    await flags(true);
    const grant = async (userId: string, scopes: ("read" | "write")[], over: Partial<typeof mcpGrants.$inferInsert> = {}) => {
      const t = generateToken(MCP_TOKEN_PREFIX);
      await db.insert(mcpGrants).values({ workspaceId: w.A.id, userId, clientId, scopes, status: "active", accessHash: t.hash, accessExpiresAt: new Date(Date.now() + 3_600_000), ...over });
      return t.token;
    };
    const rpc = async (token: string | null, method: string, params: unknown = {}, headers: Record<string, string> = {}) => {
      const r = await route.POST(new Request("http://localhost:3100/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }));
      return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
    };
    const call = (token: string, name: string, args: unknown = {}) => rpc(token, "tools/call", { name, arguments: args });
    const names = async (token: string) => ((await rpc(token, "tools/list")).body.result.tools as { name: string }[]).map((t) => t.name).sort();
    const data = (r: Awaited<ReturnType<typeof call>>) => JSON.parse(r.body.result.content[0].text);

    // fixtures: a table with a visible and a hidden column
    const table = await w.mk({ title: "ZZ MCP Table", kind: "database" });
    const notes = await w.prop(table.id, "Notes", "text");
    const secret = await w.prop(table.id, "Rate", "text", { hiddenFrom: ["member", "guest"] });
    const row = await w.mk({ title: "ZZ MCP row", parentId: table.id, props: { [notes.id]: "marigold", [secret.id]: "salaryxyz" } });

    const readTok = await grant(w.member.id, ["read"]);
    const writeTok = await grant(w.member.id, ["read", "write"]);
    const adminTok = await grant(w.admin.id, ["read"]);

    // 1. tools by scope, and the allowlist
    assert.deepEqual(await names(readTok), [...tools.READ_TOOL_NAMES].sort());
    const all = await names(writeTok);
    assert.deepEqual(all, ["add_comment", "add_field_option", "append_to_page", "create_field", "create_page", "create_row", "get_page", "get_row", "get_table", "list_tables", "query_rows", "search", "update_row", "whoami"]);
    assert.equal(tools.READ_TOOL_NAMES.length, 7);
    assert.equal(tools.WRITE_TOOL_NAMES.length, 7);
    assert.ok(!all.some((n) => /delete|remove|rename|move|share|restore|trash|permission|view/.test(n)), "no destructive tool exists");
    assert.ok((await call(readTok, "create_row", { table_id: table.id })).body.error || (await call(readTok, "create_row", { table_id: table.id })).body.result?.isError, "a read-only grant can't call a write tool");
    await flags(true, false);
    assert.deepEqual(await names(writeTok), [...tools.READ_TOOL_NAMES].sort(), "Admin turned changes off");
    await flags(true, true);

    // 2. 401s carry the metadata address
    for (const t of [null, "garbage", `${MCP_TOKEN_PREFIX}${"a".repeat(43)}`]) {
      const r = await rpc(t, "tools/list");
      assert.equal(r.status, 401);
      assert.equal(r.headers.get("www-authenticate"), `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
      assert.equal(r.headers.get("cache-control"), "no-store");
    }
    assert.equal((await rpc(await grant(w.member.id, ["read"], { accessExpiresAt: new Date(Date.now() - 1000) }), "tools/list")).status, 401, "expired");
    assert.equal((await rpc(await grant(w.member.id, ["read"], { status: "revoked" }), "tools/list")).status, 401, "revoked");
    assert.equal((await rpc(await grant(w.guest.id, ["read"]), "tools/list")).status, 401, "a guest is refused");
    await flags(false);
    const off = await rpc(readTok, "tools/list");
    assert.equal(off.status, 401);
    assert.match(off.body.error.message, /switched off/);
    await flags(true);
    assert.equal((await rpc(readTok, "tools/list")).status, 200);

    // 3. origin, method, protocol version
    assert.equal((await rpc(readTok, "tools/list", {}, { origin: "https://evil.example" })).status, 403);
    assert.equal((await rpc(readTok, "tools/list", {}, { origin: ORIGIN })).status, 200);
    assert.equal((await rpc(readTok, "tools/list", {}, { "mcp-protocol-version": "1999-01-01" })).status, 400);
    assert.equal((await route.GET()).status, 405);

    // 4. reads as the person; hidden fields never appear, not even for an admin's grant
    for (const tok of [readTok, adminTok]) {
      const t = data(await call(tok, "get_table", { table_id: table.id }));
      assert.deepEqual(t.columns.map((c: { name: string }) => c.name), ["Notes"]);
      const q = await call(tok, "query_rows", { table_id: table.id });
      assert.ok(!q.body.result.content[0].text.includes("salaryxyz"));
      assert.ok(q.body.result.content[0].text.includes("marigold"));
      assert.ok(!(await call(tok, "get_row", { row_id: row.id })).body.result.content[0].text.includes("salaryxyz"));
    }
    assert.equal(data(await call(readTok, "whoami")).can_make_changes, false);
    assert.equal((await call(readTok, "get_table", { table_id: w.bOwner.id })).body.result.isError, true, "another firm's id is not found");

    // 5. writes run as the person, through the app's own actions
    const made = data(await call(writeTok, "create_row", { table_id: table.id, title: "ZZ made by MCP", values: { [notes.id]: "hello" } }));
    const rows = data(await call(writeTok, "query_rows", { table_id: table.id, title_contains: "made by mcp" }));
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].id, made.row_id);
    assert.equal(rows.rows[0].values[notes.id], "hello");
    await call(writeTok, "update_row", { row_id: made.row_id, values: { [notes.id]: "changed" } });
    assert.equal(data(await call(writeTok, "query_rows", { table_id: table.id, where: { [notes.id]: "changed" } })).rows.length, 1);
    assert.equal((await call(writeTok, "update_row", { row_id: made.row_id, values: { [secret.id]: "x" } })).body.result.isError, true, "a hidden column can't be written");
    const field = data(await call(writeTok, "create_field", { table_id: table.id, name: "ZZ Kind", type: "select" }));
    const fieldId = field.field.id ?? field.field;
    const opt = data(await call(writeTok, "add_field_option", { field_id: fieldId, name: "Alpha" }));
    assert.ok(opt.option_id);
    assert.equal(data(await call(writeTok, "add_field_option", { field_id: fieldId, name: "alpha" })).existed, true);

    // 5b. each write tool accepts only the kind of target it is for
    const plain = await w.mk({ title: "ZZ plain page", body: undefined });
    const dash = await w.mk({ title: "ZZ dash", kind: "dashboard" });
    const trashed = await w.mk({ title: "ZZ trashed", deletedAt: new Date() });
    const trashedRow = await w.mk({ title: "ZZ trashed row", parentId: table.id, deletedAt: new Date() });
    const refused = async (name: string, args: unknown, why: string) => assert.equal((await call(writeTok, name, args)).body.result.isError, true, why);
    await refused("update_row", { row_id: plain.id, title: "ZZ hijacked" }, "update_row can't retitle an ordinary page");
    await refused("update_row", { row_id: table.id, title: "ZZ hijacked" }, "nor a table");
    await refused("update_row", { row_id: trashedRow.id, title: "ZZ hijacked" }, "nor a trashed row");
    assert.equal((await db.select().from(pages).where(eq(pages.id, plain.id)))[0].title, "ZZ plain page");
    assert.equal(data(await call(writeTok, "update_row", { row_id: row.id, title: "ZZ MCP row 2" })).updated, true, "a live row still works");
    await refused("create_page", { title: "ZZ x", parent_id: table.id }, "create_page can't make a row");
    await refused("create_page", { title: "ZZ x", parent_id: trashed.id }, "nor a page inside Trash");
    await refused("append_to_page", { page_id: table.id, blocks: [{ type: "paragraph", text: "x" }] }, "append_to_page: not a table");
    await refused("append_to_page", { page_id: dash.id, blocks: [{ type: "paragraph", text: "x" }] }, "nor a dashboard");
    await refused("append_to_page", { page_id: trashed.id, blocks: [{ type: "paragraph", text: "x" }] }, "nor Trash");
    await refused("add_comment", { page_id: trashed.id, text: "x" }, "add_comment: not Trash");
    await refused("create_row", { table_id: plain.id }, "create_row: only a table");
    await refused("create_field", { table_id: plain.id, name: "ZZ f", type: "text" }, "create_field: only a table");
    await refused("add_field_option", { field_id: randomUUID(), name: "x" }, "add_field_option: only a real column");

    // 5c. failed sign-ins are counted per address, as /api/v1 does (a working connector is never slowed by them)
    const trust = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = "true";
    try {
      const ip = `10.77.${Date.now() % 250}.${Math.floor(Math.random() * 250)}`;
      const codes: number[] = [];
      for (let i = 0; i < 32; i++) codes.push((await rpc("garbage", "tools/list", {}, { "x-forwarded-for": ip })).status);
      assert.equal(codes[0], 401);
      assert.equal(codes[31], 429, "too many failed attempts from one address");
      assert.equal((await rpc(readTok, "tools/list", {}, { "x-forwarded-for": ip })).status, 200, "a valid token from the same address still works");
    } finally {
      if (trust === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = trust;
    }

    // 6. every call is logged, without arguments or content
    const log = await db.select().from(apiCallLog).where(inArray(apiCallLog.workspaceId, [w.A.id]));
    const mcp = log.filter((l) => l.source === "mcp");
    assert.ok(mcp.some((l) => l.operation === "create_row" && l.isWrite && l.grantId && l.userId === w.member.id));
    assert.ok(mcp.some((l) => l.operation === "query_rows" && !l.isWrite && l.targetIds.length));
    const blob = JSON.stringify(mcp);
    for (const secretText of ["marigold", "salaryxyz", "hello", "changed", "made by MCP", "Alpha"]) assert.ok(!blob.includes(secretText), `the log holds no "${secretText}"`);
  } finally {
    await db.delete(apiCallLog).where(inArray(apiCallLog.workspaceId, [w.A.id, w.B.id]));
    await db.delete(mcpGrants).where(inArray(mcpGrants.workspaceId, [w.A.id, w.B.id]));
    await db.delete(mcpOauthClients).where(inArray(mcpOauthClients.clientId, [clientId]));
    await db.delete(platformSettings).where(inArray(platformSettings.workspaceId, [w.A.id, w.B.id]));
    await w.cleanup();
  }
});
