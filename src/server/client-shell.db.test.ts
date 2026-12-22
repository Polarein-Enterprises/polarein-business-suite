/*
 * 7.6 phase 8 against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-shell.db.test.ts): the client sidebar and home list (exact shares, no
 * inheritance, no tables, views), accessGate and requestAccess answering a client like a missing page (members unchanged), the
 * client's collab copy loaded from page_docs, files attached to internal comments, history and copy refused for clients, and
 * mention notices to clients. Own workspace ("ZZ client shell"), deleted at the end.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { clientCompanies, databaseViews, pageDocs, pageShares, pages, notifications, teamMembers, teams, users, viewShares, clientViewScopes, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const Y = req("yjs") as typeof import("yjs"); // the same (CommonJS) copy the modules under test load
const clientDocName = (pageId: string, userId: string) => `${pageId}:c:${userId}`;
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

function addThread(doc: import("yjs").Doc, id: string, o: { client?: boolean; comments: [string, string][] }) {
  const t = new Y.Map<unknown>();
  doc.getMap("threads").set(id, t);
  t.set("id", id);
  t.set("metadata", o.client ? { client: true } : {});
  const arr = new Y.Array<import("yjs").Map<unknown>>();
  t.set("comments", arr);
  for (const [userId, text] of o.comments) {
    const c = new Y.Map<unknown>();
    arr.push([c]);
    c.set("userId", userId);
    c.set("body", [{ type: "paragraph", content: [{ type: "text", text }] }]);
  }
}

test("client shell, comments and existence", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { accessGate } = load<typeof import("./access-gate")>("access-gate");
  const { requestAccess } = load<typeof import("./access-actions")>("access-actions");
  const { listClientNav, clientMayOpenFile } = load<typeof import("./client-shell")>("client-shell");
  const { listPageVersions } = load<typeof import("./page-tools")>("page-tools");
  const { duplicatePage } = load<typeof import("./actions")>("actions");
  const { requireFile } = load<typeof import("./files")>("files");
  const cd = req(`${process.cwd()}/server/client-docs.ts`) as typeof import("../../server/client-docs");
  const nm = req(`${process.cwd()}/server/notify-mentions.ts`) as typeof import("../../server/notify-mentions");
  const sql = postgres(process.env.DATABASE_URL!, { max: 2 });
  const [ws] = await db.insert(workspaces).values({ name: "ZZ client shell" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest", company: string | null = null) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role, clientCompanyId: company }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const member = await person("member", "member");
    const [acme] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Acme" }).returning();
    const [beta] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Beta" }).returning();
    const ca = await person("ca", "guest", acme.id);
    const cb = await person("cb", "guest", beta.id);
    const plain = await person("plain", "guest");
    const mk = async (title: string, parentId: string | null = null, kind = "page") =>
      (await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, title, parentId, kind: kind as "page", position: "a0" }).returning())[0];
    const shared = await mk("ZZ shared");
    const child = await mk("ZZ child of shared", shared.id);
    const other = await mk("ZZ internal only");
    const sharedLater = await mk("ZZ shared later");
    const table = await mk("ZZ table", null, "database");
    const share = (pageId: string, o: { userId?: string; teamId?: string }, at = new Date()) => db.insert(pageShares).values({ pageId, userId: o.userId ?? null, teamId: o.teamId ?? null, level: "comment", createdBy: owner.id, createdAt: at });
    await share(shared.id, { userId: ca.id }, new Date(Date.now() - 5000));
    await share(shared.id, { userId: cb.id });
    await share(sharedLater.id, { userId: ca.id });
    // a group of clients
    const [grp] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ Clients", kind: "clients" } as never).returning();
    await db.insert(teamMembers).values({ teamId: grp.id, userId: ca.id });
    await share(other.id, { teamId: grp.id });
    // a table view shared with ca, one expired
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Open items", position: "a0", createdBy: owner.id }).returning();
    const [vs] = await db.insert(viewShares).values({ workspaceId: ws.id, viewId: view.id, userId: ca.id, createdBy: owner.id }).returning();
    await db.insert(clientViewScopes).values({ viewShareId: vs.id, fieldIds: [view.id] });
    const [vs2] = await db.insert(viewShares).values({ workspaceId: ws.id, viewId: view.id, userId: cb.id, createdBy: owner.id, expiresAt: new Date(Date.now() - 1000) }).returning();
    await db.insert(clientViewScopes).values({ viewShareId: vs2.id, fieldIds: [view.id] });

    // --- the list a client's sidebar and home show
    me = ca;
    const nav = await listClientNav(ca);
    assert.deepEqual(nav.pages.map((p) => p.title), ["ZZ internal only", "ZZ shared later", "ZZ shared"], "newest first; the child of a shared page and the table are not listed");
    assert.deepEqual(nav.views.map((v) => [v.id, v.label]), [[vs.id, "ZZ table · Open items"]]);
    assert.equal(nav.pages.find((p) => p.title === "ZZ shared")?.sharedBy, "owner");
    assert.deepEqual((await listClientNav(cb)).pages.map((p) => p.title), ["ZZ shared"]);
    assert.deepEqual((await listClientNav(cb)).views, [], "an expired view share is not listed");
    assert.deepEqual(await listClientNav(member), { pages: [], views: [] }, "members get nothing from the client list");
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, sharedLater.id));
    assert.equal((await listClientNav(ca)).pages.length, 2, "a trashed page leaves the list");

    // --- a client asking about a page that is not shared: the answer for a missing page
    const missing = "00000000-0000-4000-8000-000000000000";
    assert.equal(await accessGate(ca, child.id), null, "an existing unshared page answers like a missing one");
    assert.equal(await accessGate(ca, missing), null);
    const [r1, r2] = await Promise.all([requestAccess(child.id, "hi"), requestAccess(missing, "hi")]);
    assert.deepEqual(r1, r2, "requestAccess says the same for an existing and a missing page");
    assert.equal((r1 as { ok: boolean }).ok, false);
    // members and plain guests are exactly as before (the open question stays open)
    assert.deepEqual(Object.keys((await accessGate(member, child.id)) ?? {}).sort(), ["ownerName", "requested"]);
    assert.equal(await accessGate(plain, child.id), null, "Aman 22 Dec: guest = client: a guest without a company is told nothing either");

    // --- the client's collab copy, from page_docs
    const doc = new Y.Doc();
    addThread(doc, "internal", { comments: [[owner.id, "INTERNAL-DB-TEXT"]] });
    addThread(doc, "shown", { client: true, comments: [[owner.id, "for the client"], [cb.id, "CB-REPLY"]] });
    const frag = doc.getXmlFragment("document-store");
    const p = new Y.XmlElement("paragraph");
    frag.insert(0, [p]);
    const img = new Y.XmlElement("image");
    img.setAttribute("url", "/api/files/11111111-1111-4111-8111-111111111111");
    frag.insert(1, [img]);
    const linkBlock = new Y.XmlElement("linkToPage");
    linkBlock.setAttribute("pageId", other.id);
    linkBlock.setAttribute("title", "ZZ internal only title");
    const secretLink = new Y.XmlElement("linkToPage");
    secretLink.setAttribute("pageId", table.id);
    secretLink.setAttribute("title", "ZZ table");
    frag.insert(2, [linkBlock, secretLink]);
    // an internal comment attaches a file
    const t = (doc.getMap("threads").get("internal") as import("yjs").Map<unknown>).get("comments") as import("yjs").Array<import("yjs").Map<unknown>>;
    t.get(0).set("body", [{ type: "image", props: { url: "/api/files/22222222-2222-4222-8222-222222222222" } }]);
    await db.insert(pageDocs).values({ pageId: shared.id, state: Buffer.from(Y.encodeStateAsUpdate(doc)) });

    const copy = new Y.Doc();
    await cd.loadClientDoc(sql, clientDocName(shared.id, ca.id), copy);
    const wire = Buffer.from(Y.encodeStateAsUpdate(copy));
    assert.equal(wire.includes(Buffer.from("INTERNAL-DB-TEXT")), false);
    assert.equal(wire.includes(Buffer.from("CB-REPLY")), false, "another client's reply never reaches ca");
    assert.equal(wire.includes(Buffer.from("22222222-2222")), false, "the internal comment's attachment is not in the client's copy");
    assert.ok(wire.includes(Buffer.from("for the client")));
    const links = copy.getXmlFragment("document-store");
    assert.equal((links.get(2) as import("yjs").XmlElement).getAttribute("title"), "ZZ internal only title", "a page shared with ca keeps its link");
    assert.equal((links.get(3) as import("yjs").XmlElement).getAttribute("title"), "Not shared with you", "a table (never shared as a page) is blanked");
    // the member document is for members only; a client is a client
    assert.equal(await cd.isClientUser(sql, ca.id), true);
    assert.equal(await cd.isClientUser(sql, member.id), false);
    assert.equal(await cd.isClientUser(sql, plain.id), true, "Aman 22 Dec: guest = client: a guest with no company is a client too");
    assert.equal(await cd.isClientUser(sql, missing), true, "an unknown person is treated as a client");
    assert.equal(await cd.clientStillAllowed(sql, ca.id, shared.id), true);
    assert.equal(await cd.clientStillAllowed(sql, ca.id, child.id), false, "no inherited share");
    await db.delete(pageShares).where(eq(pageShares.userId, ca.id));
    assert.equal(await cd.clientStillAllowed(sql, ca.id, shared.id), false, "share removed: closed on the next check");

    // --- files: the body's yes, the internal comment's no
    await db.insert(pageShares).values({ pageId: shared.id, userId: ca.id, level: "comment", createdBy: owner.id });
    me = ca;
    assert.equal(await clientMayOpenFile(ca, { id: shared.id, coverUrl: null }, "11111111-1111-4111-8111-111111111111"), true);
    assert.equal(await clientMayOpenFile(ca, { id: shared.id, coverUrl: null }, "22222222-2222-4222-8222-222222222222"), false);
    assert.equal(typeof requireFile, "function");

    // --- history and copy are not for clients
    const hv = (await listPageVersions(shared.id).then(() => "ok", (e) => e.message)) as string;
    assert.notEqual(hv, "ok", "history is refused for a client (at Can comment already, and by the client check above it)");
    assert.equal((await duplicatePage(shared.id) as { ok: boolean }).ok, false);

    // --- mention notices: a client hears only about what they may read
    const mdoc = new Y.Doc();
    const mp = new Y.XmlElement("paragraph");
    mdoc.getXmlFragment("document-store").insert(0, [mp]);
    const chip = new Y.XmlElement("mention");
    for (const [k, v] of Object.entries({ kind: "user", id: ca.id, label: "ca", mid: "m-body", by: owner.id })) chip.setAttribute(k, v);
    mp.insert(0, [chip]);
    const cm = (mid: string, userId: string) => ({ type: "paragraph", content: [{ type: "mention", props: { kind: "user", id: userId, label: "x", mid, by: owner.id } }] });
    addThread(mdoc, "t-internal", { comments: [[owner.id, "x"]] });
    ((mdoc.getMap("threads").get("t-internal") as import("yjs").Map<unknown>).get("comments") as import("yjs").Array<import("yjs").Map<unknown>>).get(0).set("body", [cm("m-internal", ca.id)]);
    addThread(mdoc, "t-shown", { client: true, comments: [[owner.id, "x"]] });
    ((mdoc.getMap("threads").get("t-shown") as import("yjs").Map<unknown>).get("comments") as import("yjs").Array<import("yjs").Map<unknown>>).get(0).set("body", [cm("m-shown", ca.id)]);
    await nm.notifyMentions(sql, shared.id, mdoc);
    const got = await db.select({ s: notifications.sourceId }).from(notifications).where(eq(notifications.userId, ca.id));
    assert.deepEqual(got.map((g) => g.s).sort(), ["m-body", "m-shown"], "the internal thread's mention does not notify the client");
    await nm.notifyMentions(sql, other.id, mdoc).catch(() => 0);
    assert.equal((await db.select({ s: notifications.sourceId }).from(notifications).where(eq(notifications.pageId, child.id))).length, 0);
  } finally {
    await sql.end();
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(notifications).where(inArray(notifications.pageId, ids));
      await db.delete(viewShares).where(eq(viewShares.workspaceId, ws.id));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await purgeAuditLog(db, [ws.id]);
    const tids = (await db.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, ws.id))).map((t) => t.id);
    if (tids.length) {
      await db.delete(teamMembers).where(inArray(teamMembers.teamId, tids));
      await db.delete(teams).where(eq(teams.workspaceId, ws.id));
    }
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(clientCompanies).where(eq(clientCompanies.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
