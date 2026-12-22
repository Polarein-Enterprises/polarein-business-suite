/*
 * 7.8 GP-1: other organisations' people in what someone sends. No "server-only" and only relative imports, here or below:
 * meetings/service uses it, and tests and scripts load that outside Next.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { crossOrg, db } from "./db";
import { databaseViews, pages, teamspaces, users } from "./db/schema";

const uuid = z.uuid();

/** Which of these ids are users of another organisation. An id that is nobody's is not listed, so it stays as before. */
export async function outsiders(workspaceId: string, ids: unknown[]): Promise<Set<string>> {
  const given = ids.filter((x): x is string => uuid.safeParse(x).success);
  if (!given.length) return new Set();
  // These lookups are for OTHER organisations' rows: separated, they would find nothing and foreign ids would be stored.
  const found = await crossOrg(db, (q) => q.select({ id: users.id }).from(users).where(and(inArray(users.id, given), ne(users.workspaceId, workspaceId))));
  return new Set(found.map((u) => u.id));
}

const NOBODY = "00000000-0000-0000-0000-000000000000";
const IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * JSON about to be stored (a view spec, a home layout), with another organisation's people, pages, teamspaces and views
 * replaced by the nil id. Replaced, not removed: a filter keeps matching nothing instead of losing its condition. Ids that
 * are this organisation's (removed people, pages in Trash) or nobody's (deleted options) stay.
 */
export async function blankOutsiders<T>(workspaceId: string, value: T): Promise<T> {
  const json = JSON.stringify(value);
  const ids = [...new Set(json.match(IN_TEXT) ?? [])].filter((x) => uuid.safeParse(x).success);
  if (!ids.length) return value;
  const found = await Promise.all([
    outsiders(workspaceId, ids),
    crossOrg(db, (q) => q.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, ids), ne(pages.workspaceId, workspaceId)))),
    crossOrg(db, (q) => q.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, ids), ne(teamspaces.workspaceId, workspaceId)))),
    crossOrg(db, (q) => q.select({ id: databaseViews.id }).from(databaseViews).innerJoin(pages, eq(pages.id, databaseViews.databasePageId)).where(and(inArray(databaseViews.id, ids), ne(pages.workspaceId, workspaceId)))),
  ]);
  const out = new Set(found.flatMap((f) => [...f].map((x) => (typeof x === "string" ? x : x.id))));
  return out.size ? (JSON.parse(json.replace(IN_TEXT, (id) => (out.has(id.toLowerCase()) ? NOBODY : id))) as T) : value;
}

/** A cleaned person value without other organisations' users; null when none is left. Other columns pass through. */
export async function withoutOutsiders(workspaceId: string, type: string, value: unknown): Promise<unknown> {
  if (type !== "person" || !Array.isArray(value)) return value;
  const out = await outsiders(workspaceId, value);
  if (!out.size) return value;
  const kept = value.filter((id) => !out.has(String(id).toLowerCase()));
  return kept.length ? kept : null;
}

/** BlockNote JSON without mentions of other organisations' people; the same object when there are none. */
export async function withoutOutsideMentions(workspaceId: string, body: unknown) {
  // A mention is {type:"mention", props:{kind:"user", id}}; `userId` is accepted too.
  const who = (n: unknown): unknown => {
    const o = n as { type?: unknown; props?: { kind?: unknown; id?: unknown; userId?: unknown } } | null;
    return o?.type === "mention" ? (o.props?.userId ?? (o.props?.kind === "user" ? o.props.id : undefined)) : undefined;
  };
  const ids: unknown[] = [];
  const walk = (n: unknown, drop: Set<string>): unknown => {
    if (Array.isArray(n)) return n.filter((x) => !drop.has(String(who(x)).toLowerCase())).map((x) => walk(x, drop));
    if (!n || typeof n !== "object") return n;
    if (who(n) !== undefined) ids.push(who(n));
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, walk(v, drop)]));
  };
  walk(body, new Set());
  const drop = await outsiders(workspaceId, ids);
  return drop.size ? walk(body, drop) : body;
}
