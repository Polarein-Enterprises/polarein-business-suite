"use client";

/* 7.4 Push status (PBS-7.4.5): counts of synced, waiting and failed rows, the oldest waiting item, and each failed row with its reason and Retry. Opened from a source's ••• menu. */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { getCalendarPushStatusAction, retryPushItemAction } from "@/server/calendar-push-actions";

type Status = Extract<Awaited<ReturnType<typeof getCalendarPushStatusAction>>, { ok: true }>["data"];

const minutesSince = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));

export function PushStatus({ open, onOpenChange, source }: { open: boolean; onOpenChange: (o: boolean) => void; source: { id: string; name: string } }) {
  const t = useTranslations("calendar.pushStatus");
  const ago = (iso: string) => {
    const m = minutesSince(iso);
    return m < 1 ? t("underMinute") : m < 60 ? t("minutes", { count: m }) : t("hours", { count: Math.round(m / 60) });
  };
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const load = useCallback(async () => {
    const r = await getCalendarPushStatusAction(source.id);
    if (r.ok) setS(r.data);
    else setError(r.error);
  }, [source.id]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  const retry = (itemId: string) =>
    start(async () => {
      const r = await retryPushItemAction(source.id, itemId);
      if (!r.ok) setError(r.error);
      await load();
    });

  const stat = (label: string, n: number, tone = "") => (
    <div className="flex flex-1 flex-col gap-0.5 rounded-md bg-surface-sunken px-3 py-2.5">
      <span className={cx("text-xl font-semibold tabular-nums text-ink", tone)}>{n}</span>
      <span className="text-sm text-ink-3">{label}</span>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("title", { name: source.name })} footer={<Button onClick={() => onOpenChange(false)}>{t("close")}</Button>}>
      {s === null && !error ? (
        <Skeleton className="h-16 w-full" />
      ) : s ? (
        <div className="flex flex-col gap-4">
          <div className="flex gap-2">
            {stat(t("synced"), s.synced)}
            {stat(t("waiting"), s.waiting)}
            {stat(t("failed"), s.failed, s.failed ? "text-danger-ink" : "")}
          </div>
          <p className="text-sm text-ink-3">
            {s.calendarName ? `${s.calendarName} · ` : ""}
            {s.pushStatus === "active" ? t("active") : s.pushStatus === "backfilling" ? t("backfilling") : s.pushStatus === "off" ? t("off") : s.pushStatus === "paused" ? t("paused") : t("attention")}
            {s.oldestWaiting && s.waiting ? ` · ${t("oldestWaiting", { time: ago(s.oldestWaiting) })}` : ""}
          </p>
          {s.reason ? <p className="text-sm text-danger-ink">{s.reason}</p> : null}
          {s.failedRows.length ? (
            <ul className="flex flex-col rounded-md border border-line px-3">
              {s.failedRows.map((f) => (
                <li key={f.itemId} className="flex items-center gap-3 border-b border-line-faint py-2 last:border-0">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm text-ink">{f.title}</span>
                    <span className="truncate text-sm text-danger-ink">{f.reason}</span>
                  </div>
                  <Button size="sm" onClick={() => retry(f.itemId)} disabled={pending}>
                    {t("retry")}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
