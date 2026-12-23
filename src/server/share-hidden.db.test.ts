/*
 * R36-A (7.6 AC-25 with AC-10 and AC-13): sharing a view with a client is no way to read a column hidden from yourself.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { defaultSpec } from "../lib/views/spec";
import { databaseProps, databaseViews, pageShares, users, clientViewScopes } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end: () => Promise<void> } }).sql?.end());

test("client share and View as client keep hidden columns hidden from the sharer", async (t) => {
  const w = await makeWorld();
  t.after(() => w.cleanup());
  const { db, owner, member, guest } = w;
  const V = load<typeof import("./view-actions")>("view-actions");
  const LV = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const CV = load<typeof import("./client-view-actions")>("client-view-actions");
  const PC = load<typeof import("./preview-as-client")>("preview-as-client");
  await db.update(users).set({ role: "guest" }).where(eq(users.id, guest.id));

  const table = await w.mk({ title: "ZZ fees", kind: "database" });
  await db.insert(pageShares).values({ pageId: table.id, userId: member.id, level: "full", createdBy: owner.id });
  const name = await w.prop(table.id, "Name", "title");
  const fee = await w.prop(table.id, "SecretFee", "number", { position: "a1" });
  const mfee = await w.prop(table.id, "SecretMemberFee", "number", { position: "a2" });
  const phase = await w.prop(table.id, "SecretPhase", "select", { position: "a3", options: [{ id: "o_a", name: "SecretOption", color: "gray" }] });
  const note = await w.prop(table.id, "Note", "text", { position: "a4" });
  await w.mk({ parentId: table.id, title: "ZZ one", position: "a1", props: { [fee.id]: 7771, [mfee.id]: 8881, [phase.id]: "o_a", [note.id]: "n1" } });
  await w.mk({ parentId: table.id, title: "ZZ two", position: "a2", props: { [fee.id]: 3, [mfee.id]: 4, [note.id]: "n2" } });
  const F = (propId: string, value: unknown, op = "gte") => ({ op: "and" as const, children: [{ propId, op, value }] });
  const none = { op: "and" as const, children: [] };
  const view = (spec: object, n: string) => db.insert(databaseViews).values({ databasePageId: table.id, name: n, spec: { ...defaultSpec(), ...spec }, position: "a0", createdBy: owner.id }).returning().then((r) => r[0]!);
  const plain = await view({}, "ZZ plain");
  const owners = await view({ filter: F(fee.id, 5000) }, "ZZ owner filtered");
  const hide = (id: string, from: ("guest" | "member")[]) => db.update(databaseProps).set({ hiddenFrom: from }).where(eq(databaseProps.id, id));
  await hide(fee.id, ["guest", "member"]);
  await hide(phase.id, ["guest", "member"]);
  await hide(mfee.id, ["member"]);

  const scope = (fieldIds: string[], extraFilter: unknown = none, more: object = {}) => ({ extraFilter, fieldIds, companyMode: false, allowRowPeek: true, allowExport: true, allowApproveProp: null, ...more });
  const to = { userId: guest.id };
  const refused = (r: { ok: boolean; error?: string }, what: string) => {
    assert.equal(r.ok, false, what);
    assert.doesNotMatch(r.error!, /Secret/, `${what}: not named`);
  };
  const shareIds: string[] = [];
  const share = async (viewId: string, input: unknown) => {
    const r = await CV.shareView(viewId, to, input);
    assert.ok(r.ok, JSON.stringify(r));
    shareIds.push(r.data);
    return r.data;
  };
  const unshare = async (id: string) => assert.ok((await CV.unshareView(id)).ok);
  const asClient = async (shareId: string) => {
    const before = { ...member };
    as((await db.select().from(users).where(eq(users.id, guest.id)))[0]!);
    const r = await CV.getClientView(shareId);
    as(before);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  };

  as(member);
  await t.test("a new share can't tick or filter on a column hidden from the sharer", async () => {
    refused(await CV.shareView(plain.id, to, scope([name.id, mfee.id])), "ticked");
    refused(await CV.shareView(plain.id, to, scope([name.id], F(fee.id, 5000))), "filtered");
  });

  await t.test("nor can a change of scope", async () => {
    const id = await share(plain.id, scope([name.id]));
    refused(await CV.changeViewScope(id, scope([name.id, mfee.id])), "ticked");
    refused(await CV.changeViewScope(id, scope([name.id], F(fee.id, 7771))), "filtered");
    refused(await CV.changeViewScope(id, scope([name.id], { op: "and", children: [F(fee.id, 1)] })), "filtered in a group");
    await unshare(id);
  });

  await t.test("View as client refuses when the view's own filter uses one", async () => {
    const id = await share(owners.id, scope([name.id]));
    await assert.rejects(PC.previewView(member, to, id), (e: Error) => !/Secret/.test(e.message));
    as(owner);
    assert.equal((await PC.previewView(owner, to, id)).rows.length, 1, "an owner still can");
    as(member);
    await unshare(id);
  });

  await t.test("View as client refuses a saved search, which looks in every column", async () => {
    const searched = await view({ search: "7771" }, "ZZ searched");
    const id = await share(searched.id, scope([name.id]));
    await assert.rejects(PC.previewView(member, to, id));
    await unshare(id);
  });

  await t.test("what an owner shared stays, is not named, and survives a member's save", async () => {
    as(owner);
    const id = await share(plain.id, scope([name.id, mfee.id], F(fee.id, 5000)));
    const before = await asClient(id);
    assert.deepEqual([before.rows.length, before.fields.map((f) => f.name)], [1, ["Name", "SecretMemberFee"]]);
    as(member);
    const list = await CV.listViewShares(plain.id);
    assert.ok(list.ok);
    const text = JSON.stringify(list.data);
    for (const hidden of ["Secret", fee.id, mfee.id, phase.id, "5000"]) assert.ok(!text.includes(hidden), hidden);
    await assert.rejects(PC.previewView(member, to, id), "a shown column and the filter are hidden from the member");
    const seen = list.data.shares.find((s) => s.id === id)!.scope;
    const saved = await CV.changeViewScope(id, { ...seen, allowExport: false });
    assert.ok(saved.ok, JSON.stringify(saved));
    const [stored] = await db.select().from(clientViewScopes).where(eq(clientViewScopes.viewShareId, id));
    assert.deepEqual(stored!.fieldIds, [name.id, mfee.id]);
    assert.ok(JSON.stringify(stored!.extraFilter).includes(fee.id) && stored!.allowExport === false);
    // A condition of the member's own joins the owner's; it can't stand in for it, and "any of" can't widen it.
    const added = await CV.changeViewScope(id, { ...seen, extraFilter: { op: "or", children: [{ propId: note.id, op: "is", value: "n2" }] } });
    assert.ok(added.ok, JSON.stringify(added));
    assert.equal((await asClient(id)).rows.length, 0);
    assert.ok((await CV.changeViewScope(id, seen)).ok);
    assert.deepEqual(await asClient(id).then((v) => v.rows), before.rows, "the client sees what they saw");
    await unshare(id);
  });

  await t.test("S-2: a member can't remove or widen an owner's hidden condition, in a view or in a share", async () => {
    const fee5000 = { propId: fee.id, op: "gte", value: 5000 };
    const has = (value: string) => ({ propId: note.id, op: "contains", value });
    const all = (...children: unknown[]) => ({ op: "and", children });
    const any = (...children: unknown[]) => ({ op: "or", children });
    const V2 = load<typeof import("./views")>("views");
    const titles = async (shareId: string) => (await asClient(shareId)).rows.map((r) => r.cells[name.id]);
    // What the member's screen shows of the view, then their save of it with another filter.
    const save = async (viewId: string, filter: unknown) => {
      const [row] = await db.select().from(databaseViews).where(eq(databaseViews.id, viewId));
      const seen = V2.listViews ? (await V2.listViews(member, table.id, (await load<typeof import("./databases")>("databases").getVisibleProps(member, table.id)) as never)).find((v) => v.id === viewId)!.spec : (row!.spec as never);
      const r = await V.updateView(table.id, viewId, { spec: { ...seen, filter: filter ?? seen.filter }, base: seen });
      assert.ok(r.ok, JSON.stringify(r));
    };
    for (const [what, stored, edit] of [
      ["any of, added", all(fee5000), any(has("n2"), has("zz"))],
      ["a mixed group, edited", all(all(fee5000, has("n"))), all(all(has("n2")))],
      ["a mixed group, cleared", all(all(fee5000, has("n"))), all()],
      ["a mixed any-of group, edited", all(any(fee5000, has("n1"))), all(any(has("n")))],
      ["any of at the top", any(fee5000, has("zz")), all(has("n"))],
    ] as const) {
      as(owner);
      const v = await view({ filter: stored }, `ZZ ${what}`);
      const id = await share(v.id, scope([name.id]));
      assert.deepEqual(await titles(id), ["ZZ one"], what);
      as(member);
      await save(v.id, undefined);
      assert.deepEqual(await titles(id), ["ZZ one"], `${what}: unchanged`);
      const [kept] = await db.select().from(databaseViews).where(eq(databaseViews.id, v.id));
      // (the stored conditions also carry the column's type, stampFilter)
      assert.deepEqual(JSON.parse(JSON.stringify((kept!.spec as { filter: unknown }).filter), (k, x) => (k === "type" ? undefined : x)), stored, `${what}: put back whole`);
      await save(v.id, edit);
      assert.ok((await titles(id)).every((x) => x === "ZZ one"), `${what}: in the view`);
      as(owner);
      await unshare(id);

      const s2 = await share(plain.id, scope([name.id], stored));
      as(member);
      const list = await CV.listViewShares(plain.id);
      assert.ok(list.ok);
      const seen = list.data.shares.find((x) => x.id === s2)!.scope;
      assert.ok((await CV.changeViewScope(s2, seen)).ok);
      assert.deepEqual(await titles(s2), ["ZZ one"], `${what}: share unchanged`);
      const r = await CV.changeViewScope(s2, { ...seen, extraFilter: edit });
      assert.ok(r.ok, JSON.stringify(r));
      assert.ok((await titles(s2)).every((x) => x === "ZZ one"), `${what}: in the share`);
      as(owner);
      await unshare(s2);
      as(member);
    }
  });

  await t.test("S2-a: switching all/any doesn't pile up groups or copies, and the screen is told part of the filter isn't theirs", async () => {
    const { mergeFilter, pruneHidden } = load<typeof import("./hidden-props")>("hidden-props");
    type G = Parameters<typeof mergeFilter>[0];
    const hidden = new Set([fee.id]);
    const fee5000 = { propId: fee.id, op: "gte", value: 5000 };
    const has = (value: string) => ({ propId: note.id, op: "contains", value });
    const g = (op: "and" | "or", ...children: unknown[]) => ({ op, children }) as G;
    const size = (x: unknown): number => ((x as G).children ? 1 + (x as G).children.reduce((n: number, c) => n + size(c), 0) : 1);
    const edited = (x: unknown, value: string): unknown => ((x as G).children ? { op: (x as G).op, children: (x as G).children.map((c) => edited(c, value)) } : { ...(x as object), value });
    for (const first of [g("or", fee5000, has("n")), g("and", g("or", fee5000, has("n"))), g("and", fee5000, has("n"))]) {
      let stored = mergeFilter(first, g("and", g("and", has("n1"), has("n2"))), hidden);
      const sizes: number[] = [];
      for (let i = 0; i < 6; i++) {
        // The person switches the top group to "any of" while it holds their one group, then edits their values.
        let seen = pruneHidden(stored, hidden);
        if (seen.children.length === 1) stored = mergeFilter(stored, g("or", ...seen.children), hidden);
        seen = pruneHidden(stored, hidden);
        stored = mergeFilter(stored, edited(seen, `v${i}`) as G, hidden);
        sizes.push(size(stored));
      }
      assert.equal(sizes.at(-1), sizes[1], JSON.stringify([sizes, stored]));
      assert.ok(JSON.stringify(stored).includes(fee.id));
    }

    as(owner);
    const v = await view({ filter: g("and", fee5000, has("n")) }, "ZZ told");
    const s1 = await share(plain.id, scope([name.id], g("and", fee5000)));
    const s2 = await share(v.id, scope([name.id], g("and", has("n"))));
    const { listViews } = load<typeof import("./views")>("views");
    const { getVisibleProps } = load<typeof import("./databases")>("databases");
    const told = async (u: typeof owner) => (await listViews(u, table.id, (await getVisibleProps(u, table.id)) as never)).find((x) => x.id === v.id)!.hiddenFilter ?? false;
    assert.equal(await told(owner), false);
    as(member);
    assert.equal(await told(member), true);
    const shares = async (viewId: string, id: string) => {
      const r = await CV.listViewShares(viewId);
      assert.ok(r.ok);
      return r.data.shares.find((x) => x.id === id)!.hiddenFilter;
    };
    assert.equal(await shares(plain.id, s1), true);
    assert.equal(await shares(v.id, s2), false);
    as(owner);
    await unshare(s1);
    await unshare(s2);
    as(member);
  });

  await t.test("a saved view can't gain a rule on a hidden column", async () => {
    const rules = [{ filter: F(fee.id, 7771) }, { sorts: [{ propId: fee.id, dir: "asc" as const }] }, { group: { propId: phase.id } }, { calcs: { [fee.id]: "sum" as const } }, { colorRules: [{ target: "row", color: "red", filter: F(fee.id, 1) }] }];
    for (const rule of rules) {
      const what = JSON.stringify(Object.keys(rule));
      refused(await V.createView(table.id, { name: "ZZ mine", spec: { ...defaultSpec(), ...rule } }), `create ${what}`);
      refused(await V.updateView(table.id, plain.id, { spec: { ...defaultSpec(), ...rule } }), `update ${what}`);
      refused(await LV.updateLinkedView(plain.id, { spec: { ...defaultSpec(), ...rule } }), `linked ${what}`);
    }
    assert.ok((await V.createView(table.id, { name: "ZZ fine", spec: { ...defaultSpec(), filter: F(note.id, "n1", "is") } })).ok);
    // The owner's filtered view is still saved by the member as before, and keeps its filter.
    assert.ok((await V.updateView(table.id, owners.id, { name: "ZZ renamed", spec: { ...defaultSpec(), search: "" } })).ok);
    const [kept] = await db.select().from(databaseViews).where(eq(databaseViews.id, owners.id));
    assert.ok(JSON.stringify(kept!.spec).includes(fee.id));
    const host = await w.mk({ title: "ZZ host" });
    await db.insert(pageShares).values({ pageId: host.id, userId: member.id, level: "full", createdBy: owner.id });
    refused(await LV.migrateTableComponent({ hostPageId: host.id, hostBlockId: "b1", config: JSON.stringify({ tableId: table.id, filters: [{ propId: fee.id, op: "equals", value: "7771" }] }) }), "migrated filter");
    refused(await LV.migrateTableComponent({ hostPageId: host.id, hostBlockId: "b2", config: JSON.stringify({ tableId: table.id, sort: { propId: fee.id, dir: "asc" } }) }), "migrated sort");
    assert.ok((await LV.migrateTableComponent({ hostPageId: host.id, hostBlockId: "b3", config: JSON.stringify({ tableId: table.id }) })).ok);
  });
});
