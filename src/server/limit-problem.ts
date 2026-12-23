/*
 * A saved filter used as an access limit (a view shared with a client; 7.9 recipients, rules and workflow conditions):
 * when any stored condition can't be applied as saved, nothing matches. Loaded by the collab process: no "server-only".
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Prop } from "@/lib/props/types";
import { computedColumns, filterColumns, filterProblem, filterValues, type FilterProblem } from "@/lib/views/exact";
import { db } from "./db";
import { pages, users } from "./db/schema";
import { crossRels, loadProps, onReadIds } from "./table-engine";

/**
 * Why a shared view shows its clients no rows: a condition of the view or the scope that can't be applied exactly as
 * saved (TB-3 logic 12 skips it for staff, which for a client would show every row). Null when all of it holds.
 */
export async function limitProblem(database: { id: string; workspaceId: string }, spec: unknown, extra: unknown, props: Prop[]): Promise<FilterProblem | null> {
  const filter = (spec as { filter?: unknown } | null)?.filter;
  const wanted = [...filterValues(filter), ...filterValues(extra)].filter((v) => /^[0-9a-f-]{36}$/i.test(v));
  const [people, linked, deferred] = await Promise.all([
    wanted.length ? db.select({ id: users.id }).from(users).where(and(inArray(users.id, wanted), eq(users.workspaceId, database.workspaceId), eq(users.active, true))) : [],
    wanted.length ? db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, wanted), eq(pages.workspaceId, database.workspaceId), isNull(pages.deletedAt))) : [],
    onReadIds(db, database.id, props), // worked out per reader, never stored; only reads, so the caller's transaction serves
  ]);
  const progressSource = (p: Prop) => (p.type === "progress" ? p.config?.progress?.source : undefined);
  const unreadable = new Set(
    props
      .filter((p) => ["subtable", "status_history", "sla", "button"].includes(p.type) || (p.type === "relation" && p.config?.links) || deferred.has(p.id) || deferred.has(progressSource(p) ?? ""))
      .map((p) => p.id),
  );
  const known = { people: new Set(people.map((u) => u.id)), rows: new Set(linked.map((x) => x.id)), unreadable };
  return filterProblem(filter, props, known) ?? filterProblem(extra, props, known) ?? (await stillWorking(database.id, spec, filterColumns(filter, extra), props));
}

/** How many tables a value is followed through before giving up. */
const MAX_TABLES = 10;

/** `ids` and the columns of the same table they are worked out from. */
function withSources(props: Prop[], ids: string[]): Prop[] {
  const byId = new Map(props.map((p) => [p.id, p]));
  const seen = new Set<Prop>();
  const add = (id: string) => {
    const p = byId.get(id);
    if (!p || seen.has(p)) return;
    seen.add(p);
    for (const d of p.config?.formula?.deps ?? []) add(d);
    if (p.config?.progress?.source) add(p.config.progress.source);
  };
  ids.forEach(add);
  return [...seen];
}

/**
 * The table and every table the values of `cols` come from, through relations, rollups and formulas, however far; null when
 * that is more than MAX_TABLES. In a table further on every worked-out column counts.
 */
async function tablesBehind(databaseId: string, props: Prop[], cols: Prop[]): Promise<string[] | null> {
  const seen = new Set([databaseId]);
  const queue = [{ props, cols }];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { props: own, cols: read } = next;
    const relations = read.flatMap((p) => (p.type === "relation" ? [p.id] : crossRels(p, own)));
    for (const target of relations.flatMap((id) => own.find((p) => p.id === id)?.config?.relation?.databaseId ?? [])) {
      if (seen.has(target)) continue;
      if (seen.size === MAX_TABLES) return null;
      seen.add(target);
      const there = await loadProps(db, target);
      queue.push({ props: there, cols: withSources(there, there.filter((p) => p.type === "rollup" || p.type === "formula").map((p) => p.id)) });
    }
  }
  return [...seen];
}

/**
 * Values are not final while a table they come from has work left (table-work.ts writes it on the table page). That matters
 * to a limit that reads a worked-out column or one being retyped, and to a saved search, which reads every column.
 */
async function stillWorking(databaseId: string, spec: unknown, ids: string[], props: Prop[]): Promise<FilterProblem | null> {
  const search = (spec as { search?: unknown } | null)?.search;
  const searched = typeof search === "string" && search.trim() !== "";
  if (!ids.length && !searched) return null;
  const computed = computedColumns(props, ids);
  const all = computed.length > 0 || searched;
  const behind = all ? await tablesBehind(databaseId, props, withSources(props, searched ? props.map((p) => p.id) : ids)) : [databaseId];
  if (!behind) return { reason: "too_deep" };
  const busy = await db.select({ id: pages.id, options: pages.pageOptions }).from(pages).where(and(inArray(pages.id, behind), sql`${pages.pageOptions} ? 'pending'`));
  const retyping = (w: { kind?: string; prop?: string }) => w.kind === "retype" && ids.includes(w.prop ?? "");
  const blocked = all ? busy.length > 0 : busy.some((t) => (t.options as { pending?: { kind?: string; prop?: string }[] }).pending?.some(retyping));
  return blocked ? { reason: "working" } : null;
}
