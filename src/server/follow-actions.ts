"use server";
/*
 * 7.7 SN-8: following, muting and review requests. Every export opens with getCurrentUser (the gate platform-gate.test.ts looks for);
 * a client can't follow, mute or ask for a review. Alerts go through notify() (src/server/notify.ts).
 * ponytail: review requests don't fold (SN-14 lists reviews): the review state lives on one inbox row per page and reviewer, so a
 * folded row could not hold two pages' answers. Fold on the Inbox side if it is wanted.
 */
import { and, desc, eq, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { MAX_REVIEWERS, type FollowMode } from "@/lib/notify/routing";
import { db, schema } from "./db";
import { autoFollow, canOpenPage, notify, type Sql } from "./notify";
import { AppError, pageAccess, requirePage } from "./pages";
import { hit } from "./rate-limit";
import { getCurrentUser } from "./session";

const { follows, notifications, pages, users } = schema;
const raw = () => db.$client as unknown as Sql;
const MODES: FollowMode[] = ["following", "not_following", "muted"];
const REVIEW_REQUESTS_PER_HOUR = 20;
const NO_CLIENT = "Clients can't follow or mute pages.";

/** Follow, stop following or mute a page I can open. A chosen mode is never undone by automatic following. */
export async function setFollow(pageId: string, mode: FollowMode) {
  const user = await getCurrentUser();
  if (isClient(user)) throw new AppError("FORBIDDEN", NO_CLIENT);
  if (!MODES.includes(mode)) throw new AppError("VALIDATION", "Choose Following, Not following or Mute.");
  await requirePage(user, pageId, "view");
  await db
    .insert(follows)
    .values({ workspaceId: user.workspaceId, userId: user.id, pageId, mode, reason: "manual" })
    .onConflictDoUpdate({ target: [follows.userId, follows.pageId], set: { mode, reason: "manual", updatedAt: new Date() } });
  return { mode };
}

/** My follow state on a page: null mode = I have no choice recorded. */
export async function getFollowState(pageId: string) {
  const user = await getCurrentUser();
  if (isClient(user)) return { mode: null as FollowMode | null, reason: null as string | null, canFollow: false };
  await requirePage(user, pageId, "view");
  const [f] = await db.select({ mode: follows.mode, reason: follows.reason }).from(follows).where(and(eq(follows.userId, user.id), eq(follows.pageId, pageId), eq(follows.workspaceId, user.workspaceId)));
  return { mode: (f?.mode ?? null) as FollowMode | null, reason: f?.reason ?? null, canFollow: true };
}

/** Settings > Notifications > Following: the pages I follow or muted that I can still open, newest choice first. Cursor is "<ms>|<id>". */
export async function listFollows(o: { cursor?: string | null; q?: string; limit?: number } = {}) {
  const user = await getCurrentUser();
  if (isClient(user)) return { items: [], nextCursor: null as string | null };
  const limit = Math.min(Math.max(o.limit ?? 30, 1), 100);
  const [ms, cid] = (o.cursor ?? "").split("|");
  const at = ms && /^\d{1,15}$/.test(ms) ? new Date(Number(ms)) : null;
  const q = o.q?.trim().slice(0, 100);
  const rows = await db
    .select({ id: follows.id, pageId: follows.pageId, mode: follows.mode, reason: follows.reason, updatedAt: follows.updatedAt, title: pages.title })
    .from(follows)
    .innerJoin(pages, eq(pages.id, follows.pageId))
    .where(and(
      eq(follows.userId, user.id), eq(follows.workspaceId, user.workspaceId), inArray(follows.mode, ["following", "muted"]), isNull(pages.deletedAt),
      q ? ilike(pages.title, `%${q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
      at && cid ? or(lt(follows.updatedAt, at), and(eq(follows.updatedAt, at), lt(follows.id, cid))) : undefined,
    ))
    .orderBy(desc(follows.updatedAt), desc(follows.id))
    .limit(limit * 3 + 1);
  const items: { pageId: string; title: string; mode: FollowMode; reason: string; updatedAt: Date }[] = [];
  let used = 0;
  for (const r of rows) {
    if (items.length === limit || used === limit * 3) break;
    used++;
    if ((await pageAccess(user, r.pageId))?.level) items.push({ pageId: r.pageId, title: r.title, mode: r.mode, reason: r.reason, updatedAt: r.updatedAt });
  }
  const last = rows[used - 1];
  return { items, nextCursor: used < rows.length && last ? `${last.updatedAt.getTime()}|${last.id}` : null };
}

/** Ask up to 10 people to review a page. Each must be an active Admin or Member who can already open it. A repeat request refreshes theirs. */
export async function requestReview(pageId: string, userIds: string[]) {
  const user = await getCurrentUser();
  if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't request a review.");
  const page = await requirePage(user, pageId, "view");
  const ids = [...new Set(userIds)].filter((id) => id !== user.id);
  if (!ids.length) throw new AppError("VALIDATION", "Choose at least one person.");
  if (ids.length > MAX_REVIEWERS) throw new AppError("VALIDATION", `You can ask up to ${MAX_REVIEWERS} people at a time.`);
  // Each request puts items in other people's Inbox (and may email them): at most 20 requests an hour per person.
  if ((await hit(`review-request:${user.id}`, new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000))) > REVIEW_REQUESTS_PER_HOUR) throw new AppError("LIMIT", "You've asked for a lot of reviews. Try again in an hour.");
  const people = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active, removedAt: users.removedAt }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId)));
  const sql_ = raw();
  for (const id of ids) {
    const p = people.find((x) => x.id === id);
    if (!p || !p.active || p.removedAt || p.role === "guest") throw new AppError("VALIDATION", `${p?.name ?? "That person"} can't review this page.`);
    if (!(await canOpenPage(sql_, id, pageId))) throw new AppError("VALIDATION", `${p.name} can't open this page. Share it first.`);
  }
  for (const p of people) {
    await notify(sql_, { workspaceId: user.workspaceId, userId: p.id, event: "review.requested", sourceId: `review:${pageId}:${p.id}`, actorId: user.id, pageId, title: page.title, targetId: pageId, aimed: true, reviewState: "open", onDuplicate: "refresh" });
    await autoFollow(sql_, { workspaceId: user.workspaceId, userId: p.id, pageId, reason: "assigned" });
  }
  return { requested: people.map((p) => ({ userId: p.id, name: p.name })) };
}

/** My answer to a review item (Looks good / Needs changes): the item shows it, is read, and the requester is told. Only the item's owner may answer. */
export async function completeReview(notificationId: string, outcome: "approved" | "changes_requested") {
  const user = await getCurrentUser();
  if (outcome !== "approved" && outcome !== "changes_requested") throw new AppError("VALIDATION", "Choose Looks good or Needs changes.");
  const now = new Date();
  const [row] = await db
    .update(notifications)
    .set({
      reviewState: outcome, readAt: sql`coalesce(${notifications.readAt}, ${now.toISOString()}::timestamptz)`, updatedAt: now,
      pushState: sql`case when ${notifications.pushState} = 'pending' then 'skipped' else ${notifications.pushState} end`,
      emailState: sql`case when ${notifications.emailState} = 'pending' then 'skipped' else ${notifications.emailState} end`,
    })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, user.id), eq(notifications.workspaceId, user.workspaceId), eq(notifications.kind, "review"), eq(notifications.reviewState, "open")))
    .returning({ id: notifications.id, actorId: notifications.actorId, pageId: notifications.pageId, createdAt: notifications.createdAt });
  if (!row) throw new AppError("NOT_FOUND", "This review isn't waiting for you.");
  if (row.actorId && row.pageId) {
    // The requester may have lost access or left: notify skips them.
    await notify(raw(), { workspaceId: user.workspaceId, userId: row.actorId, event: "review.completed", sourceId: `review-done:${row.id}:${row.createdAt.getTime()}`, actorId: user.id, pageId: row.pageId, aimed: true, outcome });
  }
  return { reviewState: outcome };
}
