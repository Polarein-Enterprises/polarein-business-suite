/*
 * 7.6 access fixes around meetings, roles and sessions, held against Postgres (senior review, round 11): a meeting's page
 * follows the meeting's own access; guests count only shares made for guests and are never owners; session lengths;
 * project titles; role changes reach the collab server.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/access-meetings.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { purgeAuditLog } from "./test-support/purge-audit";

after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  setTimeout(() => process.exit(), 3000).unref();
});
const skip = !process.env.DATABASE_URL;
process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9";
process.env.COLLAB_APPEND_TIMEOUT_MS = "500";
process.env.COLLAB_SECRET ??= "y".repeat(40);
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: unknown = null;
let token: string | undefined;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: () => (token ? { value: token } : undefined), set: () => {}, delete: () => {} }), headers: async () => new Headers() });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me, getBaseUser: async () => me, getSignedInEmail: async () => null });
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("meeting pages, guest rows, owners, sessions, titles", { skip, timeout: 180_000 }, async (t) => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const { pages, users, workspaces, teamspaces, teamspaceMembers, teams, teamMembers, pageShares, meetings, meetingShareScopes } = schema;
  const tag = `zz-meet-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "owner" | "member" | "guest") =>
    (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const emails: string[] = [];
  const others: string[] = [];
  try {
    const owner = await person("own", "owner");
    const colleague = await person("colleague", "member");
    const guest = await person("guest", "guest");
    const P = () => load<typeof import("./pages")>("src/server/pages.ts");
    const sharing = () => load<typeof import("./meetings/sharing")>("src/server/meetings/sharing.ts");
    const core = load<typeof import("./meetings/core")>("src/server/meetings/core.ts");
    const { accessNow, openPagesOf } = load<typeof import("./access-sql")>("src/server/access-sql.ts");
    const meeting = async (by = owner) => {
      const [p] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: by.id, ownerId: by.id, position: "a0", title: "ZZ quarterly", kind: "meeting" }).returning();
      await db.insert(meetings).values({ id: p.id, workspaceId: ws.id, ownerUserId: by.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
      return p.id;
    };
    const token_ = async (as: typeof owner, id: string) => ((me = as), (await load<typeof import("./share-actions")>("src/server/share-actions.ts").collabToken(id)).ok);
    const clientToken = async (id: string) => ((me = guest), (await load<typeof import("./client-comments")>("src/server/client-comments.ts").clientCollabToken(id)).ok);
    const file = async (pageId: string) => (await db.insert(schema.files).values({ workspaceId: ws.id, createdBy: owner.id, pageId, name: "ZZ.txt", mime: "text/plain", size: 1, storageKey: `zz/${tag}` }).returning())[0].id;
    /** Every reader of the page itself says the same. */
    const readers = async (as: typeof owner, id: string, fileId: string, open: boolean, what: string) => {
      assert.equal(Boolean((await P().pageAccess(as, id))?.level), open, `${what}: pageAccess`);
      const rows = await db.select().from(pages).where(eq(pages.id, id));
      assert.equal(Boolean((await P().pageLevels(as, rows)).get(id)), open, `${what}: pageLevels`);
      assert.equal(Boolean((await accessNow(db.$client, as.id, id)).level), open, `${what}: accessNow`);
      if (as.role === "guest") assert.equal((await openPagesOf(db.$client, as.id, [id])).has(id), open, `${what}: openPagesOf`);
      assert.equal(await token_(as, id), open, `${what}: collab token`);
      if (as.role === "guest") assert.equal(await clientToken(id), open, `${what}: client token`);
      const got = await P().getPage(as, id).then(() => true, () => false);
      assert.equal(got, open, `${what}: getPage (API, MCP)`);
      const dl = await load<typeof import("./files")>("src/server/files.ts").requireFile(as, fileId).then(() => true, () => false);
      if (as.role !== "guest" || !open) assert.equal(dl, open, `${what}: file download`);
      me = as;
      const found = await load<typeof import("./search/workspace-search")>("src/server/search/workspace-search.ts").searchWorkspace(as as never, "quarterly", { types: ["page"], meetings: false });
      if (!open) assert.ok(!found.items.some((i) => i.pageId === id || i.id === id), `${what}: search`);
    };
    const PARTS_OFF = { action_items: false, notes: false, transcript: false };
    const scopeRow = async (meetingId: string) => (await db.select().from(meetingShareScopes).where(eq(meetingShareScopes.meetingId, meetingId)))[0];

    await t.test("B1. A share that leaves parts out never gives the raw page; one that shows everything does.", async () => {
      const [full, part] = [await meeting(), await meeting()];
      const [f1, f2] = [await file(full), await file(part)];
      await load<typeof import("./search/index")>("src/server/search/index.ts").indexPages([full, part]).catch(() => {});
      await sharing().shareMeeting(owner, full, { principals: [{ kind: "user", id: colleague.id }] });
      await sharing().shareMeeting(owner, part, { principals: [{ kind: "user", id: colleague.id }, { kind: "user", id: guest.id }], scope: PARTS_OFF });
      await readers(colleague, full, f1, true, "member, everything shown");
      await readers(colleague, part, f2, false, "member, parts off");
      await readers(guest, part, f2, false, "guest, parts off");
      assert.ok(await core.meetingAccess(colleague, part), "the meeting screen still opens");
      const service = load<typeof import("./meetings/service")>("src/server/meetings/service.ts");
      assert.equal((await service.getMeeting(colleague, part)).bodyOpen, false);
      await sharing().shareMeeting(owner, full, { principals: [{ kind: "user", id: guest.id }] });
      await readers(guest, full, f1, false, "guest, client defaults (no transcript)");
      await sharing().shareMeeting(owner, full, { principals: [{ kind: "user", id: guest.id }], scope: { transcript: true } });
      await readers(guest, full, f1, true, "guest, everything shown");
    });

    await t.test("B1. An ended share opens nothing, and new shares write their end on the page share too.", async () => {
      const id = await meeting();
      const fileId = await file(id);
      await sharing().shareMeeting(owner, id, { principals: [{ kind: "user", id: colleague.id }], expiresOn: "2999-01-01" });
      const [s] = await db.select().from(pageShares).where(eq(pageShares.pageId, id));
      assert.ok(s.expiresAt, "page_shares.expires_at is written");
      await sharing().updateShare(owner, id, s.id, { expiresOn: null });
      assert.equal((await db.select().from(pageShares).where(eq(pageShares.id, s.id)))[0].expiresAt, null);
      // A row from before: the end is only on the meeting's scope.
      await db.update(meetingShareScopes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(meetingShareScopes.shareId, s.id));
      await readers(colleague, id, fileId, false, "ended share");
      await readers(owner, id, fileId, true, "the owner");
    });

    await t.test("B2. A guest gets nothing from a share that wasn't made for guests, until it is shared again.", async () => {
      const id = await meeting();
      const [group] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ cg", kind: "clients" }).returning();
      await db.insert(teamMembers).values({ teamId: group.id, userId: guest.id });
      // As stored before clients groups reached guests: member defaults, is_guest false.
      const [s] = await db.insert(pageShares).values({ pageId: id, teamId: group.id, level: "view", createdBy: owner.id }).returning();
      await db.insert(meetingShareScopes).values({ meetingId: id, shareId: s.id, createdBy: owner.id, includeActionItems: true, includeNotes: false, includeTranscript: true, includeAudio: false, includeAgenda: true, includeJoinLink: true, includeAttendees: true, isGuest: false });
      assert.equal(await core.meetingAccess(guest, id), null);
      assert.deepEqual(await core.filterVisibleMeetings(guest, [id]), []);
      assert.equal((await sharing().getSharing(owner, id)).shares[0].shareAgain, true);
      await sharing().shareMeeting(owner, id, { principals: [{ kind: "team", id: group.id }] });
      const a = await core.meetingAccess(guest, id);
      assert.equal(a?.scope.transcript, false, "client defaults, not the old member ones");
      assert.equal((await scopeRow(id)).isGuest, true);
      // The same for a member made a guest.
      const was = await person("turned", "member");
      const other = await meeting();
      await sharing().shareMeeting(owner, other, { principals: [{ kind: "user", id: was.id }] });
      const [turned] = await db.update(users).set({ role: "guest" }).where(eq(users.id, was.id)).returning();
      assert.equal(await core.meetingAccess(turned, other), null);
      const [os] = await db.select().from(pageShares).where(eq(pageShares.pageId, other));
      await sharing().updateShare(owner, other, os.id, { level: "view" });
      assert.equal((await core.meetingAccess(turned, other))?.scope.transcript, false);
    });

    await t.test("B3. A guest never counts as owner, of a meeting or a page; an admin takes the meeting over.", async () => {
      const was = await person("exowner", "member");
      const id = await meeting(was);
      const [own] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: was.id, ownerId: was.id, position: "a0", title: "ZZ mine" }).returning();
      const [now] = await db.update(users).set({ role: "guest" }).where(eq(users.id, was.id)).returning();
      assert.equal(await core.meetingAccess(now, id), null);
      assert.deepEqual(await core.filterVisibleMeetings(now, [id]), []);
      assert.equal((await P().pageAccess(now, id))?.level ?? null, null);
      assert.equal((await P().pageAccess(now, own.id))?.level ?? null, null);
      await assert.rejects(sharing().shareMeeting(now, id, { principals: [{ kind: "user", id: colleague.id }], level: "edit" }), /doesn't exist/);
      await load<typeof import("./meetings/service")>("src/server/meetings/service.ts").takeOverMeeting(owner, id);
      assert.equal((await core.meetingAccess(owner, id))?.level, "full");
    });

    await t.test("B4. An old expired invitation does not switch off a strict organisation's session length.", async () => {
      const [strict] = await db.insert(workspaces).values({ name: "ZZ strict", settings: { "org.security": { memberIdleDays: 1, memberMaxDays: 30 } } }).returning();
      others.push(strict.id);
      const email = `strict-${tag}@example.com`;
      emails.push(email);
      const [u] = await db.insert(users).values({ workspaceId: strict.id, email, name: "strict", role: "member" }).returning();
      const inv = (status: "expired" | "accepted" | "pending", h: string) => db.insert(schema.invitations).values({ workspaceId: strict.id, email, role: "member", userId: u.id, status, tokenHash: h, invitedBy: u.id, expiresAt: new Date(Date.now() + 86400_000) });
      const { hashToken, newToken } = load<typeof import("../lib/auth")>("src/lib/auth.ts");
      const auth = load<typeof import("./auth")>("src/server/auth.ts");
      const idle = async (days: number) => {
        token = newToken();
        const at = new Date(Date.now() - days * 86400_000);
        await db.insert(schema.sessions).values({ id: hashToken(token), email, lastSeen: at, createdAt: at, expiresAt: new Date(Date.now() + 86400_000) });
        return auth.sessionEmail();
      };
      await inv("expired", `${tag}-1`);
      await inv("accepted", `${tag}-2`);
      assert.equal(await idle(3), null, "the accepted invitation counts");
      // Used without signing in again: a pending invitation, but a page there was opened.
      await db.delete(schema.invitations).where(eq(schema.invitations.userId, u.id));
      await inv("pending", `${tag}-3`);
      assert.equal(await idle(3), email, "an unused invitation shortens nothing");
      const [pg] = await db.insert(pages).values({ workspaceId: strict.id, createdBy: u.id, ownerId: u.id, position: "a0", title: "ZZ" }).returning();
      await db.insert(schema.pagePersonStats).values({ pageId: pg.id, userId: u.id, views: 1, lastViewedAt: new Date() });
      assert.equal(await idle(3), null, "opened here");
      // Opening it from the switcher accepts the invitation.
      await load<typeof import("./general/invitations")>("src/server/general/invitations.ts").acceptInvitationHere(email, strict.id);
      assert.equal((await db.select().from(schema.invitations).where(eq(schema.invitations.userId, u.id)))[0].status, "accepted");
    });

    await t.test("B5. A Can view member changes their own project title only.", async () => {
      const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id, memberLevel: "view" }).returning();
      const viewer = await person("viewer", "member");
      await db.insert(teamspaceMembers).values([{ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: viewer.id, role: "member", sidebarPosition: "a0" }]);
      me = viewer;
      const set = load<typeof import("./member-actions")>("src/server/member-actions.ts").setTeamspaceMember;
      assert.equal((await set(ts.id, owner.id, { title: "ZZ changed" })).ok, false);
      assert.equal((await set(ts.id, viewer.id, { title: "ZZ me" })).ok, true);
    });

    await t.test("B6. A role change is told to the collab server.", async () => {
      me = owner;
      const who = await person("demoted", "member");
      const heard: string[] = [];
      const sub = await db.$client.listen("pbs_access_changed", (id: string) => heard.push(id));
      assert.ok((await load<typeof import("./org-actions")>("src/server/org-actions.ts").setMemberRole(who.id, "guest")).ok);
      await new Promise((r) => setTimeout(r, 500));
      await sub.unlisten();
      assert.ok(heard.includes(who.id));
    });

    await t.test("The share readers name no guest a members team reaches.", async () => {
      const [mt] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ mg" }).returning();
      const left = await person("leftover", "guest");
      await db.insert(teamMembers).values({ teamId: mt.id, userId: left.id });
      const [doc] = await db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, ownerId: owner.id, position: "a0", title: "ZZ doc" }).returning();
      await db.insert(pageShares).values({ pageId: doc.id, teamId: mt.id, level: "view", createdBy: owner.id });
      me = owner;
      const targets = await load<typeof import("./preview-as-client")>("src/server/preview-as-client.ts").previewTargets(owner as never, doc.id);
      assert.ok(!targets.clients.some((c) => c.id === left.id));
    });
  } finally {
    const ids = [ws.id, ...others];
    if (emails.length) await db.delete(schema.sessions).where(inArray(schema.sessions.email, emails));
    for (const w of ids) await purgeAuditLog(db, [w]);
    for (const table of [schema.invitations, schema.files, meetings, schema.teams, schema.notifications] as const) await db.delete(table).where(inArray(table.workspaceId, ids));
    await db.delete(pages).where(and(inArray(pages.workspaceId, ids)));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ids));
    await db.delete(users).where(inArray(users.workspaceId, ids));
    await db.delete(workspaces).where(inArray(workspaces.id, ids));
  }
});
