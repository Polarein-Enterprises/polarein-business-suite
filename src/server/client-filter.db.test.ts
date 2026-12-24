/*
 * A view shared with a client fails closed (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-filter.db.test.ts). Own workspace "ZZ cf", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { clientCompanies, clientViewScopes, databaseProps, databaseViews, pages, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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

test("a condition that can't be applied as saved shows a client nothing, and staff why", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const V = load<typeof import("./client-views")>("client-views");
  const W = load<typeof import("./views")>("views");
  const { getProps } = load<typeof import("./databases")>("databases");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ cf" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const leaver = await person("leaver", "member");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ cf ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const list = await mk({ kind: "database", title: "ZZ Clients" });
    const acme = await mk({ parentId: list.id, title: "Acme" });
    const [co] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "Acme", rowId: acme.id, createdBy: owner.id }).returning();
    const client = await person("client", "guest", { clientCompanyId: co.id });
    const table = await mk({ kind: "database", title: "ZZ Projects" });
    let n = 0;
    const prop = (name: string, type: string, extra: Record<string, unknown> = {}) =>
      db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, position: `a${++n}`, ...extra }).returning().then((r) => r[0]);
    const title = await prop("Name", "title");
    const opts = [{ id: "acme", name: "Acme", color: "blue" }, { id: "bolt", name: "Bolt", color: "gray" }];
    const who = await prop("Client", "select", { options: opts });
    const owned = await prop("Lead", "person");
    const rel = await prop("Account", "relation", { config: { relation: { databaseId: list.id } } });
    const rows: (typeof pages.$inferSelect)[] = [];
    for (const [t, c] of [["P1", "acme"], ["P2", "acme"], ["P3", "bolt"]]) rows.push(await mk({ parentId: table.id, title: t, props: { [who.id]: c, [owned.id]: [leaver.id] } }));
    for (const r of rows.slice(0, 2)) await db.insert(rowLinks).values({ propId: rel.id, fromRowId: r.id, toRowId: acme.id, position: "a0", createdBy: owner.id });
    const cond = (propId: string, op: string, value?: unknown) => ({ propId, op, value });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "For Acme", spec: { type: "table", filter: { op: "and", children: [cond(who.id, "is", "acme")] } }, position: "a0", createdBy: owner.id }).returning();
    const share = await V.shareViewWithClient(owner, view.id, { userId: client.id }, { extraFilter: { op: "and", children: [] }, fieldIds: [title.id], companyMode: false, allowRowPeek: true, allowExport: true, allowApproveProp: null });

    const seen = async () => (await V.readClientView(client, share)).rows.map((r) => r.cells[title.id]).sort();
    const why = async () => (await W.listViews(owner, table.id, await getProps(table.id)))[0].clientsSeeNothing;
    const nothing = async (reason: string, label: string) => {
      assert.deepEqual(await seen(), [], label);
      await assert.rejects(V.peekClientRow(client, share, rows[0].id), /isn't in this view/, label);
      assert.equal((await V.exportClientView(client, share)).trim().split("\r\n").length, 1, label);
      assert.equal((await why())?.reason, reason, label);
    };
    const filter = (...children: ReturnType<typeof cond>[]) => db.update(databaseViews).set({ spec: { type: "table", filter: { op: "and", children } } }).where(eq(databaseViews.id, view.id));
    const good = () => filter(cond(who.id, "is", "acme"));

    assert.deepEqual(await seen(), ["P1", "P2"]);
    assert.equal(await why(), undefined);

    // The filter's column is deleted: nothing, not everything. Restoring it brings the rows back.
    const [gone] = await db.delete(databaseProps).where(eq(databaseProps.id, who.id)).returning();
    await nothing("column_deleted", "deleted column");
    await db.insert(databaseProps).values(gone);
    assert.deepEqual(await seen(), ["P1", "P2"]);

    // Retyped column, unknown operator, a value that no longer parses, a deleted option.
    await db.update(databaseProps).set({ type: "checkbox" }).where(eq(databaseProps.id, who.id));
    await nothing("column_changed", "retyped column");
    await db.update(databaseProps).set({ type: "select" }).where(eq(databaseProps.id, who.id));
    await filter(cond(who.id, "is_not", "0f3a9c21"));
    await db.update(databaseProps).set({ type: "text" }).where(eq(databaseProps.id, who.id));
    await nothing("column_changed", "select retyped to text under 'is not'");
    await db.update(databaseProps).set({ type: "select" }).where(eq(databaseProps.id, who.id));
    await filter(cond(who.id, "sounds_like", "acme"));
    await nothing("column_changed", "unknown operator");
    await filter(cond(who.id, "is", ""));
    await nothing("value_gone", "no value");
    await good();
    await db.update(databaseProps).set({ options: [opts[1]] as never }).where(eq(databaseProps.id, who.id));
    await nothing("value_gone", "deleted option");
    await db.update(databaseProps).set({ options: opts as never }).where(eq(databaseProps.id, who.id));

    // A list of values: every item must hold, and an empty list is no limit at all, so nothing.
    await filter(cond(who.id, "any_of", ["acme"]));
    assert.deepEqual(await seen(), ["P1", "P2"]);
    await filter(cond(who.id, "none_of", ["acme"]));
    assert.deepEqual(await seen(), ["P3"]);
    await filter(cond(who.id, "any_of", []));
    await nothing("value_gone", "empty list");
    await filter(cond(who.id, "any_of", ["acme", "bolt"]));
    assert.deepEqual(await seen(), ["P1", "P2", "P3"]);
    await db.update(databaseProps).set({ options: [opts[0]] as never }).where(eq(databaseProps.id, who.id));
    await nothing("value_gone", "deleted option in a list");
    await db.update(databaseProps).set({ options: opts as never }).where(eq(databaseProps.id, who.id));
    await filter(cond(owned.id, "any_of", [leaver.id, owner.id]));
    assert.deepEqual(await seen(), ["P1", "P2", "P3"]);
    await good();

    // A person who has left; a relation filter is applied, not skipped.
    await filter(cond(owned.id, "not_contains", leaver.id));
    assert.deepEqual(await seen(), []);
    await db.update(users).set({ active: false }).where(eq(users.id, leaver.id));
    await nothing("value_gone", "removed person");
    await filter(cond(rel.id, "contains", acme.id));
    assert.deepEqual(await seen(), ["P1", "P2"]);
    await filter(cond(rel.id, "empty"));
    assert.deepEqual(await seen(), ["P3"]);
    await good();
    assert.deepEqual(await seen(), ["P1", "P2"]);

    // Retyped and blanked under "is empty": the stored type says so. New conditions are stamped on save,
    // older ones by the retype itself; both in the view and in the share's own filter.
    me = owner;
    const A = load<typeof import("./view-actions")>("view-actions");
    const D = load<typeof import("./database-actions")>("database-actions");
    const { readViewSpec } = load<typeof import("../lib/views/spec")>("../lib/views/spec");
    const stored = async () => (await db.select().from(databaseViews).where(eq(databaseViews.id, view.id)))[0].spec as { filter: { children: { type?: string }[] } };
    const scope = async () => (await db.select().from(clientViewScopes).where(eq(clientViewScopes.viewShareId, share)))[0].extraFilter as { children: { type?: string }[] };
    const empty = async (name: string) => {
      const p = await prop(name, "text");
      for (const r of rows) await db.update(pages).set({ props: sql`coalesce(props, '{}'::jsonb) || jsonb_build_object(${p.id}::text, 'not a date')` }).where(eq(pages.id, r.id));
      return p;
    };
    const blank = async (id: string) => {
      const r = await D.changePropType(id, "date", true);
      assert.equal(r.ok, true, !r.ok ? r.error : "");
    };
    for (const [kind, where] of [["new", "view"], ["old", "view"], ["new", "scope"], ["old", "scope"]] as const) {
      await good();
      await db.update(clientViewScopes).set({ extraFilter: { op: "and", children: [] } }).where(eq(clientViewScopes.viewShareId, share));
      const flag = await empty(`${kind} ${where}`);
      const onIt = { op: "and" as const, children: [cond(flag.id, "empty")] };
      if (kind === "old") {
        if (where === "view") await db.update(databaseViews).set({ spec: { type: "table", filter: onIt } }).where(eq(databaseViews.id, view.id));
        else await db.update(clientViewScopes).set({ extraFilter: onIt }).where(eq(clientViewScopes.viewShareId, share));
      } else if (where === "view") {
        const spec = readViewSpec({ ...(await stored()), filter: onIt }, await getProps(table.id));
        assert.equal((await A.updateView(table.id, view.id, { spec })).ok, true);
        assert.equal((await stored()).filter.children[0].type, "text");
      } else {
        await V.updateClientViewScope(owner, share, { extraFilter: onIt as never });
        assert.equal((await scope()).children[0].type, "text");
      }
      assert.deepEqual(await seen(), [], `${kind} ${where}: nothing is empty yet`);
      await blank(flag.id);
      assert.deepEqual(await seen(), [], `${kind} ${where}: blanked, still nothing`);
      assert.equal((await why())?.reason, "column_changed", `${kind} ${where}`);
      assert.equal((where === "view" ? (await stored()).filter : await scope()).children[0].type, "retyped");
    }
    // Retyped away and back: the values are gone, so the condition stays broken until it is saved again.
    await db.update(clientViewScopes).set({ extraFilter: { op: "and", children: [] } }).where(eq(clientViewScopes.viewShareId, share));
    const round = await empty("round");
    const back = { op: "and" as const, children: [cond(round.id, "empty")] };
    await db.update(databaseViews).set({ spec: { type: "table", filter: back } }).where(eq(databaseViews.id, view.id));
    await blank(round.id);
    assert.equal((await D.changePropType(round.id, "text", true)).ok, true);
    assert.deepEqual(await seen(), [], "away and back");
    assert.equal((await why())?.reason, "column_changed");
    // Saving the view again, the condition unchanged, accepts it.
    const resave = async (patch: object = {}) => {
      const spec = readViewSpec(await stored(), await getProps(table.id));
      assert.equal((await A.updateView(table.id, view.id, { spec: { ...spec, ...patch } })).ok, true);
    };
    await db.update(clientViewScopes).set({ extraFilter: { op: "and", children: [] } }).where(eq(clientViewScopes.viewShareId, share));
    const flag = await empty("again");
    const onIt = { op: "and" as const, children: [cond(flag.id, "empty")] };
    await db.update(databaseViews).set({ spec: { type: "table", filter: onIt } }).where(eq(databaseViews.id, view.id));
    await blank(flag.id);
    assert.deepEqual(await seen(), []);
    await resave();
    assert.equal((await stored()).filter.children[0].type, "date");
    assert.deepEqual(await seen(), ["P1", "P2", "P3"]);
    // And the share's own condition, by saving the share.
    await db.update(databaseViews).set({ spec: { type: "table" } }).where(eq(databaseViews.id, view.id));
    const own = await empty("share again");
    const extra = { op: "and" as const, children: [cond(own.id, "empty")] };
    await db.update(clientViewScopes).set({ extraFilter: extra }).where(eq(clientViewScopes.viewShareId, share));
    await blank(own.id);
    assert.deepEqual(await seen(), []);
    await V.updateClientViewScope(owner, share, { extraFilter: extra as never });
    assert.equal((await scope()).children[0].type, "date");
    assert.deepEqual(await seen(), ["P1", "P2", "P3"]);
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
