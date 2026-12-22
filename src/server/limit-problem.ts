/*
 * A saved filter used as an access limit (a view shared with a client; 7.9 recipients, rules and workflow conditions):
 * when any stored condition can't be applied as saved, nothing matches. Loaded by the collab process: no "server-only".
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Prop } from "@/lib/props/types";
import { computedColumns, filterColumns, filterProblem, filterValues, type FilterProblem } from "@/lib/views/exact";
import { db } from "./db";
import { pages, users } from "./db/schema";
import { onReadIds } from "./table-engine";
import { unfinished } from "./table-work";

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
    db.transaction((tx) => onReadIds(tx, database.id, props)), // worked out per reader, never stored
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

/**
 * Values are not final while the table, or one it reads from, has work left (table-work.ts). That matters to a limit
 * that reads a worked-out column or one being retyped, and to a saved search, which reads every column.
 */
async function stillWorking(databaseId: string, spec: unknown, ids: string[], props: Prop[]): Promise<FilterProblem | null> {
  const search = (spec as { search?: unknown } | null)?.search;
  const searched = typeof search === "string" && search.trim() !== "";
  if ((!ids.length && !searched) || !(await unfinished(databaseId)).length) return null;
  const computed = computedColumns(props, ids);
  if (!computed.length && !searched) {
    const [t] = await db.select({ options: pages.pageOptions }).from(pages).where(eq(pages.id, databaseId));
    const pending = (t?.options as { pending?: { kind?: string; prop?: string }[] } | null)?.pending ?? [];
    if (!pending.some((w) => w.kind === "retype" && ids.includes(w.prop ?? ""))) return null;
  }
  return { reason: "working" };
}
