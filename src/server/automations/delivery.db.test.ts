/*
 * 7.9 alerts that must neither go missing nor arrive twice: a crash while sending, two processes, a firing that can't be sent,
 * push and email, dated cells, the log's retention. Slack and push against local fakes. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/automations/delivery.db.test.ts
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createECDH } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, asc, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { alertRuleFires, alertRules, databaseProps, databaseViews, notificationPreferences, notifications, pageShares, pages, pushSubscriptions, teamspaceMembers, teamspaces, users, workspaces } from "../db/schema";
import { fakeHttp, type Got } from "../test-support/fake-http";

process.env.APP_URL = "https://pbs.example.com";
/** The owner's own connection, for triggers and ending a killed process's backends. */
const admin = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} }) : null;
after(() => admin?.end());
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, ok: () => unknown) {
  for (let i = 0; !(await ok()); i++) {
    assert.ok(i < 600, `never happened: ${what}`);
    await wait(50);
  }
}

test("7.9 alert delivery", { skip, timeout: 280_000 }, async (t) => {
  const { db } = load<typeof import("../db/index")>("db/index");
  const R = load<typeof import("./rules")>("automations/rules");
  const D = load<typeof import("./deliver")>("automations/deliver");
  const A = load<typeof import("../alert-actions")>("alert-actions");
  const C = load<typeof import("../connectors/connections")>("connectors/connections");
  const Vw = load<typeof import("../view-actions")>("view-actions");

  let slackDelay = 0;
  const slack = await fakeHttp((got: Got) => {
    const method = got.path.replace("/api/", "").split("?")[0];
    const email = new URLSearchParams(got.body).get("email") ?? "";
    if (method === "users.lookupByEmail") return { body: { ok: true, user: { id: `U-${email.split("-")[0]}` } } };
    if (method === "conversations.open") return { body: { ok: true, channel: { id: `D-${new URLSearchParams(got.body).get("users")}` } } };
    return { body: { ok: true }, delayMs: method === "chat.postMessage" ? slackDelay : 0 };
  });
  D.slackDeps.pinned = slack.deps;
  const port = new URL((slack.deps.checkUrl!("https://slack.com/") as { url: URL }).url).port;
  const posts = () => slack.calls.filter((c) => c.path.startsWith("/api/chat.postMessage")).map((c) => new URLSearchParams(c.body).get("channel")!);
  const children: ChildProcess[] = [];
  const child = (env: Record<string, string> = {}) => {
    const p = spawn(process.execPath, ["--import", "tsx", "src/server/test-support/alert-send-child.ts"], { env: { ...process.env, ZZ_SLACK_PORT: port, ...env }, stdio: ["ignore", "inherit", "inherit"] });
    children.push(p);
    return { p, exited: new Promise((r) => p.once("exit", r)) };
  };

  const tag = Date.now();
  const [ws] = await db.insert(workspaces).values({ name: `ZZ dl ${tag}`, settings: { "workspace.timezone": "Asia/Kolkata", email: { mode: "log" } } }).returning();
  const person = (who: string, role: "owner" | "member" = "member") => db.insert(users).values({ workspaceId: ws.id, email: `${who}-${tag}@example.com`, name: who, role }).returning().then((r) => r[0]);
  try {
    const owner = await person("owner", "owner");
    const ann = await person("ann");
    const bob = await person("bob");
    me = owner;
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ dl ${tag}`, visibility: "closed", createdBy: owner.id }).returning();
    for (const [u, role] of [[owner, "owner"], [ann, "member"], [bob, "member"]] as const) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role, sidebarPosition: "a0" });
    let n = 0;
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, createdBy: owner.id, position: `a${n++}`, title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const column = (label: string, type: string, extra: Record<string, unknown> = {}) => db.insert(databaseProps).values({ databasePageId: table.id, name: label, type: type as never, position: `a${String(n++).padStart(4, "0")}`, ...extra }).returning().then((r) => r[0]);
    const table = await mk({ kind: "database", title: "ZZ Work" });
    await column("Name", "title");
    const note = await column("Note", "text");
    const due = await column("Due", "date");
    const secret = await column("Secret", "text", { hiddenFrom: ["member"] });

    const rule = async (over: Partial<typeof alertRules.$inferInsert> = {}) =>
      (await db.insert(alertRules).values({ workspaceId: ws.id, tableId: table.id, name: "ZZ rule", scope: "table", triggerKind: "field_changed_to", triggerConfig: { propId: note.id, value: "go" }, recipients: { personProps: [], roles: [], userIds: [ann.id, bob.id], rowClient: false }, channels: ["inbox"], createdBy: owner.id, ...over }).returning())[0];
    let row = 0;
    const fire = async (ruleId: string, count = 1, props: Record<string, unknown> = {}) => {
      for (let i = 0; i < count; i++) {
        const r = await mk({ parentId: table.id, title: `Row ${++row}`, props: { [note.id]: "go", ...props } });
        await db.execute(sql`delete from outbox_events where row_id = ${r.id}`);
        await db.insert(alertRuleFires).values({ workspaceId: ws.id, ruleId, rowId: r.id, rowTitle: r.title, fireKey: "k", subject: { before: null, after: null, actorId: null } });
      }
    };
    const items = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(asc(notifications.createdAt));
    const titles = async (userId: string) => (await items(userId)).map((i) => (i.params as { title: string }).title);
    const fires = (ruleId: string) => db.select().from(alertRuleFires).where(eq(alertRuleFires.ruleId, ruleId));
    const clear = async () => {
      await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await db.execute(sql`delete from alert_rules where workspace_id = ${ws.id}`);
      slack.calls.length = 0;
      slackDelay = 0;
    };
    /** Ends what a killed process left behind, so its locks and open transaction go now. */
    const endSleepers = async () => void (await admin!`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`);
    const connect = () => C.createConnection({ workspaceId: ws.id, key: "slack", name: "ZZ team", createdBy: owner.id, externalId: `T${tag}`, secrets: { botToken: "xoxb-zz" } });

    await t.test("killed while recording who was told: after the restart each person has each row once", async () => {
      const r = await rule();
      await fire(r.id);
      await admin!.unsafe(`create or replace function zz_slow_told() returns trigger language plpgsql as $$ begin perform pg_sleep(60); return new; end $$;
        create trigger zz_slow_told before update of told on alert_rule_fires for each row when (new.workspace_id = '${ws.id}') execute function zz_slow_told()`);
      try {
        const c = child();
        await until("the record is being written", async () => (await admin!`select 1 from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`).length);
        c.p.kill("SIGKILL");
        await c.exited;
        await endSleepers();
      } finally {
        await admin!.unsafe("drop trigger if exists zz_slow_told on alert_rule_fires; drop function if exists zz_slow_told()");
      }
      await fire(r.id, 6); // more arrive before the loop is back, so they go out grouped
      await R.deliverFiringsTick();
      assert.deepEqual(await titles(ann.id), ["7 rows"]);
      assert.deepEqual(await titles(bob.id), ["7 rows"]);
      assert.ok((await fires(r.id)).every((f) => f.deliveredAt && f.told.length === 2));
      await clear();
    });

    await t.test("killed while Slack is answering: nothing is lost, and only that one message can repeat", async () => {
      await connect();
      const r = await rule({ channels: ["inbox", "slack"], slackTarget: { kind: "dm" } });
      await fire(r.id);
      slackDelay = 30_000;
      const c = child();
      await until("the first Slack message", () => posts().length === 1);
      c.p.kill("SIGKILL");
      await c.exited;
      slackDelay = 0;
      const first = posts()[0];
      // The killed process's lock goes when the database notices its connection is gone.
      await until("the retry", async () => (await R.deliverFiringsTick(), (await fires(r.id))[0].deliveredAt));
      assert.equal((await items(ann.id)).length, 1);
      assert.equal((await items(bob.id)).length, 1);
      assert.deepEqual(posts().filter((p) => p !== first).length, 1);
      assert.equal(posts().filter((p) => p === first).length, 2, "the one in flight");
      await clear();
    });

    await t.test("two processes at once: everyone is told exactly once", async () => {
      const r = await rule({ channels: ["inbox", "slack"], slackTarget: { kind: "dm" } });
      await fire(r.id, 3);
      slackDelay = 700; // long enough for the other two to arrive while the first is still sending
      const two = [child(), child()];
      await until("a process is sending", () => posts().length >= 1);
      await R.deliverFiringsTick();
      await Promise.all(two.map((c) => c.exited));
      assert.equal((await items(ann.id)).length, 3);
      assert.equal((await items(bob.id)).length, 3);
      assert.equal(posts().length, 6);
      assert.ok((await fires(r.id)).every((f) => f.deliveredAt && f.told.length === 2 && f.recipientsCount === 2));
      await clear();

      const d = await rule({ triggerKind: "date_reached", triggerConfig: { propId: due.id, offsetDays: 0, at: "09:00" }, checkedAt: new Date("2026-12-01T00:00:00Z") });
      const dated = await mk({ parentId: table.id, title: "Dated", props: { [due.id]: "2026-12-01" } });
      const both = [child({ ZZ_ACTION: "dates", ZZ_NOW: "2026-12-01T04:00:00Z" }), child({ ZZ_ACTION: "dates", ZZ_NOW: "2026-12-01T04:00:00Z" })];
      await Promise.all(both.map((c) => c.exited));
      assert.deepEqual((await fires(d.id)).map((f) => f.rowId), [dated.id]);
      await db.delete(pages).where(eq(pages.id, dated.id));
      await clear();
    });

    await t.test("one person or one row that can't be sent holds up nobody else; after 24 hours it is given up", async () => {
      const r = await rule();
      await fire(r.id, 2);
      await admin!.unsafe(`create or replace function zz_refuse() returns trigger language plpgsql as $$ begin raise exception 'zz refused'; end $$;
        create trigger zz_refuse before insert on notifications for each row when (new.user_id = '${ann.id}') execute function zz_refuse()`);
      try {
        await R.deliverFiringsTick();
        await R.deliverFiringsTick();
        assert.equal((await items(bob.id)).length, 2, "both rows reached the other person");
        assert.ok((await fires(r.id)).every((f) => !f.deliveredAt && f.told.length === 1));
        await R.deliverFiringsTick(new Date(Date.now() + 23 * 3600_000));
        assert.ok((await fires(r.id)).every((f) => !f.deliveredAt), "still trying within a day");
        await R.deliverFiringsTick(new Date(Date.now() + 25 * 3600_000));
        const done = await fires(r.id);
        assert.ok(done.every((f) => f.deliveredAt && f.subject === null && f.recipientsCount === 1 && f.note === "This alert couldn't be sent."), JSON.stringify(done));
        assert.equal((await items(bob.id)).length, 2);
      } finally {
        await admin!.unsafe("drop trigger if exists zz_refuse on notifications; drop function if exists zz_refuse()");
      }
      await clear();
    });

    await t.test("push and email carry the title made for the person, and follow the rule's channels", async () => {
      const ec = createECDH("prime256v1");
      ec.generateKeys();
      const seal = load<typeof import("../secret-box")>("secret-box").seal;
      await db.insert(pushSubscriptions).values({ workspaceId: ws.id, userId: ann.id, endpoint: `https://fcm.googleapis.com/fcm/send/zz-${tag}`, p256dh: ec.getPublicKey().toString("base64url"), authSealed: seal(Buffer.from("0123456789abcdef").toString("base64url")), deviceLabel: "ZZ phone" });
      await db.insert(notificationPreferences).values({ userId: ann.id, categories: { reminder: { push: true, email: true } } }).onConflictDoNothing();
      const r = await rule({ channels: ["push", "email"], recipients: { personProps: [], roles: [], userIds: [ann.id], rowClient: false }, messageTemplate: `Note {field:Note} {field:Secret}` });
      await db.update(databaseProps).set({ config: { title: { template: `{${note.id}} {${secret.id}}` } } }).where(and(eq(databaseProps.databasePageId, table.id), eq(databaseProps.name, "Name")));
      const hit = await mk({ parentId: table.id, title: "go TOPSECRET", props: { [note.id]: "go", [secret.id]: "TOPSECRET" } });
      await db.execute(sql`delete from outbox_events where row_id = ${hit.id}`);
      await db.insert(alertRuleFires).values({ workspaceId: ws.id, ruleId: r.id, rowId: hit.id, rowTitle: hit.title, fireKey: "k", subject: { before: null, after: null, actorId: null } });
      await R.deliverFiringsTick();
      const [item] = await items(ann.id);
      assert.equal(item.pushState, "pending");
      assert.equal(item.emailState, "pending");
      const { sendDuePush, payloadFor } = req(`${process.cwd()}/server/push-send.ts`) as typeof import("../../../server/push-send");
      const payload = payloadFor({ ...item, params: item.params as never, group_count: 1, actor_label: item.actorLabel, actor_name: null, page_title: hit.title } as never, false, (req(`${process.cwd()}/src/i18n/translator.ts`) as typeof import("../../i18n/translator")).translator("en", "events"));
      assert.match(JSON.stringify(payload), /ZZ rule: go/);
      assert.doesNotMatch(JSON.stringify(payload), /TOPSECRET/);

      const push = await fakeHttp(() => ({ status: 201 }));
      const vapidKey = createECDH("prime256v1");
      vapidKey.generateKeys();
      await db.update(notifications).set({ pushAfter: new Date(Date.now() - 1000) }).where(eq(notifications.id, item.id));
      await sendDuePush(admin! as never, { vapid: { publicKey: vapidKey.getPublicKey().toString("base64url"), privateKey: vapidKey.getPrivateKey().toString("base64url"), subject: "mailto:a@example.com" }, pinned: push.deps });
      assert.equal(push.calls.length, 1);
      await push.close();

      const { emailSweep } = req(`${process.cwd()}/server/email-send.ts`) as typeof import("../../../server/email-send");
      await emailSweep(admin! as never, new Date(Date.now() + 31 * 60_000));
      const mail = await admin!<{ to: string; html: string; text: string }[]>`select "to", html, text from outbox where workspace_id = ${ws.id} and item_ref like 'alert:%'`;
      assert.equal(mail.length, 1);
      assert.equal(mail[0].to, ann.email);
      assert.match(mail[0].text, /ZZ rule: go/);
      assert.doesNotMatch(mail[0].text + mail[0].html, /TOPSECRET/);

      // Inbox only: neither push nor email.
      await db.update(alertRules).set({ channels: ["inbox"] }).where(eq(alertRules.id, r.id));
      await fire(r.id);
      await R.deliverFiringsTick();
      const last = (await items(ann.id)).at(-1)!;
      assert.deepEqual([last.pushState, last.emailState], ["none", "none"]);
      await db.update(databaseProps).set({ config: {} }).where(and(eq(databaseProps.databasePageId, table.id), eq(databaseProps.name, "Name")));
      await clear();
    });

    await t.test("a date cell with its own time fires at that time, shifted by the offset", async () => {
      const r = await rule({ triggerKind: "date_reached", triggerConfig: { propId: due.id, offsetDays: -1, at: "09:00" }, checkedAt: new Date("2026-12-08T03:00:00Z") });
      const timed = await mk({ parentId: table.id, title: "Timed", props: { [due.id]: "2026-12-09T15:30/2026-12-09T16:00" } });
      await R.dateRulesTick(new Date("2026-12-08T09:59:00Z")); // 15:29 IST: not the rule's 09:00
      assert.equal((await fires(r.id)).length, 0);
      await R.dateRulesTick(new Date("2026-12-08T10:00:00Z"));
      assert.deepEqual((await fires(r.id)).map((f) => f.fireKey), [`due:${due.id}:-1:2026-12-09T15:30`]);
      await db.delete(pages).where(eq(pages.id, timed.id));
      await clear();
    });

    await t.test("the log keeps 90 days and never fewer than the last 50 of a rule; nothing unsent is dropped", async () => {
      const r = await rule({ status: "paused" });
      const add = (from: number, to: number, days: number, delivered: boolean) => admin!`insert into alert_rule_fires (workspace_id, rule_id, row_id, fire_key, fired_at, delivered_at)
        select ${ws.id}, ${r.id}, ${table.id}, 'p' || g, now() - make_interval(days => ${days}::int, secs => g), ${delivered ? new Date() : null} from generate_series(${from}::int, ${to}::int) g`;
      await add(1, 20, 1, true);
      await add(21, 80, 100, true); // 30 of these are among the last 50
      await add(81, 83, 200, false);
      await R.dateRulesTick();
      const left = (await fires(r.id)).map((f) => Number(f.fireKey.slice(1))).sort((a, b) => a - b);
      assert.deepEqual(left, [...Array.from({ length: 50 }, (_, i) => i + 1), 81, 82, 83]);
      await clear();
    });

    await t.test("deleting the watched view breaks the rule at once", async () => {
      const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Watched", spec: { type: "table" }, position: "a5", createdBy: owner.id }).returning();
      await db.insert(databaseViews).values({ databasePageId: table.id, name: "Other", spec: { type: "table" }, position: "a6", createdBy: owner.id });
      const r = await rule({ triggerKind: "enters_view", triggerConfig: { viewId: view.id } });
      const out = await Vw.deleteView(view.id);
      assert.equal(out.ok, true, out.ok ? "" : out.error);
      const [after] = await db.select().from(alertRules).where(eq(alertRules.id, r.id));
      assert.equal(after.status, "broken");
      assert.equal((await items(owner.id)).length, 1);
      assert.equal((await A.listAlertRules(table.id)).ok, true);
      await clear();
    });

    const E = load<typeof import("./events")>("automations/events");
    const J = load<typeof import("./judge")>("automations/judge");
    const pending = async () => Number((await admin!`select count(*) n from outbox_events where workspace_id = ${ws.id} and done_at is null`)[0].n);
    /** The collab loop, until the outbox is empty. */
    const run = async () => {
      for (let i = 0; i < 20; i++) {
        await E.outboxTick(new Date(Date.now() + 60_000), [R.rulesConsumer()]);
        await R.deliverFiringsTick();
        if (!(await pending())) break;
      }
      await R.deliverFiringsTick();
    };

    await t.test("a bulk change bigger than one outbox tick is one message", async () => {
      await admin!`delete from outbox_events where workspace_id = ${ws.id}`;
      await rule();
      for (let i = 0; i < 600; i++) await mk({ parentId: table.id, title: `Bulk ${i}`, props: { [note.id]: "go" } });
      await run();
      assert.deepEqual(await titles(ann.id), ["600 rows"]);
      await clear();
      await admin!`delete from outbox_events where workspace_id = ${ws.id}`;
    });

    await t.test("each rule is judged once for a tick, and not at all when its column didn't change", async () => {
      const other = await column("Other", "text");
      for (let i = 0; i < 10; i++) await rule({ name: `ZZ ${i}` });
      const rows: { id: string }[] = [];
      for (let i = 0; i < 20; i++) rows.push(await mk({ parentId: table.id, title: `Judge ${i}`, props: {} }));
      await run();
      const tick = async (propId: string, value: string) => {
        for (const r of rows) await db.execute(sql`update pages set props = props || jsonb_build_object(${propId}::text, ${value}::text) where id = ${r.id}`);
        J.judged.rules = 0;
        await E.outboxTick(new Date(Date.now() + 60_000), [R.rulesConsumer()]);
        assert.equal(await pending(), 0);
        return J.judged.rules;
      };
      assert.equal(await tick(other.id, "x"), 0);
      assert.equal(await tick(note.id, "nope"), 10);
      await clear();
      await admin!`delete from outbox_events where workspace_id = ${ws.id}`;
    });

    await t.test("\"me\" on a person column asks only the people in the cell", async () => {
      const lead = await column("Lead", "person");
      await rule({ recipients: { personProps: [lead.id], roles: [], userIds: [], rowClient: false }, filter: { op: "and", children: [{ propId: lead.id, op: "contains", value: { token: "me" } }] } });
      for (let i = 0; i < 30; i++) await person(`extra${i}`);
      const r = await mk({ parentId: table.id, title: "Mine", props: { [lead.id]: [ann.id] } });
      await run();
      await db.execute(sql`update pages set props = props || jsonb_build_object(${note.id}::text, 'go'::text) where id = ${r.id}`);
      J.judged.matches = 0;
      await run();
      assert.equal((await items(ann.id)).length, 1);
      assert.ok(J.judged.matches <= 3, `asked ${J.judged.matches} times`);
      await clear();
      await admin!`delete from outbox_events where workspace_id = ${ws.id}`;
    });

    await t.test("a date alert comes again when the rule's offset or the cell's time changes", async () => {
      const r = await rule({ triggerKind: "date_reached", triggerConfig: { propId: due.id, offsetDays: -1, at: "09:00" }, checkedAt: new Date("2027-03-11T03:00:00Z") });
      const row = await mk({ parentId: table.id, title: "Dated", props: { [due.id]: "2027-03-12" } });
      await R.dateRulesTick(new Date("2027-03-11T04:00:00Z"));
      assert.equal((await fires(r.id)).length, 1);
      await db.update(alertRules).set({ triggerConfig: { propId: due.id, offsetDays: 0, at: "09:00" }, checkedAt: new Date("2027-03-12T03:00:00Z") }).where(eq(alertRules.id, r.id));
      await R.dateRulesTick(new Date("2027-03-12T04:00:00Z"));
      assert.equal((await fires(r.id)).length, 2);
      // The same day at a later time.
      await db.execute(sql`update pages set props = jsonb_build_object(${due.id}::text, '2027-03-13T10:00'::text) where id = ${row.id}`);
      await db.update(alertRules).set({ checkedAt: new Date("2027-03-13T04:00:00Z") }).where(eq(alertRules.id, r.id));
      await R.dateRulesTick(new Date("2027-03-13T05:00:00Z"));
      await db.execute(sql`update pages set props = jsonb_build_object(${due.id}::text, '2027-03-13T17:00'::text) where id = ${row.id}`);
      await R.dateRulesTick(new Date("2027-03-13T12:00:00Z"));
      assert.equal((await fires(r.id)).length, 4);
      await clear();
    });

    await t.test("full access to a table is not a way to read a column hidden from you; a table rule stops when its maker loses one", async () => {
      await db.insert(pageShares).values({ pageId: table.id, userId: ann.id, level: "full", createdBy: owner.id });
      await rule({ filter: { op: "and", children: [{ propId: secret.id, op: "contains", value: "PAYCUT", type: "text" }] } });
      me = ann;
      const got = await A.listAlertRules(table.id);
      me = owner;
      assert.ok(got.ok && got.data.canManage);
      assert.equal(got.data.rules[0].config, null);
      assert.equal(got.data.rules[0].editable, false);
      assert.ok(!JSON.stringify(got).includes("PAYCUT"));
      const later = await column("Later", "text");
      const theirs = await rule({ name: "ZZ later", createdBy: ann.id, filter: { op: "and", children: [{ propId: later.id, op: "contains", value: "x", type: "text" }] } });
      await R.checkRules(ws.id, table.id);
      assert.equal((await db.select().from(alertRules).where(eq(alertRules.id, theirs.id)))[0].status, "active");
      await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, later.id));
      await R.checkRules(ws.id, table.id);
      assert.equal((await db.select().from(alertRules).where(eq(alertRules.id, theirs.id)))[0].status, "broken");
      await db.delete(pageShares).where(eq(pageShares.userId, ann.id));
      await clear();
    });
  } finally {
    for (const c of children) c.kill("SIGKILL");
    for (const name of ["audit_log", "outbox", "outbox_events", "notifications", "alert_rules", "connections", "push_subscriptions", "pages", "teamspaces", "users", "workspaces"])
      await admin!.begin(async (tx) => {
        if (name === "audit_log") await tx`set local session_replication_role = replica`;
        await (name === "workspaces" ? tx`delete from workspaces where id = ${ws.id}` : tx`delete from ${tx(name)} where workspace_id = ${ws.id}`);
      }).catch((e) => console.log("cleanup", name, (e as Error).message));
    await slack.close();
  }
});
