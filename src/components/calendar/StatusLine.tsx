"use client";
import { useTranslations } from "next-intl";
import { Popover } from "@/components/ui/Popover";
import type { SourceStatus } from "@/lib/calendar/contracts";
import type { CalendarSyncInfo, ConnectionState } from "@/server/calendar/range";

/** "Google updated 2 min ago", read-only; its popover lists each calendar's sync time and any source that could not load. */
export function StatusLine({ syncedAt, calendars, sources, connection }: { syncedAt: string | null; calendars: CalendarSyncInfo[]; sources: SourceStatus[]; connection: ConnectionState }) {
  const t = useTranslations("calendar.status");
  const ago = (iso: string, now = Date.now()) => {
    const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
    return m < 1 ? t("justNow") : m < 60 ? t("minutes", { count: m }) : m < 1440 ? t("hours", { count: Math.round(m / 60) }) : t("days", { count: Math.round(m / 1440) });
  };
  const problems = sources.filter((s) => s.state === "broken" || s.state === "timeout");
  const text = connection === "none" ? t("notConnected") : connection === "reconnect" ? t("reconnect") : syncedAt ? t("updated", { time: ago(syncedAt) }) : t("notUpdated");
  return (
    <Popover
      side="top"
      className="w-72"
      trigger={
        <button type="button" className="flex w-full flex-col items-start gap-0.5 rounded-sm px-2 py-1.5 text-left text-xs text-ink-3 hover:bg-hover aria-expanded:bg-hover">
          <span>{text}</span>
          {problems.map((p) => (
            <span key={p.sourceId} className="text-danger-ink">{t("tableFailed", { name: p.name ?? t("aTable") })}</span>
          ))}
        </button>
      }
    >
      <ul className="flex flex-col gap-1.5">
        {calendars.map((c) => (
          <li key={c.name} className="flex justify-between gap-3">
            <span className="truncate">{c.name}</span>
            <span className={c.state === "error" ? "text-danger-ink" : "text-ink-3"}>{c.state === "error" ? (c.error ?? t("error")) : c.syncedAt ? ago(c.syncedAt) : t("notYet")}</span>
          </li>
        ))}
        {problems.map((p) => (
          <li key={p.sourceId} className="flex justify-between gap-3 text-danger-ink">
            <span className="truncate">{p.name ?? t("aTable")}</span>
            <span>{p.reason ?? t("couldNotLoad")}</span>
          </li>
        ))}
        {!calendars.length && !problems.length ? <li className="text-ink-3">{t("none")}</li> : null}
      </ul>
    </Popover>
  );
}
