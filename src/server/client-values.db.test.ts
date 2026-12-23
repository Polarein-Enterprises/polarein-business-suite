/*
 * A view shared with a client: what its values hold, its saved search, and everything the payload carries (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-values.db.test.ts). Own workspace "ZZ cv", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { clientViewScopes, databaseProps, databaseViews, pages, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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
    const sum = await prop("Sum", "formula", { config: { formula: { text: "1", ast: null, deps: [rel.id], type: "number", volatile: false, error: null } } });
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
    assert.equal(cells[place.id], "Pune");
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
    const busy = (id: string, on: boolean) => db.update(pages).set({ pageOptions: on ? { pending: [{ id: "w", kind: "recompute", columns: [] }] } : {} } as never).where(eq(pages.id, id));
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
    assert.equal((await why())?.reason, "rows_failed");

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
    // Staff are told how many rows a failed formula keeps from clients.
    await use([cond(sum.id, "neq", 5)]);
    assert.deepEqual(await why(), { reason: "rows_failed", count: 3 });

    // Place and per-cell currency reach the client as text on screen; the CSV writes them as the staff CSV does.
    const fee = await prop("Fee", "currency", { config: { currency: { code: "INR", perCell: true } } });
    await db.update(pages).set({ props: sql`props || jsonb_build_object(${fee.id}::text, '{"a": 12, "c": "USD"}'::jsonb)` }).where(eq(pages.id, good.id));
    await db.update(clientViewScopes).set({ fieldIds: [...fieldIds, fee.id] });
    await use([cond(who.id, "is", "acme")]);
    const goodRow = (await read()).rows.find((r) => r.id === good.id)!;
    assert.match(goodRow.cells[fee.id] as string, /^\$12/);
    const file = await V.exportClientView(client, share);
    assert.match(file, /12 USD/); // R35-8: as the staff table's CSV writes it
    assert.match(file, /Pune/);
    assert.doesNotMatch(file, /object Object/);

    // A title made from a template holds nothing from a column the client isn't shown.
    await db.update(databaseProps).set({ config: { title: { template: `{${who.id}} with {${lead.id}}` } } }).where(eq(databaseProps.id, title.id));
    await db.update(pages).set({ title: "ACME with Zed Person" }).where(eq(pages.id, good.id));
    for (const text of [JSON.stringify(await read()), JSON.stringify(await V.peekClientRow(client, share, good.id)), await V.exportClientView(client, share)]) assert.doesNotMatch(text, /Zed Person/);
    assert.equal((await V.peekClientRow(client, share, good.id)).cells[title.id], "ACME with");
    await db.update(databaseProps).set({ config: { title: { template: `{${who.id}}!` } } }).where(eq(databaseProps.id, title.id));
    await db.update(pages).set({ title: "ACME!" }).where(eq(pages.id, good.id));
    assert.equal((await V.peekClientRow(client, share, good.id)).cells[title.id], "ACME!", "every part shown: the stored title");
    await db.update(databaseProps).set({ config: {} }).where(eq(databaseProps.id, title.id));

    const column = (databasePageId: string, name: string, type: string, config: Record<string, unknown>) => db.insert(databaseProps).values({ databasePageId, name, type: type as never, position: `b${++n}`, config }).returning().then((r) => r[0]);
    // A progress column read from a column the client isn't shown: it can't be ticked, an old share leaves it out and
    // its order isn't used. Read from a shown number, it shows the percentage.
    const effort = await prop("Effort", "number");
    const done = await prop("Done", "progress", { config: { progress: { display: "bar", source: effort.id } } });
    const effortOf = async (id: string, v: number) => db.update(pages).set({ props: sql`props || jsonb_build_object(${effort.id}::text, ${v}::int)` }).where(eq(pages.id, id));
    await effortOf(good.id, 90);
    await effortOf(broke.id, 10);
    await db.update(databaseViews).set({ spec: { type: "table", filter: { op: "and", children: [cond(who.id, "is", "acme")] }, sorts: [{ propId: done.id, dir: "asc" }] } }).where(eq(databaseViews.id, view.id));
    await db.update(clientViewScopes).set({ fieldIds: [title.id] });
    const unsorted = (await read()).rows.map((r) => r.id);
    await assert.rejects(V.updateClientViewScope(owner, share, { fieldIds: [title.id, done.id] }), /Done is worked out from Effort/);
    await db.update(clientViewScopes).set({ fieldIds: [title.id, done.id] });
    const without = await read();
    assert.deepEqual(without.fields.map((f) => f.name), ["Name"]);
    assert.deepEqual(without.rows.map((r) => r.id), unsorted, "no order from a column they can't see");
    await db.update(clientViewScopes).set({ fieldIds: [title.id, effort.id, done.id] });
    const shownDone = (await read()).rows;
    assert.equal(shownDone.find((r) => r.id === good.id)!.cells[done.id], "90%"); // R35-8: as staff read it
    assert.ok(shownDone.findIndex((r) => r.id === broke.id) < shownDone.findIndex((r) => r.id === good.id), "sorted by it");

    // "Top level only" holds for a client too.
    const parent = await column(table.id, "Parent", "relation", { relation: { databaseId: table.id, limit: 1, parentItem: true } });
    await db.insert(rowLinks).values({ propId: parent.id, fromRowId: broke.id, toRowId: good.id, position: "a0", createdBy: owner.id });
    await db.update(databaseViews).set({ spec: { type: "table", subItems: "top", filter: { op: "and", children: [cond(who.id, "is", "acme")] } } }).where(eq(databaseViews.id, view.id));
    const top = (await read()).rows.map((r) => r.id);
    assert.ok(top.includes(good.id) && !top.includes(broke.id), "the sub-item is left out");
    await db.update(databaseViews).set({ spec: { type: "table", filter: { op: "and", children: [] } } }).where(eq(databaseViews.id, view.id));

    // Unfinished work counts however far the value comes from: table <- accounts <- ledger, and back round.
    const ledger = await mk({ kind: "database", title: "ZZ Ledger" });
    const roll = (rel: string, target: string) => ({ rollup: { relationPropId: rel, targetPropId: target, fn: "sum" } });
    const back = await column(ledger.id, "Back", "relation", { relation: { databaseId: table.id } });
    const inLedger = await column(ledger.id, "Total", "rollup", roll(back.id, sum.id));
    const toLedger = await column(other.id, "Ledger", "relation", { relation: { databaseId: ledger.id } });
    const inAccounts = await column(other.id, "Total", "rollup", roll(toLedger.id, inLedger.id));
    const far = await column(table.id, "Far", "rollup", roll(rel.id, inAccounts.id));
    await db.update(pages).set({ computed: sql`coalesce(computed, '{}'::jsonb) || jsonb_build_object(${far.id}::text, 1)` }).where(eq(pages.parentId, table.id));
    await use([cond(far.id, "neq", 5)]);
    assert.equal((await seen()).length, 6);
    await busy(ledger.id, true);
    assert.deepEqual(await seen(), []);
    assert.equal((await why())?.reason, "working");
    await busy(ledger.id, false);
    // Past the limit on how many tables are followed: nothing.
    let last = ledger.id;
    for (let i = 0; i < 10; i++) {
      const next = await mk({ kind: "database", title: `ZZ Deep ${i}` });
      const link = await column(last, "Next", "relation", { relation: { databaseId: next.id } });
      await column(last, "Deep", "rollup", roll(link.id, link.id));
      last = next.id;
    }
    assert.deepEqual(await seen(), []);
    assert.equal((await why())?.reason, "too_deep");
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
