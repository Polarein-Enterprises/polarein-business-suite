/*
 * 7.7 SN-7 and SN-13: email for unread alerts and the daily digest. Two loops in the collab process (registered by phase 11a, not here):
 * - startEmailSend: every 2 minutes. Claims due `notifications.email_state = 'pending'` rows, one person per transaction (FOR
 *   UPDATE SKIP LOCKED) and saved before the mail goes; re-checks
 *   each one (read, archived, page gone, person no longer able to open it, category turned off, email off), then sends ONE email per
 *   person listing fixed sentences (names and titles; never page, comment or cell text), at most 6 an hour.
 * - startDigests: hourly. For each person whose chosen hour it is (once per local day) it lists followed pages they can still open.
 * Mail goes out through the organisation's own Email setting (mail-transport-shared.ts); log mode only writes the outbox.
 * No "server-only" imports: this runs in tsx next to access-recheck.ts, whose page check it reuses. The Next app imports the digest
 * builder for "Preview digest".
 */
import type { OrgRole } from "../src/lib/org";
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import { CATEGORIES, categoryOf, resolveChoices } from "../src/lib/notify/categories";
import { buildDigestLines, digestWindow, isDigestDue, signDigestToken, type Digest, type DigestEntry } from "../src/lib/notify/digest";
import { EMAIL_LOOP_MS, emailLines, emailSubject, planEmailRun, type EmailItem } from "../src/lib/notify/delivery";
import { ROUTES } from "../src/lib/notify/routing";
import { noticeLink } from "../src/lib/automations/links";
import { clean, sentence, type NotifyEvent } from "../src/lib/notify/sentences";
import { escapeHtml, oneLine } from "../src/lib/send";
import { resolveUserLocale } from "../src/lib/format";
import { translator } from "../src/i18n/translator";
import { perLanguage } from "../src/server/recipient-words";
import { mailReady, orgMailConfig, sendMail, type MailConfig, type OutMail } from "../src/server/mail-transport-shared";
import { canOpenNow } from "../src/server/notify/can-open";
import { alertChecker } from "../src/server/automations/alert-access";

type Sql = postgres.Sql;
const DEFAULT_TZ = "Asia/Kolkata"; // appearance.ts DEFAULTS["workspace.timezone"]
const DIGEST_LOOP_MS = 3_600_000;
const BATCH = 500;
/** This client may hand timestamps back as strings (the app's driver setup), so every date read goes through here. */
const date = (v: Date | string | null) => (v ? new Date(v) : null);
const origin = () => (process.env.APP_URL ?? "http://localhost:3100").replace(/\/+$/, "");

/** Per organisation: its mail setup, whether alerts may go out (master switch on and mail ready), and its time zone. Cached per sweep. */
export async function orgMail(sql: Sql, workspaceId: string): Promise<{ cfg: MailConfig; enabled: boolean; tz: string }> {
  const cfg = await orgMailConfig(sql, workspaceId);
  const [p] = await sql<{ email_enabled: boolean }[]>`select email_enabled from platform_settings where workspace_id = ${workspaceId}`;
  const [w] = await sql<{ tz: string | null }[]>`select settings ->> 'workspace.timezone' as tz from workspaces where id = ${workspaceId}`;
  return { cfg, enabled: (p?.email_enabled ?? true) && mailReady(cfg), tz: w?.tz || DEFAULT_TZ };
}

/** Can this person still open the page (the shared rule, src/server/notify/can-open.ts). No page = a notice, always theirs. */
async function canOpen(sql: Sql, userId: string, pageId: string | null, cache: Map<string, boolean>): Promise<boolean> {
  if (!pageId) return true;
  const key = `${userId}:${pageId}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const ok = await canOpenNow(sql, userId, pageId);
  cache.set(key, ok);
  return ok;
}

const KIND_EVENT: Record<string, NotifyEvent> = { mention: "mention.created", comment_mention: "mention.created", comment: "comment.created", assignment: "row.person_added", review: "review.requested", form: "form.submitted", meeting: "meeting.added" };

type Row = { id: string; user_id: string; workspace_id: string; page_id: string | null; kind: string; category: string | null; params: Record<string, unknown> | null; group_count: number; read_at: Date | string | null; archived_at: Date | string | null; email_due_at: Date | string; actor_label: string | null; actor_name: string | null; page_title: string | null };

/** One fixed sentence for an alert. Names and titles only, shortened; no body text exists in these inputs. */
export function alertSentence(r: Pick<Row, "kind" | "params" | "group_count" | "actor_label" | "actor_name" | "page_title">, t = translator("en", "events")): string {
  const ev = r.params?.event;
  const event = typeof ev === "string" && ev in ROUTES ? (ev as NotifyEvent) : KIND_EVENT[r.kind];
  const outcome = r.params?.outcome === "changes_requested" || r.params?.outcome === "approved" || r.params?.outcome === "full" ? r.params.outcome : undefined;
  // A 7.9 alert carries the title made for this person (hidden columns left out), so the stored one is never used.
  const shown = event?.startsWith("alert.") || event?.startsWith("workflow.") ? (r.params?.title as string | null) : r.page_title;
  if (event) return sentence(event, { actor: r.actor_label ?? r.actor_name, title: shown, count: r.group_count, outcome }, undefined, t);
  const title = clean(r.page_title, 120) || t("noun.page");
  return r.kind === "reminder" ? t("reminder", { title }) : t("activity", { title });
}

/** `links`: for each sentence, the screen it opens when it is more than the Inbox (7.9 approvals), else null. */
export function renderAlertMail(to: string, sentences: string[], base = origin(), t = translator("en", "mail.alert"), links: (string | null)[] = []): OutMail {
  const { lines, more } = emailLines(sentences);
  const url = `${base}/inbox`;
  const subject = oneLine(emailSubject(sentences.length, t));
  const andMore = more ? t("more", { count: more }) : "";
  const text = t("text", { lines: [...lines.map((l, n) => (links[n] ? `${l} ${base}${links[n]}` : l)), ...(andMore ? [andMore] : [])].join("\n"), url });
  const items = lines.map((l, n) => `<li style="margin:0 0 6px">${links[n] ? `<a href="${escapeHtml(base + links[n])}">${escapeHtml(l)}</a>` : escapeHtml(l)}</li>`).join("") + (andMore ? `<li>${escapeHtml(andMore)}</li>` : "");
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#1d1d1f"><p style="margin:0 0 12px"><strong>${escapeHtml(subject)}</strong></p><ul style="margin:0 0 16px;padding-left:18px">${items}</ul><p><a href="${escapeHtml(url)}" style="display:inline-block;padding:8px 14px;border-radius:8px;background:#1d1d1f;color:#fff;text-decoration:none">${escapeHtml(t("openInbox"))}</a></p></div>`;
  return { to, subject, html, text };
}

/*
 * A mail is written to the outbox as "sending" before it goes and given its result after. One that is still "sending" after 10
 * minutes was cut off by a stop or a database failure: it may or may not have gone, so it reads as failed and is not sent again.
 */
export async function openOutbox(sql: Sql, workspaceId: string, userId: string, m: { to: string; subject: string; html: string; text: string }, itemRef: string): Promise<string> {
  const [r] = await sql<{ id: string }[]>`insert into outbox (workspace_id, sender_id, "to", subject, html, text, status, item_ref)
    values (${workspaceId}, ${userId}, ${m.to}, ${m.subject}, ${m.html}, ${m.text}, 'sending', ${itemRef}) returning id`;
  return r.id;
}

export async function closeOutbox(sql: Sql, id: string, r: { status: string; error: string | null }) {
  await sql`update outbox set status = ${r.status}, error = ${r.error}, sent_at = ${r.status === "failed" ? null : new Date().toISOString()}::timestamptz where id = ${id}`;
}

export const MAY_HAVE_BEEN_SENT = "May have been sent: PBS stopped while sending it. It is not sent again.";

export async function failStuckSends(sql: Sql) {
  await sql`update outbox set status = 'failed', error = ${MAY_HAVE_BEEN_SENT} where status = 'sending' and created_at < now() - interval '10 minutes'`;
}

/** Minutes before the 2nd to 5th try of an alert mail that surely did not go out; after the 5th it stays failed. */
export const MAIL_RETRY_MINUTES = [5, 15, 60, 240];

/**
 * One pass of the 2-minute loop. Returns how many emails it sent or logged. `now` is a parameter so tests can move the clock.
 * One person at a time: their alerts are claimed (marked sent, with a "sending" outbox row) and committed, then the mail goes. A
 * crash in between never repeats it (a possible double mail is worse than a missing one), and the row says what happened.
 */
export async function emailSweep(sql: Sql, now = new Date(), base = origin()): Promise<number> {
  await failStuckSends(sql);
  const due = await sql<{ id: string; user_id: string }[]>`
    select id, user_id from notifications where email_state = 'pending' and email_due_at <= ${now.toISOString()}::timestamptz order by email_due_at limit ${BATCH}`;
  const byUser = new Map<string, string[]>();
  for (const r of due) (byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id)!).push(r.id);
  const orgs = new Map<string, Awaited<ReturnType<typeof orgMail>>>();
  const words = perLanguage((language) => ({ event: translator(language, "events"), mail: translator(language, "mail.alert") }));
  let sent = 0;
  for (const [userId, ids] of byUser) {
    try {
      const claim = await sql.begin((tx) => claimAlerts(tx as unknown as Sql, userId, ids, now, base, orgs, words));
      if (!claim) continue;
      const res = await sendMail(claim.cfg, claim.mail);
      if (res.status !== "failed") sent++;
      else {
        // Back from the claim, only where nothing newer has happened to the item since.
        // The try number lives in the item's params; a new alert event (notify refresh) replaces params and so starts over.
        const wait = res.retry ? MAIL_RETRY_MINUTES[claim.tries - 1] : undefined;
        if (!wait) await sql`update notifications set email_state = 'failed', updated_at = now() where id = any(${claim.send}::uuid[]) and email_state = 'sent'`;
        else await sql`update notifications set email_state = 'pending', email_due_at = ${new Date(now.getTime() + wait * 60_000).toISOString()}::timestamptz, params = coalesce(params, '{}'::jsonb) || jsonb_build_object('mail_tries', ${claim.tries}::int), updated_at = now() where id = any(${claim.send}::uuid[]) and email_state = 'sent'`;
      }
      await closeOutbox(sql, claim.outboxId, res);
    } catch (e) {
      // One person's failure doesn't hold up the others.
      Sentry.captureException(e);
      console.error("[email-send]", (e as Error).message);
    }
  }
  return sent;
}

type Words = (language: string) => { event: ReturnType<typeof translator>; mail: ReturnType<typeof translator> };

/** Inside a transaction: locks one person's due alerts, skips what mustn't be mailed and marks the rest sent. Null: nothing to send. */
async function claimAlerts(t: Sql, userId: string, ids: string[], now: Date, base: string, orgs: Map<string, Awaited<ReturnType<typeof orgMail>>>, words: Words) {
  const mine = await t<Row[]>`
    select n.id, n.user_id, n.workspace_id, n.page_id, n.kind, n.category, n.params, n.group_count, n.read_at, n.archived_at, n.email_due_at,
      n.actor_label, a.name as actor_name, p.title as page_title
    from notifications n left join users a on a.id = n.actor_id left join pages p on p.id = n.page_id
    where n.id = any(${ids}::uuid[]) and n.email_state = 'pending' and n.email_due_at <= ${now.toISOString()}::timestamptz
    order by n.email_due_at for update of n skip locked`;
  if (!mine.length) return null;
  const mark = async (list: string[], state: "sent" | "skipped") => { if (list.length) await t`update notifications set email_state = ${state}, updated_at = now() where id = any(${list}::uuid[])`; };
  const [u] = await t<{ email: string; active: boolean; removed_at: Date | null; workspace_id: string; settings: unknown; ws_settings: unknown; role: OrgRole }[]>`
    select u.role, u.email, u.active, u.removed_at, u.workspace_id, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id where u.id = ${userId}`;
  const org = u ? (orgs.get(u.workspace_id) ?? orgs.set(u.workspace_id, await orgMail(t, u.workspace_id)).get(u.workspace_id)!) : null;
  if (!u || !u.active || u.removed_at || !u.email || !org?.enabled) { await mark(mine.map((r) => r.id), "skipped"); return null; }
  const [prefs] = await t<{ categories: unknown; email_delay_minutes: number }[]>`select categories, email_delay_minutes from notification_preferences where user_id = ${userId}`;
  const choices = resolveChoices(prefs?.categories);
  const items: EmailItem[] = [];
  const access = new Map<string, boolean>();
  // 7.9: a client's share may have ended since the alert, and a column in its title may have been hidden.
  const check = alertChecker({ id: userId, workspaceId: u.workspace_id, role: u.role });
  for (const r of mine) {
    const alert = r.kind === "alert" ? await check(r.params) : null;
    if (alert?.dropTitle) r.params = { ...r.params, title: "" };
    const wanted = choices[r.category && (CATEGORIES as readonly string[]).includes(r.category) ? (r.category as (typeof CATEGORIES)[number]) : categoryOf(r.kind)].email && (prefs?.email_delay_minutes ?? 30) > 0;
    const ok = wanted && r.workspace_id === u.workspace_id && (await canOpen(t, userId, r.page_id, access)) && alert?.show !== false;
    items.push({ id: r.id, state: "pending", dueAt: new Date(r.email_due_at), readAt: date(r.read_at), archivedAt: date(r.archived_at), canOpen: ok });
  }
  const [{ n }] = await t<{ n: number }[]>`select count(*)::int as n from outbox where sender_id = ${userId} and item_ref like 'alert:%' and created_at > ${new Date(now.getTime() - 3_600_000).toISOString()}::timestamptz`;
  const run = planEmailRun(items, now, n);
  await mark(run.skip, "skipped");
  if (!run.mail) return null;
  const byId = new Map(mine.map((r) => [r.id, r]));
  const say = words(resolveUserLocale(u.settings, u.ws_settings).language);
  const mail = renderAlertMail(u.email, run.send.map((id) => alertSentence(byId.get(id)!, say.event)), base, say.mail, run.send.map((id) => noticeLink(byId.get(id)!.params?.event, byId.get(id)!.params)));
  const tries = 1 + Math.max(...run.send.map((id) => Number(byId.get(id)!.params?.mail_tries) || 0));
  await mark(run.send, "sent");
  const outboxId = await openOutbox(t, u.workspace_id, userId, mail, `alert:${run.send[0]}`);
  return { cfg: org.cfg, mail, send: run.send, tries, outboxId };
}

/* ---- digest ---- */

/** Followed pages the person can still open, edited by others in the window: grouped lines, never any text. Null when empty. */
export async function buildDigest(sql: Sql, user: { id: string; workspace_id: string }, since: Date, until: Date, t = translator("en", "mail.digest")): Promise<Digest | null> {
  const cand = await sql<{ id: string; title: string; teamspace: string | null; editor: string | null; edited_here: boolean; rows: number; comments: number }[]>`
    select p.id, p.title, t.name as teamspace, ed.name as editor,
      (p.last_edited_at > ${since.toISOString()}::timestamptz and p.last_edited_at <= ${until.toISOString()}::timestamptz and p.last_edited_by is distinct from ${user.id}) as edited_here,
      (select count(*)::int from pages r where r.parent_id = p.id and r.deleted_at is null and r.last_edited_at > ${since.toISOString()}::timestamptz and r.last_edited_at <= ${until.toISOString()}::timestamptz and r.last_edited_by is distinct from ${user.id}) as rows,
      (select coalesce(sum(n.group_count), 0)::int from notifications n where n.user_id = ${user.id} and n.page_id = p.id and (n.category = 'comment' or n.kind in ('comment', 'comment_mention')) and n.created_at > ${since.toISOString()}::timestamptz and n.created_at <= ${until.toISOString()}::timestamptz) as comments
    from follows f join pages p on p.id = f.page_id left join teamspaces t on t.id = p.teamspace_id left join users ed on ed.id = p.last_edited_by
    where f.user_id = ${user.id} and f.mode = 'following' and p.workspace_id = ${user.workspace_id} and p.deleted_at is null
    order by p.last_edited_at desc nulls last limit 300`;
  const entries: DigestEntry[] = [];
  const cache = new Map<string, boolean>();
  for (const c of cand) {
    if (!c.edited_here && !c.rows && !c.comments) continue;
    if (!(await canOpen(sql, user.id, c.id, cache))) continue;
    entries.push({ teamspace: c.teamspace ?? t("private"), title: c.title, editors: c.edited_here && c.editor ? [c.editor] : [], rowsUpdated: c.rows, newComments: c.comments });
  }
  return buildDigestLines(entries, undefined, t);
}

export function renderDigestMail(to: string, d: Digest, unsubscribeUrl: string, base = origin(), t = translator("en", "mail.digest")): OutMail {
  const subject = oneLine(t("subject", { count: d.shown + d.more }));
  const more = d.more ? t("more", { count: d.more }) : "";
  const text = [...d.groups.flatMap((g) => [g.teamspace, ...g.lines.map((l) => `  ${l}`), ""]), ...(more ? [more, ""] : []), t("openAt", { url: base }), t("unsubscribeAt", { url: unsubscribeUrl })].join("\n");
  const groups = d.groups.map((g) => `<p style="margin:0 0 4px"><strong>${escapeHtml(g.teamspace)}</strong></p><ul style="margin:0 0 14px;padding-left:18px">${g.lines.map((l) => `<li style="margin:0 0 4px">${escapeHtml(l)}</li>`).join("")}</ul>`).join("");
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#1d1d1f">${groups}${more ? `<p>${escapeHtml(more)}</p>` : ""}<p><a href="${escapeHtml(base)}">${escapeHtml(t("open"))}</a></p><p style="font-size:12px;color:#6e6e73"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#6e6e73">${escapeHtml(t("unsubscribe"))}</a></p></div>`;
  return { to, subject, html, text, listUnsubscribe: unsubscribeUrl };
}

/** Hourly pass. Returns how many digests went out. The claim (last_digest_at moved in one UPDATE) makes each person's day fire once, even from two processes; an empty digest is not sent but the day is still used. */
export async function digestSweep(sql: Sql, now = new Date(), base = origin()): Promise<number> {
  const people = await sql<{ user_id: string; email: string; workspace_id: string; hour: number; weekdays: boolean; last: Date | string | null; settings: unknown; ws_settings: unknown }[]>`
    select np.user_id, u.email, u.workspace_id, np.digest_hour as hour, np.digest_weekdays_only as weekdays, np.last_digest_at as last, u.settings, w.settings as ws_settings
    from notification_preferences np join users u on u.id = np.user_id join workspaces w on w.id = u.workspace_id
    where np.digest_enabled and u.active and u.removed_at is null`;
  const orgs = new Map<string, Awaited<ReturnType<typeof orgMail>>>();
  const words = perLanguage((language) => translator(language, "mail.digest"));
  let sent = 0;
  for (const p of people) {
    // Their day is claimed first. If nothing surely left, it is given back, so the next digest still covers these hours.
    let claimedFrom: { last: Date | null } | null = null;
    let handedOver = false;
    const giveBack = async () => {
      if (claimedFrom) await sql`update notification_preferences set last_digest_at = ${claimedFrom.last?.toISOString() ?? null}::timestamptz, updated_at = now()
        where user_id = ${p.user_id} and last_digest_at = ${now.toISOString()}::timestamptz`;
    };
    try {
      const org = orgs.get(p.workspace_id) ?? orgs.set(p.workspace_id, await orgMail(sql, p.workspace_id)).get(p.workspace_id)!;
      const last = date(p.last);
      if (!isDigestDue({ now, enabled: true, hour: p.hour, weekdaysOnly: p.weekdays, timeZone: org.tz, lastDigestAt: last, emailEnabled: org.enabled })) continue;
      const [claimed] = await sql<{ epoch: number }[]>`update notification_preferences set last_digest_at = ${now.toISOString()}::timestamptz, updated_at = now()
        where user_id = ${p.user_id} and last_digest_at is not distinct from ${last ? last.toISOString() : null}::timestamptz and digest_enabled returning digest_unsub_epoch as epoch`;
      if (!claimed) continue;
      claimedFrom = { last };
      const { since, until } = digestWindow(last, now);
      const say = words(resolveUserLocale(p.settings, p.ws_settings).language);
      const d = await buildDigest(sql, { id: p.user_id, workspace_id: p.workspace_id }, since, until, say);
      if (!d) continue;
      const secret = process.env.APP_SECRET ?? "";
      const mail = renderDigestMail(p.email, d, `${base}/unsubscribe/${signDigestToken(p.user_id, claimed.epoch, secret)}`, base, say);
      const outboxId = await openOutbox(sql, p.workspace_id, p.user_id, mail, `digest:${p.user_id}:${now.toISOString().slice(0, 10)}`);
      handedOver = true;
      const res = await sendMail(org.cfg, mail);
      if (res.status !== "failed") sent++;
      else if (res.retry) await giveBack();
      await closeOutbox(sql, outboxId, res);
    } catch (e) {
      if (!handedOver) await giveBack().catch(() => {});
      // One person's failure doesn't end the run for the others.
      Sentry.captureException(e);
      console.error("[digest]", (e as Error).message);
    }
  }
  return sent;
}

/* ---- loops (phase 11a registers these from server/collab.ts) ---- */

function loop(name: string, every: number, fn: () => Promise<unknown>) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor(name, async () => { await fn(); }, { schedule: { type: "interval", value: Math.max(1, Math.round(every / 60_000)), unit: "minute" }, checkinMargin: 5, maxRuntime: 10 });
    } catch (e) {
      console.error(`[${name}]`, e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}
export const startEmailSend = (sql: Sql, every = EMAIL_LOOP_MS) => loop("pbs-email-send", every, () => emailSweep(sql));
export const startDigests = (sql: Sql, every = DIGEST_LOOP_MS) => loop("pbs-digests", every, () => digestSweep(sql));
