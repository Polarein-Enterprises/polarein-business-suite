/*
 * 7.8 GP-1: other organisations' people in what someone sends. No "server-only" and only relative imports, here or below:
 * meetings/service uses it, and tests and scripts load that outside Next.
 */
import { and, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db";
import { users } from "./db/schema";

const uuid = z.uuid();

/** Which of these ids are users of another organisation. An id that is nobody's is not listed, so it stays as before. */
export async function outsiders(workspaceId: string, ids: unknown[]): Promise<Set<string>> {
  const given = ids.filter((x): x is string => uuid.safeParse(x).success);
  if (!given.length) return new Set();
  const found = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, given), ne(users.workspaceId, workspaceId)));
  return new Set(found.map((u) => u.id));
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
