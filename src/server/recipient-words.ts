/*
 * 7.8 GP-13: whose language a sentence is written in. The person's, then their workspace's, then English; only their own choices
 * change a format or a time zone. No "server-only" and no database instance: the collab process imports it too.
 */
import { eq, inArray } from "drizzle-orm";
import { resolveUserLocale, type UserLocale } from "../lib/format";
import type { db } from "./db";
import { users, workspaces } from "./db/schema";

/** One `make` per language in a run (a translator reads its files). */
export function perLanguage<T>(make: (language: string) => T) {
  const made = new Map<string, T>();
  return (language: string): T => made.get(language) ?? made.set(language, make(language)).get(language)!;
}

/** The locale of each of these people, in one query. Somebody not found gets English. */
export async function localesFor(q: Pick<typeof db, "select">, userIds: string[]): Promise<(userId: string) => UserLocale> {
  const rows = userIds.length
    ? await q.select({ id: users.id, user: users.settings, workspace: workspaces.settings }).from(users).innerJoin(workspaces, eq(workspaces.id, users.workspaceId)).where(inArray(users.id, userIds))
    : [];
  const found = new Map(rows.map((r) => [r.id, resolveUserLocale(r.user, r.workspace)]));
  return (userId) => found.get(userId) ?? { language: "en" };
}

/** For one mail to many people, or to somebody without an account. */
export async function workspaceLanguage(q: Pick<typeof db, "select">, workspaceId: string): Promise<string> {
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return resolveUserLocale(undefined, ws?.settings).language;
}
