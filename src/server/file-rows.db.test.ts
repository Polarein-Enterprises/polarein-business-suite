/*
 * R34-6: copies get their own file rows, deleting for good removes rows and only unused bytes, and the repair for older
 * copies never opens a file to someone who couldn't open it. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/file-rows.db.test.ts        (also with PBS_RLS=1)
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import * as Y from "yjs";
import { auditLog, databaseProps, files, pageDocs, pageShares, pageTemplates, pageVersions, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";
import { as, load } from "./search/test-world";

after(async () => {
  for (const p of (globalThis as unknown as { __pbsPools?: Map<string, { client: { end: () => Promise<void> } }> }).__pbsPools?.values() ?? []) await p.client.end();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

/** A body with one file block per id (and a link in text to each of `links`). */
function body(ids: string[], links: string[] = []) {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  doc.getXmlFragment("document-store").insert(0, [group]);
  for (const id of ids) {
    const block = new Y.XmlElement("file");
    block.setAttribute("url", `/api/files/${id}`);
    group.insert(group.length, [block]);
  }
  for (const id of links) {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    p.insert(0, [t]);
    group.insert(group.length, [p]);
    t.insert(0, "see", { link: { href: `/api/files/${id}` } });
  }
  return Y.encodeStateAsUpdate(doc);
}

test("files of copies and of pages deleted for good", { skip: !process.env.DATABASE_URL, timeout: 300_000 }, async () => {
  const uploads = await mkdtemp(path.join(tmpdir(), "zz-files-"));
  process.env.UPLOAD_DIR = uploads;
  const { db } = load<typeof import("./db/index")>("db/index");
  const { asSystem, withWorkspace } = load<typeof import("./db/tenant")>("db/tenant");
  const F = load<typeof import("./files")>("files");
  const R = load<typeof import("./file-rows")>("file-rows");
  const { fileLeftovers, repairCopiedFiles } = load<typeof import("./file-repair")>("file-repair");
  const { copyPageTree } = load<typeof import("./duplicate")>("duplicate");
  const A = load<typeof import("./actions")>("actions");
  const T = load<typeof import("./page-tools")>("page-tools");

  const tag = `zz-files-${Date.now()}`;
  const [ws] = await asSystem(() => db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning());
  const [ann, bob] = await asSystem(() => db.insert(users).values(["ann", "bob"].map((n) => ({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: `ZZ ${n}`, role: n === "ann" ? ("owner" as const) : ("member" as const) }))).returning());
  try {
    await withWorkspace(ws.id, async () => {
      as(ann);
      const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: tag, createdBy: ann.id }).returning();
      await db.insert(teamspaceMembers).values([ann, bob].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: "member" as const, sidebarPosition: "a0" })));
      let n = 0;
      const page = async (v: Partial<typeof pages.$inferInsert> = {}) =>
        (await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: ann.id, position: `a${++n}`, title: `ZZ p${n}`, ...v }).returning())[0];
      /** A private page of Ann's: Bob can't open it. */
      const secretPage = () => page({ teamspaceId: null, ownerId: ann.id });
      const upload = (pageId: string | null) => F.saveFileBytes(ws.id, ann.id, { bytes: new TextEncoder().encode("zz"), name: "zz.txt", mime: "text/plain", pageId });
      const onDisk = (key: string | null) => existsSync(path.join(uploads, key!));
      // The bytes go a week after the rows (FL-5).
      const weekLater = () => asSystem(() => R.sweepRemovedFiles(new Date(Date.now() + 8 * 86_400_000), [ws.id]));
      const rowsOf = async (pageId: string) => db.select().from(files).where(eq(files.pageId, pageId));
      const rowExists = async (id: string) => (await db.select().from(files).where(eq(files.id, id))).length === 1;
      const docOf = async (pageId: string) => R.linkedFiles(new Uint8Array((await db.select().from(pageDocs).where(eq(pageDocs.pageId, pageId)))[0].state));
      const copyOf = async (p: typeof pages.$inferSelect) => {
        const id = await db.transaction((tx) => copyPageTree(tx, ann.id, p, { viewer: ann }));
        return (await db.select().from(pages).where(eq(pages.id, id)))[0];
      };
      const forEver = async (id: string) => {
        await db.update(pages).set({ deletedAt: new Date(), trashRootId: id }).where(eq(pages.id, id));
        const r = await A.deletePageForever(id);
        assert.ok(r.ok, JSON.stringify(r));
      };

      // Duplicate: own rows for what the page holds (block, link, cover, cell); a pasted link stays as it is.
      const other = await secretPage();
      const secret = await upload(other.id);
      const table = await page({ kind: "database" });
      const [col] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Files", type: "files", position: "a0" }).returning();
      const row = await page({ parentId: table.id, rowNumber: 1, title: "ZZ row" });
      const [inBody, linked, cover, cell] = [await upload(row.id), await upload(row.id), await upload(row.id), await upload(row.id)];
      await db.update(pages).set({ coverUrl: `/api/files/${cover.id}`, props: { [col.id]: [{ name: "c", url: `/api/files/${cell.id}` }] } }).where(eq(pages.id, row.id));
      await db.insert(pageDocs).values({ pageId: row.id, state: body([inBody.id, secret.id], [linked.id]) });
      const [fresh] = await db.select().from(pages).where(eq(pages.id, row.id));
      const copy = await copyOf(fresh);
      const own = await rowsOf(copy.id);
      assert.equal(own.length, 4);
      assert.ok(own.every((f) => ![inBody.id, linked.id, cover.id, cell.id].includes(f.id)));
      const shown = [...(await docOf(copy.id)), ...R.linkedFiles(copy.props, copy.coverUrl)];
      assert.deepEqual(new Set(shown), new Set([...own.map((f) => f.id), secret.id]));
      as(bob);
      for (const f of own) await F.requireFile(bob, f.id);
      await assert.rejects(F.requireFile(bob, secret.id), "a pasted link gives nothing");
      as(ann);

      // Deleting the original for good: its rows go, the copy's bytes stay. Deleting the copy too: the bytes go.
      await forEver(row.id);
      assert.equal(await rowExists(inBody.id), false);
      for (const f of [inBody, linked, cover, cell]) assert.ok(onDisk(f.storageKey), "the copy still uses these bytes");
      as(bob);
      for (const f of own) await F.requireFile(bob, f.id);
      as(ann);
      await forEver(copy.id);
      await weekLater();
      for (const f of [inBody, linked, cover]) assert.equal(onDisk(f.storageKey), false);
      assert.ok(onDisk(cell.storageKey), "the table's saved version still holds the cell (FL-1)");
      assert.ok(onDisk(secret.storageKey) && (await rowExists(secret.id)));

      // In use elsewhere: a link in another page's body, its saved version, its cell or a template keeps row and bytes.
      const holder = await page();
      const [a1, a2, a3, a4, free] = [await upload(holder.id), await upload(holder.id), await upload(holder.id), await upload(holder.id), await upload(holder.id)];
      const user1 = await page();
      await db.insert(pageDocs).values({ pageId: user1.id, state: body([a1.id]) });
      await db.insert(pageVersions).values({ pageId: user1.id, state: body([a2.id]), editorIds: [ann.id] });
      await page({ props: { x: [{ name: "c", url: `/api/files/${a3.id}` }] } });
      await db.insert(pageTemplates).values({ workspaceId: ws.id, name: "ZZ t", createdBy: ann.id, content: [{ key: "k", parent: null, title: "t", iconEmoji: null, coverUrl: null, coverPosition: 50, options: {}, state: Buffer.from(body([a4.id])).toString("base64") }] });
      await forEver(holder.id);
      for (const f of [a1, a2, a3, a4]) assert.ok((await rowExists(f.id)) && onDisk(f.storageKey), "linked: kept");
      assert.equal(await rowExists(free.id), false);
      await weekLater();
      assert.equal(onDisk(free.storageKey), false);

      // A Drive file: only its row goes (there are no bytes, and Drive isn't called).
      const driven = await page();
      const [d] = await db.insert(files).values({ workspaceId: ws.id, pageId: driven.id, name: "d", mime: "text/plain", size: 1, storage: "drive", driveFileId: "zz", createdBy: ann.id }).returning();
      await forEver(driven.id);
      assert.equal(await rowExists(d.id), false);

      // A transaction that fails keeps the bytes.
      const kept = await page();
      const k = await upload(kept.id);
      await assert.rejects(db.transaction(async (tx) => {
        const drop = await R.filesOfDeleted(tx, ws.id, [kept.id]);
        await tx.delete(pages).where(eq(pages.id, kept.id));
        await drop();
        throw new Error("zz");
      }));
      assert.ok((await rowExists(k.id)) && onDisk(k.storageKey));

      // A page template: the new page has its own rows, also after the page it was saved from is gone for good.
      const source = await page();
      const s = await upload(source.id);
      await db.insert(pageDocs).values({ pageId: source.id, state: body([s.id, secret.id]) });
      const saved = await T.savePageTemplate(source.id, { name: "ZZ tpl", includeSubpages: false });
      assert.ok(saved.ok, JSON.stringify(saved));
      await forEver(source.id);
      const made = await T.createPageFromTemplate({ teamspaceId: ts.id, template: saved.data });
      assert.ok(made.ok, JSON.stringify(made));
      const [mine, more] = await rowsOf(made.data);
      assert.ok(mine && !more && mine.storageKey === s.storageKey);
      assert.deepEqual(new Set(await docOf(made.data)), new Set([mine.id, secret.id]));

      // Older copies (same body bytes, no rows of their own): the repair adds rows only where the app's copy is proven.
      const orig = await secretPage();
      const o = await upload(orig.id);
      const state = body([o.id]);
      await db.insert(pageDocs).values({ pageId: orig.id, state });
      const byApp = await page();
      await db.insert(pageDocs).values({ pageId: byApp.id, state });
      const byHand = await page();
      await db.insert(pageDocs).values({ pageId: byHand.id, state: body([o.id]) });
      const logged = await page({ coverUrl: `/api/files/${o.id}` });
      await db.insert(auditLog).values({ workspaceId: ws.id, actorId: ann.id, pageId: orig.id, action: "page.copy", detail: { copy: logged.id } });
      // A duplicated row beside its original is proven; one beside a restricted original is not.
      const older = async (title: string, restricted: boolean) => {
        const q = await page({ parentId: table.id, title, accessRestricted: restricted });
        if (restricted) await db.insert(pageShares).values({ pageId: q.id, userId: ann.id, level: "full", createdBy: ann.id });
        const f = await upload(q.id);
        const props = { [col.id]: [{ name: "c", url: `/api/files/${f.id}` }] };
        await db.update(pages).set({ props }).where(eq(pages.id, q.id));
        return { f, p: await page({ parentId: table.id, title: `${title} (copy)`, props }) };
      };
      const open = await older("ZZ open", false);
      const shut = await older("ZZ shut", true);

      as(bob);
      await assert.rejects(F.requireFile(bob, o.id));
      await asSystem(() => repairCopiedFiles(ws.id));
      assert.equal((await rowsOf(byApp.id)).length, 1);
      assert.equal((await rowsOf(logged.id)).length, 1);
      assert.equal((await rowsOf(open.p.id)).length, 1);
      assert.equal((await rowsOf(byHand.id)).length, 0, "a link pasted by hand");
      assert.equal((await rowsOf(shut.p.id)).length, 0, "an original with its own restriction or share");
      // The added row opens by its own right; the old link still asks the original's row, and gets no right from it.
      await F.requireFile(bob, (await rowsOf(byApp.id))[0].id);
      await assert.rejects(F.requireFile(bob, o.id));
      assert.equal((await asSystem(() => repairCopiedFiles(ws.id))).added, 0, "safe to run again");
      as(ann);
      // (A page-less file that is a page's cover is shown to that page's readers, as before this change: not what is tested here.)
      await db.update(pages).set({ coverUrl: null }).where(eq(pages.id, logged.id));
      await forEver(orig.id);
      assert.ok(onDisk(o.storageKey), "the copies keep the bytes");
      as(bob);
      await assert.rejects(F.requireFile(bob, o.id));

      // Two rows of the same bytes, on an open and a closed page: each opens only by its own right, whether fetched,
      // streamed in parts, previewed (all one address) or packed into an export.
      as(ann);
      const openPage = await page({ title: "ZZ open page" });
      const closedPage = await secretPage();
      const openRow = await upload(openPage.id);
      const [closedRow] = await db.insert(files).values({ ...openRow, id: undefined, pageId: closedPage.id, createdAt: undefined }).returning();
      // The route also asks who is signed in by email (an organisation logo), which the shared stub lacks.
      const session = createRequire(`${process.cwd()}/src/server/x.ts`);
      (session.cache[`${process.cwd()}/src/server/session.ts`]!.exports as { getSignedInEmail?: unknown }).getSignedInEmail = async () => null;
      const route = load<{ GET: (r: Request, c: { params: Promise<{ id: string }> }) => Promise<Response> }>("../app/api/files/[id]/route");
      const get = (id: string, headers: Record<string, string> = {}) => route.GET(new Request(`http://x/api/files/${id}`, { headers }), { params: Promise.resolve({ id }) });
      const zip = load<{ GET: (r: Request, c: { params: Promise<{ id: string }> }) => Promise<Response> }>("../app/api/pages/[id]/export/route");
      const packed = async (id: string) => {
        const res = await zip.GET(new Request(`http://x/api/pages/${id}/export?format=html`), { params: Promise.resolve({ id }) });
        assert.equal(res.status, 200);
        return Buffer.from(await res.arrayBuffer()).toString("latin1");
      };
      // A page Bob can open that shows the closed row (as its cover, which the export packs).
      const mixed = await page({ title: "ZZ mixed" });
      await db.update(pages).set({ coverUrl: `/api/files/${closedRow.id}` }).where(eq(pages.id, mixed.id));
      as(bob);
      assert.equal((await F.requireFile(bob, openRow.id)).id, openRow.id);
      await assert.rejects(F.requireFile(bob, closedRow.id));
      assert.equal((await get(openRow.id)).status, 200);
      assert.equal((await get(openRow.id, { range: "bytes=0-0" })).status, 206);
      assert.equal((await get(closedRow.id)).status, 404);
      assert.equal((await get(closedRow.id, { range: "bytes=0-0" })).status, 404);
      assert.ok(!(await packed(mixed.id)).includes("assets/"), "the closed row's file is not packed");
      as(ann);
      assert.ok((await packed(mixed.id)).includes("assets/"), "for someone who may open it, it is");
      // And the other way round: the right follows each row's own page.
      await db.update(files).set({ pageId: closedPage.id }).where(eq(files.id, openRow.id));
      await db.update(files).set({ pageId: openPage.id }).where(eq(files.id, closedRow.id));
      as(bob);
      await assert.rejects(F.requireFile(bob, openRow.id));
      assert.equal((await F.requireFile(bob, closedRow.id)).id, closedRow.id);
      as(ann);

      // Forms' sweep follows the same rule.
      const old = new Date(Date.now() - 48 * 3_600_000);
      const form = async () => (await F.saveFileBytes(ws.id, ann.id, { bytes: new TextEncoder().encode("zz"), name: "f", mime: "text/plain", pageId: null }, "forms/"));
      const [lost, used] = [await form(), await form()];
      await db.update(files).set({ createdAt: old }).where(inArray(files.id, [lost.id, used.id]));
      await page({ props: { x: [{ name: "c", url: `/api/files/${used.id}` }] } });
      await asSystem(() => F.sweepFormUploads(Date.now() + 2 * 3_600_000));
      assert.equal(await rowExists(lost.id), false);
      await weekLater();
      assert.equal(onDisk(lost.storageKey), false);
      assert.ok((await rowExists(used.id)) && onDisk(used.storageKey));

      // Leftovers from before: counted, and removed only when asked. One still linked, and a recent one, are not leftovers.
      const [stale, shownOn, recent] = [await upload(null), await upload(null), await upload(null)];
      await db.update(files).set({ createdAt: new Date(Date.now() - 60 * 86_400_000) }).where(inArray(files.id, [stale.id, shownOn.id]));
      await page({ coverUrl: `/api/files/${shownOn.id}` });
      assert.equal((await asSystem(() => fileLeftovers(ws.id))).files, 1);
      assert.ok((await rowExists(stale.id)) && onDisk(stale.storageKey));
      await asSystem(() => fileLeftovers(ws.id, { remove: true }));
      await weekLater();
      assert.equal(onDisk(stale.storageKey), false);
      assert.ok(onDisk(shownOn.storageKey) && onDisk(recent.storageKey));

      // Every row left has its bytes.
      for (const f of await db.select().from(files).where(and(eq(files.workspaceId, ws.id), eq(files.storage, "app")))) assert.ok(onDisk(f.storageKey), f.name);
    });
  } finally {
    await rm(uploads, { recursive: true, force: true });
  }
});
