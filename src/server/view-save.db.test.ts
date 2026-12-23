/*
 * 7.2 audit fixes on the server (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/view-save.db.test.ts). Own workspace "ZZ view save", deleted at the end.
 * TB-3 logic 11 (who may Save: SAVE_VIEW_LEVEL), 12 (broken filter kept, then removed), 13 (last tab), TB-4 logic 2 (workspace zone).
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, sql } from "drizzle-orm";
import { databaseForms, databaseProps, databaseViews, pages, pageShares, recurrences, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("views: who saves, broken filters, the last tab, the workspace time zone", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./view-actions")>("view-actions");
  const L = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const V = load<typeof import("./views")>("views");
  const { getProps } = load<typeof import("./databases")>("databases");
  const { readViewSpec, defaultSpec } = load<typeof import("../lib/views/spec")>("../lib/views/spec");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ view save" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const member = await person("member", "member");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ vs ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values([owner, member].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: u === owner ? ("owner" as const) : ("member" as const), sidebarPosition: "a0" })));
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title: "ZZ T", teamspaceId: ts.id, kind: "database" }).returning();
    const prop = (name: string, type: "title" | "text", position: string) => db.insert(databaseProps).values({ databasePageId: table.id, name, type, position }).returning().then((r) => r[0]);
    await prop("Name", "title", "a1");
    const note = await prop("Note", "text", "a2");
    const gone = await prop("Gone", "text", "a3");
    const props = await getProps(table.id);
    const spec = readViewSpec({ ...defaultSpec(), filter: { op: "and", children: [{ propId: gone.id, op: "contains", value: "x" }] } }, props);
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Shared", spec, position: "a0", createdBy: owner.id }).returning();
    const stored = async () => (await db.select().from(databaseViews).where(eq(databaseViews.id, view.id)))[0].spec as typeof spec;

    // Can edit (a member) saves filter, sort, group, fields and layout; Can comment and Can view can't.
    const commenter = await person("commenter", "member");
    const viewer = await person("viewer", "member");
    await db.insert(pageShares).values(([[commenter, "comment"], [viewer, "view"]] as const).map(([u, level]) => ({ pageId: table.id, userId: u.id, level, createdBy: owner.id })));
    const seen = () => stored().then((s) => readViewSpec(s, props));
    const sorted = { ...(await seen()), sorts: [{ propId: note.id, dir: "asc" as const }] };
    for (const u of [commenter, viewer]) {
      me = u;
      assert.equal((await A.updateView(table.id, view.id, { spec: sorted })).ok, false, u.name);
      assert.equal((await L.updateLinkedView(view.id, { spec: sorted })).ok, false, u.name);
      const tab = await L.loadLinkedView({ databaseId: table.id });
      assert.equal(tab.ok && tab.data.status === "ready" && tab.data.canSaveShared, false, u.name);
    }
    assert.equal((await stored()).sorts.length, 0);
    me = member;
    assert.equal((await A.updateView(table.id, view.id, { spec: sorted })).ok, true);
    assert.equal((await L.updateLinkedView(view.id, { spec: { ...sorted, sorts: [] } })).ok, true);
    assert.equal((await stored()).sorts.length, 0);
    const mine = await A.createView(table.id, { name: "Mine", personal: true });
    assert.equal(mine.ok, true);

    // R32-2: a personal view doesn't open by id for anyone else, and isn't copied out into a block.
    const mineId = (mine as { data: string }).data;
    const opened = async () => {
      const r = await L.loadLinkedView({ viewId: mineId });
      assert.ok(r.ok);
      return r.data.status;
    };
    assert.equal(await opened(), "ready", "its owner");
    me = owner;
    assert.equal(await opened(), "missing", "someone else");
    const host = await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a1", title: "ZZ host", teamspaceId: ts.id }).returning().then((r) => r[0]);
    const claimed = await L.claimEmbeddedView({ viewId: mineId, hostPageId: host.id, hostBlockId: "b1" });
    assert.equal(claimed.ok, false);
    assert.equal((await db.select().from(databaseViews).where(eq(databaseViews.hostPageId, host.id))).length, 0);
    me = member;

    // The deleted field's condition stays through a save, is counted, and goes when someone removes it.
    await db.delete(databaseProps).where(eq(databaseProps.id, gone.id));
    me = owner;
    const now = await getProps(table.id);
    assert.equal((await V.listViews(owner, table.id, now))[0].broken, 1);
    assert.equal((await A.updateView(table.id, view.id, { spec: { ...readViewSpec(await stored(), now), sorts: sorted.sorts } })).ok, true);
    assert.equal((await stored()).filter.children.length, 1);
    me = viewer;
    assert.equal((await A.updateView(table.id, view.id, { spec: readViewSpec(await stored(), now), dropBroken: true })).ok, false);
    me = owner;
    assert.equal((await A.updateView(table.id, view.id, { spec: readViewSpec(await stored(), now), dropBroken: true })).ok, true);
    assert.equal((await stored()).filter.children.length, 0);
    assert.equal((await V.listViews(owner, table.id, now))[0].broken, 0);

    // The table's last tab stays, even with a personal view beside it; the personal one can go.
    assert.equal((await A.deleteView(view.id)).ok, false);
    me = member;
    assert.equal((await A.deleteView((mine as { data: string }).data)).ok, true);
    me = owner;
    assert.equal((await A.deleteView(view.id)).ok, false);
    const second = await A.createView(table.id, { name: "Second" });
    assert.equal((await A.deleteView((second as { data: string }).data)).ok, true);

    // The workspace's time zone, Asia/Kolkata unless set.
    assert.equal((await V.runView(owner, table.id, readViewSpec({}, now))).timeZone, "Asia/Kolkata");
    await db.update(workspaces).set({ settings: { "workspace.timezone": "Pacific/Auckland" } }).where(eq(workspaces.id, ws.id));
    assert.equal(await V.workspaceTimeZone(ws.id), "Pacific/Auckland");
    assert.equal((await V.runView(owner, table.id, readViewSpec({}, now))).timeZone, "Pacific/Auckland");

    // "Today" in a row template, and a repeat schedule's next day, follow that zone too: pick one whose date differs from India's now.
    const { dateIn } = load<typeof import("../lib/views/apply")>("../lib/views/apply");
    const zone = ["Pacific/Kiritimati", "Pacific/Pago_Pago"].find((z) => dateIn(new Date(), z) !== dateIn(new Date(), "Asia/Kolkata"))!;
    await db.update(workspaces).set({ settings: { "workspace.timezone": zone } }).where(eq(workspaces.id, ws.id));
    const [due] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Due", type: "date", position: "a4" }).returning();
    const T = load<typeof import("./template-actions")>("template-actions");
    const added = await T.addRowFrom(table.id, { values: { [due.id]: { token: "today" } } });
    assert.equal(added.ok, true);
    const rowId = (added as { data: string }).data;
    assert.equal((await db.select().from(pages).where(eq(pages.id, rowId)))[0].props![due.id], dateIn(new Date(), zone));
    const R = load<typeof import("./recurrence-actions")>("recurrence-actions");
    const today = dateIn(new Date(), zone);
    const rep = await R.setRepeat(rowId, { rule: { freq: "day", interval: 1 }, start: "2026-01-01", datePropId: due.id, templateId: null, leadDays: 0 });
    assert.equal(rep.ok, true);
    const [sched] = await db.select().from(recurrences).where(eq(recurrences.rowId, rowId));
    assert.ok(sched.nextDate! >= today, `${sched.nextDate} is not before ${today}`);

    // A scheduled form repeats at the same wall time of the workspace's zone, across its clock change.
    await db.update(workspaces).set({ settings: { "workspace.timezone": "America/New_York" } }).where(eq(workspaces.id, ws.id));
    const { openDueForms } = load<typeof import("../../server/forms-opening")>("../../server/forms-opening");
    const [form] = await db.insert(databaseForms).values({ databasePageId: table.id, token: `zz-vs-${tag}`, title: "ZZ", name: "ZZ", status: "draft", enabled: false, opensAt: new Date("2027-03-13T09:00:00-05:00"), opensRepeat: "daily", createdBy: owner.id }).returning();
    await openDueForms((globalThis as unknown as { sql: Parameters<typeof openDueForms>[0] }).sql, new Date("2027-03-13T15:00:00Z"), [form.id]);
    assert.equal((await db.select().from(databaseForms).where(eq(databaseForms.id, form.id)))[0].opensAt?.toISOString(), "2027-03-14T13:00:00.000Z");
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
