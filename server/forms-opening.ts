/*
 * Scheduled form opening (PRD forms, "Forms open for chosen users at a scheduled time, with a notification"):
 * a 60-second loop in the collab process (started from server/collab.ts). A form whose `opens_at` has passed is
 * opened and its chosen people get an Inbox notification. One transaction per tick claims the due forms
 * (FOR UPDATE SKIP LOCKED) and moves `opens_at` on (the next repeat, or cleared), so a form opens once even with
 * a restart or two processes; the notification is also keyed per form and opening time. In-app only, no email.
 * A tick after downtime opens a missed form late, once; a repeating one skips to its next future time.
 * Repeats keep the wall time of the workspace's own time zone (Asia/Kolkata unless set).
 */
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import { translator } from "../src/i18n/translator";
import { nextOpening } from "../src/lib/forms";
import { resolveUserLocale } from "../src/lib/format";
import { perLanguage } from "../src/server/recipient-words";

const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 2 } as const;

export function startFormOpening(sql: postgres.Sql, every = 60_000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor("pbs-forms-opening", () => openDueForms(sql), MONITOR);
    } catch (e) {
      console.error("[forms-opening]", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}

/** One pass. Returns how many forms opened. Exported for the DB test. */
export async function openDueForms(sql: postgres.Sql, now = new Date(), only?: string[]): Promise<number> {
  const words = perLanguage((language) => {
    const t = translator(language, "server.form");
    return t;
  });
  return sql.begin(async (tx) => {
    const due = await tx<{ id: string; opens_at: Date; opens_repeat: "daily" | "weekly" | "monthly" | null; name: string; database_page_id: string; chosen: string[]; token: string; workspace_id: string; time_zone: string | null }[]>`
      select f.id, f.opens_at, f.opens_repeat, f.name, f.database_page_id, f.chosen_user_ids as chosen, f.token, p.workspace_id, w.settings ->> 'workspace.timezone' as time_zone
      from database_forms f join pages p on p.id = f.database_page_id and p.deleted_at is null
      join workspaces w on w.id = p.workspace_id and w.deleted_at is null
      where f.deleted_at is null and f.opens_at is not null and f.opens_at <= ${now.toISOString()}::timestamptz
        and (${only ?? null}::text[] is null or f.id::text = any(${only ?? null}::text[]))
      for update of f skip locked`;
    for (const f of due) {
      const at = new Date(f.opens_at); // the driver may hand back text
      const next = nextOpening(at, f.opens_repeat, now, f.time_zone ?? undefined);
      await tx`
        update database_forms set status = 'open', enabled = true, opens_at = ${next ? next.toISOString() : null}::timestamptz, opens_repeat = ${next ? f.opens_repeat : null},
          submissions_count = case when ${next !== null} then 0 else submissions_count end, updated_at = now()
        where id = ${f.id}`;
      if (!f.chosen.length) continue;
      const people = await tx<{ id: string; settings: unknown; ws_settings: unknown }[]>`
        select u.id, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id
        where u.id = any(${f.chosen}::uuid[]) and u.workspace_id = ${f.workspace_id} and u.active`;
      if (!people.length) continue;
      const notes = people.map((p) => {
        const t = words(resolveUserLocale(p.settings, p.ws_settings).language);
        return { uid: p.id, detail: { message: t("opened", { name: f.name }), href: `/f/${f.token}` } };
      });
      await tx`
        insert into notifications (workspace_id, user_id, page_id, kind, source_id, detail)
        select ${f.workspace_id}::uuid, n.uid, ${f.database_page_id}::uuid, 'reminder', ${`form-open:${f.id}:${Math.floor(at.getTime() / 1000)}`}::text, n.detail
        from jsonb_to_recordset(${JSON.stringify(notes)}::text::jsonb) as n(uid uuid, detail jsonb)
        on conflict (user_id, source_id) do nothing`;
    }
    return due.length;
  });
}
