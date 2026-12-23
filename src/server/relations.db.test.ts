/*
 * 7.2.5 relations (TB-5) against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/relations.db.test.ts). Own workspace "ZZ relations", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import type { PropConfig as C } from "@/lib/props/types";
import { databaseProps, objectLinks, pageShares, pages, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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
stub("next/cache", { revalidatePath: () => {}, refresh: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("relations (TB-5): create, link, cap, search, shrink, trash, access, retype, delete both", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const R = load<typeof import("./relation-actions")>("relation-actions");
  const { attachLinks, searchLinkableRows } = load<typeof import("./relations")>("relations");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ relations" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const [owner, editor, stranger] = [await person("owner", "owner"), await person("editor", "member"), await person("stranger", "member")];
    const mkTable = (title: string) => db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title, kind: "database" }).returning().then((r) => r[0]);
    const [tasks, projects] = [await mkTable("ZZ Tasks"), await mkTable("ZZ Projects")];
    await db.insert(pageShares).values([
      { pageId: tasks.id, userId: editor.id, level: "edit", createdBy: owner.id },
      { pageId: projects.id, userId: editor.id, level: "view", createdBy: owner.id },
    ]);
    const rows = (parent: typeof tasks, n: number, prefix: string, off = 0) =>
      db.insert(pages).values(Array.from({ length: n }, (_, i) => ({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, parentId: parent.id, position: `a${String(i + off).padStart(4, "0")}`, title: `${prefix} ${i + 1}`, props: {}, rowNumber: i + 1 + off, lastEditedAt: new Date(Date.now() - (n - i) * 1000) }))).returning();

    // Create: the relation panel saves the config; the other table gets a paired field, named as asked, and this side takes the other table's name.
    me = owner;
    const added = await A.addProp(tasks.id, { name: "Relation", type: "relation" });
    assert.ok(added.ok);
    const relId = (added as { data: string }).data;
    const saved = await A.updateProp(relId, { config: { relation: { databaseId: projects.id, pairedPropId: "auto", limit: 1, pairedName: "Open tasks", pairedLimit: null } } as never });
    assert.ok(saved.ok, JSON.stringify(saved));
    const [fwd] = await db.select().from(databaseProps).where(eq(databaseProps.id, relId));
    assert.equal(fwd.name, "ZZ Projects");
    const backId = (fwd.config as C).relation!.pairedPropId!;
    const [back] = await db.select().from(databaseProps).where(eq(databaseProps.id, backId));
    assert.equal(back.name, "Open tasks");
    assert.equal(back.databasePageId, projects.id);
    assert.equal((back.config as C).relation!.pairedPropId, relId);
    assert.equal((back.config as C).relation!.limit, null);

    // Retyping a relation is refused either way.
    const rt = await A.changePropType(relId, "text");
    assert.equal(rt.ok, false);
    // The related table can't be swapped.
    const other = await mkTable("ZZ Other");
    const sw = await A.updateProp(relId, { config: { relation: { databaseId: other.id, pairedPropId: backId, limit: 1 } } as never });
    assert.equal(sw.ok, false);

    // Allow several on the project side, one per task: linking a second project replaces the first, and both sides follow.
    const [t1, t2, t3] = await rows(tasks, 3, "T");
    const ps = await rows(projects, 120, "P");
    const link = (u: typeof owner, rowId: string, propId: string, ids: string[]) => ((me = u), R.setRelationLinks(rowId, propId, ids));
    assert.ok((await link(owner, t1.id, relId, [ps[0].id])).ok);
    assert.ok((await link(owner, t1.id, relId, [ps[1].id])).ok);
    const backLinks = async (pid: string) => (await db.select().from(rowLinks).where(and(eq(rowLinks.propId, backId), eq(rowLinks.fromRowId, pid)))).map((l) => l.toRowId);
    assert.deepEqual(await backLinks(ps[0].id), []);
    assert.deepEqual(await backLinks(ps[1].id), [t1.id]);

    // Edit on the source table and only view on the target table is enough; the target row isn't edited, the source row is.
    const before = (await db.select().from(pages).where(eq(pages.id, ps[2].id)))[0].lastEditedAt;
    const viaEditor = await link(editor, t2.id, relId, [ps[2].id]);
    assert.ok(viaEditor.ok, JSON.stringify(viaEditor));
    assert.deepEqual(await backLinks(ps[2].id), [t2.id]);
    assert.equal((await db.select().from(pages).where(eq(pages.id, ps[2].id)))[0].lastEditedAt?.getTime(), before?.getTime());
    assert.equal((await db.select().from(pages).where(eq(pages.id, t2.id)))[0].lastEditedBy, editor.id);
    // ...but not on a row of a table they can only view, and someone with no access can't link at all.
    assert.equal((await link(editor, ps[3].id, backId, [t3.id])).ok, false);
    assert.equal((await link(stranger, t3.id, relId, [ps[3].id])).ok, false);

    // Search: by title and by row ID, newest edit first, 30 a page, already linked left out.
    me = owner;
    const first = await searchLinkableRows(owner, projects.id, "", 0, { rowId: t1.id, propId: relId });
    assert.equal(first.rows.length, 30);
    assert.equal(first.next, 30);
    assert.equal(first.rows[0].title, "P 120");
    assert.ok(!first.rows.some((r) => r.id === ps[1].id));
    assert.equal((await searchLinkableRows(owner, projects.id, "", 90, { rowId: t1.id, propId: relId })).next, null);
    assert.deepEqual((await searchLinkableRows(owner, projects.id, "P 77")).rows.map((r) => r.title), ["P 77"]);
    assert.deepEqual((await searchLinkableRows(owner, projects.id, "#45")).rows.map((r) => r.title), ["P 45"]);
    assert.deepEqual((await searchLinkableRows(owner, projects.id, "p-45")).rows.map((r) => r.title), ["P 45"]);
    assert.deepEqual((await searchLinkableRows(stranger, projects.id, "P 77")).rows, []);

    // 500 links in one cell are accepted, the 501st is LIMIT (the project side allows several).
    const big = await rows(tasks, 501, "B", 10);
    assert.ok((await link(owner, ps[10].id, backId, big.slice(0, 500).map((r) => r.id))).ok);
    const over = await link(owner, ps[10].id, backId, big.map((r) => r.id));
    assert.equal(over.ok, false);
    assert.match((over as { error: string }).error, /500/);
    assert.equal((await link(owner, t1.id, relId, [ps[10].id])).ok, false); // ps[10] is full on its side
  } finally {
    await cleanup(ws.id);
  }
  async function cleanup(wsId: string) {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, wsId))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, wsId));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, wsId));
    }
    await db.delete(users).where(eq(users.workspaceId, wsId));
    await db.delete(workspaces).where(eq(workspaces.id, wsId));
  }
  void attachLinks;
});

test("relations (TB-5): shrink to one, trash and restore, hidden titles, create row, self relation, delete both sides", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const R = load<typeof import("./relation-actions")>("relation-actions");
  const { attachLinks } = load<typeof import("./relations")>("relations");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ relations 2" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const [owner, outsider] = [await person("owner", "owner"), await person("outsider", "member")];
    const mkTable = (title: string) => db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title, kind: "database" }).returning().then((r) => r[0]);
    const [tasks, clients] = [await mkTable("ZZ Tasks"), await mkTable("ZZ Clients")];
    await db.insert(pageShares).values({ pageId: tasks.id, userId: outsider.id, level: "edit", createdBy: owner.id });
    const mkRows = (parent: typeof tasks, titles: string[]) => db.insert(pages).values(titles.map((title, i) => ({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, parentId: parent.id, position: `a${i}`, title, props: {}, rowNumber: i + 1 }))).returning();
    const [t1, t2] = await mkRows(tasks, ["T1", "T2"]);
    const [c1, c2, c3] = await mkRows(clients, ["C1", "C2", "C3"]);
    me = owner;
    const relId = ((await A.addProp(tasks.id, { name: "Clients", type: "relation" })) as { data: string }).data;
    await A.updateProp(relId, { config: { relation: { databaseId: clients.id, pairedPropId: "auto", limit: null, pairedName: "Tasks" } } as never });
    const [rel] = await db.select().from(databaseProps).where(eq(databaseProps.id, relId));
    const backId = (rel.config as C).relation!.pairedPropId!;
    const sumId = ((await A.addProp(clients.id, { name: "Task count", type: "rollup", config: { rollup: { relationPropId: backId, targetPropId: ((await A.addProp(tasks.id, { name: "Note", type: "text" })) as { data: string }).data, fn: "count_all" } } as never })) as { data: string }).data;
    const count = async (id: string) => ((await db.select().from(pages).where(eq(pages.id, id)))[0].computed as Record<string, unknown>)[sumId];
    const links = async (propId: string, from: string) => (await db.select().from(rowLinks).where(and(eq(rowLinks.propId, propId), eq(rowLinks.fromRowId, from)))).map((l) => l.toRowId);

    assert.ok((await R.setRelationLinks(t1.id, relId, [c1.id, c2.id, c3.id])).ok);
    assert.equal(await count(c1.id), 1);

    // Trash hides the link and the rollup; restoring brings both back.
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, c3.id));
    const cell = { id: t1.id, props: {} as Record<string, unknown> };
    await attachLinks(owner, [{ id: relId, type: "relation" }], [cell]);
    assert.deepEqual((cell.props[relId] as { title: string }[]).map((l) => l.title), ["C1", "C2"]);
    // A save from a client that never saw the trashed row keeps its link.
    assert.ok((await R.setRelationLinks(t1.id, relId, [c1.id])).ok);
    assert.deepEqual((await links(relId, t1.id)).sort(), [c1.id, c3.id].sort());
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, c3.id));
    await attachLinks(owner, [{ id: relId, type: "relation" }], [(cell.props = {}, cell)]);
    assert.deepEqual((cell.props[relId] as { title: string }[]).map((l) => l.title), ["C1", "C3"]);

    // Someone who can open Tasks but not Clients gets no titles.
    const seen = { id: t1.id, props: {} as Record<string, unknown> };
    await attachLinks(outsider, [{ id: relId, type: "relation" }], [seen]);
    assert.ok((seen.props[relId] as { restricted?: boolean }[]).every((l) => l.restricted));

    // Create new row from the picker: made in the target table and linked on both sides.
    const made = await R.createLinkedRow(t2.id, relId, "ZZ New client");
    assert.ok(made.ok, JSON.stringify(made));
    const newId = (made as { data: { row: { id: string } } }).data.row.id;
    const [row] = await db.select().from(pages).where(eq(pages.id, newId));
    assert.equal(row.parentId, clients.id);
    assert.deepEqual(await links(backId, newId), [t2.id]);

    // Switch "Allow several" off on the Clients side of Tasks: T1 keeps its first link and the mirror goes too.
    await R.setRelationLinks(t1.id, relId, [c1.id, c2.id]);
    assert.ok((await R.relationShrinkImpact(relId, "this")) >= 1);
    assert.ok((await A.updateProp(relId, { config: { relation: { databaseId: clients.id, pairedPropId: backId, limit: 1 } } as never })).ok);
    assert.equal((await links(relId, t1.id)).length, 1);
    assert.deepEqual(await links(backId, c2.id), []);
    assert.equal(await count(c2.id), 0);

    // Self relation: a row can't link to itself; two fields in one table.
    const addedSelf = await A.addProp(tasks.id, { name: "Blocked by", type: "relation" });
    const selfId = (addedSelf as { data: string }).data;
    assert.ok((await A.updateProp(selfId, { config: { relation: { databaseId: tasks.id, pairedPropId: "auto", limit: null, pairedName: "Blocking" } } as never })).ok);
    const [selfRel] = await db.select().from(databaseProps).where(eq(databaseProps.id, selfId));
    assert.equal((await db.select().from(databaseProps).where(eq(databaseProps.id, (selfRel.config as C).relation!.pairedPropId!)))[0].databasePageId, tasks.id);
    assert.equal((await R.setRelationLinks(t1.id, selfId, [t1.id])).ok, false);
    // The picker of that cell never offers the row itself, neither among the table's rows nor among "any object".
    const offered = (await R.searchRelationTargets(tasks.id, "", 0, { rowId: t1.id, propId: selfId })).rows.map((r) => r.id);
    assert.ok(!offered.includes(t1.id) && offered.includes(t2.id), "the row itself is not offered");
    const anyOffered = (await R.searchLinkObjects(["row"], "", 0, { rowId: t1.id, propId: selfId })).items.map((i) => i.id);
    assert.ok(!anyOffered.includes(t1.id) && anyOffered.includes(t2.id), "nor by the any-object picker");
    assert.ok((await R.setRelationLinks(t1.id, selfId, [t2.id])).ok);
    assert.deepEqual(await links((selfRel.config as C).relation!.pairedPropId!, t2.id), [t1.id]);

    // Moving the table to another home keeps links (they're by row id).
    await db.update(pages).set({ ownerId: outsider.id }).where(eq(pages.id, clients.id));
    assert.equal((await links(relId, t1.id)).length, 1);
    await db.update(pages).set({ ownerId: owner.id }).where(eq(pages.id, clients.id));

    // Deleting either side deletes both, with their links; the rollup shows an error.
    assert.equal((await A.deleteProp(backId, true)).ok, true);
    assert.equal((await db.select().from(databaseProps).where(inArray(databaseProps.id, [relId, backId]))).length, 0);
    assert.equal((await db.select().from(rowLinks).where(inArray(rowLinks.propId, [relId, backId]))).length, 0);
    assert.ok(JSON.stringify(await count(c1.id)).includes("deleted"));
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});

test("relations that link any object (7.2.5): kinds, access, search, trash, delete, counts", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const R = load<typeof import("./relation-actions")>("relation-actions");
  const { attachLinks } = load<typeof import("./relations")>("relations");
  const { searchObjects } = load<typeof import("./object-links")>("object-links");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ relations 3" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const [owner, other, stranger] = [await person("owner", "owner"), await person("other", "member"), await person("stranger", "member")];
    const [tsA, tsB] = await db.insert(teamspaces).values([{ workspaceId: ws.id, name: "ZZ Alpha", iconEmoji: "🚀", visibility: "private", createdBy: owner.id }, { workspaceId: ws.id, name: "ZZ Beta", visibility: "private", createdBy: owner.id }]).returning();
    await db.insert(teamspaceMembers).values([
      { teamspaceId: tsA.id, userId: owner.id, role: "owner", sidebarPosition: "a0" },
      { teamspaceId: tsB.id, userId: other.id, role: "owner", sidebarPosition: "a0" },
      { teamspaceId: tsA.id, userId: stranger.id, role: "member", sidebarPosition: "a0" },
    ]);
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, teamspaceId: tsA.id, ownerId: null, createdBy: owner.id, position: "a0", title: "ZZ", ...v }).returning().then((r) => r[0]);
    const host = await mk({ title: "ZZ Host", kind: "database" });
    const [h1] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: tsA.id, createdBy: owner.id, parentId: host.id, position: "a0", title: "H1", props: {}, rowNumber: 1 }).returning();
    const page = await mk({ title: "ZZ Page one" });
    const table = await mk({ title: "ZZ Table one", kind: "database" });
    const dash = await mk({ title: "ZZ Dash one", kind: "dashboard" });
    const meet = await mk({ title: "ZZ Meet one", kind: "meeting" });
    const [rowOfTable] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: tsA.id, createdBy: owner.id, parentId: table.id, position: "a0", title: "ZZ Row one", props: {}, rowNumber: 1 }).returning();
    const hidden = await mk({ title: "ZZ Page secret", teamspaceId: tsB.id });

    me = owner;
    const relId = ((await A.addProp(host.id, { name: "Links", type: "relation" })) as { data: string }).data;
    const saved = await A.updateProp(relId, { config: { links: { kinds: ["page", "table", "row", "dashboard", "meeting", "teamspace", "person"] } } as never });
    assert.ok(saved.ok, JSON.stringify(saved));
    const countRes = await A.addProp(host.id, { name: "How many", type: "formula", config: { formula: { text: 'prop("Links").length()' } } as never });
    assert.ok(countRes.ok, JSON.stringify(countRes));
    const countId = (countRes as { data: string }).data;
    const [cur] = await db.select().from(databaseProps).where(eq(databaseProps.id, relId));
    assert.equal(cur.config.relation, undefined); // not a table relation: no paired field, no target table

    // Search every kind with one box, grouped by kind; what the viewer can't open is left out.
    const hits = await searchObjects(owner, [], "ZZ", 0, { rowId: h1.id, propId: relId });
    const kinds = new Set(hits.items.map((i) => i.kind));
    for (const k of ["page", "table", "row", "dashboard", "meeting", "teamspace"]) assert.ok(kinds.has(k as never), k);
    assert.ok(!hits.items.some((i) => i.id === hidden.id)); // in a private teamspace the owner isn't in
    const tsOnly = await searchObjects(owner, ["teamspace"], "", 0);
    assert.deepEqual(tsOnly.items.map((i) => i.title), ["ZZ Alpha"]); // owner isn't in Beta
    assert.equal(tsOnly.items[0].iconEmoji, "🚀"); // the teamspace's own icon rides along
    assert.equal(tsOnly.items[0].iconUrl, null);
    assert.deepEqual((await searchObjects(owner, ["person"], "other")).items.map((i) => i.title), ["other"]);
    assert.equal((await searchObjects(other, ["page"], "secret")).items.length, 1); // a member of that teamspace finds it
    assert.deepEqual((await searchObjects(owner, ["page"], "secret")).items, []);
    assert.deepEqual((await searchObjects(stranger, ["page"], "secret")).items, []);
    assert.deepEqual((await searchObjects(owner, ["row"], "Row one")).items.map((i) => i.title), ["ZZ Row one"]);

    // Link one of each kind through the views' write path (ids only).
    const ids = [page.id, table.id, rowOfTable.id, dash.id, meet.id, tsA.id, other.id];
    const res = await R.setRelationLinks(h1.id, relId, ids);
    assert.ok(res.ok, JSON.stringify(res));
    const cell = async (u: typeof owner) => {
      const c = { id: h1.id, props: {} as Record<string, unknown> };
      await attachLinks(u, [{ id: relId, type: "relation", config: cur.config as never }], [c]);
      return (c.props[relId] ?? []) as { id: string; title: string; kind?: string; restricted?: boolean }[];
    };
    const mine = await cell(owner);
    assert.deepEqual(mine.map((i) => i.kind), ["page", "table", "row", "dashboard", "meeting", "teamspace", "person"]);
    assert.equal((mine.find((i) => i.kind === "teamspace") as { icon?: string }).icon, "🚀");
    assert.equal((await db.select().from(rowLinks).where(eq(rowLinks.propId, relId))).length, 5);
    assert.equal((await db.select().from(objectLinks).where(eq(objectLinks.propId, relId))).length, 2);
    // No back-links were written anywhere.
    assert.equal((await db.select().from(rowLinks).where(eq(rowLinks.fromRowId, page.id))).length, 0);
    // The counting formula sees all seven.
    const { withReadValues } = load<typeof import("./relations")>("relations");
    const { getProps } = load<typeof import("./databases")>("databases");
    const counted = async (u: typeof owner) => {
      const [r] = await db.select().from(pages).where(eq(pages.id, h1.id));
      const meta = { createdAt: "2026-12-01T00:00:00Z", createdBy: owner.id, editedAt: null, editedBy: null, number: 1 };
      return (await withReadValues(u, host.id, [{ id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta }], await getProps(host.id), []))[0].computed[countId];
    };
    assert.equal(await counted(owner), 7);

    // Already linked are left out of the picker; a kind the field doesn't allow is refused.
    assert.ok(!(await searchObjects(owner, [], "ZZ", 0, { rowId: h1.id, propId: relId })).items.some((i) => ids.includes(i.id)));
    await A.updateProp(relId, { config: { links: { kinds: ["page"] } } as never });
    assert.equal((await R.setRelationLinks(h1.id, relId, [...ids])).ok, true); // already linked ones stay; nothing new added
    assert.equal((await R.setRelationLinks(h1.id, relId, [...ids, hidden.id])).ok, false);
    await A.updateProp(relId, { config: { links: { kinds: ["page", "table", "row", "dashboard", "meeting", "teamspace", "person"] } } as never });

    // A viewer who can't open the objects sees only restricted entries (the cell shows "N linked rows"); people stay visible.
    const theirs = await cell(other);
    assert.ok(theirs.filter((i) => i.kind !== "person").every((i) => i.restricted));
    assert.ok(theirs.find((i) => i.kind === "person" && !i.restricted));

    // Trash hides, restore brings back; the link stays through a save that never saw it.
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, page.id));
    assert.equal((await cell(owner)).length, 6);
    assert.ok((await R.setRelationLinks(h1.id, relId, (await cell(owner)).map((i) => i.id))).ok);
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, page.id));
    assert.equal((await cell(owner)).length, 7);

    // Hard delete: the page, the teamspace link's teamspace, and the person all take their links with them.
    await db.delete(rowLinks).where(eq(rowLinks.toRowId, dash.id));
    assert.equal((await cell(owner)).length, 6);
    await db.update(users).set({ active: false }).where(eq(users.id, other.id));
    assert.equal((await cell(owner)).some((i) => i.kind === "person"), false);
    await db.update(users).set({ active: true }).where(eq(users.id, other.id));
    await db.delete(objectLinks).where(eq(objectLinks.userId, other.id));
    assert.equal((await cell(owner)).some((i) => i.kind === "person"), false);

    // A long list: 45 pages in one cell all show, in order, and the picker pages through them 30 at a time.
    const many = await db.insert(pages).values(Array.from({ length: 45 }, (_, i) => ({ workspaceId: ws.id, teamspaceId: tsA.id, createdBy: owner.id, position: `b${String(i).padStart(3, "0")}`, title: `ZZ Many ${i}` }))).returning();
    assert.ok((await R.setRelationLinks(h1.id, relId, [...(await cell(owner)).map((i) => i.id), ...many.map((m) => m.id)])).ok);
    assert.equal((await cell(owner)).length, 5 + 45);
    const p1 = await searchObjects(owner, ["page"], "ZZ Many", 0);
    assert.equal(p1.items.length, 30);
    assert.equal(p1.next, 30);
    assert.equal((await searchObjects(owner, ["page"], "ZZ Many", 30)).items.length, 15);

    // Opening and moving: a link is by id, so moving the host table keeps it.
    await db.update(pages).set({ teamspaceId: tsB.id }).where(eq(pages.id, host.id));
    assert.equal((await cell(owner)).length, 5 + 45);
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
