/*
 * 7.7 phase 1: characterization tests. They pin what search, the Inbox, notification writers, mail delivery and the session answer
 * TODAY (7.1 to 7.6), including answers that look odd (marked "PIN:"). Aman, 22 Dec: nothing from 7.1 to 7.6 may change behaviour,
 * so every later 7.7 phase re-runs this file; a failure means an earlier answer changed.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/platform-regression.db.test.ts
 * Uses only tables and columns that exist before the 7.7 schema. Own workspaces "ZZ platform-reg A/B", deleted at the end. No real mail.
 * Stubbing as in access-regression.db.test.ts: the signed-in person is `me` (except the cookie-path test, which uses the real session.ts).
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import { databaseForms, databaseProps, favorites, meetings, notifications, outbox, pageShares, pages, reminders, users, workspaces } from "./db/schema";
import postgres from "postgres";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
const Y = req("yjs") as typeof import("yjs"); // the same copy the required modules use (a second copy breaks instanceof)
let me: typeof users.$inferSelect;
const jar: Record<string, string> = {};
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: (n: string) => (jar[n] === undefined ? undefined : { name: n, value: jar[n] }) }), headers: async () => new Headers() });
stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });
const realSession = skip ? null : load<typeof import("./session")>("session"); // the real one, kept before the stub replaces it for everyone else
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

let cases = 0;
const eq_ = (actual: unknown, expected: unknown, what: string) => {
  cases++;
  assert.deepEqual(actual, expected, what);
};
const titles = (hits: { title: string }[]) => hits.map((h) => h.title);

test("platform regression: today's answers for search, the Inbox, notification writers, reminders, form opening, mail delivery, the session cookie path, pageLevels and hiddenPropIds", { skip, timeout: 180_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  // The collab process' own kind of client: plain postgres.js (the app's shared client has drizzle's json serializers, which sql.json() trips on).
  const rawSql = postgres(process.env.DATABASE_URL!, { max: 2 });
  const [A] = await db.insert(workspaces).values({ name: "ZZ platform-reg A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ platform-reg B" }).returning();
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: "owner" | "admin" | "member" | "guest" = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const root = await person(A.id, "root", "owner");
    const mem = await person(A.id, "mem", "member");
    const mem2 = await person(A.id, "mem2", "member");
    const gst = await person(A.id, "gst", "guest");
    const gone = await person(A.id, "gone", "member", { active: false });
    const other = await person(B.id, "other", "member");
    const { teamspaces, teamspaceMembers } = await import("./db/schema");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ pr ${tag}`, visibility: "open", createdBy: root.id }).returning();
    const adm = await person(A.id, "adm", "admin");
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: root.id, role: "owner", sidebarPosition: "a0" });
    for (const u of [mem, mem2]) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role: "member", sidebarPosition: "a0" });

    // ---- pages: newest edit first as t0 > t1 > ... ----------------------------------------------------------------
    let n = 0;
    const mk = (title: string, v: Partial<typeof pages.$inferInsert> = {}) =>
      db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: root.id, position: "a0", title, teamspaceId: ts.id, lastEditedAt: new Date(Date.now() - 60_000 * ++n), ...v }).returning().then((r) => r[0]);
    const plan = await mk("Alpha plan");
    const secret = await mk("Alpha secret", { accessRestricted: true });
    const kid = await mk("Alpha kid of secret", { parentId: secret.id });
    const table = await mk("Alpha table", { kind: "database" });
    const row = await mk("Alpha row", { parentId: table.id });
    await mk("Alpha inline", { kind: "database", props: { inline: "true" } });
    await mk("Alpha synced", { kind: "synced" });
    const trashed = await mk("Alpha trashed", { deletedAt: new Date() });
    const mine = await mk("Alpha mine", { teamspaceId: null, ownerId: mem.id });
    const pct = await mk("Sale 50%_off");
    await mk("Sale 50 off plain");
    const mtgPage = await mk("Alpha sync", { kind: "meeting", teamspaceId: null, ownerId: mem.id });
    await db.insert(meetings).values({ id: mtgPage.id, workspaceId: A.id, mode: "notes_only", language: "en", ownerUserId: mem.id, heldAt: new Date() });
    await db.insert(pageShares).values({ pageId: plan.id, userId: gst.id, level: "view", createdBy: root.id });
    await db.insert(favorites).values({ userId: mem.id, pageId: plan.id, position: "a0" });
    await db.insert(favorites).values({ userId: mem.id, pageId: mine.id, position: "a1" });
    void row; void trashed; void kid; void pct;

    // ---- searchPages ----------------------------------------------------------------------------------------------
    const S = load<typeof import("./search")>("search");
    me = root;
    eq_(titles(await S.searchPages("alpha")), ["Alpha plan", "Alpha secret", "Alpha kid of secret", "Alpha table"], "owner: title match is case-blind, newest edit first; rows, inline tables, synced blocks, trash and meeting-kind pages are not title hits; a person's private page is not shown to the owner");
    me = adm;
    eq_(titles(await S.searchPages("alpha")), [], "PIN: an admin who has not joined the open teamspace finds nothing in it by title");
    me = mem;
    eq_(titles(await S.searchPages("alpha")), ["Alpha plan", "Alpha table", "Alpha mine", "Alpha sync"], "member: the restricted page and its child are left out; own private page and own meeting are in (meeting last)");
    me = mem2;
    eq_(titles(await S.searchPages("alpha")), ["Alpha plan", "Alpha table"], "another member: no one else's private page or meeting");
    me = gst;
    eq_(titles(await S.searchPages("alpha")), ["Alpha plan"], "guest: only what is shared with them, by title");
    me = mem;
    const meetingHit = (await S.searchPages("alpha")).find((h) => h.kind === "meeting");
    eq_(meetingHit, { id: mtgPage.id, title: "Alpha sync", iconEmoji: "🎙️", kind: "meeting", parent: "Meeting · Title", href: `/meetings/${mtgPage.id}` }, "meeting hit shape");
    eq_((await S.searchPages("alpha")).find((h) => h.title === "Alpha table")?.parent, null, "PIN: a page in a teamspace shows no parent line (the teamspace is not a page)");
    eq_(titles(await S.searchPages("alpha", true)), ["Alpha plan", "Alpha mine"], "favourites filter: only my favourites, and meetings are skipped");
    eq_(titles(await S.searchPages("zzzz-nothing", true)), [], "favourites filter with no match");
    eq_(titles(await S.searchPages("", true)), ["Alpha plan", "Alpha mine"], "empty query with favourites: all my favourites");
    eq_(titles(await S.searchPages("")).slice(0, 2), ["Alpha plan", "Alpha table"], "empty query: everything I can open, recent first, no meetings");
    eq_((await S.searchPages("")).some((h) => h.kind === "meeting"), false, "empty query adds no meeting hits");
    eq_(titles(await S.searchPages("50%")), ["Sale 50%_off"], "% is literal, not a wildcard");
    eq_(titles(await S.searchPages("50%_")), ["Sale 50%_off"], "_ is literal too");
    eq_((await S.searchPages("x".repeat(201))).length > 0, true, "PIN: a query over 200 characters is treated as empty and returns the recent list");
    eq_((await S.searchPages(42 as never)).length > 0, true, "PIN: a non-string query is treated as empty");
    eq_(titles(await S.searchPages("  alpha plan  ")), ["Alpha plan"], "the query is trimmed");
    me = other;
    eq_(titles(await S.searchPages("alpha")), [], "another workspace sees nothing");
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, plan.id));
    me = root;
    eq_(titles(await S.searchPages("alpha plan")), [], "a trashed page is not found");
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, plan.id));

    // ---- listInbox and the read / archive actions ---------------------------------------------------------
    const E = load<typeof import("./editor-actions")>("editor-actions");
    const I = load<typeof import("./inbox-actions")>("inbox-actions");
    const listed = async () => (await I.listInbox()).items;
    const nt = (userId: string, sourceId: string, kind: string, pageId: string | null, ageMin: number, extra: Partial<typeof notifications.$inferInsert> = {}) =>
      db.insert(notifications).values({ workspaceId: A.id, userId, pageId, kind: kind as never, sourceId, createdAt: new Date(Date.now() - ageMin * 60_000), ...extra }).returning().then((r) => r[0]);
    const n1 = await nt(mem.id, "s1", "mention", plan.id, 1, { actorId: root.id, detail: { message: "hi" } });
    const n2 = await nt(mem.id, "s2", "reminder", table.id, 2);
    const n3 = await nt(mem.id, "s3", "sent_to_you", trashed.id, 3);
    const n4 = await nt(mem.id, "s4", "teamspace_request", null, 4, { detail: { message: "join" } });
    const nOther = await nt(mem2.id, "s1", "mention", plan.id, 1);
    const g1 = await nt(gst.id, "g1", "mention", plan.id, 1);
    await nt(gst.id, "g2", "mention", table.id, 2);
    await nt(gst.id, "g3", "teamspace_request", null, 3);
    me = mem;
    const list = await listed();
    eq_(list.map((r) => r.id), [n1.id, n2.id, n3.id, n4.id], "newest first; the one on a trashed page stays; so does one with no page");
    eq_([list[0].actorName, list[0].pageTitle, list[0].pageId, list[0].detail], ["root", "Alpha plan", plan.id, { message: "hi" }], "joined names");
    eq_([list[2].trashed, list[0].trashed], [true, false], "marked as in Trash");
    eq_([list[3].pageId, list[3].pageTitle], ["", ""], "a notice with no page: empty strings, never null");
    me = gst;
    eq_((await listed()).map((r) => r.id), [g1.id], "a guest keeps only notices on pages they can open; page-less notices never reach them");
    me = mem;
    await E.setNotificationsRead([n1.id], true);
    const read1 = await db.select().from(notifications).where(eq(notifications.id, n1.id));
    eq_([read1[0].readAt !== null, read1[0].archivedAt], [true, null], "mark one read");
    await E.setNotificationsRead([n1.id], false);
    eq_((await db.select().from(notifications).where(eq(notifications.id, n1.id)))[0].readAt, null, "mark unread");
    await E.setNotificationsRead(null, true);
    const mineRows = await db.select().from(notifications).where(and(eq(notifications.userId, mem.id)));
    eq_(mineRows.every((r) => r.readAt !== null), true, "no ids marks all of mine read");
    eq_((await db.select().from(notifications).where(eq(notifications.id, nOther.id)))[0].readAt, null, "and never someone else's");
    await E.setNotificationsRead([nOther.id], true);
    eq_((await db.select().from(notifications).where(eq(notifications.id, nOther.id)))[0].readAt, null, "PIN: a list of ids that includes another person's row leaves it untouched");
    await E.setNotificationsArchived([n2.id, nOther.id], true);
    const arch = await db.select().from(notifications).where(inArray(notifications.id, [n2.id, nOther.id]));
    const byId = new Map(arch.map((r) => [r.id, r]));
    eq_([byId.get(n2.id)?.archivedAt !== null, byId.get(n2.id)?.readAt !== null, byId.get(nOther.id)?.archivedAt], [true, true, null], "archive marks mine archived and read, never another person's");
    eq_((await I.listInbox({ tab: "archived" })).items.map((r) => r.id).includes(n2.id), true, "an archived item still lists (the Archived tab)");
    await E.setNotificationsArchived([n2.id], false);
    const un = (await db.select().from(notifications).where(eq(notifications.id, n2.id)))[0];
    eq_([un.archivedAt, un.readAt !== null], [null, true], "unarchive clears archived and leaves it read");
    await assert.rejects(() => E.setNotificationsArchived([], true), "archive needs at least one id");
    await assert.rejects(() => E.setNotificationsRead(["nope"], true), "ids must be uuids");

    // ---- /api/notifications/live ----------------------------------------------------------------------------------
    const live = load<typeof import("../app/api/notifications/live/route")>("../app/api/notifications/live/route");
    me = mem2;
    const l0 = await live.GET(new Request("http://x/api/notifications/live"));
    const l0j = (await l0.json()) as { now: string; items: unknown[] };
    eq_([Object.keys(l0j).sort(), l0j.items, l0.headers.get("cache-control"), !Number.isNaN(Date.parse(l0j.now))], [["items", "now"], [], "no-store", true], "without `after`: only the server time");
    eq_(((await (await live.GET(new Request("http://x/api/notifications/live?after=garbage"))).json()) as { items: unknown[] }).items, [], "a bad `after` is the same as none");
    await nt(mem2.id, "L1", "show", plan.id, 1, { actorId: root.id, detail: { message: "look" } });
    await nt(mem2.id, "L2", "reminder", plan.id, 2);
    await nt(mem2.id, "L3", "mention", plan.id, 3); // PIN: a plain mention never pops up
    await nt(mem2.id, "L4", "sent_to_you", plan.id, 4, { readAt: new Date() });
    for (let i = 0; i < 5; i++) await nt(mem2.id, `M${i}`, "sent_to_you", plan.id, 10 + i);
    const after_ = new Date(Date.now() - 3600_000).toISOString();
    const lj = (await (await live.GET(new Request(`http://x/api/notifications/live?after=${encodeURIComponent(after_)}`))).json()) as { items: { id: string; kind: string; createdAt: string; pageId: string; detail: unknown; pageTitle: string; actorName: string | null }[] };
    eq_(lj.items.map((i) => i.kind), ["show", "reminder", "sent_to_you", "sent_to_you", "sent_to_you"], "unread show, reminder and sent_to_you only, newest first, at most 5");
    eq_(Object.keys(lj.items[0]).sort(), ["actorName", "createdAt", "detail", "id", "kind", "pageId", "pageTitle"], "item shape");
    eq_([lj.items[0].actorName, lj.items[0].pageTitle, lj.items[0].detail, lj.items[1].actorName], ["root", "Alpha plan", { message: "look" }, null], "item values");

    // ---- notifyMentions: idempotent, guests filtered ----------------------------------------------------------------
    const { notifyMentions } = load<typeof import("../../server/notify-mentions")>("../../server/notify-mentions");
    const mentionDoc = (list: { id: string; mid: string; by: string }[]) => {
      const doc = new Y.Doc();
      const group = new Y.XmlElement("blockGroup"), container = new Y.XmlElement("blockContainer"), para = new Y.XmlElement("paragraph");
      container.setAttribute("id", "b1");
      doc.getXmlFragment("document-store").insert(0, [group]);
      group.insert(0, [container]);
      container.insert(0, [para]);
      para.insert(0, list.map((m) => { const el = new Y.XmlElement("mention"); for (const [k, v] of Object.entries({ kind: "user", id: m.id, label: "x", mid: m.mid, by: m.by })) el.setAttribute(k, v); return el; }));
      return doc;
    };
    const mentionsOf = (uid: string) => db.select().from(notifications).where(and(eq(notifications.userId, uid), eq(notifications.pageId, kid.id)));
    const doc1 = mentionDoc([{ id: mem.id, mid: "a", by: root.id }, { id: mem.id, mid: "self", by: mem.id }, { id: gone.id, mid: "c", by: root.id }, { id: other.id, mid: "d", by: root.id }, { id: gst.id, mid: "e", by: root.id }]);
    eq_(await notifyMentions(rawSql, kid.id, doc1), 1, "writes only the member's mention: not self, not an inactive person, not another workspace, not an unshared guest");
    eq_(await notifyMentions(rawSql, kid.id, doc1), 0, "idempotent: the same doc again writes nothing");
    const mrow = (await mentionsOf(mem.id))[0];
    eq_([mrow.kind, mrow.sourceId, mrow.actorId, mrow.detail], ["mention", "a", root.id, { blockId: "b1", message: "@x@x@x@x@x" }], "mention row: kind, key is the mention id, actor is the chip's `by`");
    eq_((await mentionsOf(gst.id)).length, 0, "a guest with no share on that page gets nothing");
    await db.insert(pageShares).values({ pageId: kid.id, userId: gst.id, level: "view", createdBy: root.id });
    eq_(await notifyMentions(rawSql, kid.id, doc1), 1, "once the page is shared with the guest, their mention goes through");
    eq_(await notifyMentions(rawSql, kid.id, mentionDoc([{ id: mem.id, mid: "a2", by: root.id }])), 1, "a new mention id notifies again");
    eq_(await notifyMentions(rawSql, kid.id, mentionDoc([])), 0, "no mentions, no rows");

    // ---- reminders: a due reminder fires once, with its key ---------------------------------------------------------
    const { reminderTick } = load<typeof import("../../server/reminders")>("../../server/reminders");
    const [{ foreign }] = await rawSql<{ foreign: number }[]>`
      select (select count(*) from reminders where sent_at is null and remind_at <= now() and workspace_id <> ${A.id})
           + (select count(*) from meetings where status = 'scheduled' and options ? 'reminderMinutes' and workspace_id <> ${A.id})
           + (select count(*) from reminders where source_id like 'prop:%' and workspace_id <> ${A.id}) as foreign`;
    if (Number(foreign) === 0) {
      const at = new Date(Date.now() - 60_000);
      const [rem] = await db.insert(reminders).values({ workspaceId: A.id, userId: mem.id, pageId: plan.id, sourceId: "chip1", remindAt: at }).returning();
      await reminderTick(rawSql, new Date());
      const fired = await db.select().from(notifications).where(and(eq(notifications.userId, mem.id), eq(notifications.sourceId, `remind:${rem.id}:${rem.remindAt.getTime()}`)));
      eq_(fired.map((r) => [r.kind, r.pageId, r.detail]), [["reminder", plan.id, {}]], "a due reminder becomes one 'reminder' notification keyed remind:<id>:<time>");
      eq_((await db.select().from(reminders).where(eq(reminders.id, rem.id)))[0].sentAt !== null, true, "and is marked sent");
      await reminderTick(rawSql, new Date());
      eq_((await db.select().from(notifications).where(eq(notifications.userId, mem.id))).filter((r) => r.kind === "reminder" && r.sourceId.startsWith("remind:")).length, 1, "a second tick adds nothing");
    } else console.warn("[platform-regression] skipped the reminder case: the dev database has other due reminders that a tick would fire");

    // ---- the form-opening notification --------------------------------------------------------------------------------
    const { openDueForms } = load<typeof import("../../server/forms-opening")>("../../server/forms-opening");
    const opens = new Date(Date.now() - 120_000);
    const [form] = await db.insert(databaseForms).values({ databasePageId: table.id, token: `zz-pr-${tag}`, title: "Intake", name: "Intake", status: "draft", enabled: false, opensAt: opens, chosenUserIds: [mem.id, gone.id, other.id], createdBy: root.id }).returning();
    eq_(await openDueForms(rawSql, new Date(), [form.id]), 1, "one due form opens");
    const f1 = (await db.select().from(databaseForms).where(eq(databaseForms.id, form.id)))[0];
    eq_([f1.status, f1.enabled, f1.opensAt], ["open", true, null], "it is open and its opening time is cleared");
    const fn = await db.select().from(notifications).where(eq(notifications.sourceId, `form-open:${form.id}:${Math.floor(opens.getTime() / 1000)}`));
    eq_(fn.map((r) => [r.userId, r.kind, r.pageId, r.detail]), [[mem.id, "reminder", table.id, { message: "Intake is open", href: `/f/zz-pr-${tag}` }]], "one 'reminder' notice for the active chosen person in this workspace, keyed form-open:<id>:<seconds>");
    eq_(await openDueForms(rawSql, new Date(), [form.id]), 0, "it does not open twice");

    // ---- deliver() outbox statuses in log mode ------------------------------------------------------------------------
    const M = load<typeof import("./mailer")>("mailer");
    const mail = { to: "someone@example.com", subject: "ZZ hello", html: "<p>token SECRET123</p>", text: "token SECRET123" };
    const meta = { workspaceId: A.id, senderId: root.id, itemRef: "zz:1", redact: "SECRET123" };
    eq_(await M.deliver({ mode: "log" }, [], meta), [], "no mails, no rows");
    eq_(await M.deliver({ mode: "log" }, [mail], meta), [{ to: "someone@example.com", status: "logged", error: null }], "log mode: status logged");
    eq_(await M.deliver({ mode: "off" }, [mail], { ...meta, itemRef: "zz:2" }), [{ to: "someone@example.com", status: "failed", error: "Email isn't set up." }], "off: failed with a reason");
    const ob = await db.select().from(outbox).where(eq(outbox.workspaceId, A.id));
    const o1 = ob.find((r) => r.itemRef === "zz:1");
    eq_([ob.length, o1?.status, o1?.html, o1?.text, o1?.sentAt !== null, ob.find((r) => r.itemRef === "zz:2")?.sentAt], [2, "logged", "<p>token [redacted]</p>", "token [redacted]", true, null], "outbox rows: the secret is redacted, logged rows have sentAt, failed rows do not");
    eq_([await M.sentLastHour(root.id), M.emailReady({ mode: "log" }), M.emailReady({ mode: "off" }), M.emailReady({ mode: "smtp" })], [2, true, false, false], "sentLastHour counts every status; emailReady");

    // ---- getCurrentUser: the cookie path, with and without View as --------------------------------------------------
    const S1 = realSession!;
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { PBS_DEV_AUTOLOGIN: "1", PBS_DEV_USER_EMAIL: root.email });
      delete process.env.PBS_PLAIN_HTTP;
      for (const k of Object.keys(jar)) delete jar[k];
      eq_((await S1.getCurrentUser()).id, root.id, "autologin email, no cookies: that person");
      jar[S1.VIEW_AS_COOKIE] = mem.id;
      eq_((await S1.getCurrentUser()).id, mem.id, "View as: a person in the same workspace stands in");
      jar[S1.VIEW_AS_COOKIE] = other.id;
      eq_((await S1.getCurrentUser()).id, root.id, "View as pointing at another workspace is ignored");
      jar[S1.VIEW_AS_COOKIE] = gone.id;
      eq_((await S1.getCurrentUser()).id, root.id, "View as pointing at an inactive person is ignored");
      jar[S1.VIEW_AS_COOKIE] = "not-a-uuid";
      eq_((await S1.getCurrentUser()).id, root.id, "a malformed View as cookie is ignored");
      jar[S1.VIEW_AS_COOKIE] = mem.id;
      (process.env as Record<string, string>).NODE_ENV = "production";
      process.env.PBS_PLAIN_HTTP = "1";
      eq_([S1.viewAsAllowed(), (await S1.getCurrentUser()).id], [false, root.id], "in production View as is off");
      delete jar[S1.VIEW_AS_COOKIE];
      process.env.PBS_DEV_AUTOLOGIN = "0";
      eq_(await S1.getSignedInUser(), null, "no session and no autologin: nobody");
      await assert.rejects(() => S1.getCurrentUser(), /REDIRECT \/login/, "getCurrentUser sends nobody to /login");
      eq_([S1.VIEW_AS_COOKIE, S1.devAutologin()], ["pbs_view_as", false], "cookie name and autologin switch");
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }

    // ---- pageLevels for a guest and for a member, and hiddenPropIds -----------------------------------------------------
    const P = load<typeof import("./pages")>("pages");
    const wanted = [plan, secret, kid, table, row, mine].map((p) => p.id);
    const rows6 = await db.select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted }).from(pages).where(inArray(pages.id, wanted));
    const lv = async (u: typeof root) => { const m = await P.pageLevels(u, rows6); return Object.fromEntries([["plan", plan], ["secret", secret], ["kid", kid], ["table", table], ["row", row], ["mine", mine]].map(([k, p]) => [k as string, m.get((p as typeof plan).id) ?? null])); };
    eq_(await lv(mem), { plan: "edit", secret: null, kid: null, table: "edit", row: "edit", mine: "full" }, "member: edit in the teamspace, nothing on a restricted page or its child, full on their own private page");
    eq_(await lv(gst), { plan: "view", secret: null, kid: "view", table: null, row: null, mine: null }, "guest (a client): only exact shares (plan, and kid since the mention case shared it, even under a restricted parent), and never a table or a table's rows");
    eq_(await lv(root), { plan: "full", secret: "full", kid: "full", table: "full", row: "full", mine: null }, "owner: full everywhere except another person's private page");

    const [t2] = [await mk("Beta table", { kind: "database" })];
    const mkProp = (dbId: string, name: string, type: string, hiddenFrom: ("guest" | "member")[], config: Record<string, unknown> = {}) => db.insert(databaseProps).values({ databasePageId: dbId, name, type: type as never, hiddenFrom, config, position: "a0" }).returning().then((r) => r[0]);
    const pA = await mkProp(table.id, "Salary", "number", ["guest", "member"]);
    const pF = await mkProp(table.id, "Double", "formula", [], { formula: { deps: [pA.id] } });
    const pM = await mkProp(table.id, "Notes", "text", ["member"]);
    const pOpen = await mkProp(table.id, "Name", "text", []);
    const pB = await mkProp(t2.id, "Other hidden", "text", ["guest"]);
    const { hiddenPropIds } = load<typeof import("./hidden-props")>("hidden-props");
    const ids_ = async (u: Parameters<typeof hiddenPropIds>[0], d?: string) => [...(await hiddenPropIds(u, d))].sort();
    const sorted = (...x: string[]) => [...x].sort();
    eq_(await ids_(root), [], "owner sees everything");
    eq_(await ids_(adm), [], "admin sees everything");
    eq_(await ids_(mem), sorted(pA.id, pF.id, pM.id), "member: hidden-from-member columns, plus the formula that reads one");
    eq_(await ids_(gst), sorted(pA.id, pF.id, pB.id), "guest: hidden-from-guest columns in every table, plus the formula");
    eq_(await ids_(gst, table.id), sorted(pA.id, pF.id), "narrowed to one table");
    eq_(await ids_(mem, t2.id), [], "a table with nothing hidden from members");
    eq_((await ids_(mem)).includes(pOpen.id), false, "an ordinary column is never hidden");
    eq_(cases > 70, true, `ran ${cases} pinned cases`);
    console.info(`[platform-regression] ${cases} cases`);
  } finally {
    await rawSql.end();
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, [A.id, B.id]))).map((r) => r.id);
    await db.delete(outbox).where(inArray(outbox.workspaceId, [A.id, B.id]));
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, [A.id, B.id]));
      await db.delete(notifications).where(inArray(notifications.pageId, ids));
      await db.delete(pages).where(inArray(pages.workspaceId, [A.id, B.id]));
    }
    await db.delete(notifications).where(inArray(notifications.workspaceId, [A.id, B.id]));
    const { teamspaces, teamspaceMembers } = await import("./db/schema");
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, [A.id, B.id]))).map((t) => t.id);
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, [A.id, B.id]));
    await purgeAuditLog(db, [A.id, B.id]);
    await db.delete(users).where(inArray(users.workspaceId, [A.id, B.id]));
    await db.delete(workspaces).where(inArray(workspaces.id, [A.id, B.id]));
  }
});
