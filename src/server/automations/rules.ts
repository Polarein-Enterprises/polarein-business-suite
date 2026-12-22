/*
 * 7.9 AU-1, AU-2 the alert rule engine. Rules only notify: nothing this file imports writes a row (automations-notify-only.test.ts).
 * Loaded by the collab process: no "server-only" import.
 *
 * What a crash leaves behind: a firing is claimed (unique rule, row, fire_key) before anything is sent, and stays without
 * delivered_at until it is done, so the next tick takes it up again. Each person is recorded as they are told, and the
 * Inbox item's sourceId comes from the firing, so a repeat tells nobody twice; only a Slack message sent just before the
 * crash can go out again.
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { approvalState } from "../../lib/props/more";
import { addDays } from "../../lib/views/apply";
import { zonedToUtc } from "../../lib/reminders";
import { parseDate } from "../../lib/props/registry";
import { translator } from "../../i18n/translator";
import { accessNow } from "../access-sql";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { notify } from "../notify";
import { deliverAlert, type AlertMessage } from "./deliver";
import type { RowEvent, RowSnapshot } from "./events";
import { judgeRule, type Judge, type Person, type Snapshot } from "./judge";
import { resolveRecipients, type AlertSubject, type Recipient } from "./recipients";

const { alertRules, alertRuleFires, pages, users, workspaces } = schema;
const say = translator(undefined, "events");

export type AlertRule = typeof alertRules.$inferSelect;

/** More firings of one rule than this in one tick become one "N rows" message. */
const GROUP_AFTER = 5;
/** Firings of one rule taken at once, and of all rules in one tick: the next tick goes on where the turns left off. */
const PER_RULE = 200;
const PER_TICK = 600;
const KEEP_DAYS = 90;
const KEEP_LAST = 50;
/** A firing that still can't be sent after this is given up, with a note. */
const GIVE_UP_MS = 24 * 3600_000;

/* ---------------------------------------------------------------- broken */

/** Stops a rule and tells its creator (or the Admins, when they are gone) once. */
export async function breakRule(rule: AlertRule, reason: string): Promise<void> {
  const [creator] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, rule.createdBy), eq(users.active, true), isNull(users.removedAt)));
  const to = creator ? [creator] : await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, rule.workspaceId), inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt)));
  // Told first, stopped second: a crash between repeats the notice, which its sourceId swallows.
  for (const u of to) {
    const open = (await accessNow(db.$client, u.id, rule.tableId)).level !== null;
    await notify(db.$client, { workspaceId: rule.workspaceId, userId: u.id, event: "alert.broken", sourceId: `alert-broken:${rule.id}:${rule.updatedAt.getTime()}`, actorLabel: rule.name, pageId: open ? rule.tableId : null, title: rule.name, detail: { message: reason }, params: { rule_id: rule.id } });
  }
  await db.update(alertRules).set({ status: "broken", brokenReason: reason }).where(and(eq(alertRules.id, rule.id), eq(alertRules.status, "active")));
}

/** A rule runs only while its creator is an active member who can open the table. */
async function creatorReason(rule: AlertRule): Promise<string | null> {
  const a = await accessNow(db.$client, rule.createdBy, rule.tableId);
  if (!a.personOk) return say("alertBroken.creator");
  // A trashed table just waits; a table they lost is the end of it.
  return a.pageKnown && !a.trashed && a.level === null ? say("alertBroken.creator") : null;
}

/** The judge of an active rule, breaking it when it can't work any more. */
async function usable(rule: AlertRule): Promise<{ judge?: Judge; wait?: boolean }> {
  const judged = await judgeRule(rule);
  if (!judged) return {};
  if (judged.wait) return { wait: true };
  const reason = judged.broken ?? (await creatorReason(rule));
  if (reason !== undefined && reason !== null) {
    await breakRule(rule, reason);
    return {};
  }
  return { judge: judged.judge };
}

/**
 * Checks a table's active rules now (after a column or a view is deleted), so their creators hear of it at once. Whatever
 * else removes one (a version restore, a linked view, a dashboard) is caught at the next event or by dateRulesTick.
 */
export async function checkRules(workspaceId: string, tableId: string): Promise<void> {
  const rules = await db.select().from(alertRules).where(and(eq(alertRules.workspaceId, workspaceId), eq(alertRules.tableId, tableId), eq(alertRules.status, "active")));
  // The deletion has happened: a failure here is left to the next event or dateRulesTick.
  for (const rule of rules) await usable(rule).catch((e) => console.error("[alerts]", rule.id, (e as Error).message));
}

/* ---------------------------------------------------------------- claiming */

/** Whose reading of "me" decides whether there is anything to claim: anyone's, when the conditions depend on the reader. */
async function readers(rule: AlertRule, judge: Judge): Promise<Person[]> {
  if (!judge.perPerson || rule.scope === "personal") {
    const [u] = await db.select({ id: users.id, clientCompanyId: users.clientCompanyId }).from(users).where(eq(users.id, rule.createdBy));
    return [u ?? { id: rule.createdBy }];
  }
  return db.select({ id: users.id, clientCompanyId: users.clientCompanyId }).from(users).where(and(eq(users.workspaceId, rule.workspaceId), eq(users.active, true), isNull(users.removedAt)));
}

async function claim(rule: AlertRule, rowId: string, rowTitle: string, fireKey: string, subject: { before: RowSnapshot | null; after: RowSnapshot; actorId: string | null }) {
  await db.insert(alertRuleFires).values({ workspaceId: rule.workspaceId, ruleId: rule.id, rowId, rowTitle, fireKey, subject }).onConflictDoNothing();
}

export const valueOf = (s: RowSnapshot | null, propId: string): unknown => s?.computed?.[propId] ?? s?.props?.[propId];
/** Is the cell that value? A list holds it, a tick is true or false, an approval is its state. */
export function holds(cell: unknown, want: unknown): boolean {
  if (Array.isArray(cell)) return cell.includes(want);
  if (typeof want === "boolean") return Boolean(cell) === want;
  if (cell && typeof cell === "object") return approvalState(cell) === want;
  return cell !== undefined && cell !== null && String(cell) === String(want);
}
function numberOf(cell: unknown): number | null {
  const v = cell && typeof cell === "object" ? (cell as { a?: unknown }).a : cell;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
export function crossed(s: RowSnapshot | null, t: Judge["trigger"]): boolean {
  const n = numberOf(valueOf(s, t.propId!));
  const of = t.ofPropId ? numberOf(valueOf(s, t.ofPropId)) : 1;
  if (n === null || of === null || (t.ofPropId && of === 0)) return false;
  const limit = (t.value as number) * of;
  return t.op === "<=" ? n <= limit : n >= limit;
}

/**
 * Consumer of the outbox. For each active rule on the row's table with an event trigger: does this event match it, and the rule's
 * filter? Then it only claims: (rule, row, fire_key) in alert_rule_fires (entered:{viewId}:{eventId} and alike) with `subject`
 * (before, after, actorId). deliverFiringsTick sends. Idempotent: a replayed event claims nothing twice.
 * Plan section 7 (wins): field_changed_to and number_crosses look at every step; a restored row is not new; personal rules refuse
 * columns hidden from the creator; deleted organisations are skipped.
 * A rule whose column or view is missing, or whose column is only worked out on reading, is set "broken" here (and in
 * dateRulesTick), whatever removed it (a table version restore, a linked view or a dashboard too).
 */
export async function evaluateRulesForEvent(e: RowEvent): Promise<void> {
  if ((e.kind !== "row.created" && e.kind !== "row.updated") || !e.after || (e.kind === "row.created" && e.restored)) return;
  const rules = await db
    .select()
    .from(alertRules)
    .where(and(eq(alertRules.workspaceId, e.workspaceId), eq(alertRules.tableId, e.tableId), eq(alertRules.status, "active"), ne(alertRules.triggerKind, "date_reached")))
    .orderBy(asc(alertRules.createdAt));
  let waiting = false;
  for (const rule of rules) {
    const { judge, wait } = await usable(rule);
    waiting ||= Boolean(wait);
    if (!judge) continue;
    const who = await readers(rule, judge);
    const as = (s: RowSnapshot): Snapshot => ({ ...s, id: e.rowId });
    const forAnyone = async (before: RowSnapshot | null, after: RowSnapshot, entering: boolean) => {
      for (const p of who) if ((await judge.matches(as(after), p)) && !(entering && before && (await judge.matches(as(before), p)))) return true;
      return false;
    };
    const fire = (key: string, before: RowSnapshot | null, after: RowSnapshot) => claim(rule, e.rowId, e.after!.title, key, { before, after, actorId: e.actorId });
    const t = judge.trigger;
    if (rule.triggerKind === "enters_view") {
      if (await forAnyone(e.before, e.after, true)) await fire(`entered:${t.viewId}:${e.id}`, e.before, e.after);
      continue;
    }
    // Every state the row passed through: a value on the way (Approved, then Published) counts.
    const became = (s: RowSnapshot | null) => (rule.triggerKind === "number_crosses" ? crossed(s, t) : holds(valueOf(s, t.propId!), t.value));
    let previous = e.before;
    for (const step of e.steps.length ? e.steps : [e.after]) {
      if (became(step) && !became(previous) && (await forAnyone(previous, step, false))) {
        await fire(`${rule.triggerKind === "number_crosses" ? "crosses" : "changed"}:${t.propId}:${e.id}`, previous, step);
        break;
      }
      previous = step;
    }
  }
  // Nothing can be judged while values are being worked out: the outbox hands the event over again.
  if (waiting) throw new Error("The table is still working out its values.");
}

/* ---------------------------------------------------------------- dates */

/** When a date cell's alert fires: the day is shifted first, then turned into a time in the zone, so clock changes don't move it. */
export function fireAt(cell: unknown, offsetDays: number, at: string, timeZone: string): { at: Date; day: string } | null {
  const d = parseDate(cell);
  if (!d) return null;
  // A date with a time (stored as wall time) keeps its own time of day; a date alone fires at the rule's time.
  const day = d.start.slice(0, 10);
  const when = zonedToUtc(`${addDays(day, offsetDays)}T${d.time ? d.start.slice(11, 16) : at}`, timeZone);
  return when ? { at: when, day } : null;
}

async function checkDates(rule: AlertRule, now: Date): Promise<void> {
  const { judge } = await usable(rule);
  if (!judge) return; // broken, table in Trash, or still working: checked_at stays, so nothing is lost
  const t = judge.trigger;
  const from = Math.max(rule.checkedAt.getTime(), now.getTime() - 24 * 3600_000);
  if (from >= now.getTime()) return;
  const rows = await db
    .select()
    .from(pages)
    .where(and(eq(pages.parentId, rule.tableId), eq(pages.workspaceId, rule.workspaceId), isNull(pages.deletedAt), sql`${pages.props} ->> ${t.propId!} is not null`));
  const who = await readers(rule, judge);
  for (const r of rows) {
    const due = fireAt((r.props as Record<string, unknown>)[t.propId!], t.offsetDays ?? 0, t.at ?? "09:00", judge.table.timeZone);
    if (!due || due.at.getTime() <= from || due.at.getTime() > now.getTime()) continue;
    const after: Snapshot = { id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.lastEditedAt?.toISOString() ?? null, editedBy: r.lastEditedBy, number: r.rowNumber } };
    for (const p of who)
      if (await judge.matches(after, p)) {
        await claim(rule, r.id, r.title, `due:${due.day}`, { before: null, after, actorId: null });
        break;
      }
  }
  // Only once the whole window is claimed; a rule saved meanwhile keeps its own time.
  await db.update(alertRules).set({ checkedAt: now }).where(and(eq(alertRules.id, rule.id), eq(alertRules.checkedAt, rule.checkedAt)));
}

/**
 * Every 60 s. For each active date_reached rule: rows whose date plus offset, at the rule's time in the workspace's time zone,
 * falls in (checked_at, now], at most 24 hours back; claims once per fire_key (due:{date}), for deliverFiringsTick to send. Shift the calendar date first, then
 * turn it into a time in the zone. checked_at moves to now only after the whole window is claimed.
 */
export async function dateRulesTick(now: Date = new Date()): Promise<void> {
  const rules = await asSystem(async () =>
    (await db.select({ rule: alertRules }).from(alertRules).innerJoin(workspaces, and(eq(workspaces.id, alertRules.workspaceId), isNull(workspaces.deletedAt))).where(eq(alertRules.status, "active"))).map((r) => r.rule),
  );
  for (const rule of rules)
    await withWorkspace(rule.workspaceId, async () => {
      if (rule.triggerKind === "date_reached") await checkDates(rule, now);
      // An event rule with a deleted column or view is told even when no row changes.
      else await usable(rule);
    }).catch((e) => console.error("[alert-dates]", rule.id, (e as Error).message));
  // The log: 90 days, and never fewer than the last 50 of a rule.
  await asSystem(async () =>
    db.execute(sql`delete from alert_rule_fires where id in (
      select id from (select id, fired_at, delivered_at, row_number() over (partition by rule_id order by fired_at desc, id) as n from alert_rule_fires) x
      where n > ${KEEP_LAST} and delivered_at is not null and fired_at < ${new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString()}::timestamptz)`),
  );
}

/* ---------------------------------------------------------------- sending */

type Fire = typeof alertRuleFires.$inferSelect;

const subjectOf = (rule: AlertRule, f: Fire): AlertSubject => {
  const s = f.subject as { before: RowSnapshot | null; after: RowSnapshot | null; actorId: string | null } | null;
  return { workspaceId: rule.workspaceId, tableId: rule.tableId, rowId: f.rowId, before: s?.before ?? null, after: s?.after ?? null, actorId: s?.actorId ?? null };
};

async function finish(rule: AlertRule, ids: string[], note: string | null) {
  if (!ids.length) return;
  await db
    .update(alertRuleFires)
    .set({ deliveredAt: new Date(), subject: null, recipientsCount: sql`cardinality(${alertRuleFires.told})`, ...(note ? { note } : {}) })
    .where(inArray(alertRuleFires.id, ids));
  await db.update(alertRules).set({ lastFiredAt: new Date(), updatedAt: rule.updatedAt }).where(eq(alertRules.id, rule.id));
}

const toldOne = (ids: string[]) => async (userId: string) => {
  await db.update(alertRuleFires).set({ told: sql`array_append(${alertRuleFires.told}, ${userId}::uuid)` }).where(and(inArray(alertRuleFires.id, ids), sql`not (${userId}::uuid = any(${alertRuleFires.told}))`));
};
const toldSlack = (ids: string[]) => async () => {
  await db.update(alertRuleFires).set({ slackTold: true }).where(inArray(alertRuleFires.id, ids));
};

async function send(rule: AlertRule, fires: Fire[]) {
  const base = { workspaceId: rule.workspaceId, name: rule.name, slackTarget: rule.slackTarget ?? null, template: rule.messageTemplate, ruleId: rule.id, createdBy: rule.createdBy } satisfies Partial<AlertMessage>;
  const judged = await judgeRule(rule);
  if (!judged?.judge) return; // table in Trash, or values still being worked out: the firings wait
  const people = new Map<string, Recipient[]>();
  const sendable: Fire[] = [];
  // A row or a message that fails holds up no other; the first failure is thrown at the end.
  let failed: unknown;
  const keep = (e: unknown) => void (failed ??= e);
  for (const f of fires) {
    // A channel post needs no recipient, but still a row the creator can open and, per plan, only while they can.
    const a = await accessNow(db.$client, rule.createdBy, f.rowId);
    if (!a.pageKnown || a.trashed) await finish(rule, [f.id], say("alertNote.noRow"));
    else if (a.level === null) await finish(rule, [f.id], say("alertNote.creatorCantOpen"));
    else {
      await resolveRecipients(rule, subjectOf(rule, f), judged.judge).then((to) => (people.set(f.id, to), sendable.push(f)), keep);
    }
  }
  const due = (f: Fire) => people.get(f.id)!.filter((r) => !f.told.includes(r.userId));

  if (sendable.length <= GROUP_AFTER) {
    for (const f of sendable)
      await deliverAlert({ ...base, channels: rule.channels, subjects: [subjectOf(rule, f)], key: `${rule.id}:${f.rowId}:${f.fireKey}`, skipSlack: f.slackTold, onTold: toldOne([f.id]), onSlack: toldSlack([f.id]) }, due(f))
        .then((out) => finish(rule, [f.id], out.note))
        .catch(keep);
    if (failed) throw failed;
    return;
  }

  // "N rows": the channel once, then one message per person for the rows they may see.
  const notes = new Set<string>();
  const toChannel = rule.channels.includes("slack") && rule.slackTarget?.kind === "channel";
  let channels = rule.channels;
  if (toChannel) {
    channels = rule.channels.filter((c) => c !== "slack");
    const unsent = sendable.filter((f) => !f.slackTold);
    if (unsent.length) {
      let posted = false;
      const out = await deliverAlert({ ...base, channels: ["slack"], subjects: unsent.map((f) => subjectOf(rule, f)), key: `${rule.id}:slack`, onSlack: async () => ((posted = true), toldSlack(unsent.map((f) => f.id))()) }, []);
      if (out.note) notes.add(out.note);
      if (!posted && !channels.includes("inbox")) channels = [...channels, "inbox"];
    }
  }
  const mine = new Map<string, { to: Recipient; fires: Fire[] }>();
  for (const f of sendable)
    for (const r of due(f)) {
      const entry = mine.get(r.userId) ?? mine.set(r.userId, { to: r, fires: [] }).get(r.userId)!;
      entry.fires.push(f);
      // A client's fields are those of every row they are sent.
      if (entry.to.fieldIds && r.fieldIds) entry.to = { ...entry.to, fieldIds: entry.to.fieldIds.filter((id) => r.fieldIds!.includes(id)) };
    }
  const groups = new Map<string, { to: Recipient[]; fires: Fire[] }>();
  for (const { to, fires: theirs } of mine.values()) {
    const key = theirs.map((f) => f.id).join();
    (groups.get(key) ?? groups.set(key, { to: [], fires: theirs }).get(key)!).to.push(to);
  }
  const held = new Set<string>();
  for (const g of groups.values()) {
    if (!channels.length) break;
    const ids = g.fires.map((f) => f.id);
    const key = `${rule.id}:${createHash("sha256").update(ids.join()).digest("hex").slice(0, 32)}`;
    try {
      const out = await deliverAlert({ ...base, channels, slackTarget: toChannel ? null : base.slackTarget, subjects: g.fires.map((f) => subjectOf(rule, f)), key, onTold: toldOne(ids) }, g.to);
      if (out.note) notes.add(out.note);
    } catch (e) {
      keep(e);
      for (const id of ids) held.add(id);
    }
  }
  await finish(rule, sendable.map((f) => f.id).filter((id) => !held.has(id)), notes.size ? [...notes].join(" ") : null);
  if (failed) throw failed;
}

/** One rule's waiting firings, under a lock so two processes never send them at once. A crash drops the lock with the connection. */
async function deliverRule(ruleId: string, now: Date): Promise<number> {
  const lock = await db.$client.reserve();
  try {
    const [got] = await lock<{ ok: boolean }[]>`select pg_try_advisory_lock(hashtextextended(${`alert-deliver:${ruleId}`}, 0)) as ok`;
    if (!got.ok) return 0;
    try {
      const [rule] = await db.select().from(alertRules).where(eq(alertRules.id, ruleId));
      if (!rule) return 0;
      const waiting = () => db.select().from(alertRuleFires).where(and(eq(alertRuleFires.ruleId, ruleId), isNull(alertRuleFires.deliveredAt))).orderBy(asc(alertRuleFires.firedAt), asc(alertRuleFires.id)).limit(PER_RULE);
      const fires = await waiting();
      if (!fires.length) return 0;
      if (rule.status !== "active") {
        await finish(rule, fires.map((f) => f.id), say("alertNote.stopped"));
        return fires.length;
      }
      const gone = await creatorReason(rule);
      if (gone) {
        await breakRule(rule, gone);
        await finish(rule, fires.map((f) => f.id), say("alertNote.stopped"));
        return fires.length;
      }
      try {
        await send(rule, fires);
      } catch (e) {
        const old = (await waiting()).filter((f) => now.getTime() - f.firedAt.getTime() > GIVE_UP_MS);
        await finish(rule, old.map((f) => f.id), say("alertNote.gaveUp"));
        throw e;
      }
      return fires.length;
    } finally {
      await lock`select pg_advisory_unlock(hashtextextended(${`alert-deliver:${ruleId}`}, 0))`;
    }
  } finally {
    lock.release();
  }
}

/* Whose turn was when: an organisation or rule with a long backlog goes behind everyone who has waited. */
let turn = 0;
const served = new Map<string, number>();
const since = (id: string) => served.get(id) ?? 0;

/**
 * Run by the loop after outboxTick. Takes the firings with no delivered_at, grouped by rule; resolves people once per rule and
 * tick; more than 5 firings of one rule become one "N rows" message per person or channel (the log keeps one line per row). This
 * is also the resume path: it skips who is in `told` and, if slack_told, Slack. Each person is recorded as they are told; then
 * delivered_at is set and `subject` cleared. Firings are kept 90 days, and never fewer than the last 50 of a rule.
 * Organisations take turns, one rule each, and so do an organisation's rules.
 */
export async function deliverFiringsTick(now: Date = new Date()): Promise<void> {
  const waiting = await asSystem(async () =>
    db.execute<{ rule_id: string; workspace_id: string }>(sql`
      select f.rule_id, f.workspace_id from alert_rule_fires f join workspaces w on w.id = f.workspace_id and w.deleted_at is null
      where f.delivered_at is null group by 1, 2 order by min(f.fired_at)`),
  );
  const queues = new Map<string, string[]>();
  for (const r of waiting) (queues.get(r.workspace_id) ?? queues.set(r.workspace_id, []).get(r.workspace_id)!).push(r.rule_id);
  for (const q of queues.values()) q.sort((a, b) => since(a) - since(b));
  const orgs = [...queues.keys()].sort((a, b) => since(a) - since(b));
  // Forget those with nothing waiting.
  const live = new Set(waiting.flatMap((r) => [r.rule_id, r.workspace_id]));
  for (const id of served.keys()) if (!live.has(id)) served.delete(id);
  let left = PER_TICK;
  while (left > 0 && orgs.length) {
    const org = orgs.shift()!;
    const rule = queues.get(org)!.shift()!;
    served.set(org, ++turn);
    served.set(rule, turn);
    left -= await withWorkspace(org, () => deliverRule(rule, now)).catch((e) => {
      console.error("[alerts]", rule, (e as Error).message);
      return 1;
    });
    if (queues.get(org)!.length) orgs.push(org);
  }
}

/** The rules of a table, newest first: for the actions. */
export const rulesOf = (workspaceId: string, tableId: string) => db.select().from(alertRules).where(and(eq(alertRules.workspaceId, workspaceId), eq(alertRules.tableId, tableId))).orderBy(desc(alertRules.createdAt));
