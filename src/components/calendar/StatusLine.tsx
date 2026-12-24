"use client";
import { useTranslations } from "next-intl";
import { Popover } from "@/components/ui/Popover";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { cx } from "@/components/ui/cx";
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
        <button type="button" className="flex min-h-8 w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-ink-3 transition-colors hover:bg-hover hover:text-ink-2 aria-expanded:bg-hover max-[767px]:min-h-11 max-[767px]:items-center">
          <ServiceLogo id="google_calendar" size={16} decorative className={cx("mt-px shrink-0", connection !== "ok" && "opacity-45 grayscale")} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className={cx("num", connection === "reconnect" && "text-danger-ink")}>{text}</span>
            {problems.map((p) => (
              <span key={p.sourceId} className="text-danger-ink">{t("tableFailed", { name: p.name ?? t("aTable") })}</span>
            ))}
          </span>
        </button>
      }
    >
      <ul className="flex flex-col gap-2 text-sm">
        {calendars.map((c) => (
          <li key={c.name} className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate text-ink">{c.name}</span>
            <span className={cx("num shrink-0 text-xs", c.state === "error" ? "text-danger-ink" : "text-ink-3")}>{c.state === "error" ? (c.error ?? t("error")) : c.syncedAt ? ago(c.syncedAt) : t("notYet")}</span>
          </li>
        ))}
        {problems.map((p) => (
          <li key={p.sourceId} className="flex items-baseline justify-between gap-3 text-danger-ink">
            <span className="min-w-0 truncate">{p.name ?? t("aTable")}</span>
            <span className="shrink-0 text-xs">{p.reason ?? t("couldNotLoad")}</span>
          </li>
        ))}
        {!calendars.length && !problems.length ? <li className="text-ink-3">{t("none")}</li> : null}
      </ul>
    </Popover>
  );
}
