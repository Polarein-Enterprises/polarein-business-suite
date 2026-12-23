/*
 * 7.9 AU-1 to AU-4 and AU-6: alert rules against a real database, Slack against a local fake. Skipped without DATABASE_URL;
 * run alone: pnpm exec tsx --env-file=.env --test src/server/automations/rules.db.test.ts
 */
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, hkdfSync } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { alertRuleFires, alertRules, clientCompanies, databaseProps, databaseViews, notificationPreferences, notifications, pages, pushSubscriptions, rowLinks, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { fakeHttp, type Got } from "../test-support/fake-http";

process.env.APP_URL = "https://pbs.example.com";
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me = null as unknown as typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("7.9 alert rules", { skip, timeout: 280_000 }, async (t) => {
  const { db } = load<typeof import("../db/index")>("db/index");
  const R = load<typeof import("./rules")>("automations/rules");
  const E = load<typeof import("./events")>("automations/events");
  const D = load<typeof import("./deliver")>("automations/deliver");
  const A = load<typeof import("../alert-actions")>("alert-actions");
  const V = load<typeof import("../client-views")>("client-views");
  const Db = load<typeof import("../database-actions")>("database-actions");
  const C = load<typeof import("../connectors/connections")>("connectors/connections");

  let slackError: string | null = null;
  const slack = await fakeHttp((got: Got) => {
    const method = got.path.replace("/api/", "").split("?")[0];
    const p = new URLSearchParams(got.body);
    if (slackError) return { body: { ok: false, error: slackError } };
    if (method === "users.lookupByEmail") return { body: p.get("email")!.startsWith("member-") ? { ok: true, user: { id: "U1" } } : { ok: false, error: "users_not_found" } };
    if (method === "conversations.open") return { body: { ok: true, channel: { id: "D1" } } };
    return { body: { ok: true } };
  });
  D.slackDeps.pinned = slack.deps;
  const posted = () => slack.calls.filter((c) => c.path.startsWith("/api/chat.postMessage")).map((c) => new URLSearchParams(c.body));

  const tag = Date.now();
  const made: string[] = [];
  const world = async (name: string) => {
    const [ws] = await db.insert(workspaces).values({ name: `ZZ al ${name}`, settings: { "workspace.timezone": "Asia/Kolkata" } }).returning();
    made.push(ws.id);
    const person = (who: string, role: "owner" | "member" | "guest") => db.insert(users).values({ workspaceId: ws.id, email: `${who}-${name}-${tag}@example.com`, name: who, role }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ al ${name} ${tag}`, visibility: "closed", createdBy: owner.id }).returning();
    const join = (u: { id: string }, role: "owner" | "member" = "member") => db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role, sidebarPosition: "a0" });
    await join(owner, "owner");
    let n = 0;
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: `a${n++}`, title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const column = (tableId: string, label: string, type: string, extra: Record<string, unknown> = {}) => db.insert(databaseProps).values({ databasePageId: tableId, name: label, type: type as never, position: `a${String(n++).padStart(4, "0")}`, ...extra }).returning().then((r) => r[0]);
    const table = await mk({ kind: "database", title: "ZZ Work" });
    const title = await column(table.id, "Name", "title");
    return { ws, owner, person, join, mk, column, table, title };
  };

  try {
    const w = await world("a");
    const { ws, owner, table, title, column, mk } = w;
    me = owner;
    const member = await w.person("member", "member");
    const lead = await w.person("lead", "member");
    const outsider = await w.person("outsider", "member");
    const client = await w.person("client", "guest");
    await w.join(member);
    await w.join(lead);
    const opt = (id: string) => ({ id, name: id.toUpperCase(), color: "blue", createdBy: owner.id, createdAt: "2026-01-01" });
    const status = await column(table.id, "Status", "select", { options: [opt("todo"), opt("approved"), opt("published")] });
    const due = await column(table.id, "Due", "date");
    const person = await column(table.id, "Lead", "person");
    const spent = await column(table.id, "Spent", "number");
    const budget = await column(table.id, "Budget", "number");
    const secret = await column(table.id, "Secret", "text", { hiddenFrom: ["member", "guest"] });
    const companies = await mk({ kind: "database", title: "ZZ Companies" });
    const acme = await mk({ parentId: companies.id, title: "Acme" });
    const account = await column(table.id, "Account", "relation", { config: { relation: { databaseId: companies.id } } });
    const [company] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: `ZZ Acme ${tag}`, rowId: acme.id }).returning();
    await db.update(users).set({ clientCompanyId: company.id }).where(eq(users.id, client.id));
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Approved", spec: { type: "table", filter: { op: "and", children: [{ propId: status.id, op: "is", value: "approved" }] } }, position: "a0", createdBy: owner.id }).returning();
    const [all] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Client work", spec: { type: "table" }, position: "a1", createdBy: owner.id }).returning();
    await V.shareViewWithClient(owner, all.id, { userId: client.id }, { extraFilter: { op: "and", children: [] }, fieldIds: [title.id, status.id], companyMode: true, allowRowPeek: true, allowExport: false, allowApproveProp: null });

    const row = async (label: string, props: Record<string, unknown> = {}, linked = false) => {
      const r = await mk({ parentId: table.id, title: label, props: { [status.id]: "todo", ...props } });
      if (linked) await db.insert(rowLinks).values({ propId: account.id, fromRowId: r.id, toRowId: acme.id, position: "a0", createdBy: owner.id });
      return r;
    };
    const set = (id: string, propId: string, v: unknown) => db.execute(sql`update pages set props = props || jsonb_build_object(${propId}::text, ${JSON.stringify(v)}::text::jsonb), last_edited_at = clock_timestamp(), last_edited_by = ${owner.id} where id = ${id}`);
    /** The outbox, then the sender, as the collab loop does. */
    const tick = async () => {
      await E.outboxTick(new Date(Date.now() + 60_000), [R.evaluateRulesForEvent]);
      await R.deliverFiringsTick();
    };
    const items = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(asc(notifications.createdAt));
    const fires = (ruleId: string) => db.select().from(alertRuleFires).where(eq(alertRuleFires.ruleId, ruleId)).orderBy(desc(alertRuleFires.firedAt));
    const clear = async () => {
      await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await db.execute(sql`delete from alert_rules where workspace_id = ${ws.id}`);
      slack.calls.length = 0;
    };
    const save = async (input: Record<string, unknown>) => {
      const r = await A.saveAlertRule({ tableId: table.id, name: "ZZ rule", scope: "table", recipients: { userIds: [member.id] }, channels: ["inbox"], ...input });
      assert.equal(r.ok, true, r.ok ? "" : r.error);
      return r.ok ? r.data.id : "";
    };
    const entering = { triggerKind: "enters_view", triggerConfig: { viewId: view.id } };
    const rule = async (id: string) => (await db.select().from(alertRules).where(eq(alertRules.id, id)))[0];

    await t.test("each person gets what they may see; a client only through their share; no access, nothing", async () => {
      await db.update(databaseProps).set({ config: { title: { template: `{${budget.id}} {${secret.id}}` } } }).where(eq(databaseProps.id, title.id));
      const id = await save({ ...entering, recipients: { userIds: [member.id, outsider.id], personProps: [person.id], rowClient: true }, messageTemplate: "{row.title} is {field:Status}, budget {field:Budget}, {field:Secret}" });
      const r = await row("Launch", { [person.id]: [lead.id], [budget.id]: 500, [secret.id]: "TOPSECRET" }, true);
      await db.update(pages).set({ title: "500 TOPSECRET" }).where(eq(pages.id, r.id));
      await tick();
      await tick(); // the title was stored by no one: a group of its own
      await set(r.id, status.id, "approved");
      await tick();
      const [m] = await items(member.id);
      assert.equal(m.pageId, r.id);
      assert.equal(m.kind, "alert");
      assert.equal(m.actorLabel, "ZZ rule");
      assert.equal((m.detail as { message: string }).message, "500 is APPROVED, budget 500,");
      assert.equal((await items(lead.id)).length, 1);
      assert.equal((await items(outsider.id)).length, 0);
      const [c] = await items(client.id);
      assert.equal(c.pageId, null, "a client never opens a row");
      assert.equal((c.detail as { message: string }).message, "Untitled is APPROVED, budget ,");
      assert.doesNotMatch(JSON.stringify([m, c, await items(lead.id)]), /TOPSECRET/);
      const [f] = await fires(id);
      assert.equal(f.told.length, 3);
      assert.equal(f.recipientsCount, 3);
      assert.ok(f.deliveredAt && f.subject === null);
      assert.ok((await rule(id)).lastFiredAt);
      const { visibleNotices } = load<typeof import("../notify/visible")>("notify/visible");
      assert.equal((await visibleNotices(client, [{ pageId: null, kind: c.kind, params: c.params }])).length, 1, "their own alert is listed");

      // Still in the view: nothing new. A retry of a finished firing tells nobody twice.
      await set(r.id, budget.id, 600);
      await tick();
      assert.equal((await fires(id)).length, 1);
      await db.update(alertRuleFires).set({ deliveredAt: null, told: [], subject: { before: null, after: { title: "", props: { [status.id]: "approved" }, computed: {}, meta: r }, actorId: null } }).where(eq(alertRuleFires.id, f.id));
      await R.deliverFiringsTick();
      assert.equal((await items(member.id)).length, 1, "the same firing again");

      // A row of no company of theirs: not the client's. Muted: not told.
      await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      assert.equal((await A.muteAlertRule(id, true)).ok, true, "the owner mutes for themselves");
      me = member;
      assert.equal((await A.muteAlertRule(id, true)).ok, true);
      me = owner;
      const other = await row("Other", { [person.id]: [lead.id] });
      await tick();
      await set(other.id, status.id, "approved");
      await tick();
      assert.equal((await items(client.id)).length, 0);
      assert.equal((await items(member.id)).length, 0);
      assert.equal((await items(lead.id)).length, 1);
      await db.update(databaseProps).set({ config: {} }).where(eq(databaseProps.id, title.id));
      await clear();
    });

    await t.test("values on the way count; a number crossing its limit; personal rules; a restored row is not new", async () => {
      const changed = await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "approved" } });
      const crossed = await save({ triggerKind: "number_crosses", triggerConfig: { propId: spent.id, op: ">=", value: 0.8, ofPropId: budget.id } });
      const r = await row("Spend", { [budget.id]: 100, [spent.id]: 10 });
      await tick();
      await set(r.id, status.id, "approved");
      await set(r.id, status.id, "published");
      await set(r.id, spent.id, 85);
      await tick();
      assert.equal((await fires(changed)).length, 1, "approved, then published");
      assert.equal((await fires(crossed)).length, 1);
      await set(r.id, spent.id, 90);
      await tick();
      assert.equal((await fires(crossed)).length, 1, "it was already over");
      await set(r.id, spent.id, 10);
      await tick();
      await set(r.id, spent.id, 95);
      await tick();
      assert.equal((await fires(crossed)).length, 2);
      await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, r.id));
      await tick();
      await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, r.id));
      await tick();
      assert.equal((await fires(crossed)).length, 2);

      me = member;
      const personal = await save({ scope: "personal", triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" }, recipients: { userIds: [lead.id] } });
      assert.deepEqual((await rule(personal)).recipients.userIds, [member.id], "a personal rule tells its creator");
      for (const bad of [{ messageTemplate: "{field:Secret}" }, { filter: { op: "and", children: [{ propId: secret.id, op: "empty" }] } }, { triggerKind: "field_changed_to", triggerConfig: { propId: secret.id, value: "x" } }]) {
        const out = await A.saveAlertRule({ tableId: table.id, name: "ZZ no", scope: "personal", recipients: { userIds: [member.id] }, channels: ["inbox"], triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "todo" }, ...bad });
        // Answered as for a column that isn't there (R36 S-5).
        assert.ok(!out.ok && /no longer exists|No column is called Secret/.test(out.error) && !/hidden/.test(out.error), JSON.stringify(out));
      }
      // Not even by a column of a name that may or may not exist, or by one that can't be used that way.
      const answers = [];
      for (const messageTemplate of ["{field:Secret}", "{field:Nothing}"]) {
        const out = await A.saveAlertRule({ tableId: table.id, name: "ZZ no", scope: "personal", recipients: { userIds: [member.id] }, channels: ["inbox"], triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "todo" }, messageTemplate });
        answers.push(!out.ok && out.error.replace(/Secret|Nothing/, "X"));
      }
      assert.equal(answers[0], answers[1]);
      for (const bad of [{ triggerKind: "date_reached", triggerConfig: { propId: secret.id } }, { triggerKind: "number_crosses", triggerConfig: { propId: secret.id, op: "gt", value: 1 } }]) {
        const out = await A.saveAlertRule({ tableId: table.id, name: "ZZ no", scope: "personal", recipients: { userIds: [member.id] }, channels: ["inbox"], ...bad });
        assert.ok(!out.ok && !/Secret/.test(out.error), JSON.stringify(out));
      }
      const notMine = await A.saveAlertRule({ tableId: table.id, name: "ZZ no", scope: "table", recipients: { userIds: [member.id] }, channels: ["inbox"], ...entering });
      assert.ok(!notMine.ok, "a table rule needs full access");
      const listed = await A.listAlertRules(table.id);
      assert.ok(listed.ok && listed.data.rules.find((x) => x.id === changed)!.config === null && listed.data.rules.some((x) => x.id === personal));
      // Hidden from them after saving: the rule stops.
      await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, status.id));
      await set(r.id, status.id, "todo");
      await tick();
      assert.equal((await rule(personal)).status, "broken");
      await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, status.id));
      me = outsider;
      assert.equal((await A.listAlertRules(table.id)).ok, false);
      assert.equal((await A.muteAlertRule(changed, true)).ok, false);
      me = client;
      assert.equal((await A.listAlertRules(table.id)).ok, false);
      me = owner;
      const log = await A.alertRuleLog(changed);
      assert.ok(log.ok && log.data[0].rowTitle === "Spend" && log.data[0].told === 1);
      await clear();
    });

    await t.test("Slack: a channel sees only what everyone may; no account, no connection or a failure goes to the Inbox", async () => {
      const slackRule = { ...entering, channels: ["slack"], messageTemplate: "{field:Status} {field:Budget} {field:Secret}" };
      const off = await A.saveAlertRule({ tableId: table.id, name: "ZZ s", scope: "table", recipients: { userIds: [member.id] }, ...slackRule, slackTarget: { kind: "dm" } });
      assert.ok(!off.ok && /isn't connected/.test(off.error));
      const connect = () => C.createConnection({ workspaceId: ws.id, key: "slack", name: "ZZ team", createdBy: owner.id, externalId: `T${tag}`, secrets: { botToken: "xoxb-zz" } });
      await connect();
      const chan = await save({ ...slackRule, slackTarget: { kind: "channel", channelId: "C1" } });
      const dm = await save({ ...slackRule, name: "ZZ dm", slackTarget: { kind: "dm" }, recipients: { userIds: [member.id, lead.id] } });
      const enter = async (label: string) => {
        const r = await row(label, { [budget.id]: 7, [secret.id]: "TOPSECRET" });
        await tick();
        await set(r.id, status.id, "approved");
        await tick();
        return r;
      };
      await enter("Posted");
      const channel = posted().find((p) => p.get("channel") === "C1")!;
      assert.match(channel.get("text")!, /^ZZ rule: Posted\nAPPROVED 7\n/);
      assert.doesNotMatch(channel.get("text")!, /TOPSECRET/);
      assert.equal((await items(member.id)).length, 0, "the DM and the channel need no Inbox item");
      const toLead = await items(lead.id);
      assert.equal(toLead.length, 1, "no Slack account: the Inbox");
      assert.match((await fires(dm))[0].note!, /No Slack account: 1 person/);
      assert.equal((await fires(chan))[0].slackTold, true);

      slackError = "invalid_auth";
      await enter("Refused");
      assert.ok((await items(member.id)).length >= 1, "a refused message still arrives");
      assert.match((await fires(chan))[0].note!, /didn't confirm/);
      assert.match((await fires(dm))[0].note!, /didn't confirm/);
      // The revoked connection needs attention: from here the same as not connected.
      await db.execute(sql`delete from connections where workspace_id = ${ws.id}`);
      await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await enter("Unplugged");
      assert.equal((await items(member.id)).length, 2);
      assert.match((await fires(dm))[0].note!, /isn't connected/);
      await clear();
    });

    await t.test("no flood: many rows at once are one message each, and one line each in the log", async () => {
      const id = await save({ ...entering, recipients: { userIds: [member.id], rowClient: true }, channels: ["inbox", "push"], messageTemplate: "{field:Budget}" });
      const rows = [];
      for (let i = 0; i < 8; i++) rows.push(await row(`Bulk ${i}`, { [budget.id]: i }, i < 2));
      await tick();
      for (const r of rows) await set(r.id, status.id, "approved");
      await tick();
      const got = await items(member.id);
      assert.equal(got.length, 1);
      assert.equal((got[0].params as { title: string }).title, "8 rows");
      assert.equal(got[0].detail, null);
      assert.equal(got[0].pageId, table.id);
      assert.equal(((await items(client.id))[0].params as { title: string }).title, "2 rows", "only theirs are counted");
      const log = await fires(id);
      assert.equal(log.length, 8);
      assert.ok(log.every((f) => f.deliveredAt && f.told.includes(member.id)));
      await clear();
    });

    await t.test("a date: 09:00 in the workspace's zone the day before, once; clock changes; a time of its own", async () => {
      const id = await save({ triggerKind: "date_reached", triggerConfig: { propId: due.id, offsetDays: -1, at: "09:00" } });
      const at = async (checked: string, now: string) => {
        await db.update(alertRules).set({ checkedAt: new Date(checked) }).where(eq(alertRules.id, id));
        await R.dateRulesTick(new Date(now));
        return (await fires(id)).length;
      };
      const r = await row("Due", { [due.id]: "2026-12-09" });
      assert.equal(await at("2026-12-08T03:00:00Z", "2026-12-08T03:29:00Z"), 0, "08:59 IST");
      assert.equal(await at("2026-12-08T03:00:00Z", "2026-12-08T03:31:00Z"), 1);
      assert.equal(await at("2026-12-08T03:00:00Z", "2026-12-08T03:31:00Z"), 1, "the job ran twice");
      assert.equal((await rule(id)).checkedAt.toISOString(), "2026-12-08T03:31:00.000Z");
      assert.equal((await fires(id))[0].fireKey, `due:${due.id}:-1:2026-12-09`);
      await set(r.id, due.id, "2026-12-20");
      assert.equal(await at("2026-12-01T00:00:00Z", "2026-12-19T02:00:00Z"), 1, "at most 24 hours back, and not yet");

      // London moves its clocks on 29 March 2026: 09:00 is 09:00 on both sides, and 01:30, which doesn't exist, still comes.
      await db.update(workspaces).set({ settings: { "workspace.timezone": "Europe/London" } }).where(eq(workspaces.id, ws.id));
      await set(r.id, due.id, "2026-03-30");
      assert.equal(await at("2026-03-29T07:30:00Z", "2026-03-29T07:59:00Z"), 1);
      assert.equal(await at("2026-03-29T07:59:00Z", "2026-03-29T08:00:00Z"), 2, "09:00 summer time");
      await db.update(alertRules).set({ triggerConfig: { propId: due.id, offsetDays: -1, at: "01:30" } }).where(eq(alertRules.id, id));
      await set(r.id, due.id, "2026-03-30T23:00:00+01:00/2026-03-31");
      await set(r.id, due.id, "2026-10-26");
      assert.equal(await at("2026-10-25T00:00:00Z", "2026-10-25T03:00:00Z"), 3, "01:30 happens twice, fires once");
      await db.update(workspaces).set({ settings: { "workspace.timezone": "Asia/Kolkata" } }).where(eq(workspaces.id, ws.id));
      await R.deliverFiringsTick();
      assert.equal((await items(member.id)).length, 3);
      await db.delete(pages).where(eq(pages.id, r.id));
      await clear();
    });

    await t.test("a broken condition never matches; its creator is told once; so is losing access", async () => {
      const onText = await column(table.id, "Kind", "text");
      const filtered = await save({ ...entering, filter: { op: "and", children: [{ propId: onText.id, op: "not_contains", value: "x" }] } });
      const onColumn = await save({ triggerKind: "field_changed_to", triggerConfig: { propId: onText.id, value: "go" } });
      const onView = await save({ triggerKind: "enters_view", triggerConfig: { viewId: all.id } });
      assert.equal((await Db.changePropType(onText.id, "number", true)).ok, true);
      const r = await row("Retyped");
      await tick();
      await set(r.id, status.id, "approved");
      await tick();
      assert.equal((await rule(filtered)).status, "broken");
      assert.equal((await fires(filtered)).length, 0);
      const gone = await Db.deleteProp(onText.id, true);
      assert.equal(gone.ok, true, gone.ok ? "" : gone.error);
      assert.equal((await rule(onColumn)).status, "broken", "at once");
      const told = (await items(owner.id)).filter((n) => (n.params as { rule_id?: string }).rule_id === onColumn);
      await R.dateRulesTick();
      await R.dateRulesTick();
      assert.equal((await items(owner.id)).filter((n) => (n.params as { rule_id?: string }).rule_id === onColumn).length, 1);
      assert.equal(told.length, 1);
      assert.equal((await A.setAlertRuleStatus(onColumn, "active")).ok, false, "fix it first");

      // The person who made a rule leaves: nothing more goes out, and an admin hears of it.
      const boss = await w.person("boss", "member");
      await w.join(boss, "owner");
      me = boss;
      const theirs = await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" } });
      me = owner;
      await db.update(users).set({ active: false }).where(eq(users.id, boss.id));
      await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await set(r.id, status.id, "published");
      await tick();
      assert.equal((await rule(theirs)).status, "broken");
      assert.equal((await fires(theirs)).length, 0);
      assert.equal((await items(member.id)).length, 0);
      assert.equal((await items(owner.id)).filter((n) => (n.params as { rule_id?: string }).rule_id === theirs).length, 1);
      assert.ok((await rule(onView)).status === "active");
      await clear();
    });

    await t.test("a long backlog of one organisation doesn't hold up another", async () => {
      const b = await world("b");
      me = owner;
      const busy = [];
      for (let i = 0; i < 4; i++) busy.push(await save({ name: `ZZ busy ${i}`, triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "approved" } }));
      const r = await row("Backlog");
      for (const id of busy) await db.execute(sql`insert into alert_rule_fires (workspace_id, rule_id, row_id, fire_key, subject, fired_at)
        select ${ws.id}, ${id}, ${r.id}, 'k' || g, ${JSON.stringify({ before: null, after: null, actorId: null })}::text::jsonb, now() - interval '1 hour' from generate_series(1, 1000) g`);
      const [theirs] = await db.insert(alertRules).values({ workspaceId: b.ws.id, tableId: b.table.id, name: "ZZ b", scope: "table", triggerKind: "field_changed_to", triggerConfig: { propId: b.title.id, value: "go" }, recipients: { personProps: [], roles: [], userIds: [b.owner.id], rowClient: false }, channels: ["inbox"], createdBy: b.owner.id }).returning();
      const theirRow = await b.mk({ parentId: b.table.id, title: "B row" });
      await db.insert(alertRuleFires).values({ workspaceId: b.ws.id, ruleId: theirs.id, rowId: theirRow.id, fireKey: "k", subject: { before: null, after: null, actorId: null } });
      // These firings stand for events already processed.
      await db.execute(sql`delete from outbox_events where row_id in (${r.id}, ${theirRow.id})`);
      await R.deliverFiringsTick();
      assert.equal((await items(b.owner.id)).length, 1, "served in the first tick");
      const [{ n }] = await db.execute<{ n: number }>(sql`select count(*)::int as n from alert_rule_fires where workspace_id = ${ws.id} and delivered_at is null`);
      assert.ok(n >= 4000 - 1000, `one tick takes a bounded share: ${n} left`);
      await clear();
    });

    await t.test("an alert already in the Inbox goes when a client's share ends, and loses its message when a column in it is hidden", async () => {
      await clear();
      const I = load<typeof import("../inbox-actions")>("inbox-actions");
      await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" }, recipients: { userIds: [member.id], rowClient: true }, messageTemplate: "spent {field:Spent}" });
      const r = await row("Ending", { [spent.id]: 4321 }, true);
      await tick();
      await set(r.id, status.id, "published");
      await tick();
      const list = async (u: typeof owner) => {
        me = u;
        const got = await I.listInbox();
        me = owner;
        return JSON.stringify(got);
      };
      assert.match(await list(member), /4321/);
      assert.match(await list(client), /Ending/);
      await db.update(databaseProps).set({ hiddenFrom: ["member", "guest"] }).where(eq(databaseProps.id, spent.id));
      assert.doesNotMatch(await list(member), /4321/);
      assert.match(await list(member), /Ending/);
      await db.execute(sql`update view_shares set expires_at = now() - interval '1 minute' where workspace_id = ${ws.id}`);
      assert.doesNotMatch(await list(client), /Ending/);
      await db.execute(sql`update view_shares set expires_at = null where workspace_id = ${ws.id}`);
      await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, spent.id));
    });

    await t.test("N rows counts rows, not changes; a deleted option breaks the rule", async () => {
      await clear();
      await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" } });
      const [one, two] = [await row("Flip one"), await row("Flip two")];
      await tick();
      // Outbox first, sending after: the firings pile up and go out as one message.
      for (let i = 0; i < 4; i++)
        for (const r of [one, two]) {
          await set(r.id, status.id, "published");
          await E.outboxTick(new Date(Date.now() + 60_000), [R.evaluateRulesForEvent]);
          await set(r.id, status.id, "todo");
          await E.outboxTick(new Date(Date.now() + 60_000), [R.evaluateRulesForEvent]);
        }
      await R.deliverFiringsTick();
      assert.deepEqual((await items(member.id)).map((i) => (i.params as { title: string }).title), ["2 rows"]);

      await clear();
      const id = await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" } });
      const before = (await db.select().from(databaseProps).where(eq(databaseProps.id, status.id)))[0].options;
      await db.update(databaseProps).set({ options: before.filter((o) => o.id !== "published") }).where(eq(databaseProps.id, status.id));
      await R.checkRules(ws.id, table.id);
      assert.equal((await rule(id)).status, "broken");
      assert.match((await rule(id)).brokenReason ?? "", /Status/);
      await db.update(databaseProps).set({ options: before }).where(eq(databaseProps.id, status.id));
    });

    await t.test("a client loses a value when its field leaves their share, or the row stops being theirs", async () => {
      await clear();
      const I = load<typeof import("../inbox-actions")>("inbox-actions");
      await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" }, recipients: { rowClient: true }, messageTemplate: "is {field:Status}" });
      const r = await row("Theirs", {}, true);
      await tick();
      await set(r.id, status.id, "published");
      await tick();
      const list = async () => {
        me = client;
        const got = JSON.stringify(await I.listInbox());
        me = owner;
        return got;
      };
      assert.match(await list(), /is PUBLISHED/);
      const scopes = await db.execute<{ id: string; field_ids: string[] }>(sql`select c.view_share_id as id, to_jsonb(c.field_ids) as field_ids from client_view_scopes c join view_shares s on s.id = c.view_share_id where s.workspace_id = ${ws.id}`);
      await db.execute(sql`update client_view_scopes set field_ids = ${`{${title.id}}`}::uuid[] where view_share_id = ${scopes[0].id}`);
      assert.doesNotMatch(await list(), /is PUBLISHED/);
      assert.match(await list(), /Theirs/);
      await db.execute(sql`update client_view_scopes set field_ids = ${`{${scopes[0].field_ids.join()}}`}::uuid[] where view_share_id = ${scopes[0].id}`);
      assert.match(await list(), /is PUBLISHED/);
      await db.delete(rowLinks).where(eq(rowLinks.fromRowId, r.id));
      assert.doesNotMatch(await list(), /is PUBLISHED|Theirs/);
    });

    await t.test("two people editing one alert: the second is told, nothing is overwritten", async () => {
      await clear();
      const id = await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" } });
      const open = async () => {
        const got = await A.listAlertRules(table.id);
        return got.ok ? got.data.rules.find((x) => x.id === id)!.revision : "";
      };
      const revision = await open();
      const input = { id, tableId: table.id, name: "ZZ rule", scope: "table" as const, triggerKind: "field_changed_to" as const, triggerConfig: { propId: status.id, value: "published" }, recipients: { userIds: [member.id] }, channels: ["inbox" as const] };
      assert.equal((await A.saveAlertRule({ ...input, messageTemplate: "first", revision })).ok, true);
      const second = await A.saveAlertRule({ ...input, name: "ZZ second", revision });
      assert.equal(second.ok, false);
      assert.equal((await rule(id)).messageTemplate, "first");
      assert.equal((await A.saveAlertRule({ ...input, name: "ZZ second", revision: await open() })).ok, true);
    });

    await t.test("push and e-mail check the share and hidden columns again when they are sent", async () => {
      await clear();
      const ua = createECDH("prime256v1");
      ua.generateKeys();
      const auth = Buffer.from("0123456789abcdef");
      const seal = load<typeof import("../secret-box")>("secret-box").seal;
      for (const u of [member, client]) {
        await db.insert(pushSubscriptions).values({ workspaceId: ws.id, userId: u.id, endpoint: `https://fcm.googleapis.com/fcm/send/zz-${u.id}`, p256dh: ua.getPublicKey().toString("base64url"), authSealed: seal(auth.toString("base64url")), deviceLabel: "ZZ phone" });
        await db.insert(notificationPreferences).values({ userId: u.id, categories: { reminder: { push: true, email: true } } }).onConflictDoNothing();
      }
      await db.update(databaseProps).set({ config: { title: { template: `{${title.id}} {${spent.id}}` } } }).where(eq(databaseProps.id, title.id));
      await db.execute(sql`update workspaces set settings = settings || '{"email": {"mode": "log"}}'::jsonb where id = ${ws.id}`);
      await save({ triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "published" }, recipients: { userIds: [member.id], rowClient: true }, channels: ["inbox", "push", "email"] });
      const r = await row("Later", { [spent.id]: 8642 }, true);
      await tick();
      await set(r.id, status.id, "published");
      await tick();
      const [theirs] = await items(client.id);
      assert.deepEqual([theirs.pushState, theirs.emailState], ["pending", "pending"]);
      // Before anything goes out: the client's share ends and the column in the title is hidden.
      await db.execute(sql`update view_shares set expires_at = now() - interval '1 minute' where workspace_id = ${ws.id}`);
      await db.update(databaseProps).set({ hiddenFrom: ["member", "guest"] }).where(eq(databaseProps.id, spent.id));

      const bodies: Buffer[] = [];
      const push = await fakeHttp((got: Got) => (bodies.push(got.raw), { status: 201 }));
      const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
      try {
        const vapidKey = createECDH("prime256v1");
        vapidKey.generateKeys();
        const { sendDuePush } = req(`${process.cwd()}/server/push-send.ts`) as typeof import("../../../server/push-send");
        const { emailSweep } = req(`${process.cwd()}/server/email-send.ts`) as typeof import("../../../server/email-send");
        await db.execute(sql`update notifications set push_after = now() - interval '1 second', email_due_at = now() - interval '1 second' where workspace_id = ${ws.id}`);
        await sendDuePush(admin as never, { vapid: { publicKey: vapidKey.getPublicKey().toString("base64url"), privateKey: vapidKey.getPrivateKey().toString("base64url"), subject: "mailto:a@example.com" }, pinned: push.deps });
        await emailSweep(admin as never);
        const [gone] = await items(client.id);
        assert.deepEqual([gone.pushState, gone.emailState], ["skipped", "skipped"], "no push or mail after the share ended");
        const said = bodies.map((body) => {
          const salt = body.subarray(0, 16);
          const from = body.subarray(21, 21 + body[20]);
          const ikm = Buffer.from(hkdfSync("sha256", ua.computeSecret(from), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), from]), 32));
          const d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12)));
          const rest = body.subarray(21 + body[20]);
          d.setAuthTag(rest.subarray(rest.length - 16));
          return Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]).toString();
        });
        assert.equal(said.length, 1, "only the member's push");
        assert.doesNotMatch(said[0], /8642/);
        const mails = await db.execute<{ text: string }>(sql`select text from outbox where workspace_id = ${ws.id} and item_ref like 'alert:%' and sender_id = ${member.id}`);
        assert.equal(mails.length, 1);
        assert.doesNotMatch(mails[0].text, /8642/);
      } finally {
        await push.close();
        await admin.end();
        await db.execute(sql`update view_shares set expires_at = null where workspace_id = ${ws.id}`);
        await db.update(databaseProps).set({ hiddenFrom: [], config: {} }).where(eq(databaseProps.id, spent.id));
        await db.update(databaseProps).set({ config: {} }).where(eq(databaseProps.id, title.id));
      }
    });
  } finally {
    for (const id of made)
      for (const table of ["audit_log", "outbox_events", "notifications", "alert_rules", "connections", "outbox", "push_subscriptions", "view_shares", "client_companies", "pages", "teamspaces", "users", "workspaces"]) {
        await db.transaction(async (tx) => {
          if (table === "audit_log") await tx.execute(sql`set local session_replication_role = replica`);
          await tx.execute(table === "workspaces" ? sql`delete from workspaces where id = ${id}` : sql`delete from ${sql.identifier(table)} where workspace_id = ${id}`);
        }).catch((e) => console.log("cleanup", table, e.cause?.message ?? e.message));
      }
    await slack.close();
  }
});
