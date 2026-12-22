/*
 * 7.6 AC-25: fields hidden from guests and clients, or from the Member role. Owners and admins always see everything.
 * One function says which properties a person can't see; every reader of row data takes them out before anything
 * leaves the server. A formula or rollup that reads a hidden property is hidden too (hiddenClosure), so a value
 * can't come back through a calculation. No server-only import: the collab process (calendar push) loads this too. A table with nothing hidden costs one indexed existence check.
 */
import { sql } from "drizzle-orm";
import { canManageOrg, type OrgRole } from "../lib/org";
import { db } from "./db";
import { crossReads, filterPropIds } from "./table-engine";

export type { Audience } from "../lib/hidden-audience";
import type { Audience } from "../lib/hidden-audience";
export const AUDIENCES = ["guest", "member"] as const satisfies readonly Audience[];

/** Which audience a role belongs to: null for owners and admins (never hidden), guests (and clients) for guests, everyone else members. */
export const audienceOf = (role: OrgRole | null | undefined): Audience | null => (canManageOrg(role) ? null : role === "guest" ? "guest" : "member");

type Cand = { id: string; databaseId: string; type: string; config: Record<string, unknown> | null; hidden: boolean };
type FormulaCfg = { deps?: string[]; ast?: unknown; error?: unknown };
type RollupCfg = { relationPropId?: string; targetPropId?: string; filter?: unknown };

/** Property ids a formula or rollup column reads: its same-table deps, the columns it reads through a relation, a rollup's relation, target and filter. */
export function readsOf(type: string, config: Record<string, unknown> | null | undefined): string[] {
  if (type === "formula") {
    const f = (config?.formula ?? {}) as FormulaCfg;
    return [...(f.deps ?? []), ...crossReads(f.ast).flatMap(([rel, id]) => [rel, id])];
  }
  if (type === "rollup") {
    const r = (config?.rollup ?? {}) as RollupCfg;
    return [r.relationPropId, r.targetPropId, ...filterPropIds(r.filter)].filter((x): x is string => typeof x === "string");
  }
  return [];
}

/** The directly hidden ids plus every formula and rollup that reads one (any table, repeated until nothing new is caught). */
export function hiddenClosure(props: Cand[]): Set<string> {
  const hidden = new Set(props.filter((p) => p.hidden).map((p) => p.id));
  const reads = new Map<string, string[]>();
  for (const p of props) if (p.type === "formula" || p.type === "rollup") reads.set(p.id, readsOf(p.type, p.config));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, deps] of reads) if (!hidden.has(id) && deps.some((d) => hidden.has(d))) (hidden.add(id), (grew = true));
  }
  return hidden;
}

const none = new Set<string>();

/** Property ids hidden from an audience in a workspace, directly or through a formula or rollup. */
export async function hiddenForAudience(audience: Audience | null, workspaceId: string, databaseId?: string): Promise<Set<string>> {
  if (!audience) return none;
  const [any] = await db.execute<{ one: number }>(sql`
    select 1 as one from database_props p join pages d on d.id = p.database_page_id
    where d.workspace_id = ${workspaceId} and ${audience} = any(p.hidden_from) limit 1`);
  if (!any) return none;
  const rows = await db.execute<{ id: string; database_page_id: string; type: string; config: Record<string, unknown> | null; hidden: boolean }>(sql`
    select p.id, p.database_page_id, p.type, p.config, (${audience} = any(p.hidden_from)) as hidden
    from database_props p join pages d on d.id = p.database_page_id
    where d.workspace_id = ${workspaceId} and (${audience} = any(p.hidden_from) or p.type in ('formula', 'rollup'))`);
  const list = [...rows].map((r) => ({ id: r.id, databaseId: r.database_page_id, type: r.type, config: r.config, hidden: r.hidden }));
  const all = hiddenClosure(list);
  return databaseId ? new Set(list.filter((p) => p.databaseId === databaseId && all.has(p.id)).map((p) => p.id)) : all;
}

/** The property ids `user` can't see (in one table when `databaseId` is given, else the whole workspace). Empty for owners and admins. */
export const hiddenPropIds = (user: { workspaceId: string; role: OrgRole }, databaseId?: string) => hiddenForAudience(audienceOf(user.role), user.workspaceId, databaseId);

/** Columns without the hidden ones (the same array when nothing is hidden). */
export const withoutHidden = <P extends { id: string }>(props: P[], hidden: Set<string>): P[] => (hidden.size ? props.filter((p) => !hidden.has(p.id)) : props);

/** Rows without the hidden columns' values (stored and computed). The same array when nothing is hidden. */
export function stripHidden<R extends { props: Record<string, unknown>; computed?: Record<string, unknown> }>(rows: R[], hidden: Set<string>): R[] {
  if (!hidden.size) return rows;
  const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !hidden.has(k)));
  return rows.map((r) => ({ ...r, props: drop(r.props ?? {}), ...(r.computed ? { computed: drop(r.computed) } : {}) }));
}

/** One row's values object without the hidden columns. */
export const stripValues = (values: Record<string, unknown>, hidden: Set<string>): Record<string, unknown> =>
  hidden.size ? Object.fromEntries(Object.entries(values).filter(([k]) => !hidden.has(k))) : values;

