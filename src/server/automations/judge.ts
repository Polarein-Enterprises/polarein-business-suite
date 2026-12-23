/*
 * 7.9 AU-1 to AU-3: does a rule still hold, and does a row match it for one person. Shared by rules.ts and recipients.ts.
 * Fail closed: a condition that can't be applied as saved matches nothing. Loaded by the collab process: no "server-only".
 */
import { and, eq } from "drizzle-orm";
import type { Prop } from "../../lib/props/types";
import { defaultOptions } from "../../lib/props/registry";
import { hasStates } from "../../lib/props/more";
import { applyView, parentItemProp, type ViewCtx } from "../../lib/views/apply";
import { computedColumns, filterColumns, workedOut } from "../../lib/views/exact";
import { defaultSpec, readViewSpec, type FilterGroup } from "../../lib/views/spec";
import { templateFields } from "../../lib/automations/types";
import { DEFAULTS, readWorkspaceSettings } from "../../lib/appearance";
import { translator } from "../../i18n/translator";
import { db, schema } from "../db";
import { hiddenForAudience, audienceOf } from "../hidden-props";
import { limitProblem } from "../limit-problem";
import { unsettledColumns } from "../table-work";
import { companyRowId, readRelations, searchNames } from "../row-match";
import { loadProps, onReadIds } from "../table-engine";
import type { RowSnapshot } from "./events";
import type { AlertRule } from "./rules";

const say = translator(undefined, "events");
const { databaseViews, pages, users, workspaces } = schema;

export type RuleShape = Pick<AlertRule, "workspaceId" | "tableId" | "scope" | "createdBy" | "recipients" | "filter" | "triggerKind" | "triggerConfig"> & { messageTemplate?: string | null };
export type Snapshot = RowSnapshot & { id: string };
export type Person = { id: string; clientCompanyId?: string | null };
type Trigger = { viewId?: string; propId?: string; ofPropId?: string; value?: unknown; op?: ">=" | "<="; offsetDays?: number; at?: string };

export type Table = { id: string; workspaceId: string; title: string; props: Prop[]; timeZone: string };

/** A live table of this organisation with its columns as the view engine reads them; null when it is gone or in Trash. */
export async function loadTable(workspaceId: string, tableId: string): Promise<Table | null> {
  const [t] = await db.select({ id: pages.id, title: pages.title, kind: pages.kind, deletedAt: pages.deletedAt }).from(pages).where(and(eq(pages.id, tableId), eq(pages.workspaceId, workspaceId)));
  if (!t || t.deletedAt || t.kind !== "database") return null;
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const props = (await loadProps(db, tableId)).map((p) => (!p.options?.length && hasStates(p.type) ? { ...p, options: defaultOptions(p.type) } : p));
  return { id: t.id, workspaceId, title: t.title, props, timeZone: readWorkspaceSettings(ws?.settings)["workspace.timezone"] ?? DEFAULTS["workspace.timezone"]! };
}

export type Judge = {
  table: Table;
  trigger: Trigger;
  /** A condition that means something else for each person ("me", "my company"). */
  perPerson: boolean;
  /** Does the row, in this state, match the watched view (enters_view) and the rule's own conditions, read by this person? */
  matches(row: Snapshot, person: Person): Promise<boolean>;
  /** With "me" on a person column: the only people who can match this row. Null: anyone may. */
  candidates?: (row: Snapshot) => string[];
};

/** What the rules of one table share while they are judged together (one tick of the outbox). */
export type Shared = { table?: Promise<Table | null>; later?: Promise<Set<string>>; unsettled?: Promise<Set<string>> };

/* Read once for each row state and each person, however many rules ask. Gone with the objects themselves. */
const links = new WeakMap<object, Promise<Record<string, unknown>>>();
const companies = new WeakMap<Person, ReturnType<typeof companyRowId>>();

/** The first "me" on a person column that every match must meet (reached through "and" groups only). */
function meColumn(g: FilterGroup, props: Prop[]): Prop | undefined {
  if (g.op !== "and" && g.children.length > 1) return undefined;
  for (const c of g.children) {
    if ("children" in c) {
      const inner = meColumn(c, props);
      if (inner) return inner;
    } else if ((c.op === "contains" || c.op === "is") && (c.value as { token?: unknown } | null)?.token === "me") {
      const p = props.find((x) => x.id === c.propId);
      if (p && ["person", "created_by", "edited_by"].includes(p.type)) return p;
    }
  }
  return undefined;
}
export type Judged = { judge: Judge; broken?: undefined; wait?: undefined } | { judge?: undefined; /** Why the rule can't work any more. */ broken: string; wait?: undefined } | { judge?: undefined; broken?: undefined; /** Values are still being worked out: nothing can be said yet. */ wait: true };

/** How often rules and rows were judged: tests read it. */
export const judged = { rules: 0, matches: 0 };
const NONE: FilterGroup = { op: "and", children: [] };

/** Every column the rule reads, by id. */
export function ruleColumns(rule: RuleShape, viewFilter: unknown, props: Prop[]): string[] {
  const t = rule.triggerConfig as Trigger;
  const named = new Set(templateFields(rule.messageTemplate ?? ""));
  return [t.propId, t.ofPropId, ...(rule.recipients.personProps ?? []), ...filterColumns(viewFilter, rule.filter), ...props.filter((p) => named.has(p.name)).map((p) => p.id)].filter((x): x is string => Boolean(x));
}

/** Null when the table itself is gone or in Trash: the rule then does nothing until it comes back. */
export async function judgeRule(rule: RuleShape, shared: Shared = {}): Promise<Judged | null> {
  judged.rules++;
  const table = await (shared.table ??= loadTable(rule.workspaceId, rule.tableId));
  if (!table) return null;
  const { props } = table;
  const byId = new Map(props.map((p) => [p.id, p]));
  const trigger = rule.triggerConfig as Trigger;
  const broken = (key: string, values?: Record<string, string>): Judged => ({ broken: say(`alertBroken.${key}`, values) });

  let viewSpec: unknown = null;
  if (rule.triggerKind === "enters_view") {
    const [v] = await db.select().from(databaseViews).where(and(eq(databaseViews.id, trigger.viewId!), eq(databaseViews.databasePageId, table.id)));
    if (!v || (v.ownerId && v.ownerId !== rule.createdBy)) return broken("view");
    viewSpec = v.spec;
  }
  const own = [trigger.propId, trigger.ofPropId].filter((x): x is string => Boolean(x));
  if (rule.triggerKind !== "enters_view" && (!trigger.propId || own.some((id) => !byId.has(id)))) return broken("column");
  if (rule.triggerKind === "date_reached" && byId.get(trigger.propId!)!.type !== "date") return broken("columnChanged");
  if ((rule.recipients.personProps ?? []).some((id) => byId.get(id)?.type !== "person")) return broken("column");
  if (rule.triggerKind === "field_changed_to") {
    const p = byId.get(trigger.propId!)!;
    if (["select", "status", "multi_select"].includes(p.type) && !p.options.some((o) => o.id === trigger.value)) return broken("option", { column: p.name });
  }
  const later = await (shared.later ??= onReadIds(db, table.id, props));
  const onRead = own.find((id) => later.has(id) || later.has(byId.get(id)?.config?.progress?.source ?? ""));
  if (onRead) return broken("onRead", { column: byId.get(onRead)!.name });

  const viewFilter = (viewSpec as { filter?: unknown } | null)?.filter ?? NONE;
  const ruleFilter = (rule.filter ?? NONE) as FilterGroup;
  const problem = await limitProblem({ id: table.id, workspaceId: table.workspaceId }, { ...(viewSpec as object | null), filter: viewFilter }, ruleFilter, props);
  if (problem?.reason === "working") return { wait: true };
  // Also a column the rule reads without filtering on it (its trigger, its message) while its values aren't final.
  const unsettled = await (shared.unsettled ??= unsettledColumns(table.id));
  if (ruleColumns(rule, viewFilter, props).some((id) => unsettled.has(id))) return { wait: true };
  if (problem) return broken(problem.reason === "column_deleted" ? "column" : "filter");

  // For a table rule too: it keeps telling its maker, who may have lost a column since.
  {
    const [creator] = await db.select({ role: users.role }).from(users).where(eq(users.id, rule.createdBy));
    const hidden = await hiddenForAudience(audienceOf(creator?.role), table.workspaceId, table.id);
    if (ruleColumns(rule, viewFilter, props).some((id) => hidden.has(id))) return broken("hidden");
  }

  const spec = viewSpec ? readViewSpec(viewSpec, props) : defaultSpec();
  const computed = computedColumns(props, filterColumns(viewFilter, ruleFilter));
  const conditions: FilterGroup = { op: "and", children: [spec.filter, ruleFilter] };
  const perPerson = /"token":"(me|my_company)"/.test(JSON.stringify([viewFilter, ruleFilter]));

  async function matches(state: Snapshot, person: Person) {
    judged.matches++;
    if (!workedOut(state.computed, computed)) return false;
    // Relation cells are links, read as they are now (plan section 2).
    let read = links.get(state.props);
    if (!read) {
      const copy = { ...state, props: { ...state.props } };
      links.set(state.props, (read = readRelations([copy], props).then(() => copy.props)));
    }
    const row = { ...state, props: await read };
    // "Top level only": a sub-item is never in such a view.
    if (spec.subItems === "top") {
      const parent = parentItemProp(props, table!.id);
      if (parent && (row.props[parent.id] as string[] | undefined)?.length) return false;
    }
    const ctx: ViewCtx = { me: person.id, myCompany: await (companies.get(person) ?? companies.set(person, companyRowId(table!.workspaceId, person.clientCompanyId)).get(person)!), databaseId: table!.id, timeZone: table!.timeZone, weekStart: "monday", now: new Date(), people: new Map(), rowTitles: new Map() };
    if (spec.search.trim()) Object.assign(ctx, await searchNames(table!.workspaceId, [row], props));
    return applyView([row], props, { ...spec, filter: conditions, sorts: [], group: null, subGroup: null, calcs: {}, subItems: "flat" }, ctx).total === 1;
  }
  const me = perPerson ? meColumn(conditions, props) : undefined;
  const candidates =
    me &&
    ((row: Snapshot) => {
      const v = me.type === "created_by" ? row.meta?.createdBy : me.type === "edited_by" ? row.meta?.editedBy : row.props[me.id];
      return (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");
    });
  return { judge: { table, trigger, perPerson, matches, candidates } };
}
