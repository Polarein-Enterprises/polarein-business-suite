/*
 * 7.7 SN-7 and SN-13: email for unread alerts and the daily digest. Two loops in the collab process (registered by phase 11a, not here):
 * - startEmailSend: every 2 minutes. Claims due `notifications.email_state = 'pending'` rows (FOR UPDATE SKIP LOCKED), re-checks
 *   each one (read, archived, page gone, person no longer able to open it, category turned off, email off), then sends ONE email per
 *   person listing fixed sentences (names and titles; never page, comment or cell text), at most 6 an hour.
 * - startDigests: hourly. For each person whose chosen hour it is (once per local day) it lists followed pages they can still open.
 * Mail goes out through the organisation's own Email setting (mail-transport-shared.ts); log mode only writes the outbox.
 * No "server-only" imports: this runs in tsx next to access-recheck.ts, whose page check it reuses. The Next app imports the digest
 * builder for "Preview digest".
 * ponytail: one transaction per sweep holds the claimed rows while mail is sent (500 rows max, 20 s socket timeout each).
 */
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import { CATEGORIES, categoryOf, resolveChoices } from "../src/lib/notify/categories";
import { buildDigestLines, digestWindow, isDigestDue, signDigestToken, type Digest, type DigestEntry } from "../src/lib/notify/digest";
import { EMAIL_LOOP_MS, emailLines, emailSubject, planEmailRun, type EmailItem } from "../src/lib/notify/delivery";
import { ROUTES } from "../src/lib/notify/routing";
import { clean, sentence, type NotifyEvent } from "../src/lib/notify/sentences";
import { escapeHtml, oneLine } from "../src/lib/send";
import { resolveUserLocale } from "../src/lib/format";
import { translator } from "../src/i18n/translator";
import { perLanguage } from "../src/server/recipient-words";
import { mailReady, orgMailConfig, sendMail, type MailConfig, type OutMail } from "../src/server/mail-transport-shared";
import { canOpenLivePage } from "../src/server/access-sql";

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

/** Can this person still open the page (the shared rule, src/server/access-sql.ts). No page = a notice, always theirs. */
async function canOpen(sql: Sql, userId: string, pageId: string | null, cache: Map<string, boolean>): Promise<boolean> {
  if (!pageId) return true;
  const key = `${userId}:${pageId}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const ok = await canOpenLivePage(sql, userId, pageId);
  cache.set(key, ok);
  return ok;
}

const KIND_EVENT: Record<string, NotifyEvent> = { mention: "mention.created", comment_mention: "mention.created", comment: "comment.created", assignment: "row.person_added", review: "review.requested", form: "form.submitted", meeting: "meeting.added" };

type Row = { id: string; user_id: string; workspace_id: string; page_id: string | null; kind: string; category: string | null; params: Record<string, unknown> | null; group_count: number; read_at: Date | string | null; archived_at: Date | string | null; email_due_at: Date | string; actor_label: string | null; actor_name: string | null; page_title: string | null };

/** One fixed sentence for an alert. Names and titles only, shortened; no body text exists in these inputs. */
export function alertSentence(r: Pick<Row, "kind" | "params" | "group_count" | "actor_label" | "actor_name" | "page_title">, t = translator("en", "server.event")): string {
  const ev = r.params?.event;
  const event = typeof ev === "string" && ev in ROUTES ? (ev as NotifyEvent) : KIND_EVENT[r.kind];
  const outcome = r.params?.outcome === "changes_requested" ? "changes_requested" : r.params?.outcome === "approved" ? "approved" : undefined;
  if (event) return sentence(event, { actor: r.actor_label ?? r.actor_name, title: r.page_title, count: r.group_count, outcome }, undefined, t);
  const title = clean(r.page_title, 120) || t("noun.page");
  return r.kind === "reminder" ? t("reminder", { title }) : t("activity", { title });
}

export function renderAlertMail(to: string, sentences: string[], base = origin(), t = translator("en", "mail.alert")): OutMail {
  const { lines, more } = emailLines(sentences);
  const url = `${base}/inbox`;
  const subject = oneLine(emailSubject(sentences.length, t));
  const andMore = more ? t("more", { count: more }) : "";
  const text = t("text", { lines: [...lines, ...(andMore ? [andMore] : [])].join("\n"), url });
  const items = lines.map((l) => `<li style="margin:0 0 6px">${escapeHtml(l)}</li>`).join("") + (andMore ? `<li>${escapeHtml(andMore)}</li>` : "");
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#1d1d1f"><p style="margin:0 0 12px"><strong>${escapeHtml(subject)}</strong></p><ul style="margin:0 0 16px;padding-left:18px">${items}</ul><p><a href="${escapeHtml(url)}" style="display:inline-block;padding:8px 14px;border-radius:8px;background:#1d1d1f;color:#fff;text-decoration:none">${escapeHtml(t("openInbox"))}</a></p></div>`;
  return { to, subject, html, text };
}

async function writeOutbox(sql: Sql, workspaceId: string, userId: string, m: OutMail, r: { status: string; error: string | null }, itemRef: string) {
  await sql`insert into outbox (workspace_id, sender_id, "to", subject, html, text, status, error, item_ref, sent_at)
    values (${workspaceId}, ${userId}, ${m.to}, ${m.subject}, ${m.html}, ${m.text}, ${r.status}, ${r.error}, ${itemRef}, ${r.status === "failed" ? null : new Date().toISOString()}::timestamptz)`;
}

/** One pass of the 2-minute loop. Returns how many emails it sent or logged. `now` is a parameter so tests can move the clock. */
export async function emailSweep(sql: Sql, now = new Date(), base = origin()): Promise<number> {
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const rows = await t<Row[]>`
      select n.id, n.user_id, n.workspace_id, n.page_id, n.kind, n.category, n.params, n.group_count, n.read_at, n.archived_at, n.email_due_at,
        n.actor_label, a.name as actor_name, p.title as page_title
      from notifications n left join users a on a.id = n.actor_id left join pages p on p.id = n.page_id
      where n.email_state = 'pending' and n.email_due_at <= ${now.toISOString()}::timestamptz
      order by n.email_due_at limit ${BATCH} for update of n skip locked`;
    if (!rows.length) return 0;
    const byUser = new Map<string, Row[]>();
    for (const r of rows) (byUser.get(r.user_id) ?? byUser.set(r.user_id, []).get(r.user_id)!).push(r);
    const orgs = new Map<string, Awaited<ReturnType<typeof orgMail>>>();
    const access = new Map<string, boolean>();
    const mark = async (ids: string[], state: "sent" | "skipped" | "failed") => { if (ids.length) await t`update notifications set email_state = ${state}, updated_at = now() where id = any(${ids}::uuid[])`; };
    let sent = 0;
    const words = perLanguage((language) => ({ event: translator(language, "server.event"), mail: translator(language, "mail.alert") }));
    for (const [userId, mine] of byUser) {
      const [u] = await t<{ email: string; active: boolean; removed_at: Date | null; workspace_id: string; settings: unknown; ws_settings: unknown }[]>`
        select u.email, u.active, u.removed_at, u.workspace_id, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id where u.id = ${userId}`;
      const org = u ? (orgs.get(u.workspace_id) ?? orgs.set(u.workspace_id, await orgMail(t, u.workspace_id)).get(u.workspace_id)!) : null;
      if (!u || !u.active || u.removed_at || !u.email || !org?.enabled) { await mark(mine.map((r) => r.id), "skipped"); continue; }
      const [prefs] = await t<{ categories: unknown; email_delay_minutes: number }[]>`select categories, email_delay_minutes from notification_preferences where user_id = ${userId}`;
      const choices = resolveChoices(prefs?.categories);
      const items: EmailItem[] = [];
      for (const r of mine) {
        const wanted = choices[r.category && (CATEGORIES as readonly string[]).includes(r.category) ? (r.category as (typeof CATEGORIES)[number]) : categoryOf(r.kind)].email && (prefs?.email_delay_minutes ?? 30) > 0;
        const ok = wanted && r.workspace_id === u.workspace_id && (await canOpen(t, userId, r.page_id, access));
        items.push({ id: r.id, state: "pending", dueAt: new Date(r.email_due_at), readAt: date(r.read_at), archivedAt: date(r.archived_at), canOpen: ok });
      }
      const [{ n }] = await t<{ n: number }[]>`select count(*)::int as n from outbox where sender_id = ${userId} and item_ref like 'alert:%' and created_at > ${new Date(now.getTime() - 3_600_000).toISOString()}::timestamptz`;
      const run = planEmailRun(items, now, n);
      await mark(run.skip, "skipped");
      if (!run.mail) continue;
      const byId = new Map(mine.map((r) => [r.id, r]));
      const say = words(resolveUserLocale(u.settings, u.ws_settings).language);
      const mail = renderAlertMail(u.email, run.send.map((id) => alertSentence(byId.get(id)!, say.event)), base, say.mail);
      const res = await sendMail(org.cfg, mail);
      await writeOutbox(t, u.workspace_id, userId, mail, res, `alert:${run.send[0]}`);
      await mark(run.send, res.status === "failed" ? "failed" : "sent");
      if (res.status !== "failed") sent++;
    }
    return sent;
  });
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
    const org = orgs.get(p.workspace_id) ?? orgs.set(p.workspace_id, await orgMail(sql, p.workspace_id)).get(p.workspace_id)!;
    const last = date(p.last);
    if (!isDigestDue({ now, enabled: true, hour: p.hour, weekdaysOnly: p.weekdays, timeZone: org.tz, lastDigestAt: last, emailEnabled: org.enabled })) continue;
    const [claimed] = await sql<{ epoch: number }[]>`update notification_preferences set last_digest_at = ${now.toISOString()}::timestamptz, updated_at = now()
      where user_id = ${p.user_id} and last_digest_at is not distinct from ${last ? last.toISOString() : null}::timestamptz and digest_enabled returning digest_unsub_epoch as epoch`;
    if (!claimed) continue;
    const { since, until } = digestWindow(last, now);
    const say = words(resolveUserLocale(p.settings, p.ws_settings).language);
    const d = await buildDigest(sql, { id: p.user_id, workspace_id: p.workspace_id }, since, until, say);
    if (!d) continue;
    const secret = process.env.APP_SECRET ?? "";
    const mail = renderDigestMail(p.email, d, `${base}/unsubscribe/${signDigestToken(p.user_id, claimed.epoch, secret)}`, base, say);
    const res = await sendMail(org.cfg, mail);
    await writeOutbox(sql, p.workspace_id, p.user_id, mail, res, `digest:${p.user_id}:${now.toISOString().slice(0, 10)}`);
    if (res.status !== "failed") sent++;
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
