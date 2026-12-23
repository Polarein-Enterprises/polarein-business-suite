/* 7.9 AU-3 who may be told. Loaded by the collab process: no "server-only" import. */
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { isClient } from "../../lib/access";
import type { OrgRole } from "../../lib/org";
import type { FilterGroup } from "../../lib/views/spec";
import { applyView, type ViewCtx } from "../../lib/views/apply";
import { computedColumns, filterColumns, workedOut } from "../../lib/views/exact";
import { readViewSpec } from "../../lib/views/spec";
import { db, schema } from "../db";
import { hiddenForAudience } from "../hidden-props";
import { limitProblem } from "../limit-problem";
import { unsettledColumns } from "../table-work";
import { teamIdsOf } from "../meetings/core";
import { ALLOWED_TYPES, companyRowIds, readRelations, searchNames, strictConditions } from "../row-match";
import type { RowEvent } from "./events";
import { judgeRule, type Judge, type Snapshot, type Table } from "./judge";
import { askEachTime, type RowAccess } from "./row-access";
import type { AlertRule } from "./rules";

const { alertRuleMutes, clientViewScopes, databaseViews, follows, pages, users, viewShares } = schema;

/** The rule, or a workflow's notify step: `id` is the rule whose mutes apply (null: a workflow, no mutes). */
export type RecipientRule = Pick<AlertRule, "workspaceId" | "tableId" | "scope" | "createdBy" | "recipients" | "filter" | "triggerKind" | "triggerConfig"> & { id: string | null };
/** The row an alert is about. A RowEvent is one; a date rule builds it with before null. */
export type AlertSubject = Pick<RowEvent, "workspaceId" | "tableId" | "rowId" | "before" | "after" | "actorId">;
export type Recipient = { userId: string; role: OrgRole; /** 7.6 client rules apply. */ isClient: boolean;
  /**
   * A client: the union of the fieldIds of the live shares that contain this row. Only these may reach the message, the title
   * included. Null for everyone else.
   */
  fieldIds: string[] | null;
};

/** A live row of the table as it is now, or null. */
export async function currentRow(workspaceId: string, tableId: string, rowId: string): Promise<Snapshot | null> {
  const [r] = await db.select().from(pages).where(and(eq(pages.id, rowId), eq(pages.parentId, tableId), eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt)));
  if (!r) return null;
  // Nothing of a column whose values aren't final (table-work.ts): alerts and workflows see it as empty.
  const unsettled = await unsettledColumns(tableId);
  const keep = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !unsettled.has(k)));
  return { id: r.id, title: r.title, props: keep(r.props ?? {}), computed: keep(r.computed ?? {}), meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.lastEditedAt?.toISOString() ?? null, editedBy: r.lastEditedBy, number: r.rowNumber } };
}

/** The fields a client may see of this row: those of every live share of theirs that shows it. Null: none shows it. */
export async function clientFields(person: { id: string; clientCompanyId: string | null }, table: Table, row: Snapshot): Promise<string[] | null> {
  const teams = await teamIdsOf(person.id);
  const shares = await db
    .select({ scope: clientViewScopes, spec: databaseViews.spec })
    .from(viewShares)
    .innerJoin(clientViewScopes, eq(clientViewScopes.viewShareId, viewShares.id))
    .innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId))
    .where(and(eq(viewShares.workspaceId, table.workspaceId), eq(databaseViews.databasePageId, table.id), isNull(databaseViews.ownerId), or(isNull(viewShares.expiresAt), gt(viewShares.expiresAt, new Date())), or(eq(viewShares.userId, person.id), teams.length ? inArray(viewShares.teamId, teams) : sql`false`)));
  if (!shares.length) return null;
  const { props } = table;
  const hidden = await hiddenForAudience("guest", table.workspaceId, table.id);
  const seen = new Set<string>();
  for (const { scope, spec } of shares) {
    // The same rules as the client's own screen (client-views.ts): a limit that can't be applied shows nothing.
    const ticked = new Set(props.filter((p) => scope.fieldIds.includes(p.id) && ALLOWED_TYPES.has(p.type) && !hidden.has(p.id)).map((p) => p.id));
    const fields = [...ticked].filter((id) => {
      const source = props.find((p) => p.id === id)!.config?.progress?.source;
      return !source || ticked.has(source);
    });
    const extra = scope.extraFilter as FilterGroup;
    if (!fields.length || !strictConditions(extra, props) || (await limitProblem(table, spec, extra, props))) continue;
    if (scope.companyMode && !(await companyRowIds(table.workspaceId, person.clientCompanyId, props)).has(row.id)) continue;
    const view = readViewSpec(spec, props);
    if (!workedOut(row.computed, computedColumns(props, filterColumns((spec as { filter?: unknown } | null)?.filter, extra)))) continue;
    const copy = { ...row, props: { ...row.props } };
    await readRelations([copy], props);
    const ctx: ViewCtx = { me: person.id, databaseId: table.id, timeZone: table.timeZone, weekStart: "monday", now: new Date(), people: new Map(), rowTitles: new Map() };
    if (view.search.trim()) Object.assign(ctx, await searchNames(table.workspaceId, [copy], props));
    if (view.subItems === "top") {
      const top = applyView([copy], props, { ...view, filter: { op: "and", children: [] }, search: "", sorts: [], group: null, subGroup: null, calcs: {} }, ctx);
      if (!top.total) continue;
    }
    if (applyView([copy], props, { ...view, filter: { op: "and", children: [view.filter, extra] }, sorts: [], group: null, subGroup: null, calcs: {}, subItems: "flat" }, ctx).total !== 1) continue;
    for (const id of fields) seen.add(id);
  }
  return seen.size ? [...seen] : null;
}

/** Person cells hold an id or a list of them. */
const ids = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && x.length > 0);

/**
 * The people to tell, each once: active members of the organisation who can open the row now, without those who muted the rule.
 * A client only for a row in a live view share that matches their company. A view filter using "me" or "my company" is judged per
 * person. A personal rule: its creator only.
 * Row membership applies the view filter, extra filter, strict conditions and company mode, through a pure module shared with
 * client-views.ts (no behaviour change there).
 */
export async function resolveRecipients(rule: RecipientRule, subject: AlertSubject, /** The rule already judged, for a tick that asks many times. */ known?: Judge, access: RowAccess = askEachTime): Promise<Recipient[]> {
  const judge = known ?? (await judgeRule(rule))?.judge;
  if (!judge) return [];
  const row = await currentRow(rule.workspaceId, rule.tableId, subject.rowId);
  if (!row) return [];
  const { table } = judge;
  const here = and(eq(users.workspaceId, rule.workspaceId), eq(users.active, true), isNull(users.removedAt));
  const named = new Set<string>();
  if (rule.scope === "personal") named.add(rule.createdBy);
  else {
    const r = rule.recipients;
    for (const id of r.userIds ?? []) named.add(id);
    for (const prop of r.personProps ?? []) for (const id of ids(row.props[prop])) named.add(id);
    if (r.roles?.length) for (const u of await db.select({ id: users.id }).from(users).where(and(here, inArray(users.role, r.roles)))) named.add(u.id);
    if (r.rowClient) {
      // The clients whose company this row is linked to; the shares below decide whether they are shown it.
      const clients = await db.select({ id: users.id, clientCompanyId: users.clientCompanyId }).from(users).where(and(here, eq(users.role, "guest")));
      const linked = new Map<string, boolean>();
      for (const c of clients) {
        if (!c.clientCompanyId) continue;
        if (!linked.has(c.clientCompanyId)) linked.set(c.clientCompanyId, (await companyRowIds(rule.workspaceId, c.clientCompanyId, table.props)).has(row.id));
        if (linked.get(c.clientCompanyId)) named.add(c.id);
      }
    }
  }
  const list = [...named].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!list.length) return [];
  const people = await db.select({ id: users.id, role: users.role, clientCompanyId: users.clientCompanyId }).from(users).where(and(here, inArray(users.id, list)));
  const muted = new Set([
    ...(rule.id ? (await db.select({ id: alertRuleMutes.userId }).from(alertRuleMutes).where(eq(alertRuleMutes.ruleId, rule.id))).map((m) => m.id) : []),
    ...(await db.select({ id: follows.userId }).from(follows).where(and(eq(follows.pageId, row.id), eq(follows.mode, "muted")))).map((m) => m.id),
  ]);

  // "me" and "my company" are judged on what the event saw; a row entering a view must not have been in it for that person.
  const after: Snapshot = subject.after ? { ...subject.after, id: row.id } : row;
  const before: Snapshot | null = subject.before ? { ...subject.before, id: row.id } : null;
  const out: Recipient[] = [];
  for (const p of people) {
    if (muted.has(p.id)) continue;
    if (!(await judge.matches(after, p))) continue;
    if (rule.triggerKind === "enters_view" && before && (await judge.matches(before, p))) continue;
    if (isClient(p)) {
      const fieldIds = await clientFields(p, table, row);
      if (fieldIds) out.push({ userId: p.id, role: p.role, isClient: true, fieldIds });
      continue;
    }
    const a = await access(p.id, row.id, rule.tableId);
    if (a.personOk && a.pageKnown && !a.trashed && a.level !== null) out.push({ userId: p.id, role: p.role, isClient: false, fieldIds: null });
  }
  return out;
}
