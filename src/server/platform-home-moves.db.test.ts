/*
 * Everything that adds a page under another, and a meeting page that changes home (skipped without DATABASE_URL; run
 * alone): the new page takes the home the parent has at commit, and a meeting page takes its subpages with it.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, inArray, isNull } from "drizzle-orm";
import postgres from "postgres";
import { load, me } from "./platform-test-env.test";
import { purgeAuditLog } from "./test-support/purge-audit";
import { databaseProps, meetingActionItems, meetingTaskTargets, pages, teamspaceMembers } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("a new page under a parent that moves or is trashed meanwhile never keeps the old home", { skip, timeout: 150_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const Dash = load<typeof import("./dashboard-actions")>("dashboard-actions");
  const Sync = load<typeof import("./synced-actions")>("synced-actions");
  const Linked = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const Comp = load<typeof import("./component-actions")>("component-actions");
  const Btn = load<typeof import("./button-actions")>("button-actions");
  const Imp = load<typeof import("./import-actions")>("import-actions");
  const Db = load<typeof import("./database-actions")>("database-actions");
  const Tpl = load<typeof import("./template-actions")>("template-actions");
  const svc = load<typeof import("./meetings/service")>("meetings/service");
  const sum = load<typeof import("./meetings/summary")>("meetings/summary");
  const w = await makeWorld("homes");
  me.user = w.root;
  const other = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
  async function whileWaiting(action: () => Promise<unknown>, change: (q: postgres.TransactionSql) => Promise<unknown>) {
    let done!: Promise<unknown>;
    await other.begin(async (q) => {
      await q`select pg_advisory_xact_lock(hashtextextended(${`table-rows:${w.A.id}`}, 0))`;
      done = action().catch((e: Error) => ({ ok: false, error: e.message }));
      for (let i = 0; ; i++) {
        const [{ n }] = await other<{ n: number }[]>`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`;
        if (n) break;
        assert.ok(i < 500, "the action never waited for the row lock");
        await new Promise((r) => setTimeout(r, 10));
      }
      await change(q);
    });
    return done;
  }
  const children = (id: string) => w.db.select({ t: pages.teamspaceId, o: pages.ownerId }).from(pages).where(eq(pages.parentId, id));
  const page = () => w.page({ title: "ZZ host" });
  const table = async () => {
    const t = await w.page({ kind: "database", title: "ZZ table", props: {} });
    await w.db.insert(databaseProps).values({ databasePageId: t.id, name: "Name", type: "title", position: "a0" });
    return t;
  };
  const sheet = { name: "ZZ sheet", headers: ["Name"], rows: [{ Name: "one" }] };
  const { meetingId } = await svc.startMeeting(w.root, { mode: "notes_only", attendees: [], consent: true });

  /** Each case: a fresh parent, and the call that puts something under it. */
  const cases: Record<string, () => Promise<{ parent: string; act: () => Promise<unknown> }>> = {
    dashboard: async () => {
      const p = await page();
      return { parent: p.id, act: () => Dash.createDashboard({ parentId: p.id }) };
    },
    "synced block": async () => {
      const p = await page();
      return { parent: p.id, act: () => Sync.createSyncedBlock(p.id) };
    },
    "inline table": async () => {
      const p = await page();
      return { parent: p.id, act: () => Linked.createInlineTable({ hostPageId: p.id, hostBlockId: "b1" }) };
    },
    "table inside a page": async () => {
      const p = await page();
      return { parent: p.id, act: () => Db.createDatabase({ parentId: p.id, template: "blank" }) };
    },
    "component row": async () => {
      const t = await table();
      return { parent: t.id, act: () => Comp.addComponentRow(t.id, { today: "2026-12-22" }) };
    },
    button: async () => {
      const t = await table();
      return { parent: t.id, act: () => Btn.runButtonActions({ actions: [{ type: "add_row", databaseId: t.id, values: {} }], today: "2026-12-22" }) };
    },
    "row from the New button": async () => {
      const t = await table();
      return { parent: t.id, act: () => Tpl.addRowFrom(t.id) };
    },
    "import into a table": async () => {
      const t = await table();
      const [title] = await w.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, t.id));
      return { parent: t.id, act: () => Imp.importIntoTable(w.root, t, [sheet], { mappings: [{ header: "Name", targetPropId: title.id }] }) };
    },
    "import as a new table": async () => {
      const p = await page();
      return { parent: p.id, act: () => Imp.importIntoNewTables(w.root, { teamspaceId: w.ts.id, ownerId: null }, p.id, [sheet], { sheets: [{ index: 0, name: "ZZ new", columns: [{ header: "Name", type: "title" }] }] }) };
    },
    "meeting action item": async () => {
      const t = await table();
      const [title] = await w.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, t.id));
      const target = await sum.saveTaskTarget(w.root, { name: `ZZ tasks ${t.id.slice(0, 8)}`, tableId: t.id, fieldMap: { title: title.id } });
      const [item] = await w.db.insert(meetingActionItems).values({ meetingId, source: "person", text: "ZZ item", position: "a0" }).returning();
      return { parent: t.id, act: () => sum.sendActionItems(w.root, meetingId, [item.id], target.id) };
    },
  };

  try {
    const bad: string[] = [];
    for (const [name, make] of Object.entries(cases)) {
      try {
        const control = await make();
        const res = await control.act();
        assert.ok((await children(control.parent)).length, `${name}: the call works when nothing changes ${JSON.stringify(res)}`);

        const moved = await make();
        await whileWaiting(moved.act, (q) => q`update pages set teamspace_id = null, owner_id = ${w.root.id} where id = ${moved.parent}`);
        if ((await children(moved.parent)).some((c) => c.t !== null || c.o !== w.root.id)) bad.push(`${name}: kept the teamspace after its parent went private`);

        const trashed = await make();
        await whileWaiting(trashed.act, (q) => q`update pages set deleted_at = now() where id = ${trashed.parent}`);
        if ((await children(trashed.parent)).length) bad.push(`${name}: added under a page in Trash`);
      } catch (e) {
        bad.push(`${name}: ${(e as Error).message}`);
      }
    }
    assert.deepEqual(bad, []);
  } finally {
    await other.end();
    await w.db.delete(meetingTaskTargets).where(eq(meetingTaskTargets.workspaceId, w.A.id));
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});

test("a meeting page that changes home or owner takes its subpages along", { skip, timeout: 60_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const svc = load<typeof import("./meetings/service")>("meetings/service");
  const ctxs = load<typeof import("./meetings/context")>("meetings/context");
  const people = load<typeof import("./meetings/people")>("meetings/people");
  const w = await makeWorld("rehome");
  me.user = w.root;
  const homes = async (...ids: string[]) => {
    const rows = await w.db.select({ id: pages.id, t: pages.teamspaceId, o: pages.ownerId }).from(pages).where(inArray(pages.id, ids));
    return ids.map((id) => rows.find((r) => r.id === id)!).map((r) => (r.t ? "team" : r.o));
  };
  try {
    const { meetingId } = await svc.startMeeting(w.root, { mode: "notes_only", attendees: [], consent: true, context: { type: "teamspace", id: w.ts.id } });
    const sub = await w.page({ parentId: meetingId, ownerId: w.root.id, title: "ZZ sub" });
    const deeper = await w.page({ parentId: sub.id, ownerId: w.root.id, title: "ZZ deeper", deletedAt: new Date() });
    // A meeting someone moved under this one keeps its own home.
    const nested = await w.page({ parentId: meetingId, ownerId: w.alice.id, kind: "meeting", title: "ZZ nested" });

    await ctxs.moveMeetingContext(w.root, meetingId, { context: { type: "personal" } });
    assert.deepEqual(await homes(meetingId, sub.id, deeper.id), Array(3).fill(w.root.id), "nothing stays readable in the teamspace");
    assert.deepEqual(await homes(nested.id), ["team"]);

    await people.transferOwnership(w.root, meetingId, w.alice.id);
    assert.deepEqual(await homes(meetingId, sub.id, deeper.id), Array(3).fill(w.alice.id), "transfer");

    await people.transferOwnership(w.alice, meetingId, w.root.id);
    await ctxs.moveMeetingContext(w.root, meetingId, { context: { type: "teamspace", id: w.ts.id } });
    assert.deepEqual(await homes(meetingId, sub.id, deeper.id), Array(3).fill("team"));
  } finally {
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});

test("a pasted copy of an inline table goes under the page it is pasted on, with that page's home", { skip, timeout: 60_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const Linked = load<typeof import("./linked-view-actions")>("linked-view-actions");
  const w = await makeWorld("paste");
  me.user = w.root;
  const get = async (id: string) => (await w.db.select().from(pages).where(eq(pages.id, id)))[0];
  try {
    const from = await w.page({ title: "ZZ from" });
    const table = await w.page({ kind: "database", title: "ZZ inline", parentId: from.id, accessRestricted: true, props: { inline: true, block: "b0" } });
    const row = await w.page({ parentId: table.id, title: "ZZ row" });
    const host = await w.page({ title: "ZZ private", teamspaceId: null, ownerId: w.root.id });
    const paste = async (hostPageId: string, blockId: string) => {
      const r = await Linked.claimInlineDatabase({ databaseId: table.id, hostPageId, blockId, original: true });
      assert.ok(r.ok && r.data.copied, JSON.stringify(r));
      return get(r.data.databaseId);
    };
    const copy = await paste(host.id, "b1");
    assert.deepEqual([copy.parentId, copy.teamspaceId, copy.ownerId, copy.title], [host.id, null, w.root.id, "ZZ inline (copy)"]);
    assert.equal(copy.accessRestricted, true, "a restricted table stays restricted in the copy");
    const rows = await w.db.select().from(pages).where(and(eq(pages.parentId, copy.id), isNull(pages.deletedAt)));
    assert.deepEqual(rows.map((r) => [r.teamspaceId, r.ownerId]), [[null, w.root.id]]);
    assert.equal((await get(table.id)).parentId, from.id, "the original stays");
    assert.equal((await get(row.id)).teamspaceId, w.ts.id);
    // Duplicated on its own page it stays beside the original.
    const twin = await paste(from.id, "b2");
    assert.deepEqual([twin.parentId, twin.teamspaceId, twin.accessRestricted], [from.id, w.ts.id, true]);
  } finally {
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});

test("a page added while ownership changes is not left behind", { skip, timeout: 60_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const Access = load<typeof import("./access-actions")>("access-actions");
  const Org = load<typeof import("./org-actions")>("org-actions");
  const w = await makeWorld("handover");
  me.user = w.root;
  const other = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
  /** Does what createPage does: takes the row lock, reads `parent`'s home, then (after `action` reached the lock or finished) adds a page under it. */
  async function addingMeanwhile(parent: string, action: () => Promise<{ ok: boolean }>) {
    let done!: Promise<{ ok: boolean }>;
    let child = "";
    await other.begin(async (q) => {
      await q`select pg_advisory_xact_lock(hashtextextended(${`table-rows:${w.A.id}`}, 0))`;
      const [home] = await q<{ teamspace_id: string | null; owner_id: string | null }[]>`select teamspace_id, owner_id from pages where id = ${parent}`;
      let settled = false;
      done = action().finally(() => (settled = true));
      for (let i = 0; !settled && i < 500; i++) {
        const [{ n }] = await other<{ n: number }[]>`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`;
        if (n) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      // The insert also locks the creator's users row: an action that locked people before rows would deadlock here.
      [{ id: child }] = await q<{ id: string }[]>`insert into pages (workspace_id, teamspace_id, owner_id, parent_id, position, title, created_by)
        values (${w.A.id}, ${home.teamspace_id}, ${home.owner_id}, ${parent}, 'a0', 'ZZ late', ${w.root.id}) returning id`;
    });
    const res = await done;
    assert.ok(res.ok, JSON.stringify(res));
    return (await w.db.select({ t: pages.teamspaceId, o: pages.ownerId }).from(pages).where(eq(pages.id, child)))[0];
  }
  try {
    const mine = await w.page({ title: "ZZ mine", teamspaceId: null, ownerId: w.root.id });
    assert.deepEqual(await addingMeanwhile(mine.id, () => Access.transferOwnership(mine.id, w.alice.id)), { t: null, o: w.alice.id }, "transfer");

    await w.db.insert(teamspaceMembers).values({ teamspaceId: w.ts.id, userId: w.carol.id, role: "member", sidebarPosition: "a0" });
    const theirs = await w.page({ title: "ZZ theirs", teamspaceId: null, ownerId: w.carol.id });
    assert.deepEqual(await addingMeanwhile(theirs.id, () => Org.removeMember(w.carol.id, w.ts.id)), { t: w.ts.id, o: null }, "removing a person");
  } finally {
    await other.end();
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    await w.cleanup();
  }
});
