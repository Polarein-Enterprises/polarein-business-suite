/*
 * 7.7 SN-5 logic 2: "an item for a page the person can't open is never listed". Every place that shows Inbox items or counts
 * them goes through here. Access is read now, not when the item was written.
 */
import { sql } from "drizzle-orm";
import { isClient } from "@/lib/access";
import { db } from "../db";
import { viewableRowIds } from "../relations";
import type { CurrentUser } from "../session";
import { canOpenNow } from "./can-open";
import { alertChecker } from "../automations/alert-access";

type Notice = { pageId: string | null; kind?: string; params?: unknown; pageTitle?: string; pageIcon?: string | null; detail?: unknown };

/** The page ids of `ids` this person can open. */
async function openable(user: CurrentUser, ids: string[]) {
  const ok = await viewableRowIds(user, ids.map((id) => ({ id, parentId: null, accessRestricted: false })));
  if (isClient(user)) return ok;
  // Left over, only two things can still open one: a public link they opened, or a meeting they attend without a share on its page.
  // One query finds those, so pages they simply lost cost nothing each.
  const rest = ids.filter((id) => !ok.has(id));
  if (!rest.length) return ok;
  const list = sql.join(rest.map((id) => sql`${id}::uuid`), sql`, `);
  const maybe = await db.execute<{ id: string }>(sql`
    select id from meetings where id in (${list})
    union
    select p.id from pages p join share_links l on l.page_id = p.id or l.page_id = p.parent_id
      join share_link_redemptions r on r.link_id = l.id and r.user_id = ${user.id}
    where p.id in (${list}) and l.revoked_at is null and (l.expires_at is null or l.expires_at > now())`);
  for (const { id } of maybe) if (await canOpenNow(db.$client, user.id, id, { trashed: true })) ok.add(id);
  return ok;
}

/** Counts past this show as "99+", so access is checked only until it is known to be passed. */
export const COUNT_CAP = 100;

/**
 * The first `n` of `rows` (kept in their order) this person may see, checking access a few hundred at a time and no further
 * than needed. What is visible is decided by visibleNotices, as everywhere.
 */
export async function firstVisible<T extends Notice & { id: string }>(user: CurrentUser, rows: T[], n: number): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; at < rows.length && out.length < n; at += 500) {
    const chunk = rows.slice(at, at + 500);
    const ok = new Set((await visibleNotices(user, chunk)).map((r) => r.id));
    out.push(...chunk.filter((r) => ok.has(r.id)).slice(0, n - out.length));
  }
  return out;
}

export async function visibleNotices<T extends Notice>(user: CurrentUser, rows: T[]): Promise<T[]> {
  const ok = await openable(user, [...new Set(rows.map((r) => r.pageId).filter((id): id is string => Boolean(id)))]);
  const client = isClient(user);
  const check = alertChecker(user);
  const checked = await Promise.all(rows.map((r) => (r.kind === "alert" ? check(r.params) : null)));
  return rows.flatMap((r, at) => {
    const c = checked[at];
    if (c && !c.show) return [];
    // A 7.9 alert shows the title made for this person, not the page's stored one.
    const params = r.params as Record<string, unknown> | null | undefined;
    const made =
      r.kind === "alert"
        ? { ...r, pageTitle: c?.dropTitle ? "" : String(params?.title ?? ""), ...(c?.dropTitle ? { params: { ...params, title: "" } } : {}), ...(c?.dropMessage ? { detail: { ...(r.detail as object | null), message: undefined } } : {}) }
        : r;
    // A notice with no page (a teamspace request) never reaches a client, except their own rule alerts: those have none.
    if (!r.pageId) return client && r.kind !== "alert" ? [] : [made];
    if (ok.has(r.pageId)) return [made];
    // A form opened for chosen people: they reach it by its link, not through the table, so the item stays without the table's name.
    const href = (r.detail as { href?: unknown } | null)?.href;
    return !client && typeof href === "string" && href.startsWith("/f/") ? [{ ...r, pageId: "", pageTitle: "", pageIcon: null }] : [];
  });
}
