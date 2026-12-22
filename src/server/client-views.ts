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
import { csvCell, BOM } from "@/lib/csv";
import { approvalState, STATE_OPTIONS } from "@/lib/props/more";
import type { Prop, PropOption } from "@/lib/props/types";
import { applyView, type ViewCtx } from "@/lib/views/apply";
import { computedColumns, filterColumns, stampFilter, workedOut } from "@/lib/views/exact";
import { defaultSpec, isGroup, kindOf, NO_VALUE, opsFor, readViewSpec, validateViewSpec, type Condition, type FilterGroup } from "@/lib/views/spec";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { teamIdsOf } from "./meetings/core";
import { getProps } from "./databases";
import { orgSecurity } from "./org-security";
import { hiddenPropIds } from "./hidden-props";
import { AppError, requirePage } from "./pages";
import { recompute, lockRows } from "./table-engine";
import { limitProblem } from "./limit-problem";
import type { CurrentUser } from "./session";
import { loadRows, WEEK_START, workspaceTimeZone } from "./views";

const { viewShares, clientViewScopes, databaseViews, pages, teams, users, clientCompanies, rowLinks } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Field types a client may be shown or filtered on. Left out on purpose: relation, rollup and formula (they can pull values from
 * other tables or rows outside the scope), person, created_by, edited_by, verification, signature, vote (they carry people),
 * files and subtable (other objects, served by URL), button, sla, status_history, unique_id, created_time, edited_time (derived
 * from row metadata). The scope editor greys these out.
 */
export const ALLOWED_TYPES = new Set<string>(["title", "text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "duration", "rating", "progress", "currency", "time", "place", "color", "icon", "barcode", "approval"]);
export const PAGE_SIZE = 100;
export const EXPORT_MAX = 5000;
export const MAX_FIELDS = 60;

export type ScopeInput = { extraFilter: FilterGroup; fieldIds: string[]; companyMode: boolean; allowRowPeek: boolean; allowExport: boolean; allowApproveProp: string | null };
const EMPTY_FILTER: FilterGroup = { op: "and", children: [] };

/** A filter is only safe to scope on when every condition is one the engine really applies: known allowed column, valid operator, a value. */
function strictConditions(g: FilterGroup, props: Prop[]): boolean {
  const byId = new Map(props.map((p) => [p.id, p]));
  return g.children.every((c) => {
    if (isGroup(c)) return strictConditions(c, props);
    const p = byId.get((c as Condition).propId);
    if (!p || !ALLOWED_TYPES.has(p.type) || !opsFor(p).includes(c.op)) return false;
    return NO_VALUE.includes(c.op) || (c.value !== undefined && c.value !== null && c.value !== "");
  });
}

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

export async function shareViewWithClient(user: CurrentUser, viewId: string, who: { userId?: string | null; teamId?: string | null }, scope: ScopeInput, expiresAt?: Date | null) {
  const { view, database } = await requireShareableView(user, viewId);
  await requireClientSharing(user);
  await assertClientPrincipal(user, who);
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick an end date in the future.");
  const props = await getProps(database.id);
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

/** What the scope editor needs: this view's shares with their scopes, the choosable fields and who it can be shared with. */
export async function listClientViewShares(user: CurrentUser, viewId: string) {
  const { database } = await requireShareableView(user, viewId);
  const props = await getProps(database.id);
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
  return {
    fields: props.map((p) => ({ id: p.id, name: p.name, type: p.type, allowed: ALLOWED_TYPES.has(p.type) })),
    filterProps: props.filter((p) => ALLOWED_TYPES.has(p.type)).map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: {}, description: null }) as Prop),
    shares: shares.map((s) => ({ id: s.id, label: s.userName ?? s.teamName ?? "", kind: s.userId ? ("person" as const) : ("group" as const), expiresAt: s.expiresAt?.toISOString() ?? null, scope: { extraFilter: s.scope.extraFilter as FilterGroup, fieldIds: s.scope.fieldIds, companyMode: s.scope.companyMode, allowRowPeek: s.scope.allowRowPeek, allowExport: s.scope.allowExport, allowApproveProp: s.scope.allowApproveProp } })),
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

/** The client's company row, for company mode; null when the company has none (then company mode shows nothing). */
async function companyRowId(user: CurrentUser): Promise<string | null> {
  if (!user.clientCompanyId) return null;
  const [c] = await db.select({ rowId: clientCompanies.rowId }).from(clientCompanies).where(and(eq(clientCompanies.id, user.clientCompanyId), eq(clientCompanies.workspaceId, user.workspaceId)));
  return c?.rowId ?? null;
}

/** Row ids of this table linked, through a relation column to the company's own table, to the client's company row. */
async function companyRowIds(user: CurrentUser, databaseId: string, props: Prop[]): Promise<Set<string>> {
  const rowId = await companyRowId(user);
  if (!rowId) return new Set();
  const [target] = await db.select({ parentId: pages.parentId }).from(pages).where(and(eq(pages.id, rowId), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)));
  if (!target?.parentId) return new Set();
  const rels = props.filter((p) => p.type === "relation" && p.config?.relation?.databaseId === target.parentId).map((p) => p.id);
  if (!rels.length) return new Set();
  const links = await db.select({ from: rowLinks.fromRowId }).from(rowLinks).where(and(inArray(rowLinks.propId, rels), eq(rowLinks.toRowId, rowId)));
  return new Set(links.map((l) => l.from));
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
  if (typeof v !== "object" || v === null) return v ?? null;
  const keys = p.type === "place" ? ["address", "lat", "lng"] : p.type === "currency" ? ["a", "c"] : null;
  return keys && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => keys.includes(k))) : null;
}

/**
 * Every row the client may see, in the view's order, with only the shown fields. The same set backs the list, the totals,
 * row peek, export and approve (a row id from the client is only ever looked up in this set).
 */
async function scopedRows(user: CurrentUser, r: Resolved) {
  const props = await getProps(r.database.id);
  // 7.6 AC-25: a field hidden from clients never shows, even when the scope ticked it (filters may still read it on the server).
  const hidden = await hiddenPropIds(user, r.database.id);
  const fields = props.filter((p) => r.scope.fieldIds.includes(p.id) && ALLOWED_TYPES.has(p.type) && !hidden.has(p.id));
  const none = { props, fields, rows: [] as { id: string; cells: Record<string, unknown> }[], total: 0 };
  // A broken limit (the scope's or the view's own) shows nothing instead of everything.
  const extra = r.scope.extraFilter as FilterGroup;
  if (!fields.length || !strictConditions(extra, props)) return none;
  if (await limitProblem(r.database, r.view.spec, extra, props)) return none;
  const company = r.scope.companyMode ? await companyRowIds(user, r.database.id, props) : null;
  if (company && !company.size) return none;
  let stored = await loadRows(r.database.id, { covers: false });
  if (company) stored = stored.filter((row) => company.has(row.id));
  // The same for values: a row whose filtered column failed or isn't worked out yet isn't shown.
  const computed = computedColumns(props, filterColumns((r.view.spec as { filter?: unknown } | null)?.filter, extra));
  if (computed.length) stored = stored.filter((row) => workedOut(row.computed, computed));
  await readRelations(stored, props);
  const base = readViewSpec(r.view.spec, props);
  // A sort on a column the client can't see would show its order, so only sorts on shown fields stay.
  const shown = new Set(fields.map((f) => f.id));
  const spec = { ...base, sorts: base.sorts.filter((x) => shown.has(x.propId)), filter: { op: "and" as const, children: [base.filter, extra] }, group: null, subGroup: null, calcs: {}, subItems: "flat" as const };
  const ctx: ViewCtx = { me: user.id, databaseId: r.database.id, timeZone: await workspaceTimeZone(user.workspaceId), weekStart: WEEK_START, now: new Date(), people: new Map(), rowTitles: new Map() };
  if (base.search.trim()) Object.assign(ctx, await searchNames(user.workspaceId, stored, props));
  const result = applyView(stored, props, spec, ctx); // the view's saved search narrows their rows too
  const rows = result.groups.flatMap((g) => g.rows).map((row) => ({ id: row.id, cells: Object.fromEntries(fields.map((p) => [p.id, cellOut(p, p.type === "title" ? row.title : row.props[p.id])])) }));
  return { props, fields, rows, total: rows.length };
}

/** The names a saved search matches on, so it finds for a client the rows it finds for staff. Never sent. */
async function searchNames(workspaceId: string, rows: { props: Record<string, unknown> }[], props: Prop[]) {
  const rels = props.filter((p) => p.type === "relation").map((p) => p.id);
  const linked = [...new Set(rows.flatMap((r) => rels.flatMap((id) => (r.props[id] as string[] | undefined) ?? [])))];
  const [people, titles] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, workspaceId)),
    linked.length ? db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, linked))) : [],
  ]);
  return { people: new Map(people.map((u) => [u.id, u.name])), rowTitles: new Map(titles.map((t) => [t.id, t.title])) };
}

/** Relation cells as the linked row ids (all live ones: the filter reads them on the server, the client never gets them). */
async function readRelations(rows: { id: string; props: Record<string, unknown> }[], props: Prop[]) {
  const ids = props.filter((p) => p.type === "relation").map((p) => p.id);
  if (!ids.length || !rows.length) return;
  const links = await db
    .select({ propId: rowLinks.propId, from: rowLinks.fromRowId, to: rowLinks.toRowId })
    .from(rowLinks)
    .innerJoin(pages, eq(pages.id, rowLinks.toRowId))
    .where(and(inArray(rowLinks.propId, ids), inArray(rowLinks.fromRowId, rows.map((r) => r.id)), isNull(pages.deletedAt)));
  const cells = new Map<string, string[]>();
  for (const l of links) (cells.get(`${l.from}:${l.propId}`) ?? cells.set(`${l.from}:${l.propId}`, []).get(`${l.from}:${l.propId}`)!).push(l.to);
  for (const row of rows) for (const id of ids) row.props = { ...row.props, [id]: cells.get(`${row.id}:${id}`) ?? [] };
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

export async function readClientView(user: CurrentUser, viewShareId: string, offset = 0) {
  const r = await resolveClientViewScope(user, viewShareId);
  const s = await scopedRows(user, r);
  const start = Math.max(0, Math.floor(offset));
  return {
    name: r.view.name,
    table: r.database.title,
    fields: s.fields.map((p) => fieldOut(p, s.rows)),
    rows: s.rows.slice(start, start + PAGE_SIZE),
    total: s.total,
    can: { peek: r.scope.allowRowPeek, export: r.scope.allowExport, approveProp: r.scope.allowApproveProp && s.fields.some((f) => f.id === r.scope.allowApproveProp) ? r.scope.allowApproveProp : null },
  };
}

/** One row's shown fields, only when the scope allows a peek and the row is in scope. */
export async function peekClientRow(user: CurrentUser, viewShareId: string, rowId: string) {
  const r = await resolveClientViewScope(user, viewShareId);
  if (!r.scope.allowRowPeek) throw new AppError("FORBIDDEN", "Opening rows isn't turned on for this view.");
  const row = (await scopedRows(user, r)).rows.find((x) => x.id === rowId);
  if (!row) throw new AppError("NOT_FOUND", "That row isn't in this view.");
  return row;
}

/** The scoped rows as CSV, shown fields only, formula-safe cells; refused unless the scope allows export. */
export async function exportClientView(user: CurrentUser, viewShareId: string) {
  const r = await resolveClientViewScope(user, viewShareId);
  if (!r.scope.allowExport) throw new AppError("FORBIDDEN", "Export isn't turned on for this view.");
  const s = await scopedRows(user, r);
  if (s.total > EXPORT_MAX) throw new AppError("LIMIT", `This view has more than ${EXPORT_MAX} rows.`);
  const text = (p: Prop, v: unknown) => {
    const name = (id: unknown) => (p.type === "approval" ? STATE_OPTIONS.approval! : p.options).find((o) => o.id === id)?.name ?? "";
    if (p.type === "approval") return name((v as { state: string }).state);
    if (p.type === "select" || p.type === "status") return name(v);
    if (p.type === "multi_select") return Array.isArray(v) ? v.map(name).join(", ") : "";
    return v;
  };
  const lines = [s.fields.map((p) => p.name), ...s.rows.map((row) => s.fields.map((p) => text(p, row.cells[p.id])))];
  await db.transaction((tx) => writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "client.exported", pageId: r.database.id, targetType: "view", targetId: r.view.id, targetLabel: r.view.name, detail: { rows: s.total } }));
  return BOM + lines.map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const DECISIONS = { approve: "approved", send_back: "changes" } as const;
export type Decision = keyof typeof DECISIONS;

/** Approve or send back one row. Only the scope's Approval column is written, only for a row in scope, only if the move is allowed. */
export async function approveClientRow(user: CurrentUser, viewShareId: string, rowId: string, decision: Decision, comment = "") {
  const r = await resolveClientViewScope(user, viewShareId);
  const propId = r.scope.allowApproveProp;
  if (!propId) throw new AppError("FORBIDDEN", "Approving isn't turned on for this view.");
  if (!(decision in DECISIONS)) throw new AppError("VALIDATION", "Choose approve or send back.");
  const s = await scopedRows(user, r);
  const prop = s.props.find((p) => p.id === propId);
  if (!prop || prop.type !== "approval" || !s.fields.some((f) => f.id === propId)) throw new AppError("FORBIDDEN", "Approving isn't available for this view.");
  if (!s.rows.some((x) => x.id === rowId)) throw new AppError("NOT_FOUND", "That row isn't in this view.");
  const state = DECISIONS[decision];
  const note = comment.trim().slice(0, 1000);
  await db.transaction(async (tx: Tx) => {
    await lockRows(tx, r.database.workspaceId); // before the row is locked (the rule at lockRows)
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
