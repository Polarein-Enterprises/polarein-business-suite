/*
 * Row-to-row relations against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/row-links.db.test.ts): a Task links to specific Project rows in
 * another teamspace, the link is two-sided, rollups read the linked rows, and someone without access can't link.
 * Commits its rows and deletes the workspace (cascade) at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { databaseProps, pages, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

test("against the database: Task -> Project row links are two-sided, cross-teamspace, access-checked and feed rollups", { skip }, async () => {
  const { db } = await import("./db");
  const { setRowLinks, attachLinks, withReadValues } = await import("./relations");
  const { getProps } = await import("./databases");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ row links" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string) => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: "member" }).returning().then((r) => r[0]);
    const [owner, outsider] = [await person("owner"), await person("outsider")];
    const [tsA, tsB] = await db.insert(teamspaces).values([{ workspaceId: ws.id, name: "ZZ A", visibility: "private", createdBy: owner.id }, { workspaceId: ws.id, name: "ZZ B", visibility: "private", createdBy: owner.id }]).returning();
    await db.insert(teamspaceMembers).values([
      { teamspaceId: tsA.id, userId: owner.id, role: "owner", sidebarPosition: "a0" },
      { teamspaceId: tsB.id, userId: owner.id, role: "owner", sidebarPosition: "a0" },
      { teamspaceId: tsA.id, userId: outsider.id, role: "member", sidebarPosition: "a0" }, // sees Tasks, not Projects
    ]);
    const mk = (teamspaceId: string, title: string) => ({ workspaceId: ws.id, teamspaceId, ownerId: owner.id, createdBy: owner.id, position: "a0", title, kind: "database" as const });
    const [tasks] = await db.insert(pages).values(mk(tsA.id, "ZZ Tasks")).returning();
    const [projects] = await db.insert(pages).values(mk(tsB.id, "ZZ Projects")).returning();
    const rel = crypto.randomUUID(), back = crypto.randomUUID(), budget = crypto.randomUUID(), total = crypto.randomUUID();
    const cfgFwd = { relation: { databaseId: projects.id, pairedPropId: back, limit: null } };
    const cfgBack = { relation: { databaseId: tasks.id, pairedPropId: rel, limit: null } };
    await db.insert(databaseProps).values([
      { id: rel, databasePageId: tasks.id, name: "Project", type: "relation", options: [], config: cfgFwd, position: "a0" },
      { id: budget, databasePageId: tasks.id, name: "Hours", type: "number", options: [], config: {}, position: "a1" },
      { id: back, databasePageId: projects.id, name: "Tasks", type: "relation", options: [], config: cfgBack, position: "a0" },
      { id: total, databasePageId: projects.id, name: "Total hours", type: "rollup", options: [], config: { rollup: { relationPropId: back, targetPropId: budget, fn: "sum" } }, position: "a1" },
    ]);
    const rowBase = { workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0" };
    const [t1, t2] = await db.insert(pages).values([
      { ...rowBase, teamspaceId: tsA.id, parentId: tasks.id, title: "T1", props: { [budget]: 3 }, rowNumber: 1 },
      { ...rowBase, teamspaceId: tsA.id, parentId: tasks.id, title: "T2", props: { [budget]: 4 }, rowNumber: 2 },
    ]).returning();
    const [p1] = await db.insert(pages).values({ ...rowBase, teamspaceId: tsB.id, parentId: projects.id, title: "P1", rowNumber: 1 }).returning();
    const relProp = { id: rel, name: "Project", type: "relation", options: [], config: cfgFwd, description: null } as never;

    // Another teamspace's rows are linkable by someone who can edit both tables; the other side shows the link and the rollup follows.
    await db.transaction((tx) => setRowLinks(tx, owner, { id: t1.id, parentId: tasks.id }, relProp, [p1.id]));
    await db.transaction((tx) => setRowLinks(tx, owner, { id: t2.id, parentId: tasks.id }, relProp, [p1.id]));
    const fwd = await db.select().from(rowLinks).where(eq(rowLinks.propId, rel));
    const bwd = await db.select().from(rowLinks).where(eq(rowLinks.propId, back));
    assert.deepEqual(fwd.map((l) => l.toRowId).sort(), [p1.id, p1.id].sort());
    assert.deepEqual(bwd.map((l) => l.fromRowId), [p1.id, p1.id]);
    // Rollups over a table with a different audience are worked out on read, for the viewer's own access.
    const sumFor = async () => {
      const [r] = await db.select().from(pages).where(eq(pages.id, p1.id));
      const meta = { createdAt: "2026-12-01T00:00:00Z", createdBy: owner.id, editedAt: null, editedBy: null, number: 1 };
      const [read] = await withReadValues(owner, projects.id, [{ id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta }], await getProps(projects.id), []);
      return read.computed[total];
    };
    assert.equal(await sumFor(), 7);
    const cell = { id: p1.id, props: {} as Record<string, unknown> };
    await attachLinks(owner, [{ id: back, type: "relation" }], [cell]);
    assert.deepEqual((cell.props[back] as { title: string }[]).map((l) => l.title).sort(), ["T1", "T2"]);

    // Someone who can't open the Projects table can neither link to its rows nor see them.
    const [p2] = await db.insert(pages).values({ ...rowBase, teamspaceId: tsB.id, parentId: projects.id, title: "P2", rowNumber: 2 }).returning();
    await assert.rejects(db.transaction((tx) => setRowLinks(tx, outsider, { id: t1.id, parentId: tasks.id }, relProp, [p1.id, p2.id])));
    const seen = { id: t1.id, props: {} as Record<string, unknown> };
    await attachLinks(outsider, [{ id: rel, type: "relation" }], [seen]);
    assert.deepEqual(seen.props[rel], [{ id: p1.id, title: "Restricted row", restricted: true }]);

    // Unlinking removes both sides and the rollup follows.
    await db.transaction((tx) => setRowLinks(tx, owner, { id: t2.id, parentId: tasks.id }, relProp, []));
    assert.equal((await db.select().from(rowLinks).where(eq(rowLinks.propId, back))).length, 1);
    assert.equal(await sumFor(), 3);
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((r) => r.id);
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
