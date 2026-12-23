"use server";
/*
 * 7.7 SN-5 and SN-14: the Inbox actions. Every export opens with getCurrentUser (the gate platform-gate.test.ts looks for) and only
 * ever touches my own rows: another person's id is silently ignored, as in editor-actions. Items are listed newest first (a folded
 * item by its last alert), 30 per cursor page, filtered by the access I have now; items on a trashed page stay, marked "In Trash".
 */
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { inTab, type InboxDetail, type InboxTab } from "@/lib/inbox";
import { categoryOf, type NotifyCategory } from "@/lib/notify/categories";
import { db, schema } from "./db";
import { setNotificationsArchived, setNotificationsRead } from "./editor-actions";
import { completeReview as complete } from "./follow-actions";
import { unreadCount } from "./notify/stream";
import { COUNT_CAP, firstVisible, visibleNotices } from "./notify/visible";
import { getCurrentUser, type CurrentUser } from "./session";

/** The few `params` the Inbox reads to word a row: the event, the page title and a review outcome. Nothing else leaves the server. */
type RowParams = { event?: string; title?: string | null; outcome?: "approved" | "changes_requested" | "full"; /** 7.9: for "Mute this rule for me". */ ruleId?: string; muted?: boolean };

const PAGE = 30;
const listInput = z
  .object({
    tab: z.enum(["all", "unread", "mentions", "sent", "archived", "assignment", "review", "comment", "other"]).default("all"),
    cursor: z.string().max(80).nullish(),
    /** The bell menu's 10, or the number already on screen when the list is read again. */
    limit: z.number().int().min(1).max(500).default(PAGE),
  })
  .strict();
export type InboxQuery = z.input<typeof listInput>;

/**
 * Every item of mine in list order, with only what access, the tabs and the counts read; whether I may see each is asked
 * afterwards (firstVisible), of as few as the answer needs. Titles, names and details are loaded for the page shown (`full`).
 */
async function index(user: CurrentUser) {
  // ponytail: reads all my rows (purged after 90 and 30 days); page in SQL if inboxes pass hundreds of thousands.
  // Plain SQL, times as text in the shape toISOString gives: thousands of rows built one by one cost more than reading them.
  const iso = (column: SQL) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const rows = await db.execute<{ id: string; kind: string; pageId: string; category: string | null; reviewState: string | null; params: unknown; detail: unknown; readAt: string | null; archivedAt: string | null; at: string }>(sql`
    select id, kind, coalesce(page_id::text, '') as "pageId", category, review_state as "reviewState",
      -- Access reads an alert's params, and the form link that keeps an item whose table I can't open.
      case when kind = 'alert' then params end as params,
      case when detail ->> 'href' like '/f/%' then jsonb_build_object('href', detail ->> 'href') end as detail,
      ${iso(sql`read_at`)} as "readAt", ${iso(sql`archived_at`)} as "archivedAt",
      -- Where the item sits: a folded one rises with its last alert.
      ${iso(sql`case when group_count > 1 then updated_at else created_at end`)} as at
    from notifications where user_id = ${user.id}`);
  return [...rows]
    .map((r) => ({ ...r, category: (r.category ?? categoryOf(r.kind as Parameters<typeof categoryOf>[0])) as NotifyCategory }))
    .sort((a, b) => (key(a) < key(b) ? 1 : -1));
}

/** These items of mine as the Inbox shows them. */
async function full(user: CurrentUser, ids: string[]) {
  const n = schema.notifications;
  if (!ids.length) return [];
  const rows = await db
    .select({ id: n.id, kind: n.kind, createdAt: n.createdAt, updatedAt: n.updatedAt, readAt: n.readAt, archivedAt: n.archivedAt, pageId: sql<string>`coalesce(${n.pageId}::text, '')`, pageTitle: sql<string>`coalesce(${schema.pages.title}, '')`, pageKind: schema.pages.kind, pageIcon: schema.pages.iconEmoji, deletedAt: schema.pages.deletedAt, actorId: n.actorId, actorName: schema.users.name, actorLabel: n.actorLabel, detail: n.detail, category: n.category, groupCount: n.groupCount, reviewState: n.reviewState, params: n.params })
    .from(n)
    .leftJoin(schema.pages, eq(schema.pages.id, n.pageId))
    .leftJoin(schema.users, eq(schema.users.id, n.actorId))
    .where(and(eq(n.userId, user.id), inArray(n.id, ids)));
  const visible = await visibleNotices(user, rows);
  // As when it was written (server/notify-mentions.ts), but by today's access.
  const quoted = [...new Set(visible.filter((r) => r.pageKind === "meeting" && (r.detail as InboxDetail)?.message).map((r) => r.pageId))];
  const closed = quoted.length ? await (await import("./meetings/core")).closedMeetingPages(user.id, quoted) : new Set<string>();
  // 7.9 AU-4: whether I muted the rule an alert came from.
  const muted = visible.some((r) => r.kind === "alert")
    ? new Set((await db.select({ id: schema.alertRuleMutes.ruleId }).from(schema.alertRuleMutes).where(eq(schema.alertRuleMutes.userId, user.id))).map((m) => m.id))
    : new Set<string>();
  return visible
    .map(({ updatedAt, deletedAt, actorLabel, params: stored, pageKind: _, ...r }) => {
      const p = (stored ?? {}) as Record<string, unknown>;
      const params: RowParams = {};
      if (typeof p.event === "string") params.event = p.event;
      if (typeof p.rule_id === "string") {
        params.ruleId = p.rule_id;
        params.muted = muted.has(p.rule_id);
      }
      if (typeof p.title === "string") params.title = p.title;
      if (p.outcome === "approved" || p.outcome === "changes_requested" || p.outcome === "full") params.outcome = p.outcome;
      return {
        ...r,
        detail: (closed.has(r.pageId) ? { ...(r.detail as InboxDetail), message: undefined } : r.detail) as InboxDetail,
        createdAt: r.createdAt.toISOString(),
        // Where the item sits: a folded one rises with its last alert.
        at: (r.groupCount > 1 ? updatedAt : r.createdAt).toISOString(),
        readAt: r.readAt?.toISOString() ?? null,
        archivedAt: r.archivedAt?.toISOString() ?? null,
        // A row made by a form or the system has a label ("Website enquiry form") instead of a person; old rows have none.
        actorName: r.actorName ?? actorLabel ?? null,
        category: (r.category ?? categoryOf(r.kind)) as NotifyCategory,
        trashed: Boolean(deletedAt),
        expandable: r.groupCount > 1 && Array.isArray(p.target_ids) && p.target_ids.length > 0,
        params,
      };
    })
    .sort((a, b) => (key(a) < key(b) ? 1 : -1));
}
const key = (i: { at: string; id: string }) => `${i.at}|${i.id}`;

/** One page of a tab, with the numbers the header and tabs show. */
export async function listInbox(query: InboxQuery = {}) {
  const user = await getCurrentUser();
  const { tab, cursor, limit } = listInput.parse(query);
  const all = await index(user);
  const list = all.filter((i) => inTab(i, tab));
  const rest = await firstVisible(user, cursor ? list.filter((i) => key(i) < cursor) : list, limit + 1);
  const shown = rest.slice(0, limit);
  const items = await full(user, shown.map((i) => i.id));
  const live = all.filter((i) => !i.archivedAt);
  return {
    tab,
    items,
    nextCursor: rest.length > shown.length ? key(shown[shown.length - 1]) : null,
    // Each count stops at COUNT_CAP: the screen shows "99+", or only asks whether there is any.
    total: (await firstVisible(user, live, COUNT_CAP)).length,
    unread: (await firstVisible(user, live.filter((i) => !i.readAt), COUNT_CAP)).length,
    tabUnread: (await firstVisible(user, list.filter((i) => !i.readAt), COUNT_CAP)).length,
    reviews: (await firstVisible(user, live.filter((i) => i.reviewState === "open"), COUNT_CAP)).length,
  };
}
export type InboxPage = Awaited<ReturnType<typeof listInbox>>;
export type InboxItem = InboxPage["items"][number];

/** The chevron on a folded item (SN-5 logic 6): up to 50 targets, titles read now, the ones I can't reach left out. */
export async function expandInboxItem(notificationId: string) {
  const user = await getCurrentUser();
  const id = z.uuid().parse(notificationId);
  const n = schema.notifications;
  const [row] = await db.select({ params: n.params }).from(n).where(and(eq(n.userId, user.id), eq(n.id, id)));
  const raw = (row?.params as { target_ids?: unknown } | undefined)?.target_ids;
  const ids = (Array.isArray(raw) ? raw : []).filter((x): x is string => z.uuid().safeParse(x).success).slice(0, 50);
  if (!ids.length) return [];
  const p = schema.pages;
  const found = await db.select({ pageId: p.id, pageTitle: p.title, pageIcon: p.iconEmoji, deletedAt: p.deletedAt }).from(p).where(and(eq(p.workspaceId, user.workspaceId), inArray(p.id, ids)));
  const seen = new Map((await visibleNotices(user, found)).map((r) => [r.pageId, r]));
  return ids.flatMap((t) => {
    const r = seen.get(t);
    return r ? [{ id: t, title: r.pageTitle, icon: r.pageIcon, trashed: Boolean(r.deletedAt), href: `/p/${t}` }] : [];
  });
}

/** How many of my notifications are unread (not archived, page still open to me). */
export async function getUnreadCount() {
  const user = await getCurrentUser();
  return unreadCount(user);
}

/** Marks some of my notifications read; no ids means all of them. With `all`, every item of that tab (SN-5 "Mark all read"). */
export async function markNotificationsRead(ids: string[] | null, options?: { all: boolean; category: InboxTab }) {
  const user = await getCurrentUser();
  if (!options?.all) return void (await setNotificationsRead(ids, true));
  const tab = listInput.shape.tab.parse(options.category);
  const unread = (await visibleNotices(user, (await index(user)).filter((i) => !i.readAt && inTab(i, tab)))).map((i) => i.id);
  const n = schema.notifications;
  if (unread.length) await db.update(n).set({ readAt: new Date() }).where(and(eq(n.userId, user.id), inArray(n.id, unread), isNull(n.readAt)));
  revalidatePath("/inbox");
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
