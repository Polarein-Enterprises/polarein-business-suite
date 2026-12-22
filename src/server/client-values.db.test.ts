/*
 * A view shared with a client: what its values hold, its saved search, and everything the payload carries (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-values.db.test.ts). Own workspace "ZZ cv", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { databaseProps, databaseViews, pages, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me = null as unknown as typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("errors, unfinished work, the saved search and the payload", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const V = load<typeof import("./client-views")>("client-views");
  const W = load<typeof import("./views")>("views");
  const { getProps } = load<typeof import("./databases")>("databases");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ cv" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest") =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\W/g, "")}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person("Owner", "owner");
    const zara = await person("Zed Person", "member");
    const client = await person("Client", "guest");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ cv ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const other = await mk({ kind: "database", title: "ZZ Accounts" });
    const zed = await mk({ parentId: other.id, title: "Zed Holdings" });
    const table = await mk({ kind: "database", title: "ZZ Work" });
    let n = 0;
    const prop = (name: string, type: string, extra: Record<string, unknown> = {}) =>
      db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, position: `a${++n}`, ...extra }).returning().then((r) => r[0]);
    const title = await prop("Name", "title");
    const opt = (id: string) => ({ id, name: id.toUpperCase(), color: "blue", createdBy: owner.id, createdAt: "2026-01-01" });
    const who = await prop("Client", "select", { options: [opt("acme"), opt("bolt")] });
    const tags = await prop("Tags", "multi_select", { options: [opt("red"), opt("secret")] });
    const stage = await prop("Stage", "status", { options: [opt("open"), opt("later")] });
    const place = await prop("Where", "place");
    const sign = await prop("Sign-off", "approval", { config: { approval: { approvers: [] } } });
    const lead = await prop("Lead", "person");
    const rel = await prop("Account", "relation", { config: { relation: { databaseId: other.id } } });
    const sum = await prop("Sum", "formula", { config: { formula: { text: "1", ast: null, deps: [], type: "number", volatile: false, error: null } } });
    const row = async (t: string, props: Record<string, unknown>, computed: Record<string, unknown> = { [sum.id]: 1 }) =>
      mk({ parentId: table.id, title: t, props: { [who.id]: "acme", [stage.id]: "open", ...props }, computed });
    const good = await row("Good", { [tags.id]: ["red"], [place.id]: { address: "Pune", lat: 1, lng: 2, by: owner.id }, [sign.id]: { state: "rejected", by: owner.id, at: "2026-01-01T00:00:00Z", comment: "internal" } });
    const broke = await row("Broke", {}, { [sum.id]: { error: "A field this formula reads was deleted." } });
    await row("Never", {}, {});
    await row("Partial", {}, { [sum.id]: 3, [`${sum.id}:skipped`]: 1 });
    await row("Empty", {}, { [sum.id]: null });
    await row("Bolts", { [who.id]: "bolt", [tags.id]: ["secret"], [stage.id]: "later" });

    const cond = (propId: string, op: string, value?: unknown) => ({ propId, op, value });
    const spec = (children: unknown[], search = "") => ({ type: "table", search, filter: { op: "and", children } });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Shared", spec: spec([cond(who.id, "is", "acme")]), position: "a0", createdBy: owner.id }).returning();
    const fieldIds = [title.id, who.id, tags.id, stage.id, place.id, sign.id];
    const share = await V.shareViewWithClient(owner, view.id, { userId: client.id }, { extraFilter: { op: "and", children: [] }, fieldIds, companyMode: false, allowRowPeek: true, allowExport: true, allowApproveProp: sign.id });
    const use = (children: unknown[], search?: string) => db.update(databaseViews).set({ spec: spec(children, search) }).where(eq(databaseViews.id, view.id));
    const read = () => V.readClientView(client, share);
    const seen = async () => (await read()).rows.map((r) => r.cells[title.id] as string).sort();
    const why = async () => (await W.listViews(owner, table.id, await getProps(table.id)))[0].clientsSeeNothing;

    // C3 and the payload: these keys and no others. Options: only those the client's own rows use, id and name.
    await use([cond(who.id, "is", "acme")]);
    const out = await read();
    assert.deepEqual(Object.keys(out).sort(), ["can", "fields", "name", "rows", "table", "total"]);
    assert.deepEqual(Object.keys(out.can).sort(), ["approveProp", "export", "peek"]);
    for (const f of out.fields) assert.deepEqual(Object.keys(f).sort(), ["id", "name", "options", "type"]);
    for (const r of out.rows) assert.deepEqual(Object.keys(r).sort(), ["cells", "id"]);
    for (const r of out.rows) assert.deepEqual(Object.keys(r.cells).sort(), [...fieldIds].sort());
    const options = Object.fromEntries(out.fields.map((f) => [f.name, f.options]));
    assert.deepEqual(options.Client, [{ id: "acme", name: "ACME" }]);
    assert.deepEqual(options.Tags, [{ id: "red", name: "RED" }]);
    assert.deepEqual(options.Stage, [{ id: "open", name: "OPEN" }]);
    const cells = out.rows.find((r) => r.id === good.id)!.cells;
    assert.deepEqual(cells[place.id], { address: "Pune", lat: 1, lng: 2 });
    assert.deepEqual(cells[sign.id], { state: "rejected" });
    assert.doesNotMatch(JSON.stringify(out), new RegExp(`internal|${owner.id}|BOLT|SECRET|LATER`));

    // C1: an error, a partial rollup or no value yet in a filter column hides the row, everywhere.
    for (const op of [["neq", 5], ["empty"]] as const) {
      await use([cond(sum.id, op[0], op[1])]);
      assert.deepEqual(await seen(), op[0] === "neq" ? ["Bolts", "Empty", "Good"] : ["Empty"], op[0]);
    }
    await use([cond(sum.id, "neq", 5)]);
    await assert.rejects(V.peekClientRow(client, share, broke.id), /isn't in this view/);
    assert.doesNotMatch(await V.exportClientView(client, share), /Broke|Never|Partial/);
    await assert.rejects(V.approveClientRow(client, share, broke.id, "approve"), /isn't in this view/);

    // While the table, or one it reads from, has unfinished work, a view filtering on a computed column shows nothing.
    const busy = (id: string, on: boolean) => db.update(pages).set({ pageOptions: on ? { pending: [{ id: "w", kind: "recompute", columns: [] }] } : {} }).where(eq(pages.id, id));
    for (const id of [table.id, other.id]) {
      await busy(id, true);
      assert.deepEqual(await seen(), []);
      assert.equal((await why())?.reason, "working");
      await assert.rejects(V.approveClientRow(client, share, good.id, "approve"), /isn't in this view/);
      await use([cond(who.id, "is", "acme")]);
      assert.equal((await seen()).length, 5, "a filter on stored values isn't affected");
      await use([cond(sum.id, "neq", 5)]);
      await busy(id, false);
    }
    assert.equal(await why(), undefined);

    // C2: the saved search narrows the client's rows as it does staff's, with person names and linked titles.
    await db.update(pages).set({ props: sql`props || jsonb_build_object(${lead.id}::text, ${JSON.stringify([zara.id])}::jsonb)` }).where(eq(pages.id, good.id));
    await db.insert(rowLinks).values({ propId: rel.id, fromRowId: broke.id, toRowId: zed.id, position: "a0", createdBy: owner.id });
    await use([cond(who.id, "is", "acme")], "zed person");
    assert.deepEqual(await seen(), ["Good"]);
    await use([cond(who.id, "is", "acme")], "zed holdings");
    assert.deepEqual(await seen(), ["Broke"]);
    await use([], "bolt");
    assert.deepEqual(await seen(), ["Bolts"]);
    await use([], "nothing like this");
    assert.deepEqual(await seen(), []);
    await assert.rejects(V.approveClientRow(client, share, good.id, "approve"), /isn't in this view/);
    await use([], "good");
    await busy(table.id, true);
    assert.deepEqual(await seen(), [], "a search reads computed columns too");
    await busy(table.id, false);
    assert.deepEqual(await seen(), ["Good"]);
  } finally {
    // Children the workspace delete doesn't cascade to, in dependency order.
    for (const t of ["audit_log", "outbox", "notifications", "recurrences", "view_shares", "client_companies", "teams", "pages", "teamspaces", "users"]) {
      await db.transaction(async (tx) => {
        if (t === "audit_log") await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`delete from ${sql.identifier(t)} where workspace_id = ${ws.id}`);
      }).catch((e) => console.log("cleanup", t, e.cause?.message ?? e.message));
    }
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch((e) => console.log("cleanup", e.cause?.message ?? e.message));
  }
});
