/*
 * 7.6 phase 11 (AC-13 View as client) against Postgres. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/preview-as-client.db.test.ts. Own workspaces "ZZ preview A/B", deleted at the end.
 * Build test: for a fixed client, the preview's nav, derived document and table view equal what the real client path returns.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, clientCompanies, clientViewScopes, databaseProps, databaseViews, pageDocs, pageShares, pages, teamspaceMembers, teamspaces, users, viewShares, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
const Y = req("yjs") as typeof import("yjs");
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => null, getSignedInUser: async () => null });
const gone = (p: Promise<unknown>) => assert.rejects(p, (e: Error) => /nothing to preview|isn't shared|couldn't find|can't see|not found/i.test(e.message));

test("view as client equals the real client and never shows more than the previewer", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const P = load<typeof import("./preview-as-client")>("preview-as-client");
  const shell = load<typeof import("./client-shell")>("client-shell");
  const V = load<typeof import("./client-views")>("client-views");
  const { deriveClientState, needsOf } = req(`${process.cwd()}/src/lib/client-doc.ts`) as typeof import("../lib/client-doc");
  const [A] = await db.insert(workspaces).values({ name: "ZZ preview A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ preview B" }).returning();
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: "owner" | "admin" | "member" | "guest", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person(A.id, "owner", "owner");
    const full = await person(A.id, "full", "member"); // Full access to the shared page only
    const editor = await person(A.id, "editor", "member"); // Can edit, not Full
    const nobody = await person(A.id, "nobody", "member");
    const otherOrgOwner = await person(B.id, "other", "owner");
    const [co] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: "ZZ Acme" }).returning();
    const client = await person(A.id, "client", "guest", { clientCompanyId: co.id });
    const [ts] = await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ pv ${tag}`, visibility: "private", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values([{ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" }]);
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const shared = await mk({ title: "ZZ shared" });
    const secretPage = await mk({ title: "ZZ internal secret" });
    const unshared = await mk({ title: "ZZ not ticked" });
    for (const [u, level] of [[full, "full"], [editor, "edit"]] as const) await db.insert(pageShares).values({ pageId: shared.id, userId: u.id, level, createdBy: owner.id });
    await db.insert(pageShares).values({ pageId: shared.id, userId: client.id, level: "comment", createdBy: owner.id });
    await db.insert(pageShares).values({ pageId: secretPage.id, userId: client.id, level: "comment", createdBy: owner.id }); // shared with the client; `full` cannot open it

    const doc = new Y.Doc();
    const frag = doc.getXmlFragment("document-store");
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("hello client")]);
    const link = new Y.XmlElement("linkToPage");
    link.setAttribute("pageId", unshared.id);
    link.setAttribute("title", "ZZ not ticked title");
    frag.insert(0, [p, link]);
    const addThread = (id: string, client: boolean, text: string) => {
      const t = new Y.Map<unknown>();
      doc.getMap("threads").set(id, t);
      t.set("metadata", client ? { client: true } : {});
      const arr = new Y.Array<import("yjs").Map<unknown>>();
      t.set("comments", arr);
      const c = new Y.Map<unknown>();
      arr.push([c]);
      c.set("userId", owner.id);
      c.set("body", [{ type: "paragraph", content: [{ type: "text", text }] }]);
    };
    addThread("internal", false, "INTERNAL-ONLY");
    addThread("shown", true, "for the client");
    await db.insert(pageDocs).values({ pageId: shared.id, state: Buffer.from(Y.encodeStateAsUpdate(doc)) as never });

    // A table view shared with the client.
    const table = await mk({ kind: "database", title: "ZZ table" });
    const [title] = await db.insert(databaseProps).values({ databasePageId: table.id, name: "Name", type: "title", position: "a0" }).returning();
    await mk({ parentId: table.id, title: "Row 1" });
    await mk({ parentId: table.id, title: "Row 2" });
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "V", position: "a0", createdBy: owner.id }).returning();
    const [vs] = await db.insert(viewShares).values({ workspaceId: A.id, viewId: view.id, userId: client.id, createdBy: owner.id }).returning();
    await db.insert(clientViewScopes).values({ viewShareId: vs.id, fieldIds: [title.id] });
    await db.insert(pageShares).values({ pageId: table.id, userId: full.id, level: "full", createdBy: owner.id });

    const S = { userId: client.id };
    // --- equals the real client: nav, document, view rows
    const real = await shell.listClientNav(client);
    const nav = await P.previewNav(owner, S);
    assert.deepEqual({ pages: nav.pages, views: nav.views }, real, "the owner's preview list is the client's list");

    const pv = await P.previewPage(owner, S, shared.id);
    assert.ok(pv);
    const state = (await db.select().from(pageDocs).where(eq(pageDocs.pageId, shared.id)))[0].state as unknown as Uint8Array;
    const rn = await shell.listClientNav(client);
    const realDoc = new Y.Doc();
    Y.applyUpdate(realDoc, deriveClientState(state, { viewerId: client.id, clientIds: new Set(), openPages: new Set(rn.pages.map((x) => x.id)) }));
    const norm = (d: import("yjs").Doc) => JSON.stringify([d.getXmlFragment("document-store").toString(), d.getMap("threads").toJSON()]);
    const previewDoc = new Y.Doc();
    Y.applyUpdate(previewDoc, deriveClientState(state, { viewerId: client.id, clientIds: new Set(), openPages: new Set(needsOf(state).pageRefs.size ? rn.pages.map((x) => x.id) : []) }));
    assert.equal(norm(previewDoc), norm(realDoc));
    assert.deepEqual(pv.blocks, ["hello client", "Not shared with you"], "the link to a page that is not ticked is blanked");
    assert.ok(!JSON.stringify(pv).includes("INTERNAL-ONLY"), "internal comments are not in the preview");
    assert.deepEqual(pv.threads.map((t) => t.id), ["shown"]);

    const rv = await P.previewView(owner, S, vs.id);
    const realView = await V.readClientView(client, vs.id);
    assert.deepEqual({ ...rv, as: undefined }, { ...realView, as: undefined }, "the view JSON equals the client's");

    // --- a page not shared with the client
    assert.equal(await P.previewPage(owner, S, unshared.id), null);

    // --- who may preview: Full access (to the page) yes; Can edit, nobody, another organisation, a client: no
    assert.ok(await P.previewPage(full, S, shared.id));
    await gone(P.previewPage(editor, S, shared.id));
    await gone(P.previewPage(nobody, S, shared.id));
    await gone(P.previewPage(otherOrgOwner, S, shared.id));
    await gone(P.previewPage(client, S, shared.id));
    await gone(P.previewNav(full, S)); // the full list names every share: owners and admins only
    // --- never more than the previewer: `full` cannot open the secret page, so it is not previewable and not in the list
    await gone(P.previewPage(full, S, secretPage.id));
    const adminLike = await person(A.id, "adm", "admin");
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: adminLike.id, role: "viewer", sidebarPosition: "a0" });
    await db.update(pages).set({ accessRestricted: true } as never).where(eq(pages.id, secretPage.id));
    assert.ok((await P.previewNav(adminLike, S)).pages.every((x) => x.id !== secretPage.id), "a page the previewer cannot open is not listed");
    // --- subjects: a member, a plain guest, an unknown id and another organisation's client are all "nothing"
    const plain = await person(A.id, "plain", "guest");
    const foreign = await person(B.id, "foreign", "guest", { clientCompanyId: (await db.insert(clientCompanies).values({ workspaceId: B.id, name: "ZZ Other" }).returning())[0].id });
    // Aman 22 Dec: guest = client, so a guest without a company (plain) is a valid subject now.
    void plain;
    for (const id of [editor.id, foreign.id, "00000000-0000-4000-8000-000000000000"]) await gone(P.previewPage(owner, { userId: id }, shared.id));
    // --- draft: a company and a planned share; the previewer only sees what they may open
    const draft = await P.previewPage(owner, { companyId: co.id, pageIds: [shared.id] }, shared.id);
    assert.ok(draft && draft.blocks[1] === "Not shared with you" && !JSON.stringify(draft).includes("INTERNAL-ONLY"));
    assert.equal(await P.previewPage(owner, { companyId: co.id, pageIds: [shared.id] }, unshared.id), null, "a page not in the draft share is not shared");
    await gone(P.previewPage(owner, { companyId: "00000000-0000-4000-8000-000000000000", pageIds: [] }, shared.id));
    // --- read only: nothing was written for the client, and every preview is logged
    assert.equal((await db.select().from(pageShares).where(eq(pageShares.userId, client.id))).length, 2);
    const lines = await db.select().from(auditLog).where(eq(auditLog.workspaceId, A.id));
    assert.ok(lines.filter((l) => l.action === "client.previewed").length >= 6);
    // --- the picker
    assert.deepEqual((await P.previewTargets(owner, shared.id)).clients.map((c) => c.id), [client.id]);
    assert.deepEqual(await P.previewTargets(nobody, shared.id), { clients: [], companies: [] });
  } finally {
    const { purgeAuditLog } = await import("./test-support/purge-audit");
    await purgeAuditLog(db, [A.id, B.id]);
    const { sql } = await import("drizzle-orm");
    for (const w of [A.id, B.id]) {
      await db.execute(sql`delete from page_docs where page_id in (select id from pages where workspace_id = ${w})`);
      await db.execute(sql`delete from client_view_scopes where view_share_id in (select id from view_shares where workspace_id = ${w})`);
      await db.execute(sql`delete from view_shares where workspace_id = ${w}`);
      await db.execute(sql`delete from database_views where database_page_id in (select id from pages where workspace_id = ${w})`);
      await db.execute(sql`delete from database_props where database_page_id in (select id from pages where workspace_id = ${w})`);
      await db.execute(sql`delete from page_shares where page_id in (select id from pages where workspace_id = ${w})`);
      await db.execute(sql`delete from pages where workspace_id = ${w}`);
      await db.execute(sql`delete from teamspace_members where teamspace_id in (select id from teamspaces where workspace_id = ${w})`);
      await db.execute(sql`delete from teamspaces where workspace_id = ${w}`);
      await db.execute(sql`delete from users where workspace_id = ${w}`);
      await db.execute(sql`delete from client_companies where workspace_id = ${w}`);
      await db.delete(workspaces).where(inArray(workspaces.id, [w]));
    }
  }
});
