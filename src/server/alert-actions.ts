"use server";
/*
 * 7.9 AU-1, AU-4: a table's alert rules. A table rule needs full access to the table; a personal rule needs access to it and
 * belongs to its creator alone. Clients have no rules. Every export opens with getCurrentUser and checks the table through
 * requirePage, which also keeps another organisation's ids out.
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { atLeast, isClient } from "@/lib/access";
import { alertRuleInputSchema, templateFields, type AlertRuleParsed } from "@/lib/automations/types";
import { titleFor } from "@/lib/title";
import { stampFilter } from "@/lib/views/exact";
import { defaultSpec, validateViewSpec, type FilterGroup } from "@/lib/views/spec";
import { writeAudit } from "./audit";
import { breakRule, rulesOf, type AlertRule } from "./automations/rules";
import { judgeRule, loadTable, ruleColumns, type Table } from "./automations/judge";
import { activeConnection } from "./connectors/connections";
import { listSlackChannels } from "./connectors/slack";
import { db, schema } from "./db";
import { hiddenPropIds } from "./hidden-props";
import { AppError, pageAccess, requirePage } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { GONE_COLUMN } from "./views";

const { alertRules, alertRuleFires, alertRuleMutes, databaseViews, notifications, pages, users } = schema;

/** A table with more rules than this has a different problem. */
const MAX_RULES = 100;

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the details and try again." };
    throw e;
  }
}

const GONE = () => new AppError("NOT_FOUND", "That alert no longer exists.");

/** The table, for someone who works here and has at least `need` on it. */
async function onTable(user: CurrentUser, tableId: string, need: "view" | "full") {
  if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't use alerts.");
  const page = await requirePage(user, z.uuid().parse(tableId), need);
  if (page.kind !== "database" || page.deletedAt || page.workspaceId !== user.workspaceId) throw new AppError("NOT_FOUND", "That table no longer exists.");
  return page;
}
const canManage = async (user: CurrentUser, tableId: string) => atLeast((await pageAccess(user, tableId))?.level ?? "view", "full");

/** The rule, for someone who may change it: its creator for a personal one, full access to the table for a table one. */
async function myRule(user: CurrentUser, ruleId: string): Promise<AlertRule> {
  const [rule] = await db.select().from(alertRules).where(and(eq(alertRules.id, z.uuid().parse(ruleId)), eq(alertRules.workspaceId, user.workspaceId)));
  if (!rule || (rule.scope === "personal" && rule.createdBy !== user.id)) throw GONE();
  await onTable(user, rule.tableId, rule.scope === "table" ? "full" : "view");
  return rule;
}

const audit = (tx: Parameters<typeof writeAudit>[0], user: CurrentUser, action: string, rule: Pick<AlertRule, "id" | "tableId" | "name">) =>
  writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action, pageId: rule.tableId, targetType: "alert", targetId: rule.id, targetLabel: rule.name });

/** What an editor changes: a save against an older one is refused. */
const revisionOf = (r: { name: string; scope: string; triggerKind: string; triggerConfig: unknown; filter: unknown; recipients: unknown; channels: unknown; slackTarget: unknown; messageTemplate: string | null }) =>
  createHash("sha256").update(JSON.stringify([r.name, r.scope, r.triggerKind, r.triggerConfig, r.filter, r.recipients, r.channels, r.slackTarget, r.messageTemplate])).digest("hex").slice(0, 32);

/** The table's rules as this person sees them: everyone's table rules and their own personal ones. */
export async function listAlertRules(tableId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    await onTable(user, tableId, "view");
    const manage = await canManage(user, tableId);
    const all = (await rulesOf(user.workspaceId, tableId)).filter((r) => r.scope === "table" || r.createdBy === user.id);
    const muted = new Set(all.length ? (await db.select({ id: alertRuleMutes.ruleId }).from(alertRuleMutes).where(and(eq(alertRuleMutes.userId, user.id), inArray(alertRuleMutes.ruleId, all.map((r) => r.id))))).map((m) => m.id) : []);
    const [table, hidden] = await Promise.all([loadTable(user.workspaceId, tableId), hiddenPropIds(user, tableId)]);
    // Who a table rule can name: the people who work here. Clients are told only as "the row's client".
    const staff = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), ne(users.role, "guest"))).orderBy(asc(users.name));
    return {
      canManage: manage,
      me: user.id,
      people: staff,
      slack: Boolean(await activeConnection(user.workspaceId, "slack")),
      rules: all.map((r) => {
        // Full access to a table is not a way to read its conditions on a column hidden from you.
        const secret = ruleColumns(r as AlertRule, null, table?.props ?? []).some((id) => hidden.has(id));
        const editable = (r.scope === "personal" || manage) && !secret;
        return {
          id: r.id, revision: revisionOf(r), name: r.name, scope: r.scope, status: r.status, brokenReason: r.brokenReason, triggerKind: r.triggerKind, templateKey: r.templateKey,
          lastFiredAt: r.lastFiredAt?.toISOString() ?? null, muted: muted.has(r.id), editable,
          // Who is told and in what words: only for someone who may change it.
          config: editable ? { triggerConfig: r.triggerConfig, filter: r.filter, recipients: r.recipients, channels: r.channels, slackTarget: r.slackTarget, messageTemplate: r.messageTemplate } : null,
        };
      }),
    };
  });
}

/** A rule's extra conditions, checked as a view's filter is. */
function cleanFilter(raw: unknown, stored: unknown, table: Table): Record<string, unknown> | null {
  if (!raw || !(raw as FilterGroup).children.length) return null;
  let f: FilterGroup;
  try {
    f = validateViewSpec({ ...defaultSpec(), filter: raw }, table.props).filter;
  } catch (e) {
    throw new AppError("VALIDATION", (e as { issues?: { message: string }[] }).issues?.[0]?.message ?? "That filter isn't valid.");
  }
  return stampFilter(f, stored, table.props) as unknown as Record<string, unknown>;
}

async function checkRule(user: CurrentUser, input: AlertRuleParsed, table: Table, next: Parameters<typeof judgeRule>[0]) {
  const byId = new Map(table.props.map((p) => [p.id, p]));
  const trigger = input.triggerConfig as { viewId?: string; propId?: string; ofPropId?: string; value?: unknown };
  const fail = (message: string): never => {
    throw new AppError("VALIDATION", message);
  };
  for (const id of [trigger.propId, trigger.ofPropId]) if (id && !byId.has(id)) fail("That column isn't in this table.");
  for (const id of next.recipients.personProps ?? []) if (byId.get(id)?.type !== "person") fail("Choose a person column of this table.");
  if (input.triggerKind === "date_reached" && byId.get(trigger.propId!)!.type !== "date") fail("Choose a date column.");
  if (input.triggerKind === "number_crosses")
    for (const id of [trigger.propId, trigger.ofPropId]) if (id && !["number", "formula", "rollup", "progress", "currency", "rating", "duration"].includes(byId.get(id)!.type)) fail(`${byId.get(id)!.name} doesn't hold a number.`);
  if (input.triggerKind === "field_changed_to") {
    const p = byId.get(trigger.propId!)!;
    if (["select", "status", "multi_select"].includes(p.type) && !p.options.some((o) => o.id === trigger.value)) fail(`Choose one of the options of ${p.name}.`);
  }
  let viewFilter: unknown = null;
  if (input.triggerKind === "enters_view") {
    const [v] = await db.select().from(databaseViews).where(and(eq(databaseViews.id, trigger.viewId!), eq(databaseViews.databasePageId, table.id)));
    if (!v || (v.ownerId && (v.ownerId !== user.id || input.scope !== "personal"))) fail("Choose a view of this table.");
    viewFilter = (v!.spec as { filter?: unknown }).filter;
  }
  const hidden = await hiddenPropIds(user, table.id);
  const names = new Set(table.props.filter((p) => !hidden.has(p.id)).map((p) => p.name));
  const unknown = templateFields(input.messageTemplate ?? "").find((n) => !names.has(n));
  if (unknown !== undefined) fail(`No column is called ${unknown}.`);
  if (ruleColumns(next, viewFilter, table.props).some((id) => hidden.has(id))) throw new AppError("NOT_FOUND", GONE_COLUMN); // a view's filter

  const userIds = next.recipients.userIds ?? [];
  if (userIds.length) {
    const found = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), inArray(users.id, userIds)));
    if (found.length !== new Set(userIds).size) fail("Choose people of this organisation.");
  }
  if (input.channels.includes("slack")) {
    if (input.scope === "personal" && input.slackTarget?.kind === "channel") fail("A personal alert goes to you, not to a channel.");
    if (!(await activeConnection(user.workspaceId, "slack"))) fail("Slack isn't connected. An admin can connect it in Settings.");
  }
}

/** "New alert" and editing one. Saving also turns a broken or paused rule back on. */
export async function saveAlertRule(raw: unknown) {
  return run(async () => {
    const user = await getCurrentUser();
    const input = alertRuleInputSchema.parse(raw);
    await onTable(user, input.tableId, input.scope === "table" ? "full" : "view");
    const old = input.id ? await myRule(user, input.id) : null;
    if (old && (old.tableId !== input.tableId || old.scope !== input.scope)) throw new AppError("VALIDATION", "An alert stays on its table, as a table or a personal one.");
    const changed = (now: typeof old) => input.revision !== undefined && (!now || revisionOf(now) !== input.revision);
    const CHANGED = "Someone else changed this alert while you had it open. Your changes are still here and were not saved: copy what you need, then open it again.";
    if (old && changed(old)) throw new AppError("VALIDATION", CHANGED);
    const table = (await loadTable(user.workspaceId, input.tableId))!;
    if (!old && (await rulesOf(user.workspaceId, table.id)).length >= MAX_RULES) throw new AppError("LIMIT", `A table holds at most ${MAX_RULES} alerts.`);
    // A personal rule tells its creator and nobody else, whatever was sent.
    const recipients = input.scope === "personal" ? { personProps: [], roles: [], userIds: [user.id], rowClient: false } : input.recipients;
    // S-5: a column hidden from you is answered as one that isn't there, before any check that could name it.
    const hidden = await hiddenPropIds(user, table.id);
    const named = ruleColumns({ triggerKind: input.triggerKind, triggerConfig: input.triggerConfig, filter: input.filter, recipients, messageTemplate: null } as unknown as Parameters<typeof ruleColumns>[0], null, table.props);
    if (named.some((id) => hidden.has(id))) throw new AppError("NOT_FOUND", GONE_COLUMN);
    const values = {
      name: input.name,
      triggerKind: input.triggerKind,
      triggerConfig: input.triggerConfig as Record<string, unknown>,
      filter: cleanFilter(input.filter, old?.filter, table),
      recipients,
      channels: input.channels,
      slackTarget: input.channels.includes("slack") ? input.slackTarget : null,
      messageTemplate: input.messageTemplate?.trim() || null,
      templateKey: input.templateKey,
    };
    // The person saving it answers for it from now on: its channel post and the check that stops it follow their access.
    const next = { ...values, workspaceId: user.workspaceId, tableId: table.id, scope: input.scope, createdBy: user.id };
    await checkRule(user, input, table, next);
    const judged = await judgeRule(next);
    if (judged?.broken) throw new AppError("VALIDATION", judged.broken);
    // A date rule looks only at what comes due from now: after a new trigger, and after being paused or broken.
    const restart = !old || old.status !== "active" || JSON.stringify([old.triggerKind, old.triggerConfig]) !== JSON.stringify([values.triggerKind, values.triggerConfig]);
    return db.transaction(async (tx) => {
      // Again under a lock: two saves at the same moment.
      if (old && changed((await tx.select().from(alertRules).where(eq(alertRules.id, old.id)).for("update"))[0])) throw new AppError("VALIDATION", CHANGED);
      const set = { ...values, createdBy: next.createdBy, status: "active" as const, brokenReason: null, updatedAt: new Date(), ...(restart ? { checkedAt: new Date() } : {}) };
      const [rule] = old
        ? await tx.update(alertRules).set(set).where(eq(alertRules.id, old.id)).returning()
        : await tx.insert(alertRules).values({ ...set, workspaceId: user.workspaceId, tableId: table.id, scope: input.scope }).returning();
      await audit(tx, user, old ? "alert.update" : "alert.create", rule);
      return { id: rule.id };
    });
  });
}

export async function setAlertRuleStatus(ruleId: string, status: "active" | "paused") {
  return run(async () => {
    const user = await getCurrentUser();
    const rule = await myRule(user, ruleId);
    const to = z.enum(["active", "paused"]).parse(status);
    if (rule.status === to) return;
    if (rule.status === "broken") throw new AppError("VALIDATION", "Fix and save this alert first.");
    await db.transaction(async (tx) => {
      await tx.update(alertRules).set({ status: to, updatedAt: new Date(), ...(to === "active" ? { checkedAt: new Date() } : {}) }).where(eq(alertRules.id, rule.id));
      await audit(tx, user, to === "active" ? "alert.resume" : "alert.pause", rule);
    });
    // Turned on again over a column that is gone: say so now.
    if (to === "active") {
      const judged = await judgeRule({ ...rule, status: to } as AlertRule);
      if (judged?.broken) await breakRule({ ...rule, status: to, updatedAt: new Date() }, judged.broken);
    }
  });
}

export async function deleteAlertRule(ruleId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const rule = await myRule(user, ruleId);
    await db.transaction(async (tx) => {
      await tx.delete(alertRules).where(eq(alertRules.id, rule.id));
      await audit(tx, user, "alert.delete", rule);
    });
  });
}

/** The last 50 firings: row, time, number told. A row the reader can't open is not named. */
export async function alertRuleLog(ruleId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const rule = await myRule(user, ruleId);
    const table = (await loadTable(user.workspaceId, rule.tableId))!;
    const fires = await db.select().from(alertRuleFires).where(eq(alertRuleFires.ruleId, rule.id)).orderBy(desc(alertRuleFires.firedAt)).limit(50);
    const hidden = await hiddenPropIds(user, table.id);
    const rows = fires.length ? await db.select().from(pages).where(and(eq(pages.workspaceId, user.workspaceId), eq(pages.parentId, table.id), inArray(pages.id, fires.map((f) => f.rowId)))) : [];
    const titles = new Map<string, string>();
    for (const r of rows) {
      if (!(await pageAccess(user, r.id))?.level) continue;
      const meta = { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.lastEditedAt?.toISOString() ?? null, editedBy: r.lastEditedBy, number: r.rowNumber };
      titles.set(r.id, titleFor({ id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta }, table.props, (id) => !hidden.has(id)));
    }
    return fires.map((f) => ({ id: f.id, rowId: titles.has(f.rowId) ? f.rowId : null, rowTitle: titles.get(f.rowId) ?? null, firedAt: f.firedAt.toISOString(), told: f.told.length, note: f.note, waiting: f.deliveredAt === null }));
  });
}

/** "Mute this rule for me": on a rule of a table they can open, or one that has alerted them (a client). */
export async function muteAlertRule(ruleId: string, muted: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const [rule] = await db.select().from(alertRules).where(and(eq(alertRules.id, z.uuid().parse(ruleId)), eq(alertRules.workspaceId, user.workspaceId)));
    if (!rule) throw GONE();
    const [told] = await db.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.userId, user.id), sql`${notifications.params} ->> 'rule_id' = ${rule.id}`)).limit(1);
    if (!told && (isClient(user) || (rule.scope === "personal" && rule.createdBy !== user.id) || !(await pageAccess(user, rule.tableId))?.level)) throw GONE();
    if (z.boolean().parse(muted)) await db.insert(alertRuleMutes).values({ ruleId: rule.id, userId: user.id, workspaceId: user.workspaceId }).onConflictDoNothing();
    else await db.delete(alertRuleMutes).where(and(eq(alertRuleMutes.ruleId, rule.id), eq(alertRuleMutes.userId, user.id)));
  });
}

/** The Slack channels a table rule can post to, for someone who may write one on this table. */
export async function alertSlackChannels(tableId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    await onTable(user, tableId, "full");
    return listSlackChannels(user.workspaceId);
  });
}
