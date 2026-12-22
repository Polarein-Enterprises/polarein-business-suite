"use client";

/*
 * 7.4 Page analytics (page ⋯ ▸ Page analytics, or the "N views" line under the title): totals, last viewed and last
 * edited (who, when), a People table, and the page's audit trail, in the reader's own time zone. All from counters.
 * For people who can edit the page; works on pages, databases and rows. Mounted by PageMenu or PageStats;
 * openPageAnalytics() opens it. Server: src/server/analytics.ts.
 */
import { useTranslations } from "next-intl";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatNumber, formatRelativeUnit } from "@/lib/format";
import { useCallback, useEffect, useState } from "react";
import { KIND_FILTERS } from "@/lib/page-events";
import type { PageActivity, PageAnalytics as Data } from "@/server/analytics";
import { getPageActivity, getPageAnalytics } from "@/server/page-tools";
import { Dialog } from "@/components/ui/Dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";

const EVENT = "pbs:page-analytics";
export const openPageAnalytics = () => window.dispatchEvent(new Event(EVENT));

/** The panel is closed until something fires openPageAnalytics(); mount it once per page. */
export function PageAnalytics({ pageId }: { pageId: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return open ? <Panel pageId={pageId} onClose={() => setOpen(false)} /> : null;
}

/* Times: relative in the text, exact on hover, always in the reader's zone. ---------------------------------- */

export function useRelative() {
  const t = useTranslations("page.analytics");
  const loc = useUserLocale();
  return (iso: string, now = Date.now()) => {
    const s = Math.round((new Date(iso).getTime() - now) / 1000);
    const a = Math.abs(s);
    if (a < 45) return t("justNow");
    const words = (amount: number, unit: Intl.RelativeTimeFormatUnit) => formatRelativeUnit(amount, unit, loc, browserToday().locale);
    for (const [unit, secs, max] of [["minute", 60, 60], ["hour", 3600, 24], ["day", 86400, 30], ["month", 2_592_000, 12]] as const) if (a < secs * max) return words(Math.round(s / secs), unit);
    return words(Math.round(s / 31_536_000), "year");
  };
}
export function When({ at, className }: { at: string | null; className?: string }) {
  const loc = useUserLocale();
  const relative = useRelative();
  if (!at) return <span className={cx("text-ink-4", className)}>–</span>;
  return (
    <time dateTime={at} title={formatDateTime(at, loc, browserToday(), { dateStyle: "full", timeStyle: "long" })} className={cx("num", className)}>
      {relative(at)}
    </time>
  );
}

/* Panel ------------------------------------------------------------------------------------------------------ */

function Panel({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const t = useTranslations("page.analytics");
  const [result, setResult] = useState<{ data?: Data; error?: string } | null>(null);
  const [person, setPerson] = useState("");
  useEffect(() => {
    let live = true;
    getPageAnalytics(pageId).then(
      (r) => live && setResult(r.ok ? { data: r.data } : { error: r.error }),
      () => live && setResult({ error: t("failed") }),
    );
    return () => {
      live = false;
    };
  }, [pageId]);
  const data = result?.data;
  const error = result?.error;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("title")} description={t("note")} className="max-w-3xl">
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : (
        <>
          {data && !data.tracking ? <p className="rounded-sm bg-hover px-3 py-2 text-sm text-ink-2">{t("trackingOff")}</p> : null}
          {!data ? (
            <SkeletonGroup className="flex flex-col gap-4">
              <Skeleton className="h-14" />
              <Skeleton className="h-24" />
            </SkeletonGroup>
          ) : (
            <>
              <Totals data={data} />
              <PeopleTable people={data.people} />
            </>
          )}
          <Timeline pageId={pageId} people={data?.people ?? []} person={person} setPerson={setPerson} />
        </>
      )}
    </Dialog>
  );
}

function Totals({ data }: { data: Data }) {
  const t = useTranslations("page.analytics");
  const loc = useUserLocale();
  const totals = data.totals;
  const last = (l: Data["lastViewed"]) =>
    l ? (
      <>
        <When at={l.at} /> <span className="text-ink-3">{t("by", { name: l.name ?? t("someone") })}</span>
      </>
    ) : (
      <span className="text-ink-4">–</span>
    );
  return (
    <dl className="grid grid-cols-3 gap-x-4 gap-y-3 border-y border-line py-3">
      {(
        [
          [t("views"), totals.views],
          [t("viewers"), totals.viewers],
          [t("edits"), totals.edits],
        ] as const
      ).map(([label, n]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-xs text-ink-3">{label}</dt>
          <dd className="num text-xl font-semibold text-ink">{formatNumber(n, loc, browserToday().locale)}</dd>
        </div>
      ))}
      {(
        [
          [t("lastViewed"), data.lastViewed],
          [t("lastEdited"), data.lastEdited],
        ] as const
      ).map(([label, l]) => (
        <div key={label} className="col-span-3 flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs text-ink-3">{label}</dt>
          <dd className="text-sm text-ink">{last(l)}</dd>
        </div>
      ))}
    </dl>
  );
}

function PeopleTable({ people }: { people: Data["people"] }) {
  const t = useTranslations("page.analytics");
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-ink">{t("people")}</h3>
      {people.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-3">
                <th className="py-1.5 pr-3 font-medium">{t("person")}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t("views")}</th>
                <th className="px-3 py-1.5 font-medium">{t("lastViewed")}</th>
                <th className="px-3 py-1.5 text-right font-medium">{t("edits")}</th>
                <th className="py-1.5 pl-3 font-medium">{t("lastEdited")}</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-b-0">
                  <td className="max-w-48 truncate py-1.5 pr-3 text-ink">{p.name}</td>
                  <td className="num px-3 py-1.5 text-right text-ink">{p.views}</td>
                  <td className="px-3 py-1.5 text-ink-2">
                    <When at={p.lastViewed} />
                  </td>
                  <td className="num px-3 py-1.5 text-right text-ink">{p.edits}</td>
                  <td className="py-1.5 pl-3 text-ink-2">
                    <When at={p.lastEdited} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-ink-3">{t("noViews")}</p>
      )}
    </section>
  );
}

/* Timeline ---------------------------------------------------------------------------------------------------- */

type Ev = PageActivity["events"][number];

/** What the row says after the name, from the audit action in the detail. */
function describe(e: Ev, t: ReturnType<typeof useTranslations>): string {
  const d = e.detail as Record<string, unknown>;
  switch (e.kind) {
    case "shared":
      return d.action === "link.create" ? t("did.linkCreated") : typeof d.level === "string" ? t("did.sharedLevel", { level: d.level }) : t("did.shared");
    case "unshared":
      return d.action === "link.revoke" ? t("did.linkRevoked") : t("did.removedAccess");
    case "permission":
      return d.action === "access.restrict" ? t("did.restricted") : d.action === "access.inherit" ? t("did.inherited") : t("did.changedAccess");
    case "comment":
      return t("did.publicComment");
    case "exported":
      return typeof d.format === "string" ? t("did.exportedAs", { format: d.format }) : t("did.exported");
    default:
      return typeof d.action === "string" ? d.action : t(`kind.${e.kind}`);
  }
}

function Timeline({ pageId, people, person, setPerson }: { pageId: string; people: Data["people"]; person: string; setPerson: (v: string) => void }) {
  const t = useTranslations("page.analytics");
  const loc = useUserLocale();
  const [filters, setFilters] = useState<string[]>([]);
  const [rows, setRows] = useState<{ key: string; events: Ev[]; more: boolean; error?: string; loading: boolean }>({ key: "", events: [], more: false, loading: true });
  const key = `${pageId}|${filters.join(",")}|${person}`;
  const fetchPage = useCallback(
    async (offset: number) => {
      const r = await getPageActivity(pageId, { filters, userId: person || null, offset }).catch(() => null);
      return r?.ok ? ({ ok: true, events: r.data.events, more: r.data.more } as const) : ({ ok: false, error: r && !r.ok ? r.error : t("activityFailed") } as const);
    },
    [pageId, filters, person],
  );
  useEffect(() => {
    let live = true;
    fetchPage(0).then((r) => live && setRows(r.ok ? { key, events: r.events, more: r.more, loading: false } : { key, events: [], more: false, error: r.error, loading: false }));
    return () => {
      live = false;
    };
  }, [fetchPage, key]);
  const fresh = rows.key === key;
  const more = async () => {
    setRows((s) => ({ ...s, loading: true }));
    const r = await fetchPage(rows.events.length);
    setRows((s) => (r.ok ? { ...s, events: [...s.events, ...r.events], more: r.more, loading: false } : { ...s, error: r.error, loading: false }));
  };
  const toggle = (id: string) => setFilters((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{t("changes")}</h3>
        <select aria-label={t("filterPerson")} value={person} onChange={(e) => setPerson(e.target.value)} className="h-8 max-w-48 rounded-sm border border-line-input bg-field px-2 text-sm text-ink max-sm:h-11 max-sm:text-base">
          <option value="">{t("everyone")}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t("eventTypes")}>
        {KIND_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filters.includes(f.id)}
            onClick={() => toggle(f.id)}
            className={cx("h-7 rounded-full border px-2.5 text-xs font-medium transition-colors", filters.includes(f.id) ? "border-accent bg-accent-soft text-ink" : "border-line text-ink-3 hover:bg-hover hover:text-ink")}
          >
            {t(`filter.${f.id}`)}
          </button>
        ))}
      </div>
      {rows.error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {rows.error}
        </p>
      ) : !fresh && rows.loading ? (
        <SkeletonGroup className="flex flex-col gap-2">
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
          <Skeleton className="h-8" />
        </SkeletonGroup>
      ) : rows.events.length ? (
        <ol className={cx("flex flex-col", !fresh && "opacity-60")}>
          {rows.events.map((e) => (
            <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 border-b border-line py-2 text-sm last:border-b-0">
              <span className="min-w-0 text-ink-2">
                <span className="font-medium text-ink">{e.name ?? (e.kind === "comment" ? t("linkVisitor") : t("someoneCapital"))}</span> {describe(e, t)}
              </span>
              <span className="text-right text-xs text-ink-3">
                <When at={e.at} className="block text-ink-2" />
                <span className="num hidden min-[480px]:block">{formatDateTime(e.at, loc, browserToday(), { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-ink-3">{t("noMatch")}</p>
      )}
      {rows.more && fresh ? (
        <button type="button" onClick={more} disabled={rows.loading} className="h-8 w-fit rounded-sm px-3 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-50">
          {rows.loading ? t("loading") : t("loadMore")}
        </button>
      ) : null}
    </section>
  );
}
