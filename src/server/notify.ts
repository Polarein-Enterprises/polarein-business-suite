/*
 * 7.7 SN-5, SN-8, SN-14: the one door every new alert goes through, and the evaluator that decides push and email for ANY row
 * (the ~20 older writers insert straight into `notifications` and stay untouched, plan Q9).
 * Loads in both processes (Next and the collab server): plain postgres.js, no "server-only" imports, so page access is worked
 * out here in SQL with the pure rules of src/lib/access.ts (the same effectiveAccess that pageAccess uses), and a client's
 * (guest's) access is the exact-share check of server/client-docs.ts. Every query is scoped to the workspace.
 * ponytail: "Anyone with the link" redemptions are not counted as access here (fewer alerts, never a leak); add when links matter.
 */
import type postgres from "postgres";
import { effectiveAccess, roleLevel, atLeast, type ChainNode, type Level } from "../lib/access";
import { categoryOf, resolveChoices, type NotifyCategory } from "../lib/notify/categories";
import { DEFAULT_EMAIL_DELAY_MINUTES, planEmail, planPush } from "../lib/notify/delivery";
import { canFold, foldInto, shouldFold } from "../lib/notify/folding";
import { mayReceive, ROUTES } from "../lib/notify/routing";
import type { NotifyEvent } from "../lib/notify/sentences";
import { openPagesOf } from "../../server/client-docs";

export type Sql = ReturnType<typeof postgres>;
type Tx = postgres.TransactionSql;
// postgres.js 4.3 mis-serialises a json parameter next to other typed ones, so json goes in as text, cast ::text::jsonb.
/** Timestamps go in as ISO text and come back through new Date(): the drizzle client (db.$client) leaves dates unparsed, a plain postgres.js client parses them. */
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const at = (d: Date | string) => new Date(d);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only rows created inside this window are evaluated: an older row still unevaluated (before 7.7, or after a long stop) is never pushed or emailed. */
export const EVALUATE_WINDOW_MS = 30 * 60_000;

/** The stored `kind` of each event (the Inbox and the old tabs read `kind`). */
const KIND: Record<NotifyEvent, string> = {
  "mention.created": "mention", "comment.created": "comment", "comment.resolved": "comment", "comment.reopened": "comment",
  "row.person_added": "assignment", "review.requested": "review", "review.completed": "review", "form.submitted": "form",
  "teamspace.member_added": "update", "meeting.added": "meeting", "meeting.started": "meeting", "summary.ready": "meeting",
  "summary.failed": "meeting", "notes.enhanced": "meeting", "table.recompute_failed": "system", "user.removed": "system",
};

/* ---------------------------------------------------------------- access */

/** Can this person open this page right now (live page, their organisation)? Members: the exact 7.6 rules. Clients: a live share on exactly the page. */
export async function canOpenPage(sql: Sql, userId: string, pageId: string): Promise<boolean> {
  if (!UUID.test(userId) || !UUID.test(pageId)) return false;
  const [u] = await sql<{ workspace_id: string; role: string; active: boolean; removed_at: Date | null }[]>`select workspace_id, role, active, removed_at from users where id = ${userId}`;
  if (!u?.active || u.removed_at) return false;
  const [pg] = await sql<{ workspace_id: string; teamspace_id: string | null; owner_id: string | null; deleted_at: Date | null }[]>`
    select workspace_id, teamspace_id, owner_id, deleted_at from pages where id = ${pageId}`;
  if (!pg || pg.workspace_id !== u.workspace_id || pg.deleted_at) return false;
  if (u.role === "guest") return (await openPagesOf(sql, userId, [pageId])).has(pageId);

  const chain = await sql<{ id: string; kind: string; access_restricted: boolean }[]>`
    with recursive up as (
      select id, parent_id, kind, access_restricted, 0 as depth from pages where id = ${pageId}
      union all select p.id, p.parent_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
    ) select id, kind, access_restricted from up order by depth`;
  const spaces = await sql<{ teamspace_id: string; role: string; member_level: Level | null }[]>`
    select m.teamspace_id, m.role, t.member_level from teamspace_members m join teamspaces t on t.id = m.teamspace_id
    where m.user_id = ${userId} and t.archived_at is null`;
  const shares = await sql<{ page_id: string; user_id: string | null; teamspace_id: string | null; team_id: string | null; level: Level; workspace_wide: boolean }[]>`
    select s.page_id, s.user_id, s.teamspace_id, s.team_id, s.level, s.workspace_wide from page_shares s
    where s.page_id = any(${chain.map((c) => c.id)}::uuid[]) and (s.expires_at is null or s.expires_at > now())
      and (s.user_id = ${userId} or s.workspace_wide or s.teamspace_id = any(${spaces.map((t) => t.teamspace_id)}::uuid[])
        or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id where tm.user_id = ${userId} and t.workspace_id = ${u.workspace_id}))`;
  const nodes: ChainNode[] = chain.map((c, i) => ({
    id: c.id,
    restricted: c.access_restricted,
    isRow: chain[i + 1]?.kind === "database",
    shares: shares.filter((s) => s.page_id === c.id).map((s) => ({ principal: s.workspace_wide ? "ws" : s.user_id ? `user:${s.user_id}` : s.team_id ? `team:${s.team_id}` : `ts:${s.teamspace_id}`, level: s.level })),
  }));
  const own = !pg.teamspace_id && pg.owner_id === userId;
  const m = spaces.find((t) => t.teamspace_id === pg.teamspace_id);
  let base = roleLevel(m?.role as never);
  if (base && m?.member_level && m.role !== "owner" && !atLeast(m.member_level, base)) base = m.member_level;
  return Boolean(effectiveAccess({ chain: nodes, base: own ? "full" : base, keepsBase: own || m?.role === "owner" }).level);
}

/* --------------------------------------------------------------- following */

/** Automatic following (SN-8 rule 1): inserts only when no row exists, so a chosen "Not following" or "Mute" is never undone. Clients never follow. */
export async function autoFollow(sql: Sql, o: { workspaceId: string; userId: string; pageId: string; reason: "creator" | "commenter" | "assigned" }): Promise<void> {
  await sql`
    insert into follows (workspace_id, user_id, page_id, mode, reason)
    select u.workspace_id, u.id, p.id, 'following', ${o.reason} from users u join pages p on p.id = ${o.pageId} and p.workspace_id = u.workspace_id
    where u.id = ${o.userId} and u.workspace_id = ${o.workspaceId} and u.role <> 'guest' and u.active and u.removed_at is null
    on conflict (user_id, page_id) do nothing`;
}

/** People following a page (not muted, not opted out), same organisation. */
export async function followersOf(sql: Sql, workspaceId: string, pageId: string): Promise<string[]> {
  const rows = await sql<{ user_id: string }[]>`select user_id from follows where workspace_id = ${workspaceId} and page_id = ${pageId} and mode = 'following'`;
  return rows.map((r) => r.user_id);
}

/* ------------------------------------------------------------------ notify */

export type NotifyInput = {
  workspaceId: string;
  /** The receiver. */
  userId: string;
  event: NotifyEvent;
  /** The dedupe key: (user, sourceId) is the primary key, so a replay never alerts twice. */
  sourceId: string;
  actorId?: string | null;
  actorLabel?: string | null;
  pageId?: string | null;
  /** Page, row, table, meeting or form title. Read from the page when left out. Never comment, block or cell text. */
  title?: string | null;
  /** What a folded item stands for one more of (a row id, a comment id). */
  targetId?: string | null;
  groupKey?: string | null;
  /** Aimed at this person even when the route is not (a muted page does not hide it). */
  aimed?: boolean;
  /** A client receiver: the thread is client-visible and they started or replied to it. */
  inOwnClientThread?: boolean;
  outcome?: "approved" | "changes_requested";
  reviewState?: "open" | "approved" | "changes_requested" | "cancelled" | null;
  /** Extra ids for the Inbox to open at (thread_id, comment_id, ...). Merged into `params`. */
  params?: Record<string, string | number | boolean | null>;
  /** The same sourceId again: skip (default) or refresh the item (read and archived cleared, delivery re-planned: a repeated review request). */
  onDuplicate?: "skip" | "refresh";
  now?: Date;
  /** Leave push and email planning to the evaluator loop. */
  skipEvaluate?: boolean;
};
export type NotifySkip = "inactive" | "own_action" | "client_not_allowed" | "muted" | "no_access" | "duplicate";
export type NotifyResult = { ok: true; id: string; folded: boolean } | { ok: false; skipped: NotifySkip };

type OpenRow = { id: string; group_key: string | null; read_at: Date | null; archived_at: Date | null; created_at: Date | string; updated_at: Date | string; group_count: number; params: { target_ids?: string[] } & Record<string, unknown> };

/** SN-8 rule 3: who may receive, then fold or insert, then plan push and email. Safe to call from any process, any number of times. */
export async function notify(sql: Sql, i: NotifyInput): Promise<NotifyResult> {
  const now = i.now ?? new Date();
  const route = ROUTES[i.event];
  const [u] = await sql<{ id: string; role: string; active: boolean; removed_at: Date | null }[]>`select id, role, active, removed_at from users where id = ${i.userId} and workspace_id = ${i.workspaceId}`;
  const active = Boolean(u?.active && !u.removed_at);
  const isClient = u?.role === "guest";
  let muted = false;
  if (active && i.pageId && !isClient) {
    const [f] = await sql<{ mode: string }[]>`select mode from follows where user_id = ${i.userId} and page_id = ${i.pageId} and workspace_id = ${i.workspaceId}`;
    muted = f?.mode === "muted";
  }
  const rule = mayReceive({ event: i.event, isActor: i.actorId === i.userId, isClient, inOwnClientThread: i.inOwnClientThread, muted, aimed: i.aimed, active });
  if (!rule.ok) return { ok: false, skipped: rule.reason };

  let title = i.title ?? null;
  if (i.pageId) {
    const [pg] = await sql<{ workspace_id: string; title: string }[]>`select workspace_id, title from pages where id = ${i.pageId}`;
    if (!pg || pg.workspace_id !== i.workspaceId || !(await canOpenPage(sql, i.userId, i.pageId))) return { ok: false, skipped: "no_access" };
    title ??= pg.title;
  }
  const params = { ...(i.params ?? {}), event: i.event, title, ...(i.targetId ? { target_ids: [i.targetId] } : {}), ...(i.outcome ? { outcome: i.outcome } : {}) };
  const directed = route.directed || Boolean(i.aimed);

  const result = await sql.begin(async (tx: Tx): Promise<NotifyResult> => {
    const [dup] = await tx<{ id: string }[]>`select id from notifications where user_id = ${i.userId} and source_id = ${i.sourceId} for update`;
    if (dup) {
      if (i.onDuplicate !== "refresh") return { ok: false, skipped: "duplicate" };
      await tx`
        update notifications set read_at = null, archived_at = null, actor_id = ${i.actorId ?? null}, actor_label = ${i.actorLabel ?? null}, params = ${JSON.stringify(params)}::text::jsonb,
          review_state = ${i.reviewState ?? null}, created_at = ${iso(now)}, updated_at = ${iso(now)}, delivery_state = null, push_state = null, push_after = null, email_state = null, email_due_at = null
        where id = ${dup.id}`;
      return { ok: true, id: dup.id, folded: false };
    }
    if (i.groupKey && canFold(i.groupKey)) {
      const [open] = await tx<OpenRow[]>`
        select id, group_key, read_at, archived_at, created_at, updated_at, group_count, params from notifications
        where user_id = ${i.userId} and workspace_id = ${i.workspaceId} and group_key = ${i.groupKey} and read_at is null and archived_at is null
        order by updated_at desc limit 1 for update`;
      if (open && shouldFold({ groupKey: open.group_key, readAt: open.read_at, archivedAt: open.archived_at, createdAt: at(open.created_at), updatedAt: at(open.updated_at) }, i.groupKey, now)) {
        if (i.targetId && open.params.target_ids?.includes(i.targetId)) return { ok: false, skipped: "duplicate" }; // the same target again is a replay
        const next = foldInto({ groupCount: open.group_count, params: open.params as { target_ids?: string[] } }, i.targetId);
        await tx`update notifications set group_count = ${next.groupCount}, params = ${JSON.stringify(next.params)}::text::jsonb, updated_at = ${iso(now)} where id = ${open.id}`;
        return { ok: true, id: open.id, folded: true };
      }
    }
    const [row] = await tx<{ id: string }[]>`
      insert into notifications (workspace_id, user_id, actor_id, actor_label, page_id, kind, source_id, category, params, group_key, is_directed, review_state, created_at, updated_at)
      values (${i.workspaceId}, ${i.userId}, ${i.actorId ?? null}, ${i.actorLabel ?? null}, ${i.pageId ?? null}, ${KIND[i.event]}, ${i.sourceId}, ${route.category},
        ${JSON.stringify(params)}::text::jsonb, ${i.groupKey ?? null}, ${directed}, ${i.reviewState ?? null}, ${iso(now)}, ${iso(now)})
      on conflict (user_id, source_id) do nothing returning id`;
    return row ? { ok: true, id: row.id, folded: false } : { ok: false, skipped: "duplicate" };
  });
  if (result.ok && !result.folded && !i.skipEvaluate) await evaluateDelivery(sql, { ids: [result.id], now }).catch((e) => console.error("[notify] evaluate", (e as Error).message));
  return result;
}

/* ------------------------------------------------------- delivery evaluator */

type EvalRow = { id: string; workspace_id: string; user_id: string; kind: string; category: NotifyCategory | null; group_key: string | null; page_id: string | null; read_at: Date | null; archived_at: Date | null; review_state: string | null };
type EmailCfg = { mode?: string; smtp?: { host?: string; fromAddress?: string } } | null;

/**
 * Decides push and email for rows whose `delivery_state` is null (rows `notify` just made, and every older writer's row), from the
 * person's per-category choices, their devices and the organisation's Email setup. It only plans (push_state, push_after,
 * email_state, email_due_at); the send loops of phases 7 and 8 do the sending. Claimed with FOR UPDATE SKIP LOCKED, so two
 * processes never plan the same row. Returns how many rows it settled.
 */
export async function evaluateDelivery(sql: Sql, o: { ids?: string[]; now?: Date; limit?: number; appVisible?: (userId: string) => boolean } = {}): Promise<number> {
  const now = o.now ?? new Date();
  const since = new Date(now.getTime() - EVALUATE_WINDOW_MS);
  return sql.begin(async (tx: Tx) => {
    const rows = await tx<EvalRow[]>`
      select id, workspace_id, user_id, kind, category, group_key, page_id, read_at, archived_at, review_state from notifications
      where delivery_state is null and created_at > ${iso(since)} ${o.ids ? tx`and id = any(${o.ids}::uuid[])` : tx``}
      order by created_at limit ${o.limit ?? 200} for update skip locked`;
    if (!rows.length) return 0;
    const uids = [...new Set(rows.map((r) => r.user_id))];
    const wids = [...new Set(rows.map((r) => r.workspace_id))];
    const [people, prefs, devices, settings, orgs] = await Promise.all([
      tx<{ id: string; email: string; active: boolean; removed_at: Date | null }[]>`select id, email, active, removed_at from users where id = any(${uids}::uuid[])`,
      tx<{ user_id: string; categories: unknown; email_delay_minutes: number }[]>`select user_id, categories, email_delay_minutes from notification_preferences where user_id = any(${uids}::uuid[])`,
      tx<{ user_id: string }[]>`select distinct user_id from push_subscriptions where user_id = any(${uids}::uuid[]) and revoked_at is null`,
      tx<{ workspace_id: string; email_enabled: boolean; default_email_delay_minutes: number }[]>`select workspace_id, email_enabled, default_email_delay_minutes from platform_settings where workspace_id = any(${wids}::uuid[])`,
      tx<{ id: string; email: EmailCfg }[]>`select id, settings -> 'email' as email from workspaces where id = any(${wids}::uuid[])`,
    ]);
    const person = new Map(people.map((p) => [p.id, p]));
    const pref = new Map(prefs.map((p) => [p.user_id, p]));
    const hasDevice = new Set(devices.map((d) => d.user_id));
    const setting = new Map(settings.map((s) => [s.workspace_id, s]));
    const mailReady = new Map(orgs.map((w) => [w.id, w.email?.mode === "log" || (w.email?.mode === "smtp" && Boolean(w.email.smtp?.host && w.email.smtp.fromAddress))]));
    const access = new Map<string, boolean>();
    for (const r of rows) {
      const p = person.get(r.user_id);
      let skip = !p?.active || Boolean(p.removed_at) || Boolean(r.read_at) || Boolean(r.archived_at) || r.review_state === "cancelled";
      if (!skip && r.page_id) {
        const key = `${r.user_id}:${r.page_id}`;
        if (!access.has(key)) access.set(key, await canOpenPage(sql, r.user_id, r.page_id));
        skip = !access.get(key);
      }
      if (skip) {
        await tx`update notifications set delivery_state = 'skipped', push_state = 'none', email_state = 'none', push_after = null, email_due_at = null where id = ${r.id}`;
        continue;
      }
      const choice = resolveChoices(pref.get(r.user_id)?.categories)[r.category ?? categoryOf(r.kind)];
      const s = setting.get(r.workspace_id);
      const push = planPush({ now, categoryPush: choice.push, hasDevice: hasDevice.has(r.user_id), canFold: canFold(r.group_key), appVisible: o.appVisible?.(r.user_id) ?? false });
      const email = planEmail({
        now, categoryEmail: choice.email, delayMinutes: pref.get(r.user_id)?.email_delay_minutes ?? s?.default_email_delay_minutes ?? DEFAULT_EMAIL_DELAY_MINUTES,
        emailEnabled: (s?.email_enabled ?? true) && Boolean(mailReady.get(r.workspace_id)), hasAddress: Boolean(p?.email),
      });
      await tx`update notifications set delivery_state = 'evaluated', push_state = ${push.state}, push_after = ${iso(push.pushAfter)}, email_state = ${email.state}, email_due_at = ${iso(email.dueAt)} where id = ${r.id}`;
    }
    return rows.length;
  });
}
