/*
 * 7.8 GP-6, GP-7: what the invitation rows must refuse. The real mailer in "log only" mode, so nothing leaves this
 * machine and outbox rows are the real ones. Own workspaces "ZZ guards …", removed at the end. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/invitation-guards.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray, like } from "drizzle-orm";
import { invitations, onboardingState, outbox, sessions, users, workspaces } from "../db/schema";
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

test("invitation guards", { skip: !process.env.DATABASE_URL, timeout: 240_000 }, async (t) => {
  process.env.APP_URL = "http://zz.example";
  delete process.env.TRUST_PROXY;
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", {
    cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => void jar.set(n, v), delete: (n: string) => void jar.delete(n) }),
    headers: async () => new Headers(),
  });
  stub("next/navigation", { redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
  stub("./sign-in-link", { issueSignInLink: async () => ({ status: "sent" }) });
  stub("./blocknote", { stateToMarkdown: async () => "" });
  stub("./session", { VIEW_AS_COOKIE: "pbs_view_as", getCurrentUser: async () => me, getSignedInUser: async () => me, getSignedInEmail: async () => me.email });
  const { db } = load<typeof import("../db")>("db/index");
  const A_ = load<typeof import("./invitation-actions")>("general/invitation-actions");
  const Auth = load<typeof import("../auth")>("auth");
  const Org = load<typeof import("../org-actions")>("org-actions");
  const M = load<typeof import("../mailer")>("mailer");

  const tag = Date.now();
  const mail = (name: string) => `zzg-${name}-${tag}@example.com`;
  const ws = async (name: string) => (await db.insert(workspaces).values({ name: `ZZ guards ${name}`, settings: { email: { mode: "log" } } }).returning())[0];
  const A = await ws("A");
  const B = await ws("B");
  const person = async (w: string, name: string, role: User["role"] = "member") => (await db.insert(users).values({ workspaceId: w, email: mail(name), name, role }).returning())[0];
  const owner = await person(A.id, "owner", "owner");
  const admin = await person(A.id, "admin", "admin");
  const admin2 = await person(A.id, "admin2", "admin");
  await person(B.id, "bowner", "owner");

  const row = async (name: string, w = A.id) => (await db.select().from(users).where(and(eq(users.workspaceId, w), eq(users.email, mail(name)))))[0];
  const inv = async (name: string) => (await db.select().from(invitations).where(and(eq(invitations.workspaceId, A.id), eq(invitations.email, mail(name)))).orderBy(invitations.createdAt)).at(-1)!;
  const invite = async (who: User, names: string[]) => {
    me = who;
    return A_.createInvitations({ text: names.map(mail).join("\n") });
  };
  const ok = async (who: User, names: string[]) => {
    const r = await invite(who, names);
    assert.ok(r.ok, r.ok ? "" : r.error);
    assert.ok(r.rows.every((x) => x.status === "invited"), JSON.stringify(r.rows.map((x) => x.status)));
    return r.rows;
  };
  const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error!);
  const unthrottle = (name: string) => db.update(invitations).set({ lastSentAt: new Date(Date.now() - 61_000) }).where(eq(invitations.email, mail(name)));
  const sessionsOf = async (name: string) => (await db.select().from(sessions).where(eq(sessions.email, mail(name)))).length;
  const forget = () => db.delete(outbox).where(eq(outbox.workspaceId, A.id));
  const filler = (n: number, sender: User, to: string) =>
    db.insert(outbox).values(Array.from({ length: n }, () => ({ workspaceId: sender.workspaceId, senderId: sender.id, to, subject: "ZZ", html: "", text: "", status: "logged" as const, itemRef: "invitation" })));

  try {
    await t.test("an invitee who became owner is out of an admin's reach", async () => {
      await ok(owner, ["vip"]);
      me = owner;
      assert.ok((await Org.setMemberRole((await row("vip")).id, "owner")).ok);
      me = admin;
      const id = (await inv("vip")).id;
      await unthrottle("vip");
      for (const r of [await A_.updateInvitation(id, { role: "admin" }), await A_.updateInvitation(id, { message: "x" }), await A_.revokeInvitation(id), await A_.resendInvitation(id), await A_.copyInvitationLink(id)])
        assert.match(err(r), /Only owners can change/);
      assert.deepEqual([(await row("vip")).role, (await row("vip")).active, (await inv("vip")).status], ["owner", true, "pending"]);
    });

    await t.test("editing never undoes a role changed in Members", async () => {
      await ok(owner, ["moved"]);
      me = owner;
      assert.ok((await Org.setMemberRole((await row("moved")).id, "admin")).ok);
      // The edit dialog still shows the invited role and sends it back unchanged.
      assert.equal(err(await A_.updateInvitation((await inv("moved")).id, { role: "member", message: "hi" })), "ok");
      assert.equal((await row("moved")).role, "admin");
      assert.ok((await Org.setMemberRole((await row("moved")).id, "guest")).ok);
      assert.match(err(await A_.updateInvitation((await inv("moved")).id, { role: "admin" })), /cancel and invite again/);
    });

    await t.test("a fault while settling the invitation refuses the sign-in; one fault is retried", async () => {
      await ok(owner, ["flaky", "broken"]);
      // Assigning puts the stub under db's own `transaction` (db/index.ts), so it calls on to drizzle's method, not back into
      // `db.transaction`, and is removed by deleting it.
      const real = (Object.getPrototypeOf(db) as { transaction: typeof db.transaction }).transaction;
      let fails = 0;
      db.transaction = (async (...a: Parameters<typeof real>) => {
        if (fails-- > 0) throw new Error("forced");
        return real.apply(db, a);
      }) as typeof db.transaction;
      try {
        jar.clear();
        fails = 1;
        await Auth.startSession(mail("flaky"));
        assert.deepEqual([await sessionsOf("flaky"), (await inv("flaky")).status], [1, "accepted"]);
        jar.clear();
        fails = 2;
        await assert.rejects(Auth.startSession(mail("broken")), (e: Error) => decodeURIComponent(e.message) === "REDIRECT /login?m=Sign-in didn't finish. Try again.");
        assert.deepEqual([await sessionsOf("broken"), jar.has("pbs_session"), (await inv("broken")).status], [0, false, "pending"]);
      } finally {
        delete (db as { transaction?: unknown }).transaction;
      }
    });

    await t.test("100 invitation mails an hour a sender, all or nothing", async () => {
      await forget();
      await filler(50, admin, mail("elsewhere-address"));
      await ok(admin, Array.from({ length: 50 }, (_, i) => `bulk${i}`));
      assert.match(err(await invite(admin, ["over"])), /100 invitation emails an hour/);
      assert.equal(await row("over"), undefined, "nothing created");
      await ok(admin2, ["other-sender"]);
      assert.equal(await M.sentLastHour(admin.id), 0, "the Send dialog's limit doesn't count invitations");
      await db.insert(outbox).values({ workspaceId: A.id, senderId: admin.id, to: mail("x"), subject: "ZZ", html: "", text: "", status: "logged" });
      assert.equal(await M.sentLastHour(admin.id), 1);
    });

    await t.test("parallel calls can't pass the limit", async () => {
      await forget();
      await filler(99, admin, mail("filler"));
      const both = await Promise.all([invite(admin, ["par1"]), invite(admin, ["par2"])]);
      assert.equal(both.filter((r) => r.ok).length, 1);
    });

    await t.test("5 mails a day to one address, through cancel and invite again", async () => {
      await forget();
      for (let i = 0; i < 5; i++) {
        await ok(admin, ["victim"]);
        assert.equal(err(await A_.revokeInvitation((await inv("victim")).id)), "ok");
      }
      assert.match(err(await invite(admin, ["victim", "innocent"])), /5 invitation emails today/);
      assert.equal(await row("innocent"), undefined, "all or nothing");
      assert.equal((await db.select().from(outbox).where(and(eq(outbox.workspaceId, A.id), eq(outbox.to, mail("victim"))))).length, 5, "no placeholder left behind");
      await forget();
      await ok(admin, ["victim"]);
      await filler(4, admin, mail("victim"));
      await unthrottle("victim");
      assert.match(err(await A_.resendInvitation((await inv("victim")).id)), /5 invitation emails today/);
      assert.equal((await inv("victim")).sendCount, 1);
    });

    await t.test("an account elsewhere is never mentioned, and can be cancelled here", async () => {
      await forget();
      await person(B.id, "both");
      await db.insert(sessions).values({ id: `zzg-${tag}`, email: mail("both"), expiresAt: new Date(Date.now() + 86_400_000) });
      await ok(owner, ["both"]);
      await unthrottle("both");
      const id = (await inv("both")).id;
      assert.equal(err(await A_.updateInvitation(id, { message: "hi" })), "ok");
      assert.equal(err(await A_.resendInvitation(id)), "ok");
      assert.equal(err(await A_.revokeInvitation(id)), "ok");
      assert.deepEqual([(await inv("both")).status, (await row("both")).active, (await row("both", B.id)).active, await sessionsOf("both")], ["revoked", false, true, 1]);

      // Someone who has used this organisation (here: its welcome) is still refused, with a sentence about this one only.
      await ok(owner, ["been"]);
      await unthrottle("been");
      await db.update(onboardingState).set({ welcomeStatus: "in_progress", updatedAt: new Date() }).where(eq(onboardingState.userId, (await row("been")).id));
      const b = (await inv("been")).id;
      for (const r of [await A_.revokeInvitation(b), await A_.updateInvitation(b, { message: "x" }), await A_.resendInvitation(b)])
        assert.equal(err(r), "They have already opened this organisation. Change or deactivate them in Members.");
    });

    await t.test("without a trusted proxy each link has its own bucket", async () => {
      const [first] = await ok(owner, ["landing1"]);
      const [second] = await ok(owner, ["landing2"]);
      const token = (l?: string) => l!.split("/invite/")[1];
      let last = "";
      for (let i = 0; i < 31; i++) last = (await A_.getInvitationLanding(token(first.link))).state;
      assert.equal(last, "slow_down");
      assert.equal((await A_.getInvitationLanding(token(second.link))).state, "open");
    });
  } finally {
    const ids = [A.id, B.id];
    await db.delete(sessions).where(like(sessions.email, `zzg-%-${tag}@example.com`));
    await db.delete(outbox).where(inArray(outbox.workspaceId, ids));
    await db.delete(invitations).where(inArray(invitations.workspaceId, ids));
    const people = (await db.select({ id: users.id }).from(users).where(inArray(users.workspaceId, ids))).map((u) => u.id);
    await db.delete(onboardingState).where(inArray(onboardingState.userId, people));
    await purgeAuditLog(db, ids);
    await db.delete(users).where(inArray(users.workspaceId, ids));
    await db.delete(workspaces).where(inArray(workspaces.id, ids));
  }
});
