/*
 * 7.6 phase 4 against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/client-sharing.db.test.ts): sharing with teams, twice, expiry, the 200 cap,
 * the level never above the sharer's, client limits, include-subpages, "Add client", companies, and what a client can read.
 * Own workspaces ("ZZ client sharing", "ZZ client other"), deleted at the end. No mail: sign-in links are stubbed.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import { auditLog, clientCompanies, notifications, pageShares, pages, teamMembers, teams, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
const links: string[] = [];
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });
stub("./sign-in-link", { issueSignInLink: async (email: string) => (links.push(email), { status: "sent" }) });

test("sharing with teams and clients, include subpages, Add client, companies", { skip }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { pageAccess } = load<typeof import("./pages")>("pages");
  const { invite, setShare, getShareState } = load<typeof import("./share-actions")>("share-actions");
  const { addClient } = load<typeof import("./client-invite-actions")>("client-invite-actions");
  const co = load<typeof import("./client-company-actions")>("client-company-actions");
  const { setShareSettings } = load<typeof import("./access-actions")>("access-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ client sharing" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ client other" }).returning();
  try {
    const tag = Date.now();
    const person = (w: typeof ws, name: string, role = "member", company: string | null = null) =>
      db.insert(users).values({ workspaceId: w.id, email: `${name}-${tag}@example.com`, name, role: role as "member", clientCompanyId: company }).returning().then((r) => r[0]);
    const owner = await person(ws, "owner", "owner");
    const admin = await person(ws, "admin", "admin");
    const editor = await person(ws, "editor");
    const m1 = await person(ws, "m1");
    const m2 = await person(ws, "m2");
    const stranger = await person(ws, "stranger");
    const foreigner = await person(other, "foreigner", "owner");
    const [acme] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Acme" }).returning();
    const [beta] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Beta" }).returning();
    const [foreignCo] = await db.insert(clientCompanies).values({ workspaceId: other.id, name: "ZZ Foreign" }).returning();
    const c1 = await person(ws, "client1", "guest", acme.id);
    const c2 = await person(ws, "client2", "guest", beta.id);
    const plainGuest = await person(ws, "plainguest", "guest");
    const mk = async (title: string, parentId: string | null = null, kind = "page") =>
      (await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, title, parentId, kind: kind as "page", position: "a0" }).returning())[0];
    const level = async (u: typeof owner, id: string) => (await pageAccess(u, id))?.level ?? null;
    const page = await mk("ZZ parent");
    const child = await mk("ZZ child", page.id);
    const grand = await mk("ZZ grandchild", child.id);
    const table = await mk("ZZ table", page.id, "database");
    const row = await mk("ZZ row", table.id);
    const trashed = await mk("ZZ trashed", page.id);
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, trashed.id));

    // Teams as groups: live membership, twice = one row, expiry.
    const [team] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ Design" }).returning();
    const [otherTeam] = await db.insert(teams).values({ workspaceId: other.id, name: "ZZ Other" }).returning();
    await db.insert(teamMembers).values([{ teamId: team.id, userId: m1.id }]);
    me = owner;
    assert.equal((await invite(page.id, { principals: [{ kind: "team", id: team.id }], level: "edit" })).ok, true);
    assert.equal((await invite(page.id, { principals: [{ kind: "team", id: team.id }], level: "comment" })).ok, true);
    assert.equal((await db.select().from(pageShares).where(and(eq(pageShares.pageId, page.id), eq(pageShares.teamId, team.id)))).length, 1);
    assert.deepEqual([await level(m1, page.id), await level(m2, page.id)], ["comment", null]);
    await db.insert(teamMembers).values({ teamId: team.id, userId: m2.id });
    assert.equal(await level(m2, page.id), "comment");
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, m2.id)));
    assert.equal(await level(m2, page.id), null);
    await db.update(pageShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(and(eq(pageShares.pageId, page.id), eq(pageShares.teamId, team.id)));
    assert.equal(await level(m1, page.id), null);
    await db.delete(pageShares).where(eq(pageShares.teamId, team.id));
    await invite(page.id, { principals: [{ kind: "team", id: team.id }], level: "view" });
    const st = await getShareState(page.id);
    assert.ok(st.ok && st.data.entries.some((e) => e.kind === "team" && e.id === team.id && e.level === "view"));
    assert.ok(st.ok && st.data.teams.some((t) => t.id === team.id));

    // A team of another organisation and one that doesn't exist: the same answer.
    const foreignTeam = await invite(page.id, { principals: [{ kind: "team", id: otherTeam.id }], level: "view" });
    const missingTeam = await invite(page.id, { principals: [{ kind: "team", id: crypto.randomUUID() }], level: "view" });
    assert.equal(foreignTeam.ok, false);
    assert.deepEqual(foreignTeam, missingTeam);

    // The level never goes above the sharer's own.
    await db.insert(pageShares).values({ pageId: page.id, userId: editor.id, level: "edit", createdBy: owner.id });
    await setShareSettings(page.id, { editorsCanShare: true });
    me = editor;
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: stranger.id }], level: "full" })).ok, false);
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: stranger.id }], level: "edit" })).ok, true);
    me = owner;
    await setShareSettings(page.id, { editorsCanShare: false });
    await db.delete(pageShares).where(and(eq(pageShares.pageId, page.id), inArray(pageShares.userId, [editor.id, stranger.id])));

    // Client limits: Comment at most; a plain guest is as before.
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: c1.id }], level: "edit" })).ok, false);
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: plainGuest.id }], level: "view" })).ok, true);
    const [clientsTeam] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ Clients", kind: "clients" }).returning();
    await db.insert(teamMembers).values({ teamId: clientsTeam.id, userId: c2.id });
    assert.equal((await invite(page.id, { principals: [{ kind: "team", id: clientsTeam.id }], level: "edit" })).ok, false);
    await db.insert(teamMembers).values({ teamId: team.id, userId: c1.id });
    assert.equal((await invite(page.id, { principals: [{ kind: "team", id: team.id }], level: "edit" })).ok, false); // a members team holding a client
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, c1.id)));
    await db.delete(pageShares).where(eq(pageShares.pageId, page.id));

    // Include subpages and client actions, one batch.
    const r = await invite(page.id, { principals: [{ kind: "user", id: c1.id }], level: "comment", includeSubpages: true, clientActions: ["comment", "approve"] });
    assert.ok(r.ok && r.data.subpages === 2, JSON.stringify(r));
    const late = await mk("ZZ later child", page.id);
    const given = await db.select().from(pageShares).where(eq(pageShares.userId, c1.id));
    assert.deepEqual(given.map((g) => g.pageId).sort(), [page.id, child.id, grand.id].sort());
    assert.equal(new Set(given.map((g) => g.batchId)).size, 1);
    assert.ok(given[0].batchId);
    assert.ok(given.every((g) => g.level === "comment" && g.clientActions.join() === "comment,approve"));
    assert.deepEqual([await level(c1, page.id), await level(c1, child.id), await level(c1, table.id), await level(c1, row.id), await level(c1, late.id), await level(c1, trashed.id)], ["comment", "comment", null, null, null, null]);
    assert.equal(await level(c2, page.id), null);
    const share = given.find((g) => g.pageId === page.id)!;
    assert.equal((await setShare(page.id, share.id, "edit")).ok, false);
    assert.equal((await setShare(page.id, share.id, "view")).ok, true);
    await invite(page.id, { principals: [{ kind: "user", id: c1.id }], level: "comment" });
    assert.equal((await db.select().from(pageShares).where(and(eq(pageShares.pageId, page.id), eq(pageShares.userId, c1.id)))).length, 1);

    // What a client can read about the page: no people, no emails, no link; and a client can't share.
    me = c1;
    const cs = await getShareState(page.id);
    assert.ok(cs.ok);
    if (cs.ok) {
      assert.deepEqual([cs.data.entries, cs.data.people, cs.data.teams, cs.data.teamspaces, cs.data.link, cs.data.requests], [[], [], [], [], null, []]);
      assert.ok(!JSON.stringify(cs.data).includes("@example.com"));
    }
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: c2.id }], level: "view" })).ok, false);
    me = owner;

    // The 200-share cap.
    const cap = await mk("ZZ cap");
    const many = await db.insert(users).values(Array.from({ length: 200 }, (_, i) => ({ workspaceId: ws.id, email: `cap${i}-${tag}@example.com`, name: `cap${i}` }))).returning({ id: users.id });
    await db.insert(pageShares).values(many.map((u) => ({ pageId: cap.id, userId: u.id, level: "view" as const, createdBy: owner.id })));
    const over = await invite(cap.id, { principals: [{ kind: "user", id: stranger.id }], level: "view" });
    assert.equal(over.ok, false);
    assert.match(over.ok ? "" : over.error, /200/);
    assert.equal((await invite(cap.id, { principals: [{ kind: "user", id: many[0].id }], level: "comment" })).ok, true); // changing one is still fine

    // Add client: admins only, tied to the email, no existence leak, daily cap.
    me = editor;
    assert.equal((await addClient({ email: `new-${tag}@example.com`, company: { id: acme.id } })).ok, false);
    await db.insert(pageShares).values({ pageId: page.id, userId: admin.id, level: "full", createdBy: owner.id });
    me = admin;
    const bad = await addClient({ email: `new-${tag}@example.com`, company: { id: foreignCo.id } });
    const gone = await addClient({ email: `new-${tag}@example.com`, company: { id: crypto.randomUUID() } });
    assert.equal(bad.ok, false);
    assert.deepEqual(bad, gone);
    const add = await addClient({ email: `  New-${tag}@Example.com `, name: "ZZ New", company: { id: acme.id }, pages: [{ pageId: page.id, level: "comment", includeSubpages: true, clientActions: ["comment"] }, { pageId: page.id, level: "edit" }] });
    assert.ok(add.ok && add.data.status === "invited", JSON.stringify(add));
    if (add.ok) assert.deepEqual(add.data.pages.map((p) => p.ok), [true, false]);
    assert.equal(links.at(-1), `new-${tag}@example.com`);
    const [made] = await db.select().from(users).where(eq(users.email, `new-${tag}@example.com`));
    assert.deepEqual([made.role, made.clientCompanyId, made.workspaceId], ["guest", acme.id, ws.id]);
    assert.equal(await level(made, child.id), "comment");
    assert.equal((await db.select().from(notifications).where(and(eq(notifications.userId, made.id), eq(notifications.kind, "client_invited")))).length, 1);
    const again = await addClient({ email: `new-${tag}@example.com`, company: { id: acme.id } });
    assert.ok(again.ok && again.data.status === "member");
    const asMember = await addClient({ email: m1.email, company: { id: acme.id } });
    assert.ok(asMember.ok && asMember.data.status === "member");
    assert.equal((await db.select({ r: users.role }).from(users).where(eq(users.id, m1.id)))[0].r, "member");
    assert.ok((await addClient({ email: `co-${tag}@example.com`, company: { name: "  zz acme " } })).ok);
    assert.equal((await db.select({ c: users.clientCompanyId }).from(users).where(eq(users.email, `co-${tag}@example.com`)))[0].c, acme.id);
    const badMail = await addClient({ email: "not-an-email", company: { id: acme.id } });
    assert.ok(badMail.ok && badMail.data.status === "invalid");
    await db.insert(auditLog).values(Array.from({ length: 50 }, () => ({ workspaceId: ws.id, actorId: admin.id, action: "client.invite", detail: {} })));
    assert.equal((await addClient({ email: `x-${tag}@example.com`, company: { id: acme.id } })).ok, false);
    assert.equal((await db.select().from(users).where(eq(users.email, `x-${tag}@example.com`))).length, 0);

    // Companies: admins only, unique names, none deleted while clients are in them.
    assert.equal((await co.createClientCompany("ZZ ACME")).ok, false);
    const made2 = await co.createClientCompany("=HYPERLINK(1)  ZZ\nGamma");
    assert.ok(made2.ok && made2.data.name === "=HYPERLINK(1) ZZ Gamma");
    assert.equal((await co.deleteClientCompany(acme.id)).ok, false);
    assert.equal((await co.renameClientCompany(foreignCo.id, "ZZ Stolen")).ok, false);
    assert.equal((await co.deleteClientCompany(foreignCo.id)).ok, false);
    assert.equal((await db.select().from(clientCompanies).where(eq(clientCompanies.id, foreignCo.id))).length, 1);
    assert.equal((await co.moveClient(c1.id, foreignCo.id)).ok, false);
    assert.equal((await co.moveClient(m1.id, beta.id)).ok, false);
    assert.equal((await co.moveClient(c1.id, beta.id)).ok, true);
    assert.equal((await co.deleteClientCompany(made2.ok ? made2.data.id : "")).ok, true);
    const list = await co.listClients();
    assert.ok(list.ok && list.data.some((c) => c.id === c1.id));
    me = m1;
    assert.equal((await co.listClients()).ok, false);
    assert.equal((await co.createClientCompany("ZZ Nope")).ok, false);
    me = foreigner;
    assert.equal((await co.renameClientCompany(acme.id, "ZZ Nope")).ok, false);

    const acts = (await db.select({ a: auditLog.action }).from(auditLog).where(eq(auditLog.workspaceId, ws.id))).map((x) => x.a);
    for (const a of ["share.add", "client.invite", "client.company.add", "client.company.move", "client.company.delete"]) assert.ok(acts.includes(a), a);
  } finally {
    for (const w of [ws, other]) {
      const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, w.id))).map((r) => r.id);
      if (ids.length) {
        await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, w.id));
        await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
        await db.delete(notifications).where(inArray(notifications.pageId, ids));
        await db.delete(pages).where(eq(pages.workspaceId, w.id));
      }
      await purgeAuditLog(db, [w.id]);
      const tids = (await db.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, w.id))).map((t) => t.id);
      if (tids.length) {
        await db.delete(teamMembers).where(inArray(teamMembers.teamId, tids));
        await db.delete(teams).where(eq(teams.workspaceId, w.id));
      }
      await db.delete(notifications).where(eq(notifications.workspaceId, w.id));
      await db.delete(users).where(eq(users.workspaceId, w.id));
      await db.delete(clientCompanies).where(eq(clientCompanies.workspaceId, w.id));
      await db.delete(workspaces).where(eq(workspaces.id, w.id));
    }
  }
});
