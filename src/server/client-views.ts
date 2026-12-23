import "server-only";
/*
 * 7.6 phase 9 (AC-10, AC-23, AC-7): a table view shared with a client, read only. A client never opens the table or its rows
 * through pages; every read here goes through resolveClientViewScope and then through one function, scopedRows, so the rules live
 * in one place:
 *   rows = the view's own filter AND the scope's extra filter AND (company mode) rows linked to the client's own company;
 *   fields = the scope's field_ids, limited to ALLOWED_TYPES (nothing that can carry data from another table or person);
 *   totals = counted over those rows only.
 * Filtering reuses the 7.2 filter engine (applyView), not a second one. Nothing here reuses pageAccess for rows.
 */
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { canShareWithClients } from "@/lib/org-security";
import { toCsv } from "@/lib/csv";
import { approvalState, progressConfig, progressOf, STATE_OPTIONS } from "@/lib/props/more";
import { REGISTRY, textOf } from "@/lib/props/registry";
import { titleFor, titleParts } from "@/lib/title";
import type { Prop, PropOption } from "@/lib/props/types";
import { applyView, type ViewCtx } from "@/lib/views/apply";
import { computedColumns, filterColumns, stampFilter, workedOut } from "@/lib/views/exact";
import { defaultSpec, readViewSpec, validateViewSpec, type FilterGroup } from "@/lib/views/spec";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { teamIdsOf } from "./meetings/core";
import { getProps } from "./databases";
import { orgSecurity } from "./org-security";
import { hasHiddenPart, hiddenPropIds, mergeFilter, pruneHidden } from "./hidden-props";
import { AppError, requirePage } from "./pages";
import { ALLOWED_TYPES, companyRowIds, readRelations, searchNames, strictConditions } from "./row-match";
import { recompute, lockRows, filterPropIds } from "./table-engine";
import { limitProblem } from "./limit-problem";
import type { CurrentUser } from "./session";
import { GONE_COLUMN, loadRows, WEEK_START, workspaceTimeZone } from "./views";
import { expiryDay } from "../lib/access";

const { viewShares, clientViewScopes, databaseViews, pages, teams, users, clientCompanies } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export { ALLOWED_TYPES };
export const PAGE_SIZE = 100;
export const EXPORT_MAX = 5000;
export const MAX_FIELDS = 60;

export type ScopeInput = { extraFilter: FilterGroup; fieldIds: string[]; companyMode: boolean; allowRowPeek: boolean; allowExport: boolean; allowApproveProp: string | null };
const EMPTY_FILTER: FilterGroup = { op: "and", children: [] };

/** Checks a filter on write: 7.2 shape, depth and count limits, then the strict rule above. Throws AppError. */
export function cleanExtraFilter(raw: unknown, props: Prop[]): FilterGroup {
  let f: FilterGroup;
  try {
    f = validateViewSpec({ ...defaultSpec(), filter: raw ?? EMPTY_FILTER }, props).filter;
  } catch (e) {
    throw new AppError("VALIDATION", (e as { issues?: { message: string }[] }).issues?.[0]?.message ?? "That filter isn't valid.");
  }
  if (!strictConditions(f, props)) throw new AppError("VALIDATION", "Every filter condition needs a visible column type, a valid operator and a value.");
  return f;
}

function cleanScope(input: ScopeInput, props: Prop[], stored?: unknown): ScopeInput {
  const byId = new Map(props.map((p) => [p.id, p]));
  const fieldIds = [...new Set(input.fieldIds)];
  if (!fieldIds.length) throw new AppError("VALIDATION", "Pick at least one field to show.");
  if (fieldIds.length > MAX_FIELDS) throw new AppError("VALIDATION", "Too many fields.");
  for (const id of fieldIds) {
    const p = byId.get(id);
    if (!p) throw new AppError("VALIDATION", "A chosen field no longer exists.");
    if (!ALLOWED_TYPES.has(p.type)) throw new AppError("VALIDATION", `${p.name} can't be shown to a client.`);
    const source = hiddenSource(p, props, new Set(fieldIds));
    if (source) throw new AppError("VALIDATION", `${p.name} is worked out from ${source.name}, so clients can only see it when ${source.name} is shown too.`);
  }
  const approve = input.allowApproveProp;
  if (approve) {
    const p = byId.get(approve);
    if (!p || p.type !== "approval") throw new AppError("VALIDATION", "Approval needs an Approval column.");
    if (!fieldIds.includes(approve)) throw new AppError("VALIDATION", "Show the Approval column to let clients approve.");
  }
  return { extraFilter: stampFilter(cleanExtraFilter(input.extraFilter, props), stored, props), fieldIds, companyMode: Boolean(input.companyMode), allowRowPeek: Boolean(input.allowRowPeek), allowExport: Boolean(input.allowExport), allowApproveProp: approve ?? null };
}

/* ---------- sharing (members) ---------- */

/**
 * 7.6 AC-25: the columns a sharer may not reach through a client: those hidden from them, and a progress column that reads
 * one. Owners and admins: none.
 */
async function hiddenFromSharer(user: CurrentUser, databaseId: string, props: Prop[]): Promise<Set<string>> {
  const hidden = await hiddenPropIds(user, databaseId);
  if (!hidden.size) return hidden;
  return new Set([...hidden, ...props.filter((p) => p.type === "progress" && hidden.has(p.config?.progress?.source ?? "")).map((p) => p.id)]);
}

/** Refuses what the sharer's own screen never offered: a shown column, a condition or an approval on a hidden one. */
function refuseHiddenScope(scope: Partial<ScopeInput>, hidden: Set<string>) {
  const ids = [...(scope.fieldIds ?? []), ...filterPropIds(scope.extraFilter), ...(scope.allowApproveProp ? [scope.allowApproveProp] : [])];
  if (ids.some((id) => hidden.has(id))) throw new AppError("NOT_FOUND", GONE_COLUMN);
}

type Pruned = Parameters<typeof pruneHidden>[0];
/** A stored extra filter in the shape a sent one has, so an unchanged group can be told. */
const storedFilter = (raw: unknown, props: Prop[]) => readViewSpec({ filter: raw }, props).filter as unknown as Pruned;

/**
 * The sharer's change on top of what is stored: what they can't see stays (shown columns, conditions, the approval), and
 * nothing they change shows the client a row the stored hidden conditions kept out (mergeFilter).
 */
function keepUnseen(cur: typeof clientViewScopes.$inferSelect, patch: Partial<ScopeInput>, hidden: Set<string>, props: Prop[]): Partial<ScopeInput> {
  if (!hidden.size) return patch;
  const out = { ...patch };
  if (patch.fieldIds) out.fieldIds = [...patch.fieldIds, ...cur.fieldIds.filter((id) => hidden.has(id) && props.some((p) => p.id === id))];
  if (patch.extraFilter && filterPropIds(cur.extraFilter).some((id) => hidden.has(id))) {
    const stored = storedFilter(cur.extraFilter, props);
    const next = patch.extraFilter as unknown as Pruned;
    out.extraFilter = mergeFilter(stored, next, hidden) as unknown as FilterGroup;
  }
  if (patch.allowApproveProp === null && cur.allowApproveProp && hidden.has(cur.allowApproveProp)) out.allowApproveProp = cur.allowApproveProp;
  return out;
}

/** The table behind a saved shared view, for someone who has Full access to it. */
async function requireShareableView(user: CurrentUser, viewId: string) {
  if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't share views.");
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, viewId));
  if (!view || view.ownerId) throw new AppError("NOT_FOUND", "That view no longer exists.");
  const database = await requirePage(user, view.databasePageId, "full");
  if (database.kind !== "database" || database.deletedAt || database.workspaceId !== user.workspaceId) throw new AppError("NOT_FOUND", "That table no longer exists.");
  return { view, database };
}

/** The share and its scope, for a member managing it. */
async function requireManagedShare(user: CurrentUser, viewShareId: string) {
  const [share] = await db.select().from(viewShares).where(and(eq(viewShares.id, viewShareId), eq(viewShares.workspaceId, user.workspaceId)));
  if (!share) throw new AppError("NOT_FOUND", "That share no longer exists.");
  const { view, database } = await requireShareableView(user, share.viewId);
  return { share, view, database };
}

/** Who a view may be shared with: a client (guest with a company) of this workspace, or a clients team. */
async function assertClientPrincipal(user: CurrentUser, p: { userId?: string | null; teamId?: string | null }) {
  if (Boolean(p.userId) === Boolean(p.teamId)) throw new AppError("VALIDATION", "Pick one person or one group.");
  if (p.userId) {
    const [u] = await db.select({ role: users.role, active: users.active }).from(users).where(and(eq(users.id, p.userId), eq(users.workspaceId, user.workspaceId)));
    if (!u || !u.active || !isClient(u)) throw new AppError("VALIDATION", "Views can only be shared with clients.");
  } else {
    const [t] = await db.select({ kind: teams.kind }).from(teams).where(and(eq(teams.id, p.teamId!), eq(teams.workspaceId, user.workspaceId)));
    if (!t || t.kind !== "clients") throw new AppError("VALIDATION", "Views can only be shared with a clients group.");
  }
}

/** Sharing a view with clients follows the same policy as sharing a page (Settings ▸ Security). */
async function requireClientSharing(user: CurrentUser) {
  if (!canShareWithClients(await orgSecurity(user.workspaceId), user.role)) throw new AppError("FORBIDDEN", "Your organisation doesn't let you share with guests (Settings ▸ Security).");
}

/**
 * 7.6 AC-10: when neither the view nor the share narrows the rows, how many the client would see (the dialog asks once more);
 * otherwise null.
 */
export async function rowsAllShown(user: CurrentUser, viewId: string, scope: ScopeInput): Promise<number | null> {
  const { view, database } = await requireShareableView(user, viewId);
  const conditions = (g: unknown): boolean => {
    const node = g as { children?: unknown[]; propId?: string } | null | undefined;
    return node?.children ? node.children.some(conditions) : Boolean(node?.propId);
  };
  if (scope.companyMode || conditions(scope.extraFilter) || conditions((view.spec as { filter?: unknown } | null)?.filter)) return null;
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt)));
  return n;
}

export async function shareViewWithClient(user: CurrentUser, viewId: string, who: { userId?: string | null; teamId?: string | null }, scope: ScopeInput, expiresAt?: Date | null) {
  const { view, database } = await requireShareableView(user, viewId);
  await requireClientSharing(user);
  await assertClientPrincipal(user, who);
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick an end date in the future.");
  const props = await getProps(database.id);
  refuseHiddenScope(scope, await hiddenFromSharer(user, database.id, props));
  const clean = cleanScope(scope, props);
  return db.transaction(async (tx) => {
    const [dupe] = await tx.select({ id: viewShares.id }).from(viewShares).where(and(eq(viewShares.viewId, view.id), who.userId ? eq(viewShares.userId, who.userId) : eq(viewShares.teamId, who.teamId!)));
    if (dupe) throw new AppError("CONFLICT", "This view is already shared with them. Change its scope instead.");
    const [share] = await tx.insert(viewShares).values({ workspaceId: user.workspaceId, viewId: view.id, userId: who.userId ?? null, teamId: who.teamId ?? null, createdBy: user.id, expiresAt: expiresAt ?? null }).returning({ id: viewShares.id });
    await tx.insert(clientViewScopes).values({ viewShareId: share.id, ...clean, createdBy: user.id });
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "view.shared", pageId: database.id, targetType: "view", targetId: view.id, targetLabel: view.name, detail: { principal: who.userId ? "person" : "group", fields: clean.fieldIds.length, companyMode: clean.companyMode } });
    return share.id;
  });
}

export async function updateClientViewScope(user: CurrentUser, viewShareId: string, patch: Partial<ScopeInput> & { expiresAt?: Date | null }) {
  const { share, view, database } = await requireManagedShare(user, viewShareId);
  await requireClientSharing(user);
  if (patch.expiresAt && patch.expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick an end date in the future.");
  await db.transaction(async (tx) => {
    // Locked, and the columns read after it: a retype stamps this row too, and neither may undo the other.
    const [cur] = await tx.select().from(clientViewScopes).where(eq(clientViewScopes.viewShareId, share.id)).for("update");
    if (!cur) throw new AppError("NOT_FOUND", "That share has no scope.");
    const props = await getProps(database.id);
    const hidden = await hiddenFromSharer(user, database.id, props);
    refuseHiddenScope(patch, hidden);
    patch = keepUnseen(cur, patch, hidden, props);
    const clean = cleanScope({ extraFilter: patch.extraFilter ?? (cur.extraFilter as FilterGroup), fieldIds: patch.fieldIds ?? cur.fieldIds, companyMode: patch.companyMode ?? cur.companyMode, allowRowPeek: patch.allowRowPeek ?? cur.allowRowPeek, allowExport: patch.allowExport ?? cur.allowExport, allowApproveProp: patch.allowApproveProp === undefined ? cur.allowApproveProp : patch.allowApproveProp }, props, cur.extraFilter);
    await tx.update(clientViewScopes).set({ ...clean, updatedAt: new Date() }).where(eq(clientViewScopes.id, cur.id));
    if (patch.expiresAt !== undefined) await tx.update(viewShares).set({ expiresAt: patch.expiresAt }).where(eq(viewShares.id, share.id));
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "view.scope_changed", pageId: database.id, targetType: "view", targetId: view.id, targetLabel: view.name, detail: { fields: clean.fieldIds.length, companyMode: clean.companyMode, export: clean.allowExport, peek: clean.allowRowPeek, approve: Boolean(clean.allowApproveProp) } });
  });
}

export async function removeClientViewShare(user: CurrentUser, viewShareId: string) {
  const { share, view, database } = await requireManagedShare(user, viewShareId);
  await db.transaction(async (tx) => {
    await tx.delete(viewShares).where(eq(viewShares.id, share.id));
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "view.unshared", pageId: database.id, targetType: "view", targetId: view.id, targetLabel: view.name });
  });
}

/** When a view share ends now, so saving the day it already has doesn't move it. */
export async function viewShareExpiry(workspaceId: string, viewShareId: string): Promise<Date | null> {
  const [s] = await db.select({ expiresAt: viewShares.expiresAt }).from(viewShares).where(and(eq(viewShares.id, viewShareId), eq(viewShares.workspaceId, workspaceId)));
  return s?.expiresAt ?? null;
}

/** What the scope editor needs: this view's shares with their scopes, the choosable fields and who it can be shared with. */
export async function listClientViewShares(user: CurrentUser, viewId: string) {
  const { database } = await requireShareableView(user, viewId);
  const every = await getProps(database.id);
  // 7.6 AC-25: a column hidden from the person is not named, in the lists or in what an owner stored on a share.
  const hidden = await hiddenFromSharer(user, database.id, every);
  const props = every.filter((p) => !hidden.has(p.id));
  const seenFilter = (raw: unknown) => (hidden.size ? (pruneHidden(storedFilter(raw, every), hidden) as unknown as FilterGroup) : (raw as FilterGroup));
  const shares = await db
    .select({ id: viewShares.id, userId: viewShares.userId, teamId: viewShares.teamId, expiresAt: viewShares.expiresAt, userName: users.name, teamName: teams.name, scope: clientViewScopes })
    .from(viewShares)
    .innerJoin(clientViewScopes, eq(clientViewScopes.viewShareId, viewShares.id))
    .leftJoin(users, eq(users.id, viewShares.userId))
    .leftJoin(teams, eq(teams.id, viewShares.teamId))
    .where(and(eq(viewShares.viewId, viewId), eq(viewShares.workspaceId, user.workspaceId)));
  const [clients, groups] = await Promise.all([
    db.select({ id: users.id, name: users.name, company: clientCompanies.name }).from(users).leftJoin(clientCompanies, eq(clientCompanies.id, users.clientCompanyId)).where(and(eq(users.workspaceId, user.workspaceId), eq(users.role, "guest"), eq(users.active, true))),
    db.select({ id: teams.id, name: teams.name }).from(teams).where(and(eq(teams.workspaceId, user.workspaceId), eq(teams.kind, "clients"))),
  ]);
  const zone = await workspaceTimeZone(user.workspaceId);
  return {
    today: new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date()),
    fields: props.map((p) => ({ id: p.id, name: p.name, type: p.type, allowed: ALLOWED_TYPES.has(p.type) })),
    filterProps: props.filter((p) => ALLOWED_TYPES.has(p.type)).map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: {}, description: null }) as Prop),
    shares: shares.map((s) => ({ id: s.id, label: s.userName ?? s.teamName ?? "", kind: s.userId ? ("person" as const) : ("group" as const), expiresOn: s.expiresAt ? expiryDay(s.expiresAt, zone) : null, hiddenFilter: hasHiddenPart(s.scope.extraFilter, hidden), scope: { extraFilter: seenFilter(s.scope.extraFilter), fieldIds: s.scope.fieldIds.filter((id) => !hidden.has(id)), companyMode: s.scope.companyMode, allowRowPeek: s.scope.allowRowPeek, allowExport: s.scope.allowExport, allowApproveProp: s.scope.allowApproveProp && hidden.has(s.scope.allowApproveProp) ? null : s.scope.allowApproveProp } })),
    clients,
    groups,
  };
}

/* ---------- reading (clients) ---------- */

const GONE = () => new AppError("NOT_FOUND", "This view isn't shared with you.");

/**
 * The one door for a client: their live share of a saved view, its scope and the table. Anything else (not a client, someone
 * else's share, an expired share, another workspace, a trashed table) is the same NOT_FOUND, so nothing says what exists.
 */
export async function resolveClientViewScope(user: CurrentUser, viewShareId: string) {
  if (!isClient(user)) throw GONE();
  const teamIds = await teamIdsOf(user.id); // clients groups only, for a guest
  const [row] = await db
    .select({ share: viewShares, scope: clientViewScopes, view: databaseViews, database: { id: pages.id, title: pages.title, workspaceId: pages.workspaceId, deletedAt: pages.deletedAt, kind: pages.kind } })
    .from(viewShares)
    .innerJoin(clientViewScopes, eq(clientViewScopes.viewShareId, viewShares.id))
    .innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId))
    .innerJoin(pages, eq(pages.id, databaseViews.databasePageId))
    .where(
      and(
        eq(viewShares.id, viewShareId),
        eq(viewShares.workspaceId, user.workspaceId),
        eq(pages.workspaceId, user.workspaceId),
        or(isNull(viewShares.expiresAt), gt(viewShares.expiresAt, new Date())),
        or(eq(viewShares.userId, user.id), teamIds.length ? inArray(viewShares.teamId, teamIds) : sql`false`),
      ),
    );
  if (!row || row.database.deletedAt || row.database.kind !== "database" || row.view.ownerId) throw GONE();
  return row;
}

type Resolved = Awaited<ReturnType<typeof resolveClientViewScope>>;

/**
 * 7.6 AC-13 with AC-25: whether the client's view would tell the previewer something of a column hidden from them: a column
 * it shows, a condition of the view or the share, the view's saved search (it looks in every column) or the company rule.
 */
export async function previewTellsHidden(previewer: CurrentUser, r: Resolved, shownIds: string[]): Promise<boolean> {
  const props = await getProps(r.database.id);
  const hidden = await hiddenFromSharer(previewer, r.database.id, props);
  if (!hidden.size) return false;
  const read = [...shownIds, ...filterPropIds((r.view.spec as { filter?: unknown } | null)?.filter), ...filterPropIds(r.scope.extraFilter)];
  // A title made from other columns carries them into any condition on it.
  const madeFromHidden = titleParts(props).some((id) => hidden.has(id)) && read.some((id) => !shownIds.includes(id) && props.find((p) => p.id === id)?.type === "title");
  return (
    madeFromHidden ||
    read.some((id) => hidden.has(id)) ||
    Boolean(readViewSpec(r.view.spec, props).search.trim()) ||
    (r.scope.companyMode && props.some((p) => p.type === "relation" && hidden.has(p.id)))
  );
}

/**
 * What a client may see of one cell. Only the parts listed here leave the server: approvals show the state only (no
 * approver, no comment), and anything that isn't the column's own shape (a leftover of another type) is nothing.
 */
function cellOut(p: Prop, v: unknown): unknown {
  if (p.type === "approval") return { state: approvalState(v) };
  const isOption = (x: unknown) => p.options.some((o) => o.id === x);
  if (p.type === "select" || p.type === "status") return isOption(v) ? v : null;
  if (p.type === "multi_select") return Array.isArray(v) ? v.filter(isOption) : null;
  // A place gives its address only: never its coordinates or who set it.
  if (p.type === "place") return typeof (v as { address?: unknown } | null)?.address === "string" ? (v as { address: string }).address : typeof v === "string" ? v : null;
  // Sent as the text staff read (R35-8): rupees, percent, hh:mm, a readable date.
  if (p.type === "currency") return textOf(p, v) || null;
  if (v === null || v === undefined || typeof v === "object") return null;
  return AS_TEXT.has(p.type) ? textOf(p, v, { now: new Date() }) || null : v;
}
const AS_TEXT = new Set<Prop["type"]>(["number", "date", "duration", "progress", "rating", "time"]);

/** One cell of the client's CSV: what the staff table's "Export CSV" writes for the column (its stored, plain value). */
function cellFile(p: Prop, v: unknown): string {
  const shown = cellOut(p, v);
  if (shown === null) return "";
  if (p.type === "place") return shown as string;
  return REGISTRY[p.type].csvOut(p, p.type === "multi_select" ? shown : v);
}

/** The column a progress column reads, when the client isn't shown it: then they aren't shown the progress either. */
function hiddenSource(p: Prop, props: Prop[], shown: Set<string>): Prop | undefined {
  const source = p.type === "progress" ? p.config?.progress?.source : undefined;
  return source && !shown.has(source) ? (props.find((x) => x.id === source) ?? p) : undefined;
}

/**
 * Every row the client may see, in the view's order, with only the shown fields. The same set backs the list, the totals,
 * row peek, export and approve (a row id from the client is only ever looked up in this set).
 */
async function scopedRows(user: CurrentUser, r: Resolved) {
  const props = await getProps(r.database.id);
  // 7.6 AC-25: a field hidden from clients never shows, even when the scope ticked it (filters may still read it on the server).
  const hidden = await hiddenPropIds(user, r.database.id);
  const ticked = props.filter((p) => r.scope.fieldIds.includes(p.id) && ALLOWED_TYPES.has(p.type) && !hidden.has(p.id));
  const fields = ticked.filter((p) => !hiddenSource(p, props, new Set(ticked.map((f) => f.id))));
  const none = { props, fields, rows: [] as { id: string; cells: Record<string, unknown>; file: string[] }[], total: 0 };
  // A broken limit (the scope's or the view's own) shows nothing instead of everything.
  const extra = r.scope.extraFilter as FilterGroup;
  if (!fields.length || !strictConditions(extra, props)) return none;
  if (await limitProblem(r.database, r.view.spec, extra, props)) return none;
  const company = r.scope.companyMode ? await companyRowIds(user.workspaceId, user.clientCompanyId, props) : null;
  if (company && !company.size) return none;
  const stored = await loadRows(r.database.id, { covers: false });
  // The same for values: a row whose filtered column failed or isn't worked out yet isn't shown.
  const computed = computedColumns(props, filterColumns((r.view.spec as { filter?: unknown } | null)?.filter, extra));
  await readRelations(stored, props);
  const base = readViewSpec(r.view.spec, props);
  // A sort on a column the client can't see would show its order, so only sorts on shown fields stay.
  const shown = new Set(fields.map((f) => f.id));
  // A title made partly from columns they can't see is made again for them, and its order would show those parts.
  const titled = (row: Parameters<typeof titleFor>[0]) => titleFor(row, props, (id) => shown.has(id));
  const whole = titleParts(props).every((id) => shown.has(id));
  const sortable = (id: string) => {
    const p = fields.find((f) => f.id === id);
    return p !== undefined && (whole || p.type !== "title");
  };
  const spec = { ...base, sorts: base.sorts.filter((x) => sortable(x.propId)), filter: { op: "and" as const, children: [base.filter, extra] }, group: null, subGroup: null, calcs: {}, subItems: base.subItems === "top" ? ("top" as const) : ("flat" as const) };
  const ctx: ViewCtx = { me: user.id, databaseId: r.database.id, timeZone: await workspaceTimeZone(user.workspaceId), weekStart: WEEK_START, now: new Date(), people: new Map(), rowTitles: new Map() };
  if (base.search.trim()) Object.assign(ctx, await searchNames(user.workspaceId, stored, props));
  const result = applyView(stored, props, spec, ctx); // the view's saved search narrows their rows too
  // The company and unworked rows go after the engine ran, so "top level only" sees parents as staff see them.
  // `file`: the CSV's cells, in the fields' order. It stays on the server.
  const rows = result.groups.flatMap((g) => g.rows).filter((row) => (!company || company.has(row.id)) && workedOut(row.computed, computed)).map((row) => {
    const values = fields.map((p) => (p.type === "title" ? titled(row) : p.type === "progress" ? progressOf(row, p.id, progressConfig(p.config)) : row.props[p.id]));
    return { id: row.id, cells: Object.fromEntries(fields.map((p, i) => [p.id, cellOut(p, values[i])])), file: fields.map((p, i) => cellFile(p, values[i])) };
  });
  return { props, fields, rows, total: rows.length };
}

/**
 * One column as the client gets it. Options: only those their own rows use (the rest can name other clients), and only
 * id and name (the stored option also says who made it).
 */
function fieldOut(p: Prop, rows: { cells: Record<string, unknown> }[]) {
  const all = p.type === "approval" ? STATE_OPTIONS.approval! : ["select", "multi_select", "status"].includes(p.type) ? p.options : [];
  const used = new Set(all.length ? rows.flatMap((r) => [r.cells[p.id]].flat()).map((v) => (p.type === "approval" ? (v as { state: string }).state : v)) : []);
  return { id: p.id, name: p.name, type: p.type, options: all.filter((o) => used.has(o.id)).map((o): Pick<PropOption, "id" | "name"> => ({ id: o.id, name: o.name })) };
}

/**
 * A client's read sees one moment: the share, the columns, the check of its conditions, the links and the rows. Otherwise a
 * column retyped between the check and the rows would show every row once. (Every `db` call inside uses the transaction.)
 */
const atOneMoment = <T>(read: () => Promise<T>) => db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });

export async function readClientView(user: CurrentUser, viewShareId: string, offset = 0) {
  const { r, s } = await atOneMoment(async () => {
    const r = await resolveClientViewScope(user, viewShareId);
    return { r, s: await scopedRows(user, r) };
  });
  const start = Math.max(0, Math.floor(offset));
  return {
    name: r.view.name,
    table: r.database.title,
    fields: s.fields.map((p) => fieldOut(p, s.rows)),
    rows: s.rows.slice(start, start + PAGE_SIZE).map(({ id, cells }) => ({ id, cells })),
    total: s.total,
    can: { peek: r.scope.allowRowPeek, export: r.scope.allowExport, approveProp: r.scope.allowApproveProp && s.fields.some((f) => f.id === r.scope.allowApproveProp) ? r.scope.allowApproveProp : null },
  };
}

/** One row's shown fields, only when the scope allows a peek and the row is in scope. */
export async function peekClientRow(user: CurrentUser, viewShareId: string, rowId: string) {
  const row = await atOneMoment(async () => {
    const r = await resolveClientViewScope(user, viewShareId);
    if (!r.scope.allowRowPeek) throw new AppError("FORBIDDEN", "Opening rows isn't turned on for this view.");
    return (await scopedRows(user, r)).rows.find((x) => x.id === rowId);
  });
  if (!row) throw new AppError("NOT_FOUND", "That row isn't in this view.");
  return { id: row.id, cells: row.cells };
}

/** The scoped rows as CSV, shown fields only, formula-safe cells; refused unless the scope allows export. */
export async function exportClientView(user: CurrentUser, viewShareId: string) {
  const { r, s } = await atOneMoment(async () => {
    const r = await resolveClientViewScope(user, viewShareId);
    if (!r.scope.allowExport) throw new AppError("FORBIDDEN", "Export isn't turned on for this view.");
    return { r, s: await scopedRows(user, r) };
  });
  if (s.total > EXPORT_MAX) throw new AppError("LIMIT", `This view has more than ${EXPORT_MAX} rows.`);
  await db.transaction((tx) => writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "client.exported", pageId: r.database.id, targetType: "view", targetId: r.view.id, targetLabel: r.view.name, detail: { rows: s.total } }));
  return toCsv([s.fields.map((p) => p.name), ...s.rows.map((row) => row.file)]);
}

const DECISIONS = { approve: "approved", send_back: "changes" } as const;
export type Decision = keyof typeof DECISIONS;

/** Approve or send back one row. Only the scope's Approval column is written, only for a row in scope, only if the move is allowed. */
export async function approveClientRow(user: CurrentUser, viewShareId: string, rowId: string, decision: Decision, comment = "") {
  if (!(decision in DECISIONS)) throw new AppError("VALIDATION", "Choose approve or send back.");
  const state = DECISIONS[decision];
  const note = comment.trim().slice(0, 1000);
  await db.transaction(async (tx: Tx) => {
    // Before the row is locked (the rule at lockRows), and before the view is judged: no writer can move the row out after.
    await lockRows(tx, user.workspaceId);
    const r = await resolveClientViewScope(user, viewShareId);
    const propId = r.scope.allowApproveProp;
    if (!propId) throw new AppError("FORBIDDEN", "Approving isn't turned on for this view.");
    const s = await scopedRows(user, r);
    const prop = s.props.find((p) => p.id === propId);
    if (!prop || prop.type !== "approval" || !s.fields.some((f) => f.id === propId)) throw new AppError("FORBIDDEN", "Approving isn't available for this view.");
    if (!s.rows.some((x) => x.id === rowId)) throw new AppError("NOT_FOUND", "That row isn't in this view.");
    const [row] = await tx.select({ id: pages.id, title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.id, rowId), eq(pages.parentId, r.database.id), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt))).for("update");
    if (!row) throw new AppError("NOT_FOUND", "That row isn't in this view.");
    const before = approvalState((row.props as Record<string, unknown> | null)?.[propId]);
    // pending or changes -> approved or changes; approved -> changes; rejected stays with the firm.
    if (before === "rejected" || before === state) throw new AppError("CONFLICT", "That row can't be moved from its current state.");
    const value = { state, by: user.id, at: new Date().toISOString(), ...(note ? { comment: note } : {}) };
    await tx.update(pages).set({ props: sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${propId}::text, ${JSON.stringify(value)}::jsonb)`, lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() }).where(eq(pages.id, rowId));
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: decision === "approve" ? "client.approved" : "client.sent_back", pageId: rowId, targetType: "row", targetId: rowId, targetLabel: row.title, detail: { propId, from: before, to: state, ...(note ? { comment: note } : {}) } });
    await recompute(tx, { id: r.database.id, workspaceId: r.database.workspaceId }, [rowId], [propId]);
  });
  return { state };
}
