/*
 * 7.7 SN-10/11 audit gaps (F10): openapi.json, property names, row filter/sort/search, replace blocks with baseVersion, the token
 * warning on rename/delete, and token expiry "Never", description and rate limit. Own workspaces "ZZ api-gaps*", deleted at the end.
 * The collab server is an in-memory doc (no network). Run alone: pnpm exec tsx --env-file=.env --test src/server/api/api-gaps.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { apiCallLog, apiTokens, databaseProps, pages, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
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
const liveDoc = (pageId: string) => docs.get(pageId) ?? docs.set(pageId, new Y.Doc()).get(pageId)!;
stub(`${process.cwd()}/src/server/collab-append.ts`, {
  ...realAppend,
  appendBlocks: async (pageId: string, blocks: unknown[], replace = false) => realAppend.appendToDoc(liveDoc(pageId), blocks, replace),
  withDoc: async (pageId: string, edit: (d: import("yjs").Doc) => void) => edit(liveDoc(pageId)),
});

test("api gaps", { skip, timeout: 180_000 }, async () => {
  const { db } = load<typeof import("../db/index")>("src/server/db/index.ts");
  const T = load<typeof import("../api-token-actions")>("src/server/api-token-actions.ts");
  const D = load<typeof import("../database-actions")>("src/server/database-actions.ts");
  const route = (p: string) => req(`${process.cwd()}/src/app/api/v1/${p}/route.ts`) as Record<string, (r: Request, c?: unknown) => Promise<Response>>;
  const postgres = (await import("postgres")).default;
  const saved = { ...process.env };
  const tag = Date.now();
  const [W] = await db.insert(workspaces).values({ name: "ZZ api-gaps" }).returning();
  const person = (name: string, role: "owner" | "admin" | "member") => db.insert(users).values({ workspaceId: W.id, email: `gap-${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
  const as = (u: { email: string }) => Object.assign(process.env, { PBS_DEV_AUTOLOGIN: "1", PBS_DEV_USER_EMAIL: u.email });
  let n = 0;
  const call = async (method: string, p: string, o: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}) => {
    const [dir, id] = p.split("?")[0].replace(/^\/api\/v1\//, "").split("/").reduce<[string[], string | undefined]>((acc, seg) => (/^[0-9a-f-]{36}$/.test(seg) ? [[...acc[0], "[id]"], seg] : [[...acc[0], seg], acc[1]]), [[], undefined]);
    const request = new Request(`http://localhost${p}`, {
      method,
      headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}), "x-forwarded-for": `10.9.${tag % 250}.${++n % 250}`, ...o.headers },
      body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
    });
    const res = await route(dir.join("/"))[method](request, { params: Promise.resolve({ id }) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
  };
  try {
    process.env.TRUST_PROXY = "true";
    delete process.env.PBS_PLAIN_HTTP;
    const root = await person("root", "owner");
    const mem = await person("mem", "member");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: W.id, name: `ZZ g ${tag}`, visibility: "open", createdBy: root.id }).returning();
    await db.insert(teamspaceMembers).values([{ teamspaceId: ts.id, userId: root.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: mem.id, sidebarPosition: "a1" }]);
    let pos = 0;
    const mkPage = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: W.id, teamspaceId: ts.id, title: "ZZ", position: `a${pos++}`, createdBy: root.id, ...v }).returning().then((r) => r[0]);
    const tbl = await mkPage({ title: "ZZ gap table", kind: "database" });
    const [fName, fAmount, fStage, fTags, fSecret, fDup1, fDup2] = await db.insert(databaseProps).values([
      { databasePageId: tbl.id, name: "Name", type: "title", position: "a0" },
      { databasePageId: tbl.id, name: "Amount", type: "number", position: "a1" },
      { databasePageId: tbl.id, name: "Status", type: "select", position: "a2", options: [{ id: "s1", name: "New", color: "blue" }, { id: "s2", name: "Done", color: "green" }] },
      { databasePageId: tbl.id, name: "Tags", type: "multi_select", position: "a3", options: [{ id: "t1", name: "Red", color: "red" }] },
      { databasePageId: tbl.id, name: "Secret", type: "text", position: "a4", hiddenFrom: ["member"] },
      { databasePageId: tbl.id, name: "Twin", type: "text", position: "a5" },
      { databasePageId: tbl.id, name: "Twin", type: "text", position: "a6" },
    ]).returning();
    await mkPage({ title: "ZZ alpha", parentId: tbl.id, props: { [fAmount.id]: 5, [fStage.id]: "s1", [fSecret.id]: "zebra" } });
    await mkPage({ title: "ZZ bravo", parentId: tbl.id, props: { [fAmount.id]: 9, [fStage.id]: "s2" } });
    await mkPage({ title: "ZZ charlie", parentId: tbl.id, props: { [fAmount.id]: 7, [fStage.id]: "s1" } });

    as(root);
    const made = await T.createApiToken({ name: "gap rw", mode: "write", scopes: [{ type: "teamspace", id: ts.id }], expiresInDays: null, description: "Website form", rateLimitPerMin: 600 });
    const token = made.token;
    const ro = await T.createApiToken({ name: "gap ro", mode: "read", scopes: [{ type: "table", id: tbl.id }] });

    // ---- expiry "Never", description, rate limit ----
    let [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, made.id));
    assert.deepEqual([row.expiresAt, row.description, row.rateLimitPerMin], [null, "Website form", 600]);
    await T.updateApiToken(made.id, { expiresInDays: 30 });
    assert.ok((await db.select().from(apiTokens).where(eq(apiTokens.id, made.id)))[0].expiresAt);
    await T.updateApiToken(made.id, { expiresInDays: null, description: null });
    [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, made.id));
    assert.deepEqual([row.expiresAt, row.description], [null, null]);
    await assert.rejects(() => T.updateApiToken(made.id, { description: "x".repeat(281) }));
    await assert.rejects(() => T.updateApiToken(made.id, { rateLimitPerMin: 601 }));

    // ---- openapi.json ----
    let r = await call("GET", "/api/v1/openapi.json");
    assert.equal(r.status, 401, "behind the same gate");
    r = await call("GET", "/api/v1/openapi.json", { token: ro.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.openapi, "3.1.0");
    assert.ok(r.json.paths["/pages/{id}/blocks"].put && r.json.paths["/pages/{id}/blocks"].post && r.json.paths["/openapi.json"].get);
    assert.equal(r.text.includes(token), false);

    // ---- writes by property name ----
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token, body: { properties: { Name: "ZZ named", Amount: 3, Status: "Done", Tags: ["Red"] } } });
    assert.equal(r.status, 201, r.text);
    const newId = r.json.id;
    let [p] = await db.select().from(pages).where(eq(pages.id, newId));
    assert.equal(p.title, "ZZ named");
    assert.deepEqual(p.props, { [fAmount.id]: 3, [fStage.id]: "s2", [fTags.id]: ["t1"] });
    r = await call("PATCH", `/api/v1/rows/${newId}`, { token, body: { properties: { Status: "s1", [fName.id]: "ZZ renamed" } } });
    assert.equal(r.status, 200, r.text);
    [p] = await db.select().from(pages).where(eq(pages.id, newId));
    assert.deepEqual([p.title, (p.props as Record<string, unknown>)[fStage.id]], ["ZZ renamed", "s1"]);
    const rowsNow = () => db.select().from(pages).where(eq(pages.parentId, tbl.id)).then((x) => x.filter((y) => !y.deletedAt).length);
    const before = await rowsNow();
    for (const [props, why] of [[{ Twin: "x" }, "duplicate name"], [{ amount: 1 }, "exact name only"], [{ Secret: "x" }, "hidden"], [{ Status: "Nope" }, "unknown option"], [{ Amount: 1, [fAmount.id]: 2 }, "same field twice"]] as const) {
      r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token, body: { properties: props } });
      assert.equal(r.status, 422, why);
    }
    r = await call("POST", `/api/v1/tables/${tbl.id}/rows`, { token, body: { properties: { Twin: "x" } } });
    assert.ok(r.json.error.message.includes(fDup1.id) && r.json.error.message.includes(fDup2.id), "duplicate names answer with the ids to use");
    assert.equal(await rowsNow(), before);

    // ---- filter, sort, search ----
    const q = async (params: Record<string, string | undefined>, t = ro.token) => call("GET", `/api/v1/tables/${tbl.id}/rows?${new URLSearchParams(params as Record<string, string>)}`, { token: t });
    const titles = (x: { json: { items: { title: string }[] } }) => x.json.items.map((i) => i.title);
    const isNew = JSON.stringify({ op: "and", children: [{ propId: "Status", op: "is", value: "New" }] });
    r = await q({ filter: isNew });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(titles(r), ["ZZ alpha", "ZZ charlie", "ZZ renamed"]);
    r = await q({ filter: isNew, sort: JSON.stringify([{ propId: fAmount.id, dir: "desc" }]), limit: "2" });
    assert.deepEqual(titles(r), ["ZZ charlie", "ZZ alpha"]);
    r = await q({ filter: isNew, sort: JSON.stringify([{ propId: "Amount", dir: "desc" }]), limit: "2", cursor: r.json.nextCursor });
    assert.deepEqual([titles(r), r.json.nextCursor], [["ZZ renamed"], null]);
    r = await q({ search: "bravo" });
    assert.deepEqual(titles(r), ["ZZ bravo"]);
    r = await q({ search: "done" });
    assert.deepEqual(titles(r), ["ZZ bravo"], "search reads option names");
    r = await q({ search: "zebra" });
    assert.deepEqual(titles(r), [], "a hidden value is never searched");
    assert.equal((await q({})).text.includes("zebra"), false);
    for (const bad of [
      { filter: JSON.stringify({ op: "and", children: [{ propId: "Secret", op: "contains", value: "z" }] }) },
      { filter: JSON.stringify({ op: "and", children: [{ propId: "Nope", op: "empty" }] }) },
      { filter: JSON.stringify({ op: "and", children: [{ propId: "Amount", op: "contains", value: "1" }] }) },
      { filter: JSON.stringify({ op: "and", children: [{ propId: "Amount", op: "gt", value: "abc" }] }) },
      { filter: JSON.stringify({ op: "and", children: [{ propId: "Status", op: "is" }] }) },
      { filter: "{" },
      { sort: JSON.stringify([{ propId: "Secret", dir: "asc" }]) },
      { search: "x".repeat(201) },
    ]) assert.equal((await q(bad)).status, 422, JSON.stringify(bad));

    // ---- replace blocks with baseVersion ----
    const page = await mkPage({ title: "ZZ gap page" });
    r = await call("GET", `/api/v1/pages/${page.id}`, { token });
    const v0 = r.json.version as string;
    assert.match(v0, /^[0-9a-f]{16}$/);
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token, body: { blocks: [{ type: "paragraph", text: "one" }], baseVersion: v0 } });
    assert.equal(r.status, 200, r.text);
    const v1 = r.json.version as string;
    assert.notEqual(v1, v0);
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token, body: { blocks: [{ type: "paragraph", text: "stale" }], baseVersion: v0 } });
    assert.equal(r.status, 409, r.text);
    assert.deepEqual([r.json.error.code, r.json.error.currentVersion], ["CONFLICT", v1]);
    assert.equal(liveDoc(page.id).getXmlFragment("document-store").toString().includes("stale"), false);
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token, body: { blocks: [{ type: "paragraph", text: "two" }], baseVersion: v1 } });
    assert.equal(r.status, 200);
    const xml = liveDoc(page.id).getXmlFragment("document-store").toString();
    assert.ok(xml.includes("two") && !xml.includes("one"), "replaced, not appended");
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token, body: { blocks: [{ type: "divider" }] } });
    assert.equal(r.status, 422, "baseVersion is required");
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token: ro.token, body: { blocks: [{ type: "divider" }], baseVersion: v1 } });
    assert.equal(r.status, 403);
    r = await call("PUT", `/api/v1/pages/${tbl.id}/blocks`, { token, body: { blocks: [{ type: "divider" }], baseVersion: v1 } });
    assert.equal(r.status, 422, "a table has no body");
    await db.update(pages).set({ pageOptions: { locked: true } as never }).where(eq(pages.id, page.id));
    r = await call("PUT", `/api/v1/pages/${page.id}/blocks`, { token, body: { blocks: [{ type: "divider" }], baseVersion: v1 } });
    assert.equal(r.status, 403, "a locked page isn't replaced");

    // ---- GET returns the blocks; a replace never loses what the API can't write ----
    const secretPage = await mkPage({ title: "ZZ TOPSECRET", accessRestricted: true });
    const doc2 = await mkPage({ title: "ZZ rich page" });
    const el = (name: string, attrs: Record<string, unknown> = {}, kids: (import("yjs").XmlElement | import("yjs").XmlText)[] = []) => {
      const e = new Y.XmlElement(name);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v as string);
      e.insert(0, kids);
      return e;
    };
    const words = (t: string, marks?: Record<string, unknown>) => {
      const x = new Y.XmlText();
      x.insert(0, t, marks);
      return x;
    };
    const group = el("blockGroup");
    liveDoc(doc2.id).getXmlFragment("document-store").insert(0, [group]);
    group.insert(0, [
      el("blockContainer", { id: "11111111-1111-4111-8111-111111111111" }, [el("heading", { level: 2, textColor: "default", isToggleable: false }, [words("Plan")])]),
      el("blockContainer", { id: "22222222-2222-4222-8222-222222222222" }, [el("paragraph", { textAlignment: "left", backgroundColor: "default" }, [words("see "), el("mention", { kind: "page", id: secretPage.id, label: "ZZ TOPSECRET" })])]),
    ]);
    const get = () => call("GET", `/api/v1/pages/${doc2.id}`, { token });
    r = await get();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.blocks.map((b: { type: string; text: string; level?: number }) => [b.type, b.text, b.level]), [["heading", "Plan", 2], ["paragraph", "see @ZZ TOPSECRET", undefined]], "the token's owner may open it");
    await db.update(pages).set({ teamspaceId: null, ownerId: mem.id, accessRestricted: true }).where(eq(pages.id, secretPage.id));
    r = await get();
    assert.equal(r.text.includes("TOPSECRET"), false, "a page chip shows no title the person can't see");
    assert.equal(r.json.blocks[1].text, "see @page");

    const put = async (blocks: unknown[]) => call("PUT", `/api/v1/pages/${doc2.id}/blocks`, { token, body: { blocks, baseVersion: (await get()).json.version } });
    r = await put([{ type: "divider" }]);
    assert.equal(r.status, 422, "a chip would be lost");
    assert.deepEqual(r.json.error.unsupported, ["mention"]);
    group.delete(1, 1);
    group.insert(1, [
      el("blockContainer", { id: "33333333-3333-4333-8333-333333333333" }, [el("image", { url: "/api/files/x", name: "ZZ.png" })]),
      el("blockContainer", { id: "44444444-4444-4444-8444-444444444444" }, [el("paragraph", { textColor: "red" }, [words("bold", { bold: true }), words("link", { link: { href: "https://example.com" } })])]),
      el("columnList", {}, []),
    ]);
    const stored = () => liveDoc(doc2.id).getXmlFragment("document-store").toString();
    const was = stored();
    r = await put([{ type: "divider" }]);
    assert.equal(r.status, 422, r.text);
    assert.deepEqual(r.json.error.unsupported, ["bold", "columnList", "image", "link", "text color"]);
    for (const name of r.json.error.unsupported) assert.ok(r.json.error.message.includes(name), name);
    assert.equal(stored(), was, "nothing was written");
    r = await get();
    assert.equal(r.text.includes("/api/files/x"), false, "no attributes leave");
    assert.deepEqual(r.json.blocks.map((b: { type: string }) => b.type), ["heading", "image", "paragraph", "columnList"]);

    // plain content goes round: GET, send it back, ids kept
    group.delete(1, 3);
    r = await get();
    const sent = r.json.blocks;
    r = await put(sent);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual((await get()).json.blocks, sent);
    assert.equal((await put([sent[0], sent[0]])).status, 422, "two blocks can't share an id");

    // ---- the token warning on rename and delete ----
    const impact = await D.inspectPropImpact(fAmount.id, "rename");
    assert.ok(impact.ok);
    assert.deepEqual(impact.ok && impact.data.apiTokens, ["gap ro", "gap rw"]);
    assert.ok(impact.ok && impact.data.total >= 2, "the dialog opens");
    const del = await D.inspectPropImpact(fAmount.id);
    assert.deepEqual(del.ok && del.data.apiTokens, ["gap ro", "gap rw"]);
    await T.revokeApiToken(made.id);
    await T.revokeApiToken(ro.id);
    const gone = await D.inspectPropImpact(fAmount.id);
    assert.ok(gone.ok && !gone.data.apiTokens?.length && gone.data.total === 0, "revoked tokens aren't listed");
    void mem;
  } finally {
    Object.keys(process.env).forEach((k) => !(k in saved) && delete process.env[k]);
    Object.assign(process.env, saved);
    const pg = postgres(process.env.DATABASE_URL!, { max: 1 });
    await pg`update pages set parent_id = null where workspace_id = ${W.id}`;
    const tokenIds = (await db.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.workspaceId, W.id))).map((t) => t.id);
    if (tokenIds.length) await pg`delete from api_idempotency where token_id = any(${tokenIds})`;
    await pg`delete from page_origins where page_id in (select id from pages where workspace_id = ${W.id})`;
    await pg`delete from search_documents where workspace_id = ${W.id}`.catch(() => {});
    await db.delete(apiCallLog).where(eq(apiCallLog.workspaceId, W.id));
    await db.delete(apiTokens).where(eq(apiTokens.workspaceId, W.id));
    await db.delete(pages).where(eq(pages.workspaceId, W.id));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, W.id));
    await purgeAuditLog(db, [W.id]);
    await db.delete(users).where(eq(users.workspaceId, W.id));
    await db.delete(workspaces).where(inArray(workspaces.id, [W.id]));
    await pg.end();
  }
});
