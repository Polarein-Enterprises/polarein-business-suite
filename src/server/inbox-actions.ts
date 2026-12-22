"use server";
/*
 * 7.7 SN-5 and SN-14: the Inbox actions. Every export opens with getCurrentUser (the gate platform-gate.test.ts looks for) and only
 * ever touches my own rows: another person's id is silently ignored, as in editor-actions. The old actions keep working; these add
 * the category, folded count and review state, and wrap the review answer of phase 5.
 */
import { inArray } from "drizzle-orm";
import { categoryOf, type NotifyCategory } from "@/lib/notify/categories";
import { db, schema } from "./db";
import { listNotifications, setNotificationsArchived, setNotificationsRead } from "./editor-actions";
import { completeReview as complete } from "./follow-actions";
import { unreadCount } from "./notify/stream";
import { getCurrentUser } from "./session";

/** The few `params` the Inbox reads to word a row: the event, the page title and a review outcome. Nothing else leaves the server. */
type RowParams = { event?: string; title?: string | null; outcome?: "approved" | "changes_requested" };

/** My Inbox: exactly what listNotifications returns (same rows, same order, same access rules) plus category, count and review state. */
export async function listInbox() {
  await getCurrentUser();
  const rows = await listNotifications();
  const n = schema.notifications;
  const extra = rows.length
    ? await db.select({ id: n.id, category: n.category, groupCount: n.groupCount, reviewState: n.reviewState, params: n.params, actorLabel: n.actorLabel }).from(n).where(inArray(n.id, rows.map((r) => r.id)))
    : [];
  const by = new Map(extra.map((e) => [e.id, e]));
  return rows.map((r) => {
    const e = by.get(r.id);
    const p = (e?.params ?? {}) as Record<string, unknown>;
    const params: RowParams = {};
    if (typeof p.event === "string") params.event = p.event;
    if (typeof p.title === "string") params.title = p.title;
    if (p.outcome === "approved" || p.outcome === "changes_requested") params.outcome = p.outcome;
    // A row made by a form or the system has a label ("Website enquiry form") instead of a person; old rows have none.
    return { ...r, actorName: r.actorName ?? e?.actorLabel ?? null, category: (e?.category ?? categoryOf(r.kind)) as NotifyCategory, groupCount: e?.groupCount ?? 1, reviewState: e?.reviewState ?? null, params };
  });
}

/** How many of my notifications are unread (not archived, page still open to me). */
export async function getUnreadCount() {
  const user = await getCurrentUser();
  return unreadCount(user);
}

/** Marks some of my notifications read; no ids means all of them. */
export async function markNotificationsRead(ids: string[] | null) {
  await getCurrentUser();
  await setNotificationsRead(ids, true);
}

export async function markNotificationUnread(ids: string[]) {
  await getCurrentUser();
  await setNotificationsRead(ids, false);
}

/** Archives (and marks read) or, with archived false, moves back to the Inbox. */
export async function archiveNotifications(ids: string[], archived = true) {
  await getCurrentUser();
  await setNotificationsArchived(ids, archived);
}

/** My answer to a review item: Approve or Ask for changes. Only the item's owner may answer. */
export async function completeReview(notificationId: string, outcome: "approved" | "changes_requested") {
  await getCurrentUser();
  return complete(notificationId, outcome);
}
