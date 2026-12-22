/*
 * 7.8 GP-6, GP-7: invitations end to end through the real actions and sign-in. Own workspaces "ZZ invites …", deleted at
 * the end; a fake mailer, so nothing is sent. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/invitations.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray, like } from "drizzle-orm";
import { hashToken } from "@/lib/auth";
import { auditLog, invitations, invitationTeamspaces, onboardingState, outbox, sessions, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { purgeAuditLog } from "../test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
type User = typeof users.$inferSelect;
let me: User;
const jar = new Map<string, string>();
const mails: { to: string; subject: string; text: string; html: string }[] = [];

test("invitations", { skip: !process.env.DATABASE_URL, timeout: 240_000 }, async (t) => {
  process.env.APP_URL = "http://zz.example";
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", {
    cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => void jar.set(n, v), delete: (n: string) => void jar.delete(n) }),
    headers: async () => new Headers(),
  });
  stub("next/navigation", { redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
  stub("./mailer", {
    signInMailConfig: async () => ({ mode: "log" }),
    emailConfig: async () => ({ mode: "log" }),
    emailReady: () => true,
    sentLastHour: async () => 0,
    deliver: async (_c: unknown, list: (typeof mails)[number][]) => {
      mails.push(...list);
      return list.map((m) => ({ to: m.to, status: "logged", error: null }));
    },
  });
  stub("./blocknote", { stateToMarkdown: async () => "" });
  const { db } = load<typeof import("../db")>("db/index");
  stub("./session", {
    VIEW_AS_COOKIE: "pbs_view_as",
    getCurrentUser: async () => me,
    getSignedInUser: async () => me,
    getSignedInEmail: async () => me.email,
  });
  const A_ = load<typeof import("./invitation-actions")>("general/invitation-actions");
  const I = load<typeof import("./invitations")>("general/invitations");
  const Auth = load<typeof import("../auth")>("auth");
  const Org = load<typeof import("../org-actions")>("org-actions");
  const C = load<typeof import("../client-invite-actions")>("client-invite-actions");

  const tag = Date.now();
  const mail = (name: string) => `zzinv-${name}-${tag}@example.com`;
  const [A] = await db.insert(workspaces).values({ name: "ZZ invites A <b>\r\nBcc: x" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ invites B" }).returning();
  const person = async (ws: string, name: string, role: User["role"] = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
    (await db.insert(users).values({ workspaceId: ws, email: mail(name), name, role, ...extra }).returning())[0];
  const owner = await person(A.id, "owner", "owner");
  const admin = await person(A.id, "admin", "admin");
  const mem = await person(A.id, "mem");
  const otherOwner = await person(B.id, "otherowner", "owner");
  const old = await person(A.id, "old", "member", { active: false }); // invited before 7.8
  const space = async (name: string, isDefault = false) => (await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ ${name}`, visibility: "open", createdBy: owner.id, isDefault }).returning())[0];
  const s1 = await space("One");
  const s2 = await space("Two");

  const row = async (name: string, ws = A.id) => (await db.select().from(users).where(and(eq(users.workspaceId, ws), eq(users.email, mail(name)))))[0];
  const invs = (name: string, ws = A.id) => db.select().from(invitations).where(and(eq(invitations.workspaceId, ws), eq(invitations.email, mail(name)))).orderBy(invitations.createdAt);
  const inv = async (name: string, ws = A.id) => (await invs(name, ws)).at(-1)!;
  const overdue = (name: string) => db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(and(eq(invitations.email, mail(name)), eq(invitations.status, "pending")));
  const unthrottle = (name: string) => db.update(invitations).set({ lastSentAt: new Date(Date.now() - 61_000) }).where(eq(invitations.email, mail(name)));
  const sessionsOf = async (name: string) => (await db.select().from(sessions).where(eq(sessions.email, mail(name)))).length;
  const signIn = async (name: string) => {
    jar.clear();
    await Auth.startSession(mail(name));
  };
  const invite = async (who: User, names: string[], extra: Partial<Parameters<typeof A_.createInvitations>[0]> = {}) => {
    me = who;
    const r = await A_.createInvitations({ text: names.map(mail).join("\n"), ...extra });
    assert.ok(r.ok, r.ok ? "" : r.error);
    return r.rows;
  };
  const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error!);
  const tokenOf = (link: string) => link.split("/invite/")[1];

  try {
    await t.test("the People dialog and the client invite record one, and send what they sent before", async () => {
      me = owner;
      mails.length = 0;
      const r = await Org.inviteMembers({ emails: [mail("dlg"), mail("old")], teamspaceIds: [s1.id] });
      assert.ok(r.ok);
      assert.deepEqual(mails.map((m) => m.subject), ["Your PBS sign-in link", "Your PBS sign-in link"]);
      const d = await inv("dlg");
      assert.deepEqual([d.status, d.role, d.userId, d.invitedBy, d.sendCount, d.emailStatus], ["pending", "member", (await row("dlg")).id, owner.id, 0, "not_sent"]);
      assert.equal(Math.round((d.expiresAt.getTime() - d.createdAt.getTime()) / 86_400_000), 14);
      assert.deepEqual((await db.select().from(invitationTeamspaces).where(eq(invitationTeamspaces.invitationId, d.id))).map((x) => x.teamspaceId), [s1.id]);
      assert.equal((await db.select().from(onboardingState).where(eq(onboardingState.userId, d.userId!))).length, 1);
      assert.equal((await invs("old")).length, 0, "someone who belonged before is left alone");
      assert.ok(((await C.addClient({ email: mail("client") })) as { ok: boolean }).ok);
      assert.equal((await inv("client")).role, "guest");
      assert.equal((await db.select().from(onboardingState).where(eq(onboardingState.userId, (await row("client")).id))).length, 0);
    });

    await t.test("bulk: one result per row, names, message, domain, escaping", async () => {
      await db.update(workspaces).set({ settings: { "workspace.googleDomain": "example.com", "invites.expiryDays": 7 } }).where(eq(workspaces.id, A.id));
      mails.length = 0;
      me = owner;
      const r = await A_.createInvitations({ text: `Priya <${mail("p")}>, ${mail("mem")}, bad@, x@other.org\n${mail("p")}`, message: "<script>hi</script>\nBcc: z", teamspaceIds: [s1.id] });
      assert.ok(r.ok);
      assert.deepEqual(r.rows.map((x) => x.status), ["invited", "member", "invalid_email", "wrong_domain", "duplicate"]);
      assert.equal((await row("p")).name, "Priya");
      const p = await inv("p");
      assert.deepEqual([p.name, p.sendCount, p.emailStatus, p.message], ["Priya", 1, "sent", "<script>hi</script>\nBcc: z"]);
      assert.equal(Math.round((p.expiresAt.getTime() - p.createdAt.getTime()) / 86_400_000), 7);
      assert.equal(p.tokenHash, hashToken(tokenOf(r.rows[0].link!)), "only the hash is stored");
      assert.equal(mails.length, 1);
      assert.ok(!/[\r\n]/.test(mails[0].subject));
      assert.ok(!mails[0].html.includes("<script>") && !mails[0].html.includes("<b>"));
      assert.equal((await invite(owner, ["p"]))[0].status, "pending", "invited twice: one invitation");
      assert.equal((await invs("p")).length, 1);
      me = owner;
      const o = await Org.inviteMembers({ emails: ["zz@other.org"] });
      assert.deepEqual(o, { ok: false, error: "Use an address at example.com." }, "the old dialog obeys the domain too");
      assert.equal((await db.select().from(users).where(eq(users.email, "zz@other.org"))).length, 0);
      await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, A.id));
    });

    await t.test("who may invite which role, and nobody's role is raised", async () => {
      me = mem;
      assert.match(err(await A_.createInvitations({ text: mail("x") })), /Only owners and admins can invite/);
      await db.update(workspaces).set({ settings: { "org.security": { invite: "members" } } }).where(eq(workspaces.id, A.id));
      assert.match(err(await A_.createInvitations({ text: mail("x"), role: "admin" })), /Only owners and admins can invite admins/);
      assert.match(err(await A_.createInvitations({ text: mail("x"), role: "owner" })), /Only owners/);
      assert.equal((await invite(mem, ["bymem"]))[0].status, "invited");
      me = mem;
      for (const r of [await A_.listInvitations(), await A_.revokeInvitation((await inv("bymem")).id), await A_.resendInvitation((await inv("bymem")).id), await A_.copyInvitationLink((await inv("bymem")).id), await A_.updateInvitation((await inv("bymem")).id, { role: "admin" })])
        assert.match(err(r), /Only organisation owners and admins/);
      await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, A.id));
      assert.equal((await invite(admin, ["bymem", "mem"], { role: "admin" }))[1].status, "member");
      assert.deepEqual([(await row("bymem")).role, (await row("mem")).role], ["member", "member"]);
      await invite(owner, ["boss"], { role: "owner" });
      me = admin;
      for (const r of [await A_.revokeInvitation((await inv("boss")).id), await A_.resendInvitation((await inv("boss")).id), await A_.copyInvitationLink((await inv("boss")).id)]) assert.match(err(r), /Only owners can change/);
      assert.match(err(await A_.updateInvitation((await inv("bymem")).id, { role: "owner" })), /Only owners can make/);
      me = otherOwner;
      assert.match(err(await A_.revokeInvitation((await inv("bymem")).id)), /doesn't exist/);
    });

    await t.test("expiry: refused at sign-in before the job runs; re-invite brings them back", async () => {
      await invite(owner, ["late", "late2", "intime"]);
      await overdue("late");
      await signIn("late");
      assert.equal(await sessionsOf("late"), 0, "no session");
      assert.equal(jar.has("pbs_session"), false);
      assert.deepEqual([(await inv("late")).status, (await row("late")).active, (await row("late")).removedAt], ["expired", false, null]);
      await overdue("late2");
      assert.equal(await I.expireInvitations(A.id), 1);
      assert.equal((await row("late2")).active, false);
      assert.equal((await row("intime")).active, true);
      assert.ok((await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, "invitation.expired")))).length >= 2);
      assert.equal((await invite(owner, ["late"]))[0].status, "invited");
      assert.deepEqual((await invs("late")).map((x) => x.status), ["expired", "pending"]);
      assert.equal((await row("late")).active, true);
      await I.expireInvitations(A.id);
      assert.equal((await row("late")).active, true, "the old one doesn't deactivate a re-invited person");
      await unthrottle("late");
      me = owner;
      assert.match(err(await A_.resendInvitation((await invs("late"))[0].id)), /invited again/);
      // Overdue but not yet swept: inviting again replaces it.
      await overdue("late");
      assert.equal((await invite(owner, ["late"]))[0].status, "invited");
    });

    await t.test("never deactivates someone who has been in or belongs elsewhere", async () => {
      await invite(owner, ["used"]);
      await signIn("used");
      assert.equal(await sessionsOf("used"), 1);
      assert.equal((await inv("used")).status, "accepted");
      assert.equal(await I.expireInvitations(A.id), 0);
      me = owner;
      assert.match(err(await A_.revokeInvitation((await inv("used")).id)), /Only a pending/);
      // Signed in before the invitation was accepted anywhere (an open session): kept.
      await invite(owner, ["open"]);
      await db.insert(sessions).values({ id: `zz-${tag}`, email: mail("open"), expiresAt: new Date(Date.now() + 86_400_000) });
      me = owner;
      assert.match(err(await A_.revokeInvitation((await inv("open")).id)), /already signed in/);
      await overdue("open");
      await I.expireInvitations(A.id);
      assert.deepEqual([(await inv("open")).status, (await row("open")).active], ["accepted", true]);
      // A member of another organisation, invited here.
      await person(B.id, "both");
      await invite(owner, ["both"]);
      await overdue("both");
      await I.expireInvitations(A.id);
      assert.equal((await row("both")).active, true);
      // Accepted, deactivated by an admin, invited again: no new invitation, nothing to expire.
      await db.update(users).set({ active: false }).where(eq(users.id, (await row("used")).id));
      assert.equal((await invite(owner, ["used"]))[0].status, "invited");
      assert.equal((await invs("used")).length, 1);
      // Invited before 7.8 (no row): sign-in as today.
      await signIn("mem");
      assert.equal(await sessionsOf("mem"), 1);
    });

    await t.test("two sign-ins at once", async () => {
      await invite(owner, ["twice", "twicelate"]);
      jar.clear();
      await Promise.all([Auth.startSession(mail("twice")), Auth.startSession(mail("twice"))]);
      assert.equal((await db.select().from(auditLog).where(and(eq(auditLog.targetId, (await inv("twice")).id), eq(auditLog.action, "invitation.accepted")))).length, 1);
      await overdue("twicelate");
      await Promise.all([Auth.startSession(mail("twicelate")), Auth.startSession(mail("twicelate")), I.expireInvitations(A.id)]);
      assert.equal(await sessionsOf("twicelate"), 0);
      assert.equal((await db.select().from(auditLog).where(and(eq(auditLog.targetId, (await inv("twicelate")).id), eq(auditLog.action, "invitation.expired")))).length, 1);
    });

    await t.test("cancel, edit, resend, copy link", async () => {
      await invite(owner, ["c"], { teamspaceIds: [s1.id] });
      me = admin;
      const id = (await inv("c")).id;
      assert.equal(err(await A_.updateInvitation(id, { role: "admin", teamspaceIds: [s2.id], message: "hello" })), "ok");
      const uid = (await row("c")).id;
      assert.equal((await row("c")).role, "admin");
      assert.deepEqual((await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, uid))).map((x) => x.teamspaceId), [s2.id]);
      assert.match(err(await A_.updateInvitation(id, { role: "guest" })), /cancel and invite again/);

      assert.match(err(await A_.resendInvitation(id)), /Try again in a minute/);
      await unthrottle("c");
      const both = await Promise.all([A_.resendInvitation(id), A_.resendInvitation(id)]);
      assert.equal(both.filter((r) => r.ok).length, 1, "row lock: one of two");
      assert.equal((await inv("c")).sendCount, 2);
      const first = both.find((r) => r.ok)!;
      assert.ok(first.ok);
      const copy = await A_.copyInvitationLink(id);
      assert.ok(copy.ok);
      assert.deepEqual(await A_.getInvitationLanding(tokenOf(first.link)), { state: "invalid" }, "the old link ends");
      const open = await A_.getInvitationLanding(tokenOf(copy.link));
      assert.deepEqual(open, { state: "open", organisation: A.name, inviter: "owner", email: `z***@example.com` });
      for (let i = 0; i < 3; i++) {
        await unthrottle("c");
        assert.equal(err(await A_.resendInvitation(id)), "ok");
      }
      await unthrottle("c");
      assert.match(err(await A_.resendInvitation(id)), /5 times/);

      const link = (await A_.copyInvitationLink(id)) as { ok: true; link: string };
      // A forwarded link can't be used by another account.
      me = mem;
      assert.equal(err(await A_.acceptInvitation(tokenOf(link.link))), "This invitation isn't available.");
      assert.equal((await inv("c")).status, "pending");
      me = admin;
      assert.equal(err(await A_.revokeInvitation(id)), "ok");
      assert.deepEqual([(await inv("c")).status, (await row("c")).active], ["revoked", false]);
      assert.deepEqual(await A_.getInvitationLanding(tokenOf(link.link)), { state: "invalid" });
      assert.deepEqual(await A_.getInvitationLanding("nonsense"), { state: "invalid" });
      assert.match(err(await A_.resendInvitation(id)), /closed/);
      const list = await A_.listInvitations("revoked");
      assert.ok(list.ok && list.rows.some((x) => x.id === id && x.teamspaces[0].id === s2.id && x.invitedBy === "owner"));

      // An expired one can be sent again.
      await invite(owner, ["back"]);
      await overdue("back");
      await I.expireInvitations(A.id);
      await unthrottle("back");
      me = owner;
      assert.equal(err(await A_.resendInvitation((await inv("back")).id)), "ok");
      assert.deepEqual([(await inv("back")).status, (await row("back")).active], ["pending", true]);
      me = await row("back");
      const mine = (await A_.copyInvitationLink((await inv("back")).id).catch(() => null)) as { ok: boolean };
      assert.equal(mine.ok, false, "a member can't");
      me = owner;
      const l = (await A_.copyInvitationLink((await inv("back")).id)) as { ok: true; link: string };
      me = await row("back");
      assert.equal(err(await A_.acceptInvitation(tokenOf(l.link))), "ok");
      assert.equal((await inv("back")).status, "accepted");
    });
  } finally {
    const ids = [A.id, B.id];
    await db.delete(sessions).where(like(sessions.email, `zzinv-%-${tag}@example.com`));
    await db.delete(outbox).where(inArray(outbox.workspaceId, ids));
    await db.delete(invitations).where(inArray(invitations.workspaceId, ids));
    const people = (await db.select({ id: users.id }).from(users).where(inArray(users.workspaceId, ids))).map((u) => u.id);
    await db.delete(onboardingState).where(inArray(onboardingState.userId, people));
    const spaces = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ids))).map((u) => u.id);
    await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, spaces));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ids));
    await purgeAuditLog(db, ids);
    const { notifications, clientCompanies } = await import("../db/schema");
    await db.delete(notifications).where(inArray(notifications.workspaceId, ids));
    await db.delete(users).where(inArray(users.workspaceId, ids));
    await db.delete(clientCompanies).where(inArray(clientCompanies.workspaceId, ids));
    await db.delete(workspaces).where(inArray(workspaces.id, ids));
  }
});
