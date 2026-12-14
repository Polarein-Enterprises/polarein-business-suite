"use client";

/*
 * 5B Page analytics (page ⋯ ▸ Page analytics): views, unique viewers and editors over 7, 30 or 90 days, a bar per
 * day, and who viewed for people with Full access (teamspace owners have it). A view is one person on one day.
 * Mounted once by the page menu; openPageAnalytics() opens it. Server: src/server/analytics.ts.
 */
import { useEffect, useState } from "react";
import type { PageAnalytics as Data } from "@/server/analytics";
import { getPageAnalytics } from "@/server/page-tools";
import { Dialog } from "@/components/ui/Dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";

const EVENT = "pbs:page-analytics";
export const openPageAnalytics = () => window.dispatchEvent(new Event(EVENT));
const RANGES = [7, 30, 90] as const;
type Days = (typeof RANGES)[number];

const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

export function PageAnalytics({ pageId }: { pageId: string }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<Days>(30);
  const [result, setResult] = useState<{ key: string; data?: Data; error?: string } | null>(null);
  const key = `${pageId}:${days}`;
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  useEffect(() => {
    if (!open) return;
    let live = true;
    getPageAnalytics(pageId, days).then(
      (r) => live && setResult(r.ok ? { key, data: r.data } : { key, error: r.error }),
      () => live && setResult({ key, error: "Couldn't load analytics. Try again." }),
    );
    return () => {
      live = false;
    };
  }, [open, pageId, days, key]);
  if (!open) return null;
  const data = result?.key === key ? result.data : undefined;
  const error = result?.key === key ? result.error : undefined;
  const peak = Math.max(1, ...(data?.daily.map((d) => d.views) ?? []));

  return (
    <Dialog open onOpenChange={(o) => !o && setOpen(false)} title="Page analytics" description="A view is one person opening the page on a day.">
      <div role="radiogroup" aria-label="Period" className="flex gap-1">
        {RANGES.map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={days === d}
            onClick={() => setDays(d)}
            className={cx("h-7 rounded-sm px-2.5 text-sm font-medium transition-colors", days === d ? "bg-active text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
          >
            {d} days
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : !data ? (
        <SkeletonGroup className="flex flex-col gap-4">
          <Skeleton className="h-12" />
          <Skeleton className="h-20" />
          <Skeleton className="h-16" />
        </SkeletonGroup>
      ) : (
        <>
          <dl className="grid grid-cols-3 border-y border-line py-3">
            {[
              ["Views", data.views],
              ["Unique viewers", data.viewers],
              ["Editors", data.editors.length],
            ].map(([label, n]) => (
              <div key={label} className="flex flex-col gap-0.5">
                <dt className="text-xs text-ink-3">{label}</dt>
                <dd className="num text-xl font-semibold text-ink">{n.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
          <div>
            <div className="flex h-20 items-end gap-px" role="img" aria-label={`Views per day over the last ${data.days} days`}>
              {data.daily.map((d) => (
                <div key={d.day} title={`${dayLabel(d.day)}: ${d.views} view${d.views === 1 ? "" : "s"}`} className="flex h-full min-w-0 flex-1 items-end">
                  <div className={cx("w-full rounded-t-xs", d.views ? "bg-accent" : "bg-line")} style={{ height: d.views ? `${(d.views / peak) * 100}%` : 1 }} />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-xs text-ink-3">
              <span>{dayLabel(data.daily[0].day)}</span>
              <span>Today</span>
            </div>
          </div>
          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-ink-3">Edited by</h3>
            <p className="text-sm text-ink">{data.editors.length ? data.editors.join(", ") : `No edits in the last ${data.days} days.`}</p>
          </section>
          <section className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-ink-3">Viewed by</h3>
            {!data.who ? (
              <p className="text-sm text-ink-3">Only people with Full access see who viewed this page.</p>
            ) : data.who.length ? (
              <ul className="flex max-h-48 flex-col overflow-y-auto">
                {data.who.map((w) => (
                  <li key={w.id} className="flex items-center justify-between border-b border-line py-1.5 text-sm last:border-b-0">
                    <span className="text-ink">{w.name}</span>
                    <span className="num text-ink-3">
                      {w.days} day{w.days === 1 ? "" : "s"} · last {dayLabel(w.last)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-3">No views in the last {data.days} days.</p>
            )}
          </section>
        </>
      )}
    </Dialog>
  );
}
