/*
 * 7.7 SN-6 and SN-9: the push send loop, inside the collab process (registered by phase 11a; this file only exports start).
 * Every 5 s, one transaction per person claims their due items (`push_state = 'pending' and push_after <= now()`, FOR UPDATE
 * SKIP LOCKED) and saves the claim before sending, so neither a second process nor a restart sends twice. It re-checks that the person can still open the page and still wants push for the category, builds the
 * fixed-sentence payload and sends it to each live device through pinnedRequest. 404 or 410 revokes the device; 429 and 5xx retry
 * at 30 s, 2 min, 10 min (the attempt is kept in params.pushAttempt); a device with 5 failures in a row shows "Needs attention".
 * ponytail: a retry re-sends to every device of that item (same tag, so a browser replaces the earlier one).
 */
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import { categoryOf, resolveChoices, type NotifyCategory } from "../src/lib/notify/categories";
import { pushAction, pushOptions, pushOutcome, PUSH_LOOP_MS } from "../src/lib/notify/delivery";
import { noticeLink } from "../src/lib/automations/links";
import { buildPushPayload, type NotifyEvent, type PushPayload } from "../src/lib/notify/sentences";
import type { PinnedDeps } from "../src/server/net/pinned-request";
import { sendWebPush, vapidFromEnv, type Vapid } from "../src/server/push/webpush";
import { open } from "../src/server/secret-box";
import { accessNow } from "../src/server/access-sql";
import { canOpenNow } from "../src/server/notify/can-open";
import { alertChecker } from "../src/server/automations/alert-access";
import type { OrgRole } from "../src/lib/org";
import { failStuckSends, openOutbox } from "./email-send";
import { resolveUserLocale } from "../src/lib/format";
import { translator } from "../src/i18n/translator";
import { perLanguage } from "../src/server/recipient-words";

type Sql = ReturnType<typeof postgres>;
type Row = {
  id: string; user_id: string; workspace_id: string; email: string; kind: string; category: NotifyCategory | null; params: Record<string, unknown>; group_count: number;
  read_at: Date | null; archived_at: Date | null; push_after: Date | null; page_id: string | null; actor_label: string | null;
  actor_name: string | null; page_title: string | null; page_deleted_at: Date | null; user_settings: unknown; ws_settings: unknown;
};

const KIND_EVENT: Record<string, NotifyEvent> = {
  mention: "mention.created", comment_mention: "mention.created", comment: "comment.created", assignment: "row.person_added", review: "review.requested",
  form: "form.submitted", meeting: "meeting.added",
};
const EVENTS = new Set<string>(["mention.created", "comment.created", "comment.resolved", "comment.reopened", "row.person_added", "review.requested", "review.completed", "form.submitted", "teamspace.member_added", "meeting.added", "meeting.started", "summary.ready", "summary.failed", "notes.enhanced", "table.recompute_failed", "user.removed", "alert.fired", "alert.broken", "workflow.approval", "workflow.broken"]);

/** Exported for tests. */
export function payloadFor(r: Row, hideTitles: boolean, t: ReturnType<typeof translator>): PushPayload {
  const ev = typeof r.params?.event === "string" && EVENTS.has(r.params.event) ? (r.params.event as NotifyEvent) : KIND_EVENT[r.kind];
  if (!ev) return { n: r.id, url: `/inbox?n=${r.id}`, title: "Polarein", body: t("generic") }; // kinds with no fixed sentence: nothing of their content
  const outcome = r.params?.outcome === "approved" || r.params?.outcome === "changes_requested" || r.params?.outcome === "full" ? r.params.outcome : undefined;
  // 7.9 alerts and workflows carry the title made for this person; a workflow notice opens its own screen.
  const made = ev.startsWith("alert.") || ev.startsWith("workflow.");
  const payload = buildPushPayload({ id: r.id, event: ev, actor: r.actor_label ?? r.actor_name, title: made ? (r.params.title as string | null) : r.page_title, count: r.group_count, outcome }, { hideTitles }, t);
  const link = noticeLink(ev, r.params);
  return link ? { ...payload, url: link } : payload;
}

type Device = { id: string; endpoint: string; p256dh: string; auth_sealed: string };
type Claimed = { r: Row; category: NotifyCategory; hide: boolean; devices: Device[]; outboxId: string };

export type SendDeps = { vapid?: Vapid | null; pinned?: PinnedDeps; now?: () => Date; batch?: number };

/** One pass over the due items. Returns what happened, for tests and logs. */
export async function sendDuePush(sql: Sql, deps: SendDeps = {}) {
  const vapid = deps.vapid === undefined ? vapidFromEnv() : deps.vapid;
  const out = { sent: 0, skipped: 0, retried: 0, failed: 0 };
  await failStuckSends(sql);
  if (!vapid) return out; // push is off on this server: items stay pending
  const now = deps.now?.() ?? new Date();
  const words = perLanguage((language) => translator(language, "events"));
  const due = await sql<{ id: string; user_id: string }[]>`
    select id, user_id from notifications where push_state = 'pending' and push_after <= ${now} order by push_after limit ${deps.batch ?? 25}`;
  const byUser = new Map<string, string[]>();
  for (const r of due) (byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id)!).push(r.id);
  const log = (e: unknown) => {
    Sentry.captureException(e);
    console.error("[push-send]", (e as Error).message);
  };
  for (const ids of byUser.values()) {
    try {
      // One person per transaction: the claim (marked sent) is committed before anything goes out, so a crash never repeats a push.
      const { claimed, skipped } = await sql.begin(async (tx) => {
        const rows = await tx<Row[]>`
          select n.id, n.user_id, n.workspace_id, u.role, u.email, n.kind, n.category, n.params, n.group_count, n.read_at, n.archived_at, n.push_after, n.page_id, n.actor_label,
                 a.name as actor_name, p.title as page_title, p.deleted_at as page_deleted_at, u.settings as user_settings, w.settings as ws_settings
          from notifications n
          join users u on u.id = n.user_id
          join workspaces w on w.id = u.workspace_id
          left join users a on a.id = n.actor_id
          left join pages p on p.id = n.page_id
          where n.id = any(${ids}::uuid[]) and n.push_state = 'pending' and n.push_after <= ${now}
          order by n.push_after
          for update of n skip locked`;
        const claimed: Claimed[] = [];
        let skipped = 0;
        for (const r of rows) {
          const set = (state: "sent" | "skipped") => tx`update notifications set push_state = ${state}, push_after = null where id = ${r.id}`;
          let canOpen = false;
          if (!r.page_id) canOpen = (await accessNow(tx as never, r.user_id, r.user_id)).personOk;
          else if (!r.page_deleted_at) canOpen = await canOpenNow(tx as never, r.user_id, r.page_id);
          // 7.9: a client's share may have ended since the alert, and a column in its title may have been hidden.
          if (r.kind === "alert") {
            const alert = await alertChecker({ id: r.user_id, workspaceId: r.workspace_id, role: (r as Row & { role: OrgRole }).role })(r.params);
            canOpen &&= alert.show;
            if (alert.dropTitle) r.params = { ...r.params, title: "" };
          }
          const act = pushAction({ state: "pending", readAt: r.read_at, archivedAt: r.archived_at, canOpen, pushAfter: r.push_after, now });
          if (act === "wait") continue;
          const [prefs] = await tx<{ categories: unknown; push_hide_titles: boolean }[]>`select categories, push_hide_titles from notification_preferences where user_id = ${r.user_id}`;
          const category = r.category ?? categoryOf(r.kind);
          const devices = act === "send" && resolveChoices(prefs?.categories)[category].push
            ? await tx<Device[]>`select id, endpoint, p256dh, auth_sealed from push_subscriptions where user_id = ${r.user_id} and revoked_at is null`
            : [];
          if (!devices.length) { await set("skipped"); skipped++; continue; }
          await set("sent");
          // Seen in the outbox only if the send is cut off (email-send.ts): no page title, admins read the outbox.
          const outboxId = await openOutbox(tx as never, r.workspace_id, r.user_id, { to: r.email, subject: "Push notification", html: "", text: "" }, `push:${r.id}`);
          claimed.push({ r, category, hide: prefs?.push_hide_titles ?? false, devices: [...devices], outboxId });
        }
        return { claimed, skipped };
      });
      out.skipped += skipped;
      for (const c of claimed) {
        // Gone once the send has a result (the item and the device say which); left to read as failed if it never got one.
        await sendItem(c, vapid).then(() => sql`delete from outbox where id = ${c.outboxId} and status = 'sending'`).catch(log);
      }
    } catch (e) {
      log(e); // one person's failure doesn't hold up the others
    }
  }
  return out;

  async function sendItem({ r, category, hide, devices }: Claimed, keys: Vapid) {
    const payload = payloadFor(r, hide, words(resolveUserLocale(r.user_settings, r.ws_settings).language));
    const attempt = Number(r.params?.pushAttempt ?? 0);
    let sent = false;
    let retryAt: Date | null = null;
    for (const d of devices) {
      let status = 0;
      try {
        status = await sendWebPush({ endpoint: d.endpoint, p256dh: d.p256dh, auth: open(d.auth_sealed) }, payload, pushOptions(category), keys, deps.pinned);
      } catch { status = 599; } // blocked, timeout or network: counts as a server-side failure, retried
      const o = pushOutcome(status, attempt, now);
      if (o.kind === "sent") {
        sent = true;
        await sql`update push_subscriptions set last_success_at = ${now}, failure_count = 0, updated_at = now() where id = ${d.id}`;
      } else if (o.kind === "revoke_device") {
        await sql`update push_subscriptions set revoked_at = ${now}, last_error_at = ${now}, updated_at = now() where id = ${d.id}`;
      } else {
        await sql`update push_subscriptions set last_error_at = ${now}, failure_count = failure_count + 1, updated_at = now() where id = ${d.id}`;
        if (o.kind === "retry" && (!retryAt || o.after < retryAt)) retryAt = o.after;
      }
    }
    if (sent) out.sent++; // already marked by the claim
    else if (retryAt) {
      await sql`update notifications set push_state = 'pending', push_after = ${retryAt}, params = params || ${sql.json({ pushAttempt: attempt + 1 } as never)} where id = ${r.id} and push_state = 'sent'`;
      out.retried++;
    } else {
      // Every device was gone (revoked) or refused for good.
      await sql`update notifications set push_state = 'failed' where id = ${r.id} and push_state = 'sent'`;
      out.failed++;
    }
  }
}

export function startPushSend(sql: Sql, every = PUSH_LOOP_MS) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await sendDuePush(sql);
    } catch (e) {
      Sentry.captureException(e);
      console.error("[push-send]", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  return setInterval(tick, every);
}
