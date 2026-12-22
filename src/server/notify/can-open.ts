/*
 * The one answer to "may this person be told about this page", for the Inbox, the badge, notify(), email and push. It is
 * accessNow (src/server/access-sql.ts) plus what a meeting gives beyond its page: an attendee has no share on the page.
 * No "server-only": the collab process loads it.
 */
import { accessNow, type AccessNow } from "../access-sql";
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

/** Trashed pages say no unless `trashed` is set (the Inbox keeps their items, marked "In Trash"). */
export async function canOpenNow(sql: Sql, userId: string, pageId: string, { trashed = false } = {}): Promise<boolean> {
  const a: AccessNow = await accessNow(sql, userId, pageId);
  if (!a.personOk || !a.pageKnown || (a.trashed && !trashed)) return false;
  if (a.level !== null) return true;
  const [u] = await sql<{ workspace_id: string }[]>`
    select u.workspace_id from users u join meetings m on m.workspace_id = u.workspace_id and m.id = ${pageId} where u.id = ${userId} and u.role <> 'guest'`;
  if (!u) return false; // not a meeting, or a client (exact shares only, already answered)
  // Loaded late: meetings/core writes notifications itself.
  const [{ meetingAccess }, { db, schema }, { asSystem, withWorkspace }, { eq }] = await Promise.all([import("../meetings/core"), import("../db"), import("../db/tenant"), import("drizzle-orm")]);
  const [user] = await asSystem(async () => db.select().from(schema.users).where(eq(schema.users.id, userId)));
  return Boolean(await withWorkspace(u.workspace_id, async () => meetingAccess(user, pageId, { trashed })));
}
