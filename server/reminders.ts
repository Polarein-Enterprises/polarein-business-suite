/*
 * 4C reminders: a 60-second loop inside the collab process (started from server/collab.ts).
 * Each tick:
 * 1. syncChips: page bodies stored since the last tick are read for "@remind" chips (src/lib/mentions.ts
 *    reminderMentions) and mirrored into `reminders`: new chips added, moved ones re-armed, removed ones dropped.
 * 2. syncProps: date property reminders ("prop:<propId>" rows, set from the date cell) follow their cell:
 *    a changed date re-arms, a cleared one drops the reminder. Dates are wall times in the workspace time zone.
 * 3. fire: one UPDATE … RETURNING claims every due reminder (sent_at set in the same statement, SKIP LOCKED),
 *    so each fires once even with two processes; the Inbox notification is keyed per reminder and time.
 *    Then email, only if the workspace has email set up (Settings ▸ Workspace ▸ Email).
 * ponytail: syncProps scans every date-property reminder each tick; filter by pages.updated_at if there are thousands.
 * ponytail: the email transport repeats src/server/mailer.ts in a few lines, because that module is server-only
 * (Next) and can't load in this tsx process. Move both onto one shared module if mail grows.
 */
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import * as Y from "yjs";
import { translator } from "../src/i18n/translator";
import { formatDate, formatDateTime, resolveUserLocale, type UserLocale } from "../src/lib/format";
import { reminderMentions } from "../src/lib/mentions";
import type { OrgRole } from "../src/lib/org";
import { initialSent, notificationSource, propRemindAt } from "../src/lib/reminders";
import { escapeHtml } from "../src/lib/send";
import { hiddenPropIds } from "../src/server/hidden-props";
import { canOpenNow } from "../src/server/notify/can-open";
import { perLanguage } from "../src/server/recipient-words";
import { open } from "../src/server/secret-box";
import { smtpTransport } from "../src/server/smtp-host";

const DEFAULT_TZ = "Asia/Kolkata"; // appearance.ts DEFAULTS["workspace.timezone"]
const OVERLAP_MS = 10_000; // re-read docs stored around the last tick; every step is idempotent

// Cron check-ins; no-op until server/sentry.ts has initialised Sentry (no DSN = nothing sent).
const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 2 } as const;

export function startReminders(sql: postgres.Sql, every = 60_000) {
  let since = new Date(Date.now() - 86_400_000); // after a restart, catch up on the last day of edits
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor("pbs-reminders", async () => { since = await reminderTick(sql, since); }, MONITOR);
    } catch (e) {
      console.error("[reminders]", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}

const EN = { locale: "en-GB", timeZone: "UTC" };
/** A date cell's stored wall-clock value; only somebody who chose a date or time format sees it formatted. */
const wall = (v: string, loc: UserLocale) =>
  v
    .split("/")
    .map((s) => (!(loc.dateFormat || loc.timeFormat) ? s.replace("T", " ") : (s.length > 10 ? formatDateTime(s, loc, EN, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : formatDate(s, loc, EN)) || s))
    .join(" → ");

/** One pass of the loop. Returns the `since` for the next one. Exported for the one-off check script. */
export async function reminderTick(sql: postgres.Sql, since: Date) {
  const next = await syncChips(sql, since);
  await syncProps(sql);
  await meetingReminders(sql);
  const fired = await fire(sql);
  if (fired.length) await sendReminderEmails(sql, fired).catch((e) => console.error("[reminders] email", e));
  return next;
}

async function syncChips(sql: postgres.Sql, since: Date) {
  const [{ now }] = await sql<{ now: Date }[]>`select now()`;
  const docs = await sql<{ page_id: string; state: Buffer }[]>`select page_id, state from page_docs where updated_at > ${since}`;
  for (const d of docs) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(d.state));
    const found = reminderMentions(doc);
    doc.destroy();
    const rows = found.map((m) => ({ mid: m.mentionId, by: m.by, at: m.at.toISOString(), sent: initialSent(m.at, now)?.toISOString() ?? null }));
    if (rows.length)
      await sql`
        insert into reminders (workspace_id, user_id, page_id, source_id, remind_at, sent_at)
        select p.workspace_id, u.id, p.id, r.mid, r.at::timestamptz, r.sent::timestamptz
        from jsonb_to_recordset(${sql.json(rows)}) as r(mid text, by text, at text, sent text)
        join pages p on p.id = ${d.page_id}
        join users u on u.id::text = r.by and u.workspace_id = p.workspace_id and u.active
        on conflict (user_id, page_id, source_id) do update set remind_at = excluded.remind_at, sent_at = excluded.sent_at
        where reminders.remind_at is distinct from excluded.remind_at`;
    await sql`delete from reminders where page_id = ${d.page_id} and source_id not like 'prop:%' and not (source_id = any(${rows.map((r) => r.mid)}::text[]))`;
  }
  return new Date(now.getTime() - OVERLAP_MS);
}

async function syncProps(sql: postgres.Sql) {
  const rows = await sql<{ id: string; remind_at: Date; offset_minutes: number | null; value: unknown; tz: string }[]>`
    select r.id, r.remind_at, r.offset_minutes, p.props -> substring(r.source_id from 6) as value,
      coalesce(w.settings ->> 'workspace.timezone', ${DEFAULT_TZ}) as tz
    from reminders r join pages p on p.id = r.page_id join workspaces w on w.id = r.workspace_id
    where r.source_id like 'prop:%' and p.deleted_at is null`;
  const now = new Date();
  for (const r of rows) {
    const at = propRemindAt(r.value, r.offset_minutes ?? 0, r.tz);
    if (!at) await sql`delete from reminders where id = ${r.id}`;
    else if (at.getTime() !== r.remind_at.getTime()) await sql`update reminders set remind_at = ${at}, sent_at = ${initialSent(at, now)} where id = ${r.id}`;
  }
}

type Fired = { id: string; workspace_id: string; user_id: string; page_id: string; title: string; remind_at: Date; message: string; blockId: string };

async function fire(sql: postgres.Sql): Promise<Fired[]> {
  return sql.begin(async (tx) => {
    const claimed = await tx<{ id: string; workspace_id: string; user_id: string; page_id: string; parent_id: string | null; source_id: string; remind_at: Date; title: string; props: Record<string, unknown> | null; prop_name: string | null }[]>`
      update reminders r set sent_at = now()
      from pages p
      where p.id = r.page_id and p.deleted_at is null
        and r.id in (select id from reminders where sent_at is null and remind_at <= now() for update skip locked)
      returning r.id, r.workspace_id, r.user_id, r.page_id, p.parent_id, r.source_id, r.remind_at, p.title, p.props,
        (select name from database_props where id::text = substring(r.source_id from 6) and r.source_id like 'prop:%') as prop_name`;
    // 7.6 AC-25: checked again when it falls due. One for a page the person lost, or a column since hidden from them,
    // stays claimed (it never fires) and says nothing.
    const due: typeof claimed[number][] = [];
    for (const r of claimed) {
      if (!(await canOpenNow(tx as unknown as postgres.Sql, r.user_id, r.page_id))) continue;
      if (r.source_id.startsWith("prop:")) {
        const [u] = await tx<{ role: OrgRole }[]>`select role from users where id = ${r.user_id}`;
        if (!u || (await hiddenPropIds({ workspaceId: r.workspace_id, role: u.role }, r.parent_id ?? r.page_id)).has(r.source_id.slice(5))) continue;
      }
      due.push(r);
    }
    if (!due.length) return [];
    // Chip reminders: the block's current text and id, from the stored body.
    const chipPages = [...new Set(due.filter((r) => !r.source_id.startsWith("prop:")).map((r) => r.page_id))];
    const chips = new Map<string, { blockId: string; text: string }>();
    for (const d of chipPages.length ? await tx<{ page_id: string; state: Buffer }[]>`select page_id, state from page_docs where page_id = any(${chipPages}::uuid[])` : []) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(d.state));
      for (const m of reminderMentions(doc)) chips.set(`${d.page_id}:${m.mentionId}`, m);
      doc.destroy();
    }
    const owners = await tx<{ id: string; settings: unknown; ws_settings: unknown }[]>`
      select u.id, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id where u.id = any(${[...new Set(due.map((r) => r.user_id))]}::uuid[])`;
    const locales = new Map(owners.map((u) => [u.id, resolveUserLocale(u.settings, u.ws_settings)]));
    const words = perLanguage((language) => {
    const t = translator(language, "server.reminder");
    return t;
  });
    const fired: Fired[] = due.map((r) => {
      if (r.source_id.startsWith("prop:")) {
        const v = r.props?.[r.source_id.slice(5)];
        const loc = locales.get(r.user_id) ?? { language: "en" };
        const t = words(loc.language);
        return { ...r, blockId: "", message: t("property", { name: r.prop_name ?? t("date"), value: typeof v === "string" ? wall(v, loc) : "" }) };
      }
      const c = chips.get(`${r.page_id}:${r.source_id}`);
      return { ...r, blockId: c?.blockId ?? "", message: c?.text ?? "" };
    });
    const notes = fired.map((f) => ({ ws: f.workspace_id, uid: f.user_id, pid: f.page_id, src: notificationSource({ id: f.id, remindAt: f.remind_at }), detail: { message: f.message || undefined, blockId: f.blockId || undefined } }));
    await tx`
      insert into notifications (workspace_id, user_id, page_id, kind, source_id, detail)
      select n.ws, n.uid, n.pid, 'reminder', n.src, n.detail
      from jsonb_to_recordset(${tx.json(notes)}) as n(ws uuid, uid uuid, pid uuid, src text, detail jsonb)
      on conflict (user_id, source_id) do nothing`;
    return fired;
  });
}

type EmailCfg = { mode?: string; smtp?: { host?: string; port?: number; secure?: boolean; user?: string; pass?: string; fromName?: string; fromAddress?: string } };

/** Exported for the tests. */
export async function sendReminderEmails(sql: postgres.Sql, fired: Fired[]) {
  const wsIds = [...new Set(fired.map((f) => f.workspace_id))];
  const ws = await sql<{ id: string; email: EmailCfg | null }[]>`select id, settings -> 'email' as email from workspaces where id = any(${wsIds}::uuid[])`;
  const users = new Map(
    (await sql<{ id: string; email: string; settings: unknown; ws_settings: unknown }[]>`
      select u.id, u.email, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id
      where u.id = any(${[...new Set(fired.map((f) => f.user_id))]}::uuid[]) and u.active`).map((u) => [u.id, u]),
  );
  const words = perLanguage((language) => {
    const t = translator(language, "mail.reminder");
    return t;
  });
  const origin = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/+$/, "");
  for (const w of ws) {
    const cfg = w.email ?? {};
    const s = cfg.smtp;
    const ready = cfg.mode === "log" || (cfg.mode === "smtp" && Boolean(s?.host && s.fromAddress));
    if (!ready) continue; // "Not set up": Inbox only
    let send: ((to: string, subject: string, text: string, html: string) => Promise<unknown>) | null = null;
    if (cfg.mode === "smtp" && s) {
      let t: ReturnType<typeof smtpTransport> | null = null;
      send = async (to, subject, text, html) => (await (t ??= smtpTransport(s, s.user && s.pass ? open(s.pass) : ""))).sendMail({ from: { name: s.fromName || "PBS", address: s.fromAddress! }, to, subject, text, html });
    }
    for (const f of fired.filter((x) => x.workspace_id === w.id)) {
      const person = users.get(f.user_id);
      if (!person) continue;
      const to = person.email;
      const t = words(resolveUserLocale(person.settings, person.ws_settings).language);
      const title = f.title || t("untitled");
      const url = `${origin}/p/${f.page_id}${f.blockId ? `#${f.blockId}` : ""}`;
      const subject = t("subject", { title });
      const text = t("text", { message: f.message ? `${f.message}\n\n` : "", url });
      // The heading is one sentence, escaped whole; the bold word goes in after the escaping.
      const heading = escapeHtml(t("heading", { word: "\u0000", title })).replace("\u0000", () => `<strong>${escapeHtml(t("word"))}</strong>`);
      const html = `<p style="margin:0 0 16px">${heading}</p>${f.message ? `<p style="margin:0 0 16px">${escapeHtml(f.message)}</p>` : ""}<p><a href="${escapeHtml(url)}">${escapeHtml(t("open"))}</a></p>`;
      let status: "sent" | "logged" | "failed" = "logged";
      let error: string | null = null;
      if (send)
        try {
          await send(to, subject, text, html);
          status = "sent";
        } catch (e) {
          [status, error] = ["failed", (e instanceof Error ? e.message : String(e)).slice(0, 500)];
        }
      else console.info(`[pbs mail] log only: to=${to} subject=${JSON.stringify(subject)}`);
      await sql`insert into outbox (workspace_id, sender_id, "to", subject, html, text, status, error, page_id, item_ref, sent_at)
        values (${w.id}, ${f.user_id}, ${to}, ${subject}, ${html}, ${text}, ${status}, ${error}, ${f.page_id}, ${`reminder:${f.id}`}, ${status === "failed" ? null : new Date()})`;
    }
  }
}

/**
 * Planned meetings with a reminder (meetings.options.reminderMinutes): an Inbox reminder to everyone with an account on the
 * meeting once it is within that many minutes of starting. The notification is keyed by meeting and start time, so a tick
 * repeating it does nothing and a moved meeting reminds again. In-app only; nothing is emailed.
 */
export async function meetingReminders(sql: postgres.Sql) {
  const due = await sql<{ workspace_id: string; user_id: string; page_id: string; source_id: string; minutes: number; settings: unknown; ws_settings: unknown }[]>`
    select m.workspace_id, a.user_id, m.id as page_id, 'meeting-start:' || m.id || ':' || extract(epoch from m.held_at)::bigint as source_id,
      (m.options->>'reminderMinutes')::int as minutes, u.settings, w.settings as ws_settings
    from meetings m
    join pages p on p.id = m.id and p.deleted_at is null
    join meeting_attendees a on a.meeting_id = m.id and a.user_id is not null
    join users u on u.id = a.user_id
    join workspaces w on w.id = m.workspace_id
    where m.status = 'scheduled' and m.options ? 'reminderMinutes' and m.held_at > now()
      and m.held_at - ((m.options->>'reminderMinutes')::int * interval '1 minute') <= now()`;
  if (!due.length) return;
  const words = perLanguage((language) => {
    const t = translator(language, "server.reminder");
    return t;
  });
  const notes = due.map((d) => {
    const t = words(resolveUserLocale(d.settings, d.ws_settings).language);
    return { ws: d.workspace_id, uid: d.user_id, pid: d.page_id, src: d.source_id, detail: { message: d.minutes >= 1440 ? t("startsInADay") : t("startsInMinutes", { minutes: String(d.minutes) }) } };
  });
  await sql`
    insert into notifications (workspace_id, user_id, page_id, kind, source_id, detail)
    select n.ws, n.uid, n.pid, 'reminder', n.src, n.detail
    from jsonb_to_recordset(${JSON.stringify(notes)}::text::jsonb) as n(ws uuid, uid uuid, pid uuid, src text, detail jsonb)
    on conflict (user_id, source_id) do nothing`;
}
