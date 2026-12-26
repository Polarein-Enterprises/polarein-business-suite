/*
 * 7.8 phase 1: characterization tests. They pin what invitations, sign-in, organisation create/leave/delete, the existing export,
 * teamspace administration, settings and the limits answer TODAY (7.1 to 7.7), including answers that look odd (marked "PIN:").
 * Nothing from 7.1 to 7.7 may change, so every later 7.8 phase re-runs this file; a failure means an earlier answer changed.
 * The pure pins run without a database; the rest skips without DATABASE_URL. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general-regression.db.test.ts
 * Uses only tables and columns that exist before the 7.8 schema. Own workspaces "ZZ general-reg …", deleted at the end. No mail is
 * sent (the mailer is a fake) and Google is a fake fetch. Stubbing as in platform-regression.db.test.ts: the signed-in person is `me`.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray, like } from "drizzle-orm";
import { DEFAULTS, readSettings, readWorkspaceSettings, resolveSettings } from "@/lib/appearance";
import { checkGoogleClaims, googleRedirectUri, hashToken, pickWorkspace } from "@/lib/auth";
import { resolveTimezone } from "@/lib/calendar/tz";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { isInviteEmail, MAX_INVITES, parseInviteEmails } from "@/lib/org-invite";
import { readSecurity } from "@/lib/org-security";
import { accountSections, canSeeOrgSection, ORG_SECTIONS, searchSettings, settingsTitle } from "@/lib/settings-nav";
import { productionConfigProblems } from "@/lib/startup-check";
import { readZip } from "@/lib/zip";
import { auditLog, clientCompanies, formRateLimits, loginTokens, notifications, outbox, pageDocs, pageShares, pages, sessions, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

let cases = 0;
const eq_ = (actual: unknown, expected: unknown, what: string) => {
  cases++;
  assert.deepEqual(actual, expected, what);
};

test("general regression (pure): invite parsing, Google claims, settings visibility and search, appearance, time zone, upload limit, production checks", () => {
  eq_(parseInviteEmails(" A@x.com, b@x.com;a@x.com\n Ann <c@x.com> "), ["a@x.com", "b@x.com", "ann", "<c@x.com>"], 'PIN: "Name <a@b>" is not understood; it splits into words');
  eq_([isInviteEmail("a@example.com"), isInviteEmail("a@b"), isInviteEmail(`${"a".repeat(250)}@x.com`), MAX_INVITES], [true, false, false, 50], "what counts as an address, and the cap");

  const claims = { aud: "cid", iss: "accounts.google.com", email_verified: true, exp: 2000, email: " Who@Example.com " };
  const check = (o: object, now = 1_000_000) => checkGoogleClaims({ ...claims, ...o }, "cid", now);
  eq_(
    [check({}), check({ iss: "https://accounts.google.com", email_verified: "true" }), check({ aud: "other" }), check({ iss: "evil" }), check({ email_verified: false }), check({}, 3_000_000), check({ email: "nobody" }), check({ hd: "elsewhere.com" })],
    ["who@example.com", "who@example.com", null, null, null, null, null, "who@example.com"],
    "PIN: no Google Workspace domain (hd) is required",
  );
  eq_(googleRedirectUri({ clientId: "a", clientSecret: "b", appUrl: "http://zz.example" }), "http://zz.example/api/auth/google/callback", "redirect URI");
  eq_([pickWorkspace([{ workspaceId: "a" }, { workspaceId: "b" }], "b")?.workspaceId, pickWorkspace([{ workspaceId: "a" }], "zz")?.workspaceId, pickWorkspace([], "a")], ["b", "a", null], "workspace cookie");

  // 7.8 GP-10 added three pages; the ones from before keep their order and who sees them.
  const added = ["invitations", "data", "about"];
  const added79 = ["connectors", "workflows"]; // 7.9: owners and admins only
  const seen = (role: "owner" | "admin" | "member" | "guest") => ORG_SECTIONS.map((s) => s[0]).filter((s) => !added.includes(s) && !added79.includes(s) && canSeeOrgSection(role, s));
  const all = ["general", "company", "billing", "people", "teamspaces", "meetings", "calendar", "security", "defaults", "email", "search", "keys", "api", "audit", "roles"];
  eq_(ORG_SECTIONS.map((s) => s[0]).filter((s) => !added.includes(s) && !added79.includes(s)), all, "organisation pages, in order");
  eq_((["owner", "admin", "member", "guest"] as const).map((r) => added79.filter((s) => canSeeOrgSection(r, s as never))), [added79, added79, [], []], "who sees the 7.9 pages");
  eq_((["owner", "admin", "member", "guest"] as const).map((r) => added.filter((s) => canSeeOrgSection(r, s))), [added, ["invitations", "about"], [], []], "who sees the 7.8 pages");
  eq_(seen("owner"), all, "owner");
  eq_(seen("admin"), all, "admin");
  eq_(seen("member"), ["general", "company", "people", "teamspaces", "meetings"], "member");
  eq_(seen("guest"), [], "guest");
  eq_(canSeeOrgSection("owner", "nope"), false, "unknown page");
  eq_(accountSections("member").map((s) => s[0]), ["account", "sessions", "login-methods", "preferences", "notifications", "connected-apps", "voice"], "account pages");
  eq_(accountSections("guest").map((s) => s[0]), ["account", "sessions", "login-methods", "preferences", "notifications"], "guest account pages");

  const hits = (q: string, role: "owner" | "member" | "guest") => searchSettings(q, role).map((h) => `${h.where}: ${h.title} ${h.href}`);
  eq_(
    hits("people", "member"),
    ["Organisation: People /settings/organisation/people", "Preferences: Sidebar: Font family /settings/preferences", "Preferences: Sidebar: Font size /settings/preferences", "Notifications: Notifications: Default access when I send /settings/notifications"],
    "search: page labels, then settings whose title or description matches",
  );
  eq_(hits("people", "guest").some((h) => h.startsWith("Organisation")), false, "search: a guest gets no organisation pages");
  eq_(
    hits("time", "owner"),
    ["Account: Preferences /settings/preferences", "Preferences: Tables: Time format /settings/preferences", "Preferences: Time zone /settings/preferences", "Organisation ▸ Defaults: Tables: Time format /settings/organisation/defaults", "Organisation ▸ Defaults: Time zone /settings/organisation/defaults"],
    'PIN: "time" does not list Account details',
  );
  eq_(hits("zone", "member"), ["Account: Preferences /settings/preferences", "Preferences: Time zone /settings/preferences"], '7.8 GP-10: "zone" lists the Preferences page too');
  eq_(hits("time zone", "guest"), ["Account: Preferences /settings/preferences", "Preferences: Time zone /settings/preferences"], "guest time zone");
  eq_(searchSettings("e", "owner").length, 12, "at most 12 hits");
  eq_(["/settings", "/settings/organisation/email", "/settings/organisation", "/settings/voice", "/settings/view-as", "/settings/zz"].map(settingsTitle), ["Account details", "Email", "Organisation", "Voice profile", "View as", "Settings"], "page titles");

  const formats = (s: Record<string, unknown>) => ["tables.dateFormat", "tables.timeFormat", "tables.weekStart", "tables.numberLocale", "tables.currency", "ui.theme", "workspace.timezone", "general.timezone"].map((k) => s[k]);
  eq_(formats(DEFAULTS), ["dmy", "24h", "monday", "en-IN", "INR", "system", "Asia/Kolkata", undefined], "built-in");
  const ws = { "tables.dateFormat": "mdy", "workspace.timezone": "Europe/London", "general.timezone": "Asia/Tokyo", email: { mode: "log" }, junk: 1 };
  eq_(formats(resolveSettings(DEFAULTS, ws, null)), ["mdy", "24h", "monday", "en-IN", "INR", "system", "Europe/London", undefined], "workspace over built-in; a person key in the workspace is ignored");
  eq_(formats(resolveSettings(DEFAULTS, ws, { "tables.dateFormat": "dmy", "ui.theme": "graphite", "workspace.timezone": "Asia/Tokyo", "tables.timeFormat": "nope" })), ["dmy", "24h", "monday", "en-IN", "INR", "dark", "Europe/London", undefined], "person over workspace; bad and workspace-only values ignored; graphite reads as dark");
  eq_(readSettings({ "tables.dateFormat": "dmy", "pages.fullWidth": true }), { "pages.width": "full" }, "a value equal to the default is dropped; the old full-width key still reads");
  eq_(readWorkspaceSettings({ "general.language": "hi" }), {}, "unknown keys are dropped");
  eq_([resolveTimezone("Europe/London", "Asia/Kolkata"), resolveTimezone("", "Asia/Kolkata"), resolveTimezone("Mars/Base", "Asia/Kolkata"), resolveTimezone(undefined, "UTC")], ["Europe/London", "Asia/Kolkata", "Asia/Kolkata", "UTC"], "a person's zone, else the workspace's");
  const sec = readSecurity(null);
  eq_(sec, { invite: "admins", createTeamspaces: "members", createOrganisations: "admins", allowGuests: true, publicLinks: true, publicForms: true, pageExport: true, clientMaxLevel: "comment", membersShareWithClients: true, memberIdleDays: 14, memberMaxDays: 90, clientIdleDays: 7, clientMaxDays: 30 }, "Security defaults");

  eq_(MAX_UPLOAD_BYTES, 25 * 1024 * 1024, "upload limit");

  const good = "x".repeat(32);
  const prod = (e: Record<string, string>) => productionConfigProblems({ NODE_ENV: "production", APP_SECRET: good, COLLAB_SECRET: good, ...e });
  eq_(productionConfigProblems({ NODE_ENV: "development", PBS_DEV_AUTOLOGIN: "1" }), [], "development is not checked");
  eq_(prod({}), [], "production, strong secrets; PIN: APP_URL and the database are not checked");
  eq_(prod({ PBS_DEV_AUTOLOGIN: "1" }), ["PBS_DEV_AUTOLOGIN=1 signs everyone in as one person and is for development only. Remove it."], "autologin");
  eq_(prod({ PBS_DEV_AUTOLOGIN: "1", PBS_PLAIN_HTTP: "1" }), [], "autologin allowed on the plain-http local run");
  eq_(
    prod({ APP_SECRET: "", COLLAB_SECRET: "change-me-change-me-change-me-change-me" }),
    ["APP_SECRET is not set. Generate one with: openssl rand -hex 32", 'COLLAB_SECRET is still the "change-me" placeholder. Generate one with: openssl rand -hex 32'],
    "weak secrets",
  );
  eq_(prod({ APP_SECRET: "short" }), ["APP_SECRET is shorter than 32 characters. Generate one with: openssl rand -hex 32"], "short secret");
});

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;

type User = typeof users.$inferSelect;
let me: User;
let signedIn: string | null = null; // getSignedInEmail for the sign-in cases; otherwise me's
const jar = new Map<string, string>();
const mails: { to: string; subject: string; text: string }[] = [];
let mailFails = false;
let revalidated = 0;
const to = async (p: Promise<unknown>) => {
  try {
    return await p;
  } catch (e) {
    const m = (e as Error).message;
    if (m.startsWith("REDIRECT ")) return m;
    throw e;
  }
};
const refused = async (p: Promise<unknown>) => p.then(() => "allowed", (e: Error) => e.message);

test("general regression (database): invitations, sign-in, organisations, export, teamspace administration", { skip, timeout: 240_000 }, async () => {
  process.env.APP_URL = "http://zz.example";
  process.env.GOOGLE_CLIENT_ID = "zz-client";
  process.env.GOOGLE_CLIENT_SECRET = "zz-secret";
  delete process.env.TRUST_PROXY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("no network in this test");
  };
  stub("server-only", {});
  stub("next/cache", { revalidatePath: () => void revalidated++, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
  stub("next/headers", {
    cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => void jar.set(n, v), delete: (n: string | { name: string }) => void jar.delete(typeof n === "string" ? n : n.name) }),
    headers: async () => new Headers(),
  });
  stub("next/navigation", { redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
  stub("./mailer", {
    signInMailConfig: async () => ({ mode: "log" }),
    emailConfig: async () => ({ mode: "off" }),
    emailReady: () => true,
    sentLastHour: async () => 0,
    deliver: async (_c: unknown, list: { to: string; subject: string; text: string }[]) => {
      mails.push(...list);
      return list.map((m) => ({ to: m.to, status: mailFails ? "failed" : "logged", error: mailFails ? "no" : null }));
    },
  });
  stub("./blocknote", { stateToMarkdown: async () => "" });
  // The sign-in form sends its link after the reply (next/server `after`): run it here, and wait for it below.
  const queued: Promise<unknown>[] = [];
  stub("next/server", { ...(req("next/server") as object), after: (task: () => Promise<unknown>) => void queued.push(task()) });

  const { db } = load<typeof import("./db")>("db/index");
  stub("./session", {
    VIEW_AS_COOKIE: "pbs_view_as",
    viewAsAllowed: () => false,
    getCurrentUser: async () => me,
    getSignedInUser: async () => me,
    getBaseUser: async () => me,
    getSignedInEmail: async () => signedIn ?? me.email,
    getWorkspace: async (id: string) => (await db.select({ name: workspaces.name, settings: workspaces.settings, deletedAt: workspaces.deletedAt }).from(workspaces).where(eq(workspaces.id, id)))[0],
  });

  const tag = Date.now();
  const mail = (name: string) => `${name}-${tag}@example.com`;
  const nameOf = (email: string) => email.replace(`-${tag}@example.com`, "");
  const [A] = await db.insert(workspaces).values({ name: "ZZ general-reg A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ general-reg B" }).returning();
  try {
    const person = (ws: string, name: string, role: User["role"] = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: mail(name), name, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person(A.id, "owner", "owner");
    const admin = await person(A.id, "admin", "admin");
    const mem = await person(A.id, "mem");
    const mem2 = await person(A.id, "mem2");
    const guest = await person(A.id, "guest", "guest");
    const off = await person(A.id, "off", "member", { active: false });
    await person(A.id, "removed", "member", { active: false, removedAt: new Date(), name: "Old Name" });
    const exOwner = await person(A.id, "exowner", "owner", { active: false });
    const otherOwner = await person(B.id, "other", "owner");
    const fresh = async (u: User) => (await db.select().from(users).where(eq(users.id, u.id)))[0];
    const security = (s: object) => db.update(workspaces).set({ settings: { "org.security": s } }).where(eq(workspaces.id, A.id));

    const space = async (name: string, visibility: "open" | "closed" | "private", extra: Partial<typeof teamspaces.$inferInsert> = {}) =>
      (await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ ${name}`, visibility, createdBy: owner.id, ...extra }).returning())[0];
    const open = await space("Open", "open");
    const def = await space("Default", "open", { isDefault: true });
    const priv = await space("Private", "private");
    const gone = await space("Archived", "open", { archivedAt: new Date() });
    for (const t of [open, def, priv]) await db.insert(teamspaceMembers).values({ teamspaceId: t.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    await db.insert(teamspaceMembers).values({ teamspaceId: open.id, userId: mem.id, sidebarPosition: "a0" });
    const [crew] = await db.insert(teams).values({ workspaceId: A.id, name: "ZZ crew" }).returning();
    const [clients] = await db.insert(teams).values({ workspaceId: A.id, name: "ZZ clients", kind: "clients" }).returning();
    const spacesOf = async (email: string) => {
      const rows = await db.select({ name: teamspaces.name, role: teamspaceMembers.role }).from(teamspaceMembers).innerJoin(users, eq(users.id, teamspaceMembers.userId)).innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId)).where(and(eq(users.email, email), eq(users.workspaceId, A.id)));
      return rows.map((r) => `${r.name}:${r.role}`).sort();
    };

    // ---- inviteMembers --------------------------------------------------------------------------------------------
    const O = load<typeof import("./org-actions")>("org-actions");
    const invite = (who: User, v: Partial<Parameters<typeof O.inviteMembers>[0]>) => {
      me = who;
      return O.inviteMembers({ emails: [mail("x")], ...v } as Parameters<typeof O.inviteMembers>[0]);
    };
    const lines = (r: Awaited<ReturnType<typeof O.inviteMembers>>) => (r.ok ? r.results.map((l) => `${nameOf(l.email)} ${l.status}${l.note ? ` (${l.note})` : ""}`) : r.error);

    mails.length = 0;
    eq_(
      lines(await invite(owner, { emails: [` ${mail("New1").toUpperCase()} `, mail("new1"), "bad", "  ", mail("mem"), mail("off"), mail("removed")], teamIds: [crew.id], teamspaceIds: [open.id] })),
      [`${mail("new1").toUpperCase().toLowerCase().replace(`-${tag}@example.com`, "")} invited`, "bad invalid", "mem member", "off invited", "removed invited"],
      "owner: trimmed, lower-cased, de-duplicated; a deactivated or removed person comes back as invited",
    );
    eq_(mails.map((m) => [nameOf(m.to), m.subject]), [["new1", "Your PBS sign-in link"], ["off", "Your PBS sign-in link"], ["removed", "Your PBS sign-in link"]], "one sign-in link per person invited, nothing else");
    eq_(mails[0].text.replace(/\?t=[\w-]{43}/, "?t=T"), "Sign in to PBS: http://zz.example/login?t=T\n\nThe link works once, for 15 minutes. If you didn't ask for it, ignore this email.", "the mail");
    const [new1] = await db.select().from(users).where(eq(users.email, mail("new1")));
    eq_([new1.name, new1.role, new1.active, new1.removedAt], [`new1-${tag}`, "member", true, null], "a new row: named after the address, active at once (no invited state)");
    const [back] = await db.select().from(users).where(eq(users.email, mail("removed")));
    eq_([back.name, back.active, back.removedAt, back.role], ["Old Name", true, null, "member"], "a removed person keeps their name");
    eq_(await spacesOf(mail("new1")), ["ZZ Default:member", "ZZ Open:member"], "chosen teamspaces plus every default one");
    eq_((await db.select().from(teamMembers).where(eq(teamMembers.userId, new1.id))).map((r) => r.teamId), [crew.id], "the chosen team");
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, "org.invite")));
    eq_(audits.length, 3, "one audit row per person invited");
    eq_(audits.find((a) => (a.detail as { email: string }).email === mail("new1"))?.detail, { email: mail("new1"), role: "member", teamIds: [crew.id], teamspaceIds: [open.id] }, "audit detail");

    eq_(lines(await invite(admin, { emails: [mail("exowner")] })), ["exowner deactivated"], "an admin can't bring back an owner");
    eq_((await fresh(exOwner)).active, false, "and the row is untouched");
    eq_(lines(await invite(admin, { role: "owner" })), "Only owners can make someone owner.", "admin inviting an owner");
    eq_(lines(await invite(owner, { role: "guest", teamIds: [crew.id] })), "Guests and clients can only be added to a clients group.", "guest into a members team");
    mails.length = 0;
    eq_(lines(await invite(owner, { emails: [mail("g2")], role: "guest", teamIds: [clients.id] })), ["g2 invited"], "a guest into a clients team");
    eq_(await spacesOf(mail("g2")), [], "a guest joins no default teamspace");
    eq_(lines(await invite(owner, { emails: [mail("g3")], role: "guest", teamspaceIds: [open.id] })), ["g3 invited"], "PIN: a guest can be invited straight into a teamspace");
    eq_(await spacesOf(mail("g3")), ["ZZ Open:member"], "as a member of it");
    eq_(lines(await invite(mem, {})), "Only owners and admins can invite people here. An owner can change this in Security.", "member, by default");
    eq_(lines(await invite(guest, {})), "Guests can't invite people.", "guest");
    await security({ invite: "members" });
    mails.length = 0;
    eq_(lines(await invite(mem, { emails: [mail("new2")], teamspaceIds: [open.id] })), ["new2 invited"], "member once Security lets members invite");
    eq_(await spacesOf(mail("new2")), ["ZZ Default:member", "ZZ Open:member"], "same joins");
    eq_(lines(await invite(mem, { role: "admin" })), "Only owners and admins can invite admins.", "member inviting an admin");
    eq_(lines(await invite(mem, { teamIds: [crew.id] })), "Only owners and admins can add people to teams.", "member choosing a team");
    eq_(lines(await invite(mem, { teamspaceIds: [priv.id] })), "Pick teamspaces you can see in this organisation.", "a teamspace they can't see");
    await db.update(users).set({ active: false }).where(eq(users.id, mem2.id));
    eq_(lines(await invite(mem, { emails: [mail("mem2")] })), ["mem2 deactivated"], "a member can't reactivate");
    await db.update(users).set({ active: true }).where(eq(users.id, mem2.id));
    await security({ allowGuests: false });
    eq_(lines(await invite(owner, { role: "guest" })), "Guests are turned off for this organisation. An owner can turn them on in Security.", "guests off");
    await security({});
    eq_(lines(await invite(owner, { teamspaceIds: [gone.id] })), "Pick teamspaces you can see in this organisation.", "an archived teamspace");
    eq_(lines(await invite(owner, { emails: Array.from({ length: 51 }, (_, i) => mail(`many${i}`)) })), "Invite up to 50 people at a time.", "over 50");
    eq_(lines(await invite(owner, { emails: [] })), "Enter at least one email.", "none");
    mailFails = true;
    eq_(lines(await invite(owner, { emails: [mail("new3")] })), ["new3 invited (The sign-in link wasn't sent: the email couldn't be delivered. They can ask for a link on the sign-in page.)"], "a failed mail still invites");
    mailFails = false;

    // ---- the client invite ------------------------------------------------------------------------------------------
    const C = load<typeof import("./client-invite-actions")>("client-invite-actions");
    const [shared] = await db.insert(pages).values({ workspaceId: A.id, teamspaceId: open.id, createdBy: owner.id, position: "a0", title: "ZZ Shared with client" }).returning();
    const addClient = async (who: User, v: Parameters<typeof C.addClient>[0]) => {
      me = who;
      return (await C.addClient(v)) as { ok: boolean; data?: unknown; error?: string };
    };
    mails.length = 0;
    eq_(await addClient(owner, { email: mail("Client1"), name: "Cl One", company: { name: "ZZ Co" }, pages: [{ pageId: shared.id, level: "comment" }] }), { ok: true, data: { status: "invited", pages: [{ pageId: shared.id, ok: true }] } }, "client invited with a page");
    const [c1] = await db.select().from(users).where(eq(users.email, mail("client1")));
    const [co] = await db.select().from(clientCompanies).where(eq(clientCompanies.workspaceId, A.id));
    eq_([c1.role, c1.name, c1.clientCompanyId === co.id, co.name, c1.active], ["guest", "Cl One", true, "ZZ Co", true], "a client is a guest with a company");
    eq_(await spacesOf(mail("client1")), [], "no teamspaces");
    eq_((await db.select().from(pageShares).where(eq(pageShares.userId, c1.id))).map((s) => s.level), ["comment"], "the page share");
    eq_((await db.select({ kind: notifications.kind, source: notifications.sourceId }).from(notifications).where(eq(notifications.userId, c1.id))).some((n) => n.kind === "client_invited" && n.source === `client_invited:${c1.id}`), true, "Inbox notice");
    eq_(mails.filter((m) => m.to === mail("client1")).some((m) => m.subject === "Your PBS sign-in link"), true, "sign-in link");
    eq_(await addClient(owner, { email: mail("client1") }), { ok: true, data: { status: "member", pages: [] } }, "already there");
        await db.update(users).set({ active: false }).where(eq(users.id, off.id)); // inviteMembers brought them back above
    eq_(await addClient(owner, { email: mail("off") }), { ok: true, data: { status: "deactivated", pages: [] } }, "a deactivated person is not brought back as a client");
    eq_(await addClient(owner, { email: "nope" }), { ok: true, data: { status: "invalid", pages: [] } }, "invalid");
    eq_((await addClient(admin, { email: mail("client2") })).data, { status: "invited", pages: [] }, "admin, no company");
    eq_(await addClient(mem, { email: mail("client3") }), { ok: false, error: "Only organisation owners and admins can change this." }, "member refused");
    await security({ allowGuests: false });
    eq_((await addClient(owner, { email: mail("client3") })).error, "Guests are turned off for this organisation. An owner can turn them on in Security.", "guests off");
    await security({});

    // ---- email-link sign-in -----------------------------------------------------------------------------------------
    const auth = load<typeof import("./auth-actions")>("auth-actions");
    const Au = { ...auth, requestEmailLink: async (email: string) => { const reply = await auth.requestEmailLink(email); await Promise.all(queued.splice(0)); return reply; } };
    const LINK_SENT = { ok: true, message: "If that address can sign in, we sent a sign-in link. Check your email." };
    const tokens = (name: string) => db.select().from(loginTokens).where(eq(loginTokens.email, mail(name)));
    const lastToken = () => /\?t=([\w-]{43})/.exec(mails.at(-1)!.text)![1];
    mails.length = 0;
    await db.delete(loginTokens).where(eq(loginTokens.email, mail("off")));
    eq_(await Au.requestEmailLink("not an address"), { ok: false, error: "Enter a valid email address." }, "malformed");
    eq_(await Au.requestEmailLink(mail("nobody")), LINK_SENT, "unknown address: same reply");
    eq_(await Au.requestEmailLink(mail("off")), LINK_SENT, "deactivated: same reply");
    eq_([mails.length, (await tokens("nobody")).length, (await tokens("off")).length], [0, 0, 0], "and nothing is made or sent");
    await db.delete(loginTokens).where(eq(loginTokens.email, mail("mem")));
    eq_(await Au.requestEmailLink(` ${mail("MEM").toUpperCase()} `), LINK_SENT, "a member");
    eq_([mails.length, mails[0].to, (await tokens("mem")).length], [1, mail("mem"), 1], "one token, one mail");
    const t1 = lastToken();
    eq_((await tokens("mem"))[0].id, hashToken(t1), "only the hash is stored");
    const sessionsOf = async (name: string) => (await db.select().from(sessions).where(eq(sessions.email, mail(name)))).length;
    jar.clear();
    eq_(await to(Au.signInWithLink(t1)), "REDIRECT /", "using it signs in");
    eq_([await sessionsOf("mem"), jar.has("pbs_session")], [1, true], "a session and its cookie");
    eq_(await Au.signInWithLink(t1), { ok: false, error: "This sign-in link has expired or was already used. Ask for a new one." }, "once only");
    eq_(await Au.signInWithLink("zz"), { ok: false, error: "This sign-in link isn't valid." }, "not a token");
    await Au.requestEmailLink(mail("mem"));
    await db.update(loginTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(loginTokens.email, mail("mem")));
    eq_(await Au.signInWithLink(lastToken()), { ok: false, error: "This sign-in link has expired or was already used. Ask for a new one." }, "expired");
    for (let i = 0; i < 4; i++) await Au.requestEmailLink(mail("admin"));
    eq_((await tokens("admin")).length, 3, "three live links at most");
    await Au.requestEmailLink(mail("admin"));
    eq_(await Au.requestEmailLink(mail("admin")), { ok: false, error: "Too many sign-in attempts. Wait a minute and try again." }, "the sixth in a minute");
    await Au.requestEmailLink(mail("mem2"));
    const t2 = lastToken();
    await db.update(users).set({ active: false }).where(eq(users.id, mem2.id));
    eq_(await Au.signInWithLink(t2), { ok: false, error: "No workspace for this email yet; ask an admin to invite you." }, "deactivated after asking");
    await db.update(users).set({ active: true }).where(eq(users.id, mem2.id));

    // ---- Google callback outcomes ------------------------------------------------------------------------------------
    const G = req(`${process.cwd()}/src/app/api/auth/google/callback/route.ts`) as typeof import("@/app/api/auth/google/callback/route");
    let claimed = "";
    let verified = true;
    globalThis.fetch = (async (url: string | URL) =>
      String(url).includes("tokeninfo")
        ? Response.json({ aud: "zz-client", iss: "accounts.google.com", email_verified: verified, exp: Date.now() / 1000 + 600, email: claimed })
        : Response.json({ id_token: "zz" })) as typeof fetch;
    const callback = async (email: string, query = "?state=s&code=c", cookie = "s.v", next?: string) => {
      claimed = email;
      jar.clear();
      jar.set("pbs_oauth", cookie);
      if (next) jar.set("pbs_oauth_next", next);
      return to(G.GET(new Request(`http://zz.example/api/auth/google/callback${query}`)));
    };
    eq_(await callback(mail("mem")), "REDIRECT /", "a member");
    eq_([jar.has("pbs_session"), jar.has("pbs_oauth")], [true, false], "signed in; the state cookie is gone");
    eq_(await callback(mail("new1")), "REDIRECT /", "an invited person needs no link: Google is enough");
    eq_(await callback(mail("mem"), undefined, undefined, "/inbox"), "REDIRECT /inbox", "next page");
    eq_(await callback(mail("mem"), undefined, undefined, "//evil.example"), "REDIRECT /", "an outside next is ignored");
    eq_(await callback(mail("nobody")), "REDIRECT /login?e=no-workspace", "no account");
    eq_(await callback(mail("off")), "REDIRECT /login?e=no-workspace", "deactivated reads as no account");
    await db.update(users).set({ removedAt: new Date() }).where(eq(users.id, off.id));
    eq_(await callback(mail("off")), "REDIRECT /login?e=removed", "removed is named");
    eq_(await callback(mail("mem"), "?state=other&code=c"), "REDIRECT /login?e=google", "wrong state");
    eq_(await callback(mail("mem"), "?state=s"), "REDIRECT /login?e=google", "no code");
    eq_(await callback(mail("mem"), "?error=access_denied"), "REDIRECT /login?e=google", "denied");
    verified = false;
    eq_(await callback(mail("mem")), "REDIRECT /login?e=google", "unverified address");
    verified = true;
    globalThis.fetch = realFetch;

    // ---- createWorkspace -------------------------------------------------------------------------------------------------
    const create = async (name: string, who: string) => {
      signedIn = mail(who);
      jar.clear();
      const r = await to(Au.createWorkspace(name));
      signedIn = null;
      return r;
    };
    eq_(await create("   ", "owner"), { ok: false, error: "Give the organisation a name (up to 80 characters)." }, "no name");
    eq_(await create("ZZ general-reg C", "nobody"), { ok: false, error: "No workspace for this email yet; ask an admin to invite you." }, "no account");
    eq_(await create("ZZ general-reg C", "guest"), { ok: false, error: "Guests can't create new organisations. Ask an owner." }, "guest");
    eq_(await create("ZZ general-reg C", "mem"), { ok: false, error: "Your organisation only lets owners and admins create new organisations. Ask an owner." }, "member, by default");
    await security({ createOrganisations: "owners" });
    eq_(await create("ZZ general-reg C", "admin"), { ok: false, error: "Your organisation only lets owners create new organisations. Ask an owner." }, "admin under owners-only");
    await security({ createOrganisations: "members" });
    eq_(await create("ZZ general-reg C", "mem"), { ok: true }, "member when allowed");
    await security({});
    const mine = await db.select({ id: users.workspaceId, role: users.role, name: users.name, ws: workspaces.name }).from(users).innerJoin(workspaces, eq(workspaces.id, users.workspaceId)).where(eq(users.email, mail("mem")));
    const c = mine.find((m) => m.id !== A.id)!;
    eq_([c.role, c.name, c.ws, jar.get("pbs_ws") === c.id], ["owner", "mem", "ZZ general-reg C", true], "a new workspace, me as owner, switched to it");
    eq_((await db.select().from(teamspaces).where(eq(teamspaces.workspaceId, c.id))).length, 0, "PIN: it starts with no teamspace");

    // ---- teamspace administration -------------------------------------------------------------------------------------
    const Ac = load<typeof import("./actions")>("actions");
    const M = load<typeof import("./member-actions")>("member-actions");
    const Org = load<typeof import("./org")>("org");
    const as = async <T,>(who: User, fn: () => Promise<T>) => {
      me = await fresh(who);
      return fn();
    };
    const res = (r: { ok: boolean; error?: string; data?: unknown; message?: string }) => (r.ok ? "ok" : r.error);
    const MANAGE = res(await as(mem, () => Ac.addTeamspaceMember(open.id, mem2.id)));
    eq_(MANAGE, "Only teamspace owners and organisation admins can change this teamspace's settings and people.", "a teamspace member can't add people");
    eq_(res(await as(mem, () => O.updateOrgTeamspace(open.id, { name: "ZZ Nope" }))), "Only organisation owners and admins can change this.", "member: org edit refused");
    eq_(res(await as(mem, () => O.setTeamspaceDefault(open.id, true))), "Only organisation owners and admins can change this.", "member: default refused");
    eq_(res(await as(guest, () => Ac.createTeamspace({ name: "ZZ G" }))), "Guests can't create teamspaces.", "guest create");
    eq_(res(await as(mem, () => Ac.createTeamspace({ name: "ZZ Made" }))), "ok", "member create, by default");
    eq_(res(await as(mem, () => Ac.createTeamspace({ name: "zz made" }))), "A teamspace with this name already exists.", "duplicate name");
    await security({ createTeamspaces: "admins" });
    eq_(res(await as(mem, () => Ac.createTeamspace({ name: "ZZ Made2" }))), "Only organisation owners and admins can create teamspaces here.", "member create when admins only");
    await security({});

    eq_(res(await as(admin, () => O.updateOrgTeamspace(priv.id, { name: "ZZ Secret", visibility: "closed" }))), "ok", "admin edits a private teamspace they are not in");
    eq_(res(await as(admin, () => O.updateOrgTeamspace(priv.id, { visibility: "private" }))), "ok", "and back");
    eq_(res(await as(admin, () => O.updateOrgTeamspace(def.id, { visibility: "private" }))), "A default teamspace must be Open. Turn Default off first.", "default stays open");
    eq_(res(await as(admin, () => O.updateOrgTeamspace(priv.id, { name: "ZZ Open" }))), "A teamspace with this name already exists.", "rename onto another");
    eq_(res(await as(otherOwner, () => O.updateOrgTeamspace(priv.id, { name: "ZZ Stolen" }))), "This teamspace doesn't exist in this organisation.", "another organisation");
    eq_(res(await as(admin, () => O.setTeamspaceDefault(gone.id, true))), "Restore this teamspace before making it a default.", "archived can't be default");
    eq_(res(await as(admin, () => O.updateOrgTeamspace(gone.id, { archived: false }))), "ok", "restore");
    eq_(res(await as(admin, () => O.updateOrgTeamspace(gone.id, { archived: true }))), "ok", "archive");

    const listed = async (u: User) => (await Org.getOrgTeamspaces(await fresh(u))).teamspaces.map((t) => t.name);
    eq_(await listed(admin), ["ZZ Archived", "ZZ Default", "ZZ Made", "ZZ Open", "ZZ Secret"], "admin lists all, archived and private included");
    eq_(await listed(mem2), ["ZZ Default", "ZZ Made", "ZZ Open"], "member: open ones and theirs");
    const view = await Org.getOrgTeamspaces(await fresh(admin));
    const secretRow = view.teamspaces.find((t) => t.name === "ZZ Secret")!;
    eq_([secretRow.members, secretRow.owners, secretRow.isMember, view.canManage, view.canCreate], [1, ["owner"], false, true, true], "PIN: an admin sees a private teamspace's counts and owners without being in it");

    const before = await spacesOf(mail("mem2"));
    eq_(res(await as(admin, () => O.setTeamspaceDefault(priv.id, true))), "ok", "private made default");
    eq_((await db.select({ v: teamspaces.visibility }).from(teamspaces).where(eq(teamspaces.id, priv.id)))[0].v, "open", "becomes open");
    eq_(await spacesOf(mail("mem2")), [...before, "ZZ Secret:member"].sort(), "members join");
    eq_(await spacesOf(mail("guest")), [], "guests don't");
    eq_(res(await as(admin, () => O.setTeamspaceDefault(priv.id, false))), "ok", "off");
    eq_((await spacesOf(mail("mem2"))).includes("ZZ Secret:member"), true, "off removes nobody");
    await db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, priv.id), inArray(teamspaceMembers.userId, (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, A.id))).map((u) => u.id).filter((id) => id !== owner.id))));
    await db.update(teamspaces).set({ visibility: "private" }).where(eq(teamspaces.id, priv.id));

    eq_(res(await as(admin, () => Ac.updateTeamspace(priv.id, { description: "x" }))), "You're not in this teamspace.", "PIN: an admin who is not in a private teamspace can't edit its overview");
    eq_(res(await as(admin, () => Ac.addTeamspaceMember(priv.id, mem2.id))), "ok", "PIN: but can add people to it");
    eq_(res(await as(admin, () => Ac.addTeamspaceMember(priv.id, admin.id))), "ok", "PIN: including themselves, with no audit line of its own");
    eq_(res(await as(admin, () => Ac.addTeamspaceMember(priv.id, otherOwner.id))), "That person isn't in this workspace.", "someone from elsewhere");
    eq_(await as(admin, () => Ac.addTeamspaceMembers(priv.id, [admin.id, mem.id])), { ok: true, data: 1 }, "bulk add counts only the new");
    await db.insert(teamMembers).values([{ teamId: crew.id, userId: mem2.id }, { teamId: crew.id, userId: guest.id }]);
    const added = await as(admin, () => Ac.addTeamToTeamspace(open.id, crew.id));
    eq_(added.ok, true, "add a team");
    eq_(await spacesOf(mail("guest")), [], "its guests are left out");
    eq_(res(await as(admin, () => Ac.removeTeamspaceMember(open.id, owner.id))), "A teamspace needs at least one owner.", "last owner stays");
    eq_(res(await as(mem, () => Ac.removeTeamspaceMember(open.id, mem2.id))), "Only teamspace owners and organisation admins can change this teamspace's settings and people.", "member can't remove others");
    eq_(res(await as(mem, () => Ac.removeTeamspaceMember(open.id, mem.id))), "ok", "but can leave");
    eq_(res(await as(admin, () => M.setTeamspaceMember(priv.id, mem2.id, { role: "owner" }))), "ok", "admin makes an owner");
    eq_(res(await as(admin, () => M.setTeamspaceMember(open.id, owner.id, { role: "member" }))), "You're not in this teamspace.", "PIN: a role change needs the admin to have joined or be able to view");

    // ---- the existing export: files and exclusions -----------------------------------------------------------------
    await db.delete(pages).where(eq(pages.workspaceId, A.id));
    let n = 0;
    const mk = async (title: string, v: Partial<typeof pages.$inferInsert> = {}) =>
      (await db.insert(pages).values({ workspaceId: A.id, teamspaceId: open.id, createdBy: owner.id, position: `a${n++}`, title, ...v }).returning())[0];
    const top = await mk("Plan");
    await mk("Child", { parentId: top.id });
    await mk("Plan");
    const locked = await mk("Salaries", { accessRestricted: true });
    await mk("Under locked", { parentId: locked.id });
    const table = await mk("Sheet", { kind: "database" });
    await mk("A row", { parentId: table.id });
    await mk("Synced", { kind: "synced" });
    await mk("Meeting", { kind: "meeting" });
    await mk("Trashed", { deletedAt: new Date() });
    await mk("Mine", { teamspaceId: null, ownerId: owner.id });
    await mk("In archived", { teamspaceId: gone.id });
    await mk("In private", { teamspaceId: priv.id });
    await mk("In default", { teamspaceId: def.id });
    const X = req(`${process.cwd()}/src/app/api/organisation/export/route.ts`) as typeof import("@/app/api/organisation/export/route");
    const exportAs = async (u: User) => {
      me = await fresh(u);
      return X.GET(new Request("http://zz.example/api/organisation/export"));
    };
    const zip = await exportAs(owner);
    eq_([zip.status, zip.headers.get("content-type"), zip.headers.get("cache-control"), zip.headers.get("content-disposition")], [200, "application/zip", "no-store", `attachment; filename="ZZ general-reg A export.zip"; filename*=UTF-8''ZZ%20general-reg%20A%20export.zip`], "a zip");
    const files = readZip(new Uint8Array(await zip.arrayBuffer()));
    eq_(
      files.map((f) => f.name).sort(),
      ["ZZ Default/In default.md", "ZZ Open/Plan (2).md", "ZZ Open/Plan.md", "ZZ Open/Plan/Child.md", "ZZ Open/Sheet.csv", "ZZ Open/Sheet/A row.md", "ZZ Secret/In private.md"],
      "pages as .md and tables as .csv by teamspace; table rows as .md under their table; restricted pages and their children, synced, meeting, trashed, My pages and archived-teamspace pages stay out; a private teamspace the exporter is in is exported",
    );
    const [ex] = await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, A.id), eq(auditLog.action, "org.export")));
    eq_(ex.detail, { pages: 6, tables: 1 }, "one audit row");
    const adminNames = async () => {
      const r = await exportAs(admin);
      return [r.status, readZip(new Uint8Array(await r.arrayBuffer())).map((f) => f.name)];
    };
    eq_(await adminNames(), [200, ["ZZ Secret/In private.md"]], "PIN: an admin's export holds only teamspaces they joined, even open ones are left out");
    await db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, priv.id), eq(teamspaceMembers.userId, admin.id)));
    eq_(await adminNames(), [200, []], "an admin in no teamspace gets an empty zip");
    const asMember = await exportAs(mem);
    eq_([asMember.status, await asMember.json()], [403, { error: "You don't have permission to export everything." }], "member refused, even with Allow page export on");
    eq_((await exportAs(guest)).status, 403, "guest refused");
    void pageDocs;

    // ---- the upload route refuses over the limit --------------------------------------------------------------------
    const Up = req(`${process.cwd()}/src/app/api/files/route.ts`) as typeof import("@/app/api/files/route");
    me = await fresh(owner);
    const big = await Up.POST(new Request("http://zz.example/api/files", { method: "POST", headers: { "content-length": String(MAX_UPLOAD_BYTES + 64 * 1024 + 1) }, body: "x" }));
    eq_([big.status, await big.json()], [413, { error: "Files can be up to 25 MB." }], "too big");

    // ---- leave, delete, cancel -----------------------------------------------------------------------------------------
    const L = load<typeof import("./org-lifecycle-actions")>("org-lifecycle-actions");
    const { membershipRows } = load<typeof import("./org-lifecycle")>("org-lifecycle");
    const workspacesOf = async (name: string) => (await membershipRows(mail(name))).map((r) => (r.workspaceId === A.id ? "A" : r.workspaceId === B.id ? "B" : "C"));
    const lifecycle = async <T,>(who: User, fn: () => Promise<T>) => {
      me = await fresh(who);
      jar.clear();
      return to(fn());
    };
    await db.update(users).set({ active: false }).where(and(eq(users.workspaceId, A.id), eq(users.role, "owner"), inArray(users.id, [exOwner.id])));
    eq_(await lifecycle(owner, () => L.leaveOrganisation()), { ok: false, error: "Make someone else an owner first." }, "the last owner can't leave");
    eq_(await lifecycle(mem, () => L.leaveOrganisation()), "REDIRECT /", "leave with another organisation");
    const left = await fresh(mem);
    eq_([left.active, left.removedAt !== null, await workspacesOf("mem")], [false, true, ["C"]], "leaving counts as removal (R33-6)");
    eq_(await spacesOf(mail("mem")), ["ZZ Made:owner"], "out of the teamspaces, except where they are the only owner");
    eq_(await lifecycle(mem2, () => L.leaveOrganisation()), "REDIRECT /login?m=You've%20left%20ZZ%20general-reg%20A.", "leave with nowhere to go");
    eq_(await lifecycle(admin, () => L.deleteOrganisation("ZZ general-reg A")), { ok: false, error: "Only organisation owners can change this." }, "admin can't delete");
    eq_(await lifecycle(owner, () => L.deleteOrganisation("zz general-reg a")), { ok: false, error: "Type the organisation's name exactly to confirm." }, "the name, case and all");
    const gonePage = String(await lifecycle(owner, () => L.deleteOrganisation(" ZZ general-reg A ")));
    eq_(gonePage.replace(/(?<=%20)\d{1,2}%20\w+%20\d{4}/, "DATE"), "REDIRECT /login?m=ZZ%20general-reg%20A%20will%20be%20deleted%20on%20DATE.", "deleted");
    const marked = async () => (await db.select({ d: workspaces.deletedAt }).from(workspaces).where(eq(workspaces.id, A.id)))[0].d !== null;
    eq_([await marked(), await workspacesOf("owner"), await workspacesOf("admin")], [true, ["A"], []], "marked; only owners still see it");
    eq_((await db.select().from(pages).where(eq(pages.workspaceId, A.id))).length, 14, "nothing is removed");
    eq_(await lifecycle(owner, () => L.deleteOrganisation("ZZ general-reg A")), { ok: false, error: "This organisation is already being deleted." }, "twice");
    eq_(await lifecycle(owner, () => L.cancelOrganisationDeletion()), { ok: true }, "cancel");
    eq_([await marked(), await workspacesOf("admin")], [false, ["A"]], "back for everyone");
    const acts = (await db.select({ a: auditLog.action }).from(auditLog).where(and(eq(auditLog.workspaceId, A.id), inArray(auditLog.action, ["org.leave", "org.delete", "org.restore"])))).map((r) => r.a).sort();
    eq_(acts, ["org.delete", "org.leave", "org.leave", "org.restore"], "audit");
    console.info(`[general-regression] ${cases} cases`);
  } finally {
    globalThis.fetch = realFetch;
    const made = await db.select({ id: users.workspaceId }).from(users).where(like(users.email, `%-${tag}@example.com`));
    const ws = [...new Set([A.id, B.id, ...made.map((m) => m.id)])];
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, ws))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ws))).map((r) => r.id);
    const teamIds = (await db.select({ id: teams.id }).from(teams).where(inArray(teams.workspaceId, ws))).map((r) => r.id);
    await db.delete(sessions).where(like(sessions.email, `%-${tag}@example.com`));
    await db.delete(loginTokens).where(like(loginTokens.email, `%-${tag}@example.com`));
    await db.delete(formRateLimits).where(inArray(formRateLimits.bucket, ["mem", "admin", "mem2", "nobody", "off", "new1", "new2", "new3", "removed", "g2", "g3", "client1", "client2"].map((n) => `login:${hashToken(mail(n))}`)));
    await db.delete(outbox).where(inArray(outbox.workspaceId, ws));
    await db.delete(notifications).where(inArray(notifications.workspaceId, ws));
    if (ids.length) {
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, ws));
      await db.delete(pages).where(inArray(pages.workspaceId, ws));
    }
    if (teamIds.length) {
      await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
      await db.delete(teams).where(inArray(teams.id, teamIds));
    }
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ws));
    await purgeAuditLog(db, ws);
    await db.delete(users).where(inArray(users.workspaceId, ws));
    await db.delete(clientCompanies).where(inArray(clientCompanies.workspaceId, ws));
    await db.delete(workspaces).where(inArray(workspaces.id, ws));
  }
});
