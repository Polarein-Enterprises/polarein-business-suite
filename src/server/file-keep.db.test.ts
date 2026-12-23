/*
 * FL-1 to FL-6: what keeps an uploaded file alive, the 7 days before bytes go, and the races around deleting for good.
 *   pnpm exec tsx --env-file=.env --test src/server/file-keep.db.test.ts        (also with PBS_RLS=1)
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import * as X from "./db/schema";
import { as, load } from "./search/test-world";

after(async () => {
  for (const p of (globalThis as unknown as { __pbsPools?: Map<string, { client: { end: () => Promise<void> } }> }).__pbsPools?.values() ?? []) await p.client.end();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

function body(id: string) {
  const d = new Y.Doc();
  const g = new Y.XmlElement("blockGroup");
  d.getXmlFragment("document-store").insert(0, [g]);
  const b = new Y.XmlElement("image");
  b.setAttribute("url", `/api/files/${id}`);
  g.insert(0, [b]);
  return Buffer.from(Y.encodeStateAsUpdate(d));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { open, wait };
};

test("every column that can hold a link is searched or allowed with a reason", { skip: !process.env.DATABASE_URL }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { SEARCHED, ALLOWED } = load<typeof import("./file-places")>("file-places");
  const rows = await db.execute<{ c: string }>(sql`
    select table_name || '.' || column_name as c from information_schema.columns
    where table_schema = 'public' and data_type in ('jsonb', 'json', 'text', 'bytea', 'ARRAY', 'character varying')`);
  const searched = Object.entries(SEARCHED).flatMap(([t, p]) => p.cols.map((c) => `${t}.${c}`));
  const allowed = Object.values(ALLOWED).flatMap((list) => list.split(/\s+/).filter(Boolean));
  const listed = [...searched, ...allowed];
  assert.deepEqual(listed.filter((c, i) => listed.indexOf(c) !== i), [], "listed twice");
  // page_events is in older databases only.
  assert.deepEqual([...rows].map((r) => r.c).filter((c) => !listed.includes(c) && !c.startsWith("page_events.")), [], "new columns: search them or allow them in src/server/file-places.ts");
  const real = new Set([...rows].map((r) => r.c));
  assert.deepEqual(listed.filter((c) => !real.has(c)), [], "listed columns that no longer exist");
});

test("keeping, the 7 days, and the races", { skip: !process.env.DATABASE_URL, timeout: 300_000 }, async () => {
  const uploads = await mkdtemp(path.join(tmpdir(), "zz-keep-"));
  process.env.UPLOAD_DIR = uploads;
  process.env.EXPORT_DIR = path.join(uploads, "exports");
  const { db } = load<typeof import("./db/index")>("db/index");
  const { asSystem, withWorkspace } = load<typeof import("./db/tenant")>("db/tenant");
  const F = load<typeof import("./files")>("files");
  const R = load<typeof import("./file-rows")>("file-rows");
  const A = load<typeof import("./actions")>("actions");
  const V = load<typeof import("./table-versions")>("table-versions");
  const E = load<typeof import("./table-engine")>("table-engine");
  const tag = `zz-keep-${Date.now()}`;
  const [ws, ws2] = await asSystem(() => db.insert(X.workspaces).values([{ name: `ZZ ${tag}` }, { name: `ZZ ${tag}b` }]).returning());
  const [ann, bob] = await asSystem(() => db.insert(X.users).values(["ann", "bob"].map((n) => ({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: `ZZ ${n}`, role: n === "ann" ? ("owner" as const) : ("member" as const) }))).returning());
  const [eve] = await asSystem(() => db.insert(X.users).values({ workspaceId: ws2.id, email: `eve-${tag}@example.com`, name: "ZZ eve", role: "owner" }).returning());
  const days = (n: number) => new Date(Date.now() + n * 86_400_000);
  const sweep = (n: number) => asSystem(() => R.sweepRemovedFiles(days(n), [ws.id]));
  try {
    await withWorkspace(ws.id, async () => {
      as(ann);
      const [ts] = await db.insert(X.teamspaces).values({ workspaceId: ws.id, name: tag, createdBy: ann.id }).returning();
      await db.insert(X.teamspaceMembers).values([ann, bob].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: "member" as const, sidebarPosition: "a0" })));
      let n = 0;
      const page = async (v: Partial<typeof X.pages.$inferInsert> = {}) =>
        (await db.insert(X.pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: ann.id, position: `a${++n}`, title: `ZZ ${n}`, ...v }).returning())[0];
      const upload = (pageId: string) => F.saveFileBytes(ws.id, ann.id, { bytes: new TextEncoder().encode("zz"), name: "zz.png", mime: "image/png", pageId });
      const disk = (f: { storageKey: string | null }) => existsSync(path.join(uploads, f.storageKey!));
      const row = async (id: string) => (await db.select().from(X.files).where(eq(X.files.id, id)))[0];
      const trash = (id: string) => db.update(X.pages).set({ deletedAt: new Date(), trashRootId: id }).where(eq(X.pages.id, id));
      const forEver = async (id: string) => {
        await trash(id);
        const r = await A.deletePageForever(id);
        assert.ok(r.ok, JSON.stringify(r));
      };
      const opens = async (u: typeof ann, id: string) => {
        as(u);
        const ok = await F.requireFile(u, id).then(() => true, () => false);
        as(ann);
        return ok;
      };

      // FL-1: the places that were missed.
      const host = await page();
      const table = await page({ kind: "database" });
      const L = (id: string) => `/api/files/${id}`;
      const cell = (id: string) => [{ name: "zz", url: L(id) }];
      const places: Record<string, (id: string) => Promise<unknown>> = {
        "table version": (id) => db.insert(X.tableVersions).values({ databasePageId: table.id, auto: false, createdBy: ann.id, snapshot: { rows: [{ props: { a: cell(id) } }] } as never }),
        "saved component": (id) => db.insert(X.savedComponents).values({ workspaceId: ws.id, name: "ZZ", createdBy: ann.id, blocks: [{ type: "image", props: { url: L(id) } }] as never }),
        "column config": (id) => db.insert(X.databaseProps).values({ databasePageId: table.id, name: `ZZ ${id}`, type: "button", position: "a0", config: { button: { actions: [{ values: { a: cell(id) } }] } } as never }),
        "workflow draft": (id) => db.insert(X.workflows).values({ workspaceId: ws.id, name: "ZZ", createdBy: ann.id, draft: { v: { a: cell(id) } } as never }),
        "workflow version": async (id) => {
          const [w] = await db.insert(X.workflows).values({ workspaceId: ws.id, name: "ZZ v", createdBy: ann.id, draft: {} as never }).returning();
          await db.insert(X.workflowVersions).values({ workspaceId: ws.id, workflowId: w.id, number: 1, graph: { v: cell(id) } as never, publishedBy: ann.id });
        },
        "teamspace resource": (id) => db.insert(X.teamspaceResources).values({ teamspaceId: ts.id, title: "ZZ", url: `https://zz.example.com${L(id)}`, position: "a0", createdBy: ann.id }),
        "meeting notes": async (id) => {
          const m = await page({ kind: "meeting" });
          await db.insert(X.meetings).values({ id: m.id, workspaceId: ws.id, ownerUserId: ann.id, mode: "in_person", language: "en", heldAt: new Date() });
          await db.insert(X.meetingNotes).values({ meetingId: m.id, userId: ann.id, content: [{ type: "image", props: { url: L(id) } }] as never });
        },
        "meeting template": (id) => db.insert(X.meetingTemplates).values({ workspaceId: ws.id, name: "ZZ", noteKind: "general", position: "a0", createdBy: ann.id, updatedBy: ann.id, sections: [{ title: "x", prompt: L(id) }] as never }),
      };
      const lost: string[] = [];
      for (const [name, put] of Object.entries(places)) {
        const p = await page();
        const f = await upload(p.id);
        await put(f.id).catch((e) => assert.fail(`setup ${name}: ${e.cause?.message ?? e.message}`));
        await forEver(p.id);
        if (!(await row(f.id))) lost.push(name);
      }
      assert.deepEqual(lost, [], "linked from these, yet removed");

      // FL-5: nothing uses it: row and rights go at once, the bytes stay 7 days.
      const p1 = await page();
      const f1 = await upload(p1.id);
      await forEver(p1.id);
      assert.equal(await row(f1.id), undefined);
      assert.equal(await opens(ann, f1.id), false);
      assert.ok(disk(f1), "bytes stay");
      await sweep(6);
      assert.ok(disk(f1), "still within 7 days");
      await sweep(8);
      assert.equal(disk(f1), false, "gone after 7 days");

      // A link pasted on another page never gave a right, and deleting the page changes nothing: before or after the 7 days.
      const p2 = await page({ teamspaceId: null, ownerId: ann.id });
      const f2 = await upload(p2.id);
      await forEver(p2.id);
      const strangers = await page({ teamspaceId: null, ownerId: bob.id });
      await db.insert(X.pageDocs).values({ pageId: strangers.id, state: body(f2.id) });
      await db.update(X.pages).set({ coverUrl: L(f2.id), props: { a: cell(f2.id) } }).where(eq(X.pages.id, strangers.id));
      as(bob);
      await assert.rejects(F.requireFile(bob, f2.id), (e: Error) => !e.message.includes("zz.png"));
      as(ann);
      await sweep(8);
      assert.equal(await opens(bob, f2.id), false);
      assert.equal(await row(f2.id), undefined, "no row is made for a pasted link");
      assert.ok(disk(f2), "bytes stay while something links to them: an operator can get them back");

      // A real table version put back: the row page returns, and so does its file for everyone on the table.
      const t2 = await page({ kind: "database" });
      const [col] = await db.insert(X.databaseProps).values({ databasePageId: t2.id, name: "Files", type: "files", position: "a0" }).returning();
      const r2 = await page({ parentId: t2.id, rowNumber: 1 });
      const f4 = await upload(r2.id);
      await db.update(X.pages).set({ props: { [col.id]: cell(f4.id) } }).where(eq(X.pages.id, r2.id));
      await db.transaction((tx) => V.saveVersion(tx, t2, ann.id, { auto: false }));
      await forEver(r2.id);
      assert.equal(await opens(bob, f4.id), true, "the saved version still shows it to who could open the row");
      assert.equal(await opens({ ...bob, role: "guest" }, f4.id), false, "not once they became a client (R38-3)");
      const [ver] = await db.select().from(X.tableVersions).where(eq(X.tableVersions.databasePageId, t2.id));
      await db.transaction((tx) => V.restoreSnapshot(tx, t2, ver.snapshot as never, ann));
      assert.equal(await opens(bob, f4.id), true, "restored version");

      // A link someone else already held when the page was deleted gives them nothing new.
      const p5 = await page({ teamspaceId: null, ownerId: ann.id });
      const f5 = await upload(p5.id);
      const pasted = await page();
      await db.insert(X.pageDocs).values({ pageId: pasted.id, state: body(f5.id) });
      await forEver(p5.id);
      assert.equal(await opens(bob, f5.id), false, "a pasted link gives nothing");
      assert.ok(disk(f5));

      // What still shows the file after its page is gone opens for those who could open it on that page, and nobody else.
      const [cat] = await db.insert(X.users).values({ workspaceId: ws.id, email: `cat-${tag}@example.com`, name: "ZZ cat", role: "member" }).returning();
      const shows: Record<string, (id: string) => Promise<unknown>> = {
        "saved component": places["saved component"],
        "button": places["column config"],
        "workflow": places["workflow draft"],
        "teamspace link": places["teamspace resource"],
        "teamspace icon": (id) => db.update(X.teamspaces).set({ iconUrl: L(id) }).where(eq(X.teamspaces.id, ts.id)),
        "a cover elsewhere": (id) => page({ teamspaceId: null, ownerId: bob.id, coverUrl: L(id) }),
      };
      for (const [name, put] of Object.entries(shows)) {
        for (const [where, can] of [[{}, [ann, bob]], [{ teamspaceId: null, ownerId: ann.id }, [ann]]] as const) {
          const p = await page(where);
          const f = await upload(p.id);
          await put(f.id);
          const before = [await opens(ann, f.id), await opens(bob, f.id), await opens(cat, f.id)];
          assert.deepEqual(before, [true, (can as readonly unknown[]).includes(bob), false], `${name}: before`);
          await forEver(p.id);
          assert.deepEqual([await opens(ann, f.id), await opens(bob, f.id), await opens(cat, f.id)], before, `${name}: after`);
          await sweep(8);
          assert.deepEqual([await opens(ann, f.id), await opens(bob, f.id), await opens(cat, f.id)], before, `${name}: after the sweep`);
        }
      }

      // Only restoreSnapshot gives a file back, and only to a row it creates again, in the cells it restores.
      {
        const t = await page({ kind: "database" });
        const [c] = await db.insert(X.databaseProps).values({ databasePageId: t.id, name: "Files", type: "files", position: "a0" }).returning();
        const r = await page({ parentId: t.id, rowNumber: 1 });
        await db.transaction((tx) => V.saveVersion(tx, t, ann.id, { auto: false })); // before the file was there
        const [old] = await db.select().from(X.tableVersions).where(eq(X.tableVersions.databasePageId, t.id));
        const f = await upload(r.id);
        await forEver(r.id);
        await db.transaction((tx) => V.restoreSnapshot(tx, t, old.snapshot as never, ann));
        await db.insert(X.pageDocs).values({ pageId: r.id, state: body(f.id) });
        await db.update(X.pages).set({ props: { [c.id]: cell(f.id) } }).where(eq(X.pages.id, r.id)); // the late paste
        assert.equal(await opens(bob, f.id), false, "late paste into a row that came back without it");
        await sweep(8);
        assert.equal(await opens(bob, f.id), false);
        assert.equal(await row(f.id), undefined);
      }

      // R38-5: a file stored in Drive keeps the same rule, and comes back as a Drive file.
      {
        const drive = async (pageId: string) =>
          (await db.insert(X.files).values({ workspaceId: ws.id, pageId, name: "zz drive", mime: "text/plain", size: 1, storage: "drive", driveFileId: "zz-drive", createdBy: ann.id }).returning())[0];
        const p = await page({ teamspaceId: null, ownerId: ann.id });
        const f = await drive(p.id);
        await page({ teamspaceId: null, ownerId: bob.id, coverUrl: L(f.id) });
        await forEver(p.id);
        assert.equal(await opens(ann, f.id), true);
        assert.equal(await opens(bob, f.id), false, "a cover elsewhere gives nothing");

        const t = await page({ kind: "database" });
        const [c] = await db.insert(X.databaseProps).values({ databasePageId: t.id, name: "Files", type: "files", position: "a0" }).returning();
        const r = await page({ parentId: t.id, rowNumber: 1 });
        const g = await drive(r.id);
        await db.update(X.pages).set({ props: { [c.id]: cell(g.id) } }).where(eq(X.pages.id, r.id));
        await db.transaction((tx) => V.saveVersion(tx, t, ann.id, { auto: false }));
        const [ver] = await db.select().from(X.tableVersions).where(eq(X.tableVersions.databasePageId, t.id));
        await forEver(r.id);
        await db.delete(X.files).where(eq(X.files.id, g.id)); // gone altogether: the note has to hold the Drive fields
        await db.transaction((tx) => V.restoreSnapshot(tx, t, ver.snapshot as never, ann));
        const back = await row(g.id);
        assert.deepEqual([back?.pageId, back?.storage, back?.driveFileId, back?.storageKey], [r.id, "drive", "zz-drive", null]);
        await sweep(8);
      }

      // R38-6: a share with an end date does not turn into a lasting one.
      {
        const p = await page({ teamspaceId: null, ownerId: ann.id });
        const f = await upload(p.id);
        await db.insert(X.pageShares).values([
          { pageId: p.id, userId: bob.id, level: "view", createdBy: ann.id, expiresAt: days(1) },
          { pageId: p.id, userId: cat.id, level: "view", createdBy: ann.id },
        ]);
        await places["saved component"](f.id);
        assert.equal(await opens(bob, f.id), true);
        await forEver(p.id);
        assert.deepEqual([await opens(ann, f.id), await opens(bob, f.id), await opens(cat, f.id)], [true, false, true]);
      }

      // FL-6: another organisation's row with the same bytes.
      const p6 = await page();
      const f6 = await upload(p6.id);
      await asSystem(() => db.insert(X.files).values({ workspaceId: ws2.id, name: "zz", mime: "image/png", size: 2, storageKey: f6.storageKey, createdBy: eve.id }));
      await forEver(p6.id);
      await sweep(8);
      assert.ok(disk(f6), "the other organisation still uses these bytes");
      assert.equal(await R.keyInUse(f6.storageKey!), true);

      // FL-2: restore wins while delete waits, and the other way round.
      for (const first of ["restore", "delete"] as const) {
        const p = await page();
        const f = await upload(p.id);
        await trash(p.id);
        const held = gate();
        const release = gate();
        const other = db.transaction(async (tx) => {
          await E.lockRows(tx, ws.id);
          held.open();
          await release.wait;
          if (first === "restore") await tx.update(X.pages).set({ deletedAt: null, trashRootId: null }).where(eq(X.pages.id, p.id));
          else await tx.delete(X.pages).where(eq(X.pages.id, p.id));
        });
        await held.wait;
        const call = first === "restore" ? A.deletePageForever(p.id) : A.restorePage(p.id);
        await sleep(1000);
        release.open();
        await other;
        const res = await call;
        assert.equal(res.ok, false, `${first} first`);
        assert.match(res.ok ? "" : res.error, first === "restore" ? /no longer in Trash/ : /deleted for good/);
        if (first === "restore") assert.ok(disk(f) && (await row(f.id))?.pageId === p.id);
      }

      // FL-3: a move to Drive cannot take the row's bytes away while a copy is being made of it.
      const p7 = await page();
      const c7 = await page();
      const f7 = await upload(p7.id);
      const read = gate();
      const go = gate();
      const copy = db.transaction(async (tx) => {
        const own = await R.copyFileRows(tx, ann.id, ws.id, [f7.id], new Map([[p7.id, c7.id]]));
        read.open();
        await go.wait;
        await own.add();
      });
      await read.wait;
      let moved = false;
      const move = withWorkspace(ws.id, () => db.transaction((tx) => tx.update(X.files).set({ storage: "drive", driveFileId: "zz", storageKey: null }).where(eq(X.files.id, f7.id)))).then(() => (moved = true));
      await sleep(1000);
      assert.equal(moved, false, "the move waits for the copy");
      go.open();
      await copy;
      await move;
      assert.equal((await db.select().from(X.files).where(and(eq(X.files.pageId, c7.id), eq(X.files.storageKey, f7.storageKey!)))).length, 1);
      assert.equal(await R.keyInUse(f7.storageKey!), true);
    });

    // Purging a whole organisation stays immediate, its removed files included.
    const P = load<typeof import("./general/purge")>("general/purge");
    const sql3 = (await import("postgres")).default(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    try {
      const [gone] = await asSystem(() => db.insert(X.workspaces).values({ name: `ZZ ${tag}c`, deletedAt: days(-40), purgeAfter: days(-1) }).returning());
      const key = `2026/01/${tag}-removed`;
      await mkdir(path.join(uploads, "2026/01"), { recursive: true });
      await writeFile(path.join(uploads, key), "zz");
      await asSystem(() => db.insert(X.removedFiles).values({ fileId: gone.id, workspaceId: gone.id, name: "zz", mime: "text/plain", size: 2, storageKey: key, createdBy: eve.id, fileCreatedAt: new Date() }));
      assert.equal(await P.purgeWorkspace(sql3, gone.id, { PBS_PURGE: "1" }), true);
      assert.equal(existsSync(path.join(uploads, key)), false, "the purge does not wait 7 days");
    } finally {
      await sql3.end();
    }
  } finally {
    await rm(uploads, { recursive: true, force: true });
  }
});
