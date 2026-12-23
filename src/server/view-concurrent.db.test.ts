/*
 * Saved views under stale and concurrent use (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/view-concurrent.db.test.ts). Own workspace "ZZ vc", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { databaseProps, databaseViews, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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

test("stale tabs, concurrent saves, deleted columns, the last tab, day counts, export", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./view-actions")>("view-actions");
  const L = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const { getProps } = load<typeof import("./databases")>("databases");
  const { readViewSpec, defaultSpec } = load<typeof import("../lib/views/spec")>("../lib/views/spec");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ vc" }).returning();
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${Date.now()}@example.com`, name: "owner", role: "owner" }).returning();
    me = owner;
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ vc ${Date.now()}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title: "ZZ T", teamspaceId: ts.id, kind: "database" }).returning();
    const prop = (name: string, type: "title" | "text" | "multi_select" | "date", position: string, extra: Record<string, unknown> = {}) =>
      db.insert(databaseProps).values({ databasePageId: table.id, name, type, position, ...extra }).returning().then((r) => r[0]);
    const title = await prop("Name", "title", "a1");
    const note = await prop("Note", "text", "a2");
    const tags = await prop("Tags", "multi_select", "a3", { options: [{ id: "x", name: "X", color: "blue" }, { id: "y", name: "Y", color: "gray" }] });
    const due = await prop("Due", "date", "a4");
    const props = await getProps(table.id);
    const spec = readViewSpec(defaultSpec(), props);
    const mk = (name: string, position: string) => db.insert(databaseViews).values({ databasePageId: table.id, name, spec, position, createdBy: owner.id }).returning().then((r) => r[0]);
    const view = await mk("Shared", "a0");
    const stored = async () => readViewSpec((await db.select().from(databaseViews).where(eq(databaseViews.id, view.id)))[0].spec, props);
    const seen = await stored(); // what a tab opened now holds
    const filter = { op: "and" as const, children: [{ propId: note.id, op: "contains" as const, value: "a" }] };
    const stamped = { op: "and" as const, children: [{ ...filter.children[0], type: "text" }] };
    const widen = (s: typeof spec, id: string, width: number) => ({ ...s, props: s.props.map((p) => (p.id === id ? { ...p, width } : p)) });

    for (const update of [(v: Parameters<typeof L.updateLinkedView>[1]) => A.updateView(table.id, view.id, v), (v: Parameters<typeof L.updateLinkedView>[1]) => L.updateLinkedView(view.id, v)]) {
      await db.update(databaseViews).set({ spec }).where(eq(databaseViews.id, view.id));
      // Someone filters; a stale tab then drags a width: the filter stays.
      assert.equal((await update({ spec: { ...seen, filter }, base: seen })).ok, true);
      assert.equal((await update({ spec: widen(seen, note.id, 321), base: seen })).ok, true);
      let now = await stored();
      assert.deepEqual(now.filter, stamped);
      assert.equal(now.props.find((p) => p.id === note.id)?.width, 321);
      // The stale tab's Save is refused in words.
      const late = await update({ spec: { ...seen, sorts: [{ propId: note.id, dir: "asc" }] }, base: seen });
      assert.equal(late.ok, false);
      assert.match(!late.ok ? late.error : "", /Someone else saved/);
      assert.deepEqual((await stored()).filter, stamped);
      // Two saves at once both land.
      const from = await stored();
      const both = await Promise.all([update({ spec: widen(from, title.id, 111), base: from }), update({ spec: widen(from, tags.id, 222), base: from })]);
      assert.deepEqual(both.map((r) => r.ok), [true, true]);
      now = await stored();
      assert.deepEqual([title.id, tags.id].map((id) => now.props.find((p) => p.id === id)?.width), [111, 222]);
    }

    // A temporary view that names a column deleted since is cleaned, not refused.
    const temp = { ...spec, sorts: [{ propId: crypto.randomUUID(), dir: "asc" as const }] };
    assert.equal((await A.previewView(table.id, temp)).ok, true);
    const loaded = await L.loadLinkedView({ viewId: view.id, specOverride: temp });
    assert.equal(loaded.ok, true, !loaded.ok ? loaded.error : "");
    assert.equal((await A.updateView(table.id, view.id, { spec: temp })).ok, false, "writes stay strict");

    // Day counts: refused when written, survived when already stored.
    const days = (n: number) => ({ ...spec, filter: { op: "and" as const, children: [{ propId: due.id, op: "relative" as const, value: { relative: "past_days" as const, n } }] } });
    for (const n of [999999999, 0, -3, 1.5]) assert.equal((await A.updateView(table.id, view.id, { spec: days(n) })).ok, false, String(n));
    assert.equal((await A.updateView(table.id, view.id, { spec: days(30) })).ok, true);
    await db.update(databaseViews).set({ spec: days(999999999) }).where(eq(databaseViews.id, view.id));
    await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a1", title: "R1", teamspaceId: ts.id, parentId: table.id, props: { [tags.id]: ["x", "y"], [due.id]: "2020-01-01" } });
    assert.equal((await A.previewView(table.id, days(999999999))).ok, true);
    assert.equal((await L.loadLinkedView({ viewId: view.id })).ok, true);

    // Export: a row in two groups is one line.
    await db.update(databaseViews).set({ spec: { ...spec, group: { propId: tags.id } } }).where(eq(databaseViews.id, view.id));
    const { GET } = req(`${process.cwd()}/src/app/api/databases/[id]/export/route.ts`) as typeof import("../app/api/databases/[id]/export/route");
    const res = await GET(new Request(`http://x/api/databases/${table.id}/export?view=${view.id}`), { params: Promise.resolve({ id: table.id }) } as never);
    assert.equal((await res.text()).split("\r\n").filter((l) => l.startsWith("R1,")).length, 1);

    // The last shared tab can't be made personal; two deletes at once leave one.
    const only = await A.setViewPersonal(view.id, true);
    assert.equal(only.ok, false);
    const other = await mk("Other", "a1");
    await Promise.all([L.deleteBlockView(view.id), L.deleteBlockView(other.id)]);
    assert.equal((await db.select().from(databaseViews).where(eq(databaseViews.databasePageId, table.id))).length, 1);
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

test("formulas are worked out in the workspace's zone", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const E = load<typeof import("./table-engine")>("table-engine");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ vc zone", settings: { "workspace.timezone": "America/New_York" } }).returning();
  try {
    const props = [{ id: "n", name: "Name", type: "title" as const, options: [], config: {}, description: null }];
    const config = { formula: E.compileFormula('formatDate(now(), "h A")', props, "f") };
    const row = { id: "r", title: "", props: {}, computed: {}, meta: { createdAt: new Date().toISOString(), createdBy: "", editedAt: null, editedBy: null, number: 1 } };
    const at = async (ctx: Awaited<ReturnType<typeof E.engineCtx>>) => E.computeRow(row, [...props, { id: "f", name: "F", type: "formula", options: [], config, description: null }], { ...ctx, now: new Date("2026-01-15T12:00:00Z") }, undefined, undefined, "volatile").f;
    const ctx = await E.engineCtx(db, ws.id);
    assert.equal(ctx.timeZone, "America/New_York");
    assert.equal(await at(ctx), "7 AM");
    assert.equal(await at({ ...ctx, timeZone: undefined }), "5 PM", "Asia/Kolkata unless set");
  } finally {
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
