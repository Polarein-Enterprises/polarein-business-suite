/*
 * TB-2 logic 9 (skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/row-assign.db.test.ts):
 * who, among people just assigned to a row, can't open it, asked only by someone who may share the row. Own workspace
 * "ZZ row assign", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, sql } from "drizzle-orm";
import { databaseProps, notifications, pages, pageShares, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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

test("TB-2 logic 9: only people who can't open the row, only for someone who may share it", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { cantOpenRow } = load<typeof import("./row-assign")>("row-assign");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ row assign" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ row assign other" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest", workspaceId = ws.id) => db.insert(users).values({ workspaceId, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const owner = await person("zz owner", "owner");
    const inside = await person("zz inside", "member");
    const outside = await person("zz outside", "member");
    const viewer = await person("zz viewer", "member");
    const guest = await person("zz guest", "guest");
    const stranger = await person("zz stranger", "member", other.id);
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ra ${tag}`, visibility: "private", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values([owner, inside].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: u === owner ? ("owner" as const) : ("member" as const), sidebarPosition: "a0" })));
    const page = (title: string, kind: "database" | "page", parentId: string | null) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: "a0", title, teamspaceId: ts.id, kind, parentId }).returning().then((r) => r[0]);
    const table = await page("ZZ tasks", "database", null);
    const row = await page("ZZ row", "page", table.id);
    const plain = await page("ZZ page", "page", null);
    await db.insert(pageShares).values({ pageId: table.id, userId: viewer.id, level: "view", createdBy: owner.id });
    const ids = [inside, outside, viewer, guest, stranger, owner].map((u) => u.id);

    assert.deepEqual(await cantOpenRow(owner, row.id, ids), [{ id: outside.id, name: "zz outside" }]);
    assert.deepEqual(await cantOpenRow(viewer, row.id, ids), [], "someone who can't share is told nothing");
    assert.deepEqual(await cantOpenRow(outside, row.id, [inside.id]), [], "nor someone who can't open the row");
    assert.deepEqual(await cantOpenRow(owner, plain.id, ids), [], "only table rows");
    await db.insert(pageShares).values({ pageId: row.id, userId: guest.id, level: "edit", createdBy: owner.id });
    assert.deepEqual(await cantOpenRow(guest, row.id, [outside.id]), [], "a guest is told nothing about members");
    await db.insert(pageShares).values({ pageId: row.id, userId: outside.id, level: "edit", createdBy: owner.id });
    assert.deepEqual(await cantOpenRow(owner, row.id, ids), [], "a row share is enough");

    // TB-2 logic 9 with 7.7: nobody who can't open the row is alerted; sharing it from the prompt sends the alert then, once.
    const { assignmentTick } = await import("../../server/notify-events");
    const { alertAfterShare } = load<typeof import("./row-assign")>("row-assign");
    const late = await person("zz late", "member");
    const [who] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Owner", type: "person", position: "a1" } as never).returning();
    await db.update(pages).set({ props: { [who.id]: [late.id] }, lastEditedBy: owner.id }).where(eq(pages.id, row.id));
    const s = db.$client as never;
    const mine = () => db.select().from(notifications).where(and(eq(notifications.userId, late.id), eq(notifications.kind, "assignment")));
    await assignmentTick(s);
    assert.equal((await mine()).length, 0, "can't open the row");
    await db.insert(pageShares).values({ pageId: row.id, userId: late.id, level: "edit", createdBy: owner.id });
    await alertAfterShare(viewer, row.id, [late.id]);
    await assignmentTick(s);
    assert.equal((await mine()).length, 0, "only someone who may share can ask");
    await alertAfterShare(owner, row.id, [late.id]);
    await assignmentTick(s);
    assert.equal((await mine()).length, 1);
    await alertAfterShare(owner, row.id, [late.id]);
    await assignmentTick(s);
    assert.equal((await mine()).length, 1, "sent once");

    // TB-4: a reader keeps a quick filter as a view of their own; the table's unsaved "Table" tab stays beside it.
    const A = load<typeof import("./view-actions")>("view-actions");
    const V = load<typeof import("./views")>("views");
    me = viewer;
    const made = await A.createView(table.id, { name: "Table (mine)", personal: true });
    assert.equal(made.ok, true);
    assert.deepEqual((await V.listViews(viewer, table.id, [])).map((v) => [v.name, v.personal]), [["Table", false], ["Table (mine)", true]]);
    assert.deepEqual((await V.listViews(owner, table.id, [])).map((v) => v.name), ["Table"]);
  } finally {
    for (const w of [ws.id, other.id]) {
      for (const t of ["audit_log", "outbox", "notifications", "pages", "teamspaces", "users"])
        await db.transaction(async (tx) => {
          if (t === "audit_log") await tx.execute(sql`set local session_replication_role = replica`);
          await tx.execute(sql`delete from ${sql.identifier(t)} where workspace_id = ${w}`);
        }).catch((e) => console.log("cleanup", t, e.cause?.message ?? e.message));
      await db.delete(workspaces).where(eq(workspaces.id, w)).catch((e) => console.log("cleanup", e.cause?.message ?? e.message));
    }
  }
});
