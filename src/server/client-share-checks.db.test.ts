/*
 * 7.6 AC-10 and AC-13: the "every row will be visible" count before a view goes to a client with no filter, and View as client
 * before anything is shared. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-share-checks.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { clientCompanies, databaseViews, users } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("7.6 AC-10, AC-13", { skip: !process.env.DATABASE_URL }, async () => {
  const w = await makeWorld();
  const { db } = w;
  const V = load<typeof import("./client-view-actions")>("client-view-actions");
  const P = load<typeof import("./preview-as-client")>("preview-as-client");
  try {
    const [co] = await db.insert(clientCompanies).values({ workspaceId: w.A.id, name: "ZZ Acme" }).returning();
    await db.update(users).set({ clientCompanyId: co!.id }).where(eq(users.id, w.guest.id));
    const table = await w.mk({ title: "ZZ table", kind: "database" });
    const status = await w.prop(table.id, "Note", "text");
    for (const n of [1, 2, 3]) await w.mk({ title: `ZZ row ${n}`, parentId: table.id });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "ZZ view", spec: { type: "table", filter: { op: "and", children: [] } }, position: "a0", createdBy: w.owner.id }).returning();
    const scope = { extraFilter: { op: "and" as const, children: [] }, fieldIds: [status.id], companyMode: false, allowRowPeek: false, allowExport: false, allowApproveProp: null };
    as(w.owner);
    assert.deepEqual(await V.everyRowCount(view!.id, scope), { ok: true, data: 3 });
    assert.deepEqual(await V.everyRowCount(view!.id, { ...scope, companyMode: true }), { ok: true, data: null });
    assert.deepEqual(await V.everyRowCount(view!.id, { ...scope, extraFilter: { op: "and", children: [{ propId: status.id, op: "is", value: "x" }] } }), { ok: true, data: null });
    await db.update(databaseViews).set({ spec: { type: "table", filter: { op: "and", children: [{ propId: status.id, op: "is", value: "x" }] } } }).where(eq(databaseViews.id, view!.id));
    assert.deepEqual(await V.everyRowCount(view!.id, scope), { ok: true, data: null });
    await db.update(databaseViews).set({ spec: { type: "table", filter: { op: "and", children: [] } } }).where(eq(databaseViews.id, view!.id));
    // Only someone who may share the view is told: not a client, not a member who can edit the table, not another organisation.
    await w.share(table.id, w.member.id, "edit");
    for (const u of [w.guest, w.member, w.bOwner]) {
      as(u);
      assert.equal((await V.everyRowCount(view!.id, scope)).ok, false, u.name);
    }

    // Nothing is shared yet: every client can be picked, and "a client with nothing else shared".
    const page = await w.mk({ title: "ZZ proposal" });
    const targets = await P.previewTargets(w.owner as never, page.id);
    assert.deepEqual(targets.clients, []);
    assert.deepEqual(targets.others?.map((c) => c.id), [w.guest.id]);
    const nobody = { companyId: null, pageIds: [page.id] };
    assert.equal((await P.previewPage(w.owner as never, nobody, page.id))?.title, "ZZ proposal");
    assert.deepEqual((await P.previewNav(w.owner as never, nobody)).pages.map((p) => p.id), [page.id]);
    const draft = { userId: w.guest.id, draftPage: page.id };
    assert.equal((await P.previewPage(w.owner as never, draft, page.id))?.title, "ZZ proposal");
    assert.deepEqual((await P.previewNav(w.owner as never, draft)).pages.map((p) => p.id), [page.id]);
    assert.equal(await P.previewPage(w.owner as never, { userId: w.guest.id }, page.id), null, "without the draft it is not shared");
    await assert.rejects(P.previewPage(w.member as never, draft, page.id).then((r) => { if (r) return r; throw new Error("GONE"); }));
  } finally {
    await w.cleanup().catch(() => undefined);
  }
});
