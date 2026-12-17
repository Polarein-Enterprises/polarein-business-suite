"use server";
/*
 * "Mentioned you" for an @ picked in a plain text input (a table cell, a title): one Inbox notification per person
 * per field of a page. The key is (user, "text:<page>:<field>"), so later edits of the same cell don't notify again.
 * Page bodies and comments notify from the collab server instead (server/notify-mentions.ts); the rules match:
 * active workspace people only, never the author.
 * ponytail: the ids come from the client's picker and aren't checked against the saved text; an editor of the page
 * could notify without typing the name. Read the stored value here if that is ever abused.
 */
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { requirePage } from "./pages";
import { getCurrentUser } from "./session";

const input = z.object({ pageId: z.uuid(), field: z.string().min(1).max(64), userIds: z.array(z.uuid()).min(1).max(20), text: z.string().max(2000).optional() });

export async function notifyTextMentions(raw: z.input<typeof input>) {
  const v = input.parse(raw);
  const user = await getCurrentUser();
  await requirePage(user, v.pageId, "edit");
  const { users, notifications } = schema;
  const people = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), inArray(users.id, v.userIds)));
  const message = v.text?.replace(/\s+/g, " ").trim().slice(0, 200);
  const rows = people.filter((p) => p.id !== user.id).map((p) => ({ workspaceId: user.workspaceId, userId: p.id, actorId: user.id, pageId: v.pageId, kind: "mention" as const, sourceId: `text:${v.pageId}:${v.field}`, detail: message ? { message } : {} }));
  if (rows.length) await db.insert(notifications).values(rows).onConflictDoNothing();
  return rows.length;
}
