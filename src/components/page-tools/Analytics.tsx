"use client";

/*
 * 7.4 Page analytics (page ⋯ ▸ Page analytics, or the "N views" line under the title): totals, views and edits over
 * time, a People table and the full activity timeline with exact timestamps, in the reader's own time zone.
 * For people who can edit the page; works on pages, databases and rows. Mounted by PageMenu or PageStats;
 * openPageAnalytics() opens it. Server: src/server/analytics.ts.
 */
import { useCallback, useEffect, useState } from "react";
import { KIND_FILTERS, KIND_LABEL, RANGES, RANGE_LABEL, type Range } from "@/lib/page-events";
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

const exact = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" });
const RTF = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
export function relative(iso: string, now = Date.now()) {
  const s = Math.round((new Date(iso).getTime() - now) / 1000);
  const a = Math.abs(s);
  if (a < 45) return "just now";
  for (const [unit, secs, max] of [["minute", 60, 60], ["hour", 3600, 24], ["day", 86400, 30], ["month", 2_592_000, 12]] as const) if (a < secs * max) return RTF.format(Math.round(s / secs), unit);
  return RTF.format(Math.round(s / 31_536_000), "year");
}
/** A short exact stamp shown next to the relative one, e.g. "15 Dec, 14:32". */
const stamp = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
export function When({ at, className }: { at: string | null; className?: string }) {
  if (!at) return <span className={cx("text-ink-4", className)}>–</span>;
  return (
    <time dateTime={at} title={exact(at)} className={cx("num", className)}>
      {relative(at)}
    </time>
  );
}

const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

/* Panel ------------------------------------------------------------------------------------------------------ */

function Panel({ pageId, onClose }: { pageId: string; onClose: () => void }) {
  const [range, setRange] = useState<Range>("28d");
  const [result, setResult] = useState<{ key: string; data?: Data; error?: string } | null>(null);
  const [person, setPerson] = useState("");
  const key = `${pageId}:${range}`;
  useEffect(() => {
    let live = true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    getPageAnalytics(pageId, range, tz).then(
      (r) => live && setResult(r.ok ? { key, data: r.data } : { key, error: r.error }),
      () => live && setResult({ key, error: "Couldn't load analytics. Try again." }),
    );
    return () => {
      live = false;
    };
  }, [pageId, range, key]);
  const data = result?.key === key ? result.data : undefined;
  const error = result?.key === key ? result.error : undefined;
  const people = (result?.data ?? data)?.people ?? [];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Analytics" description="Views, edits and activity on this page, in your time zone." className="max-w-3xl">
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : (
        <>
          {data && !data.tracking ? <p className="rounded-sm bg-hover px-3 py-2 text-sm text-ink-2">View tracking is off for this workspace, so new views aren&apos;t recorded. Edits and changes still are.</p> : null}
          <div role="radiogroup" aria-label="Period" className="flex flex-wrap gap-1">
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={range === r}
                onClick={() => setRange(r)}
                className={cx("h-7 rounded-sm px-2.5 text-sm font-medium transition-colors", range === r ? "bg-active text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
              >
                {RANGE_LABEL[r]}
              </button>
            ))}
          </div>
          {!data ? (
            <SkeletonGroup className="flex flex-col gap-4">
              <Skeleton className="h-14" />
              <Skeleton className="h-32" />
              <Skeleton className="h-24" />
            </SkeletonGroup>
          ) : (
            <>
              <Totals t={data.totals} />
              <Chart data={data} />
              <PeopleTable people={data.people} />
            </>
          )}
          <Timeline pageId={pageId} people={people} person={person} setPerson={setPerson} />
        </>
      )}
    </Dialog>
  );
}

function Totals({ t }: { t: Data["totals"] }) {
  return (
    <dl className="grid grid-cols-3 gap-y-3 border-y border-line py-3 min-[640px]:grid-cols-5">
      {(
        [
          ["Views", t.views],
          ["Unique viewers", t.viewers],
          ["Edits", t.edits],
          ["Editors", t.editors],
          ["Comments", t.comments],
        ] as const
      ).map(([label, n]) => (
        <div key={label} className="flex flex-col gap-0.5">
          <dt className="text-xs text-ink-3">{label}</dt>
          <dd className="num text-xl font-semibold text-ink">{n.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

function Chart({ data }: { data: Data }) {
  const peak = Math.max(1, ...data.chart.flatMap((d) => [d.views, d.edits]));
  const unit = data.bucket === "week" ? "week of " : "";
  return (
    <section className="flex flex-col gap-2" aria-label="Views and edits over time">
      <div className="flex items-center gap-4 text-xs text-ink-3">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-xs bg-series-1" /> Views
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-xs bg-series-2" /> Edits
        </span>
        {data.bucket === "week" ? <span className="ml-auto">Per week</span> : null}
      </div>
      <div className="relative">
        {[0.5, 1].map((f) => (
          <span key={f} aria-hidden className="absolute inset-x-0 border-t border-line-faint" style={{ bottom: `calc(${f * 100}% )` }} />
        ))}
        <div className="relative flex h-28 items-end gap-px border-b border-line" role="img" aria-label={`Views and edits per ${data.bucket}, ${dayLabel(data.chart[0].day)} to today`}>
          {data.chart.map((d) => (
            <div key={d.day} title={`${unit}${dayLabel(d.day)}: ${d.views} view${d.views === 1 ? "" : "s"}, ${d.edits} edit${d.edits === 1 ? "" : "s"}`} className="flex h-full min-w-0 flex-1 items-end justify-center gap-px">
              <span className="w-full max-w-3 rounded-t-xs bg-series-1" style={{ height: d.views ? `${Math.max(3, (d.views / peak) * 100)}%` : 0 }} />
              <span className="w-full max-w-3 rounded-t-xs bg-series-2" style={{ height: d.edits ? `${Math.max(3, (d.edits / peak) * 100)}%` : 0 }} />
            </div>
          ))}
        </div>
        <span className="num absolute top-0 right-0 -translate-y-full text-xs text-ink-4">{peak}</span>
      </div>
      <div className="flex justify-between text-xs text-ink-3">
        <span>{dayLabel(data.chart[0].day)}</span>
        <span>Today</span>
      </div>
    </section>
  );
}

function PeopleTable({ people }: { people: Data["people"] }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-ink">People</h3>
      {people.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-3">
                <th className="py-1.5 pr-3 font-medium">Person</th>
                <th className="px-3 py-1.5 text-right font-medium">Views</th>
                <th className="px-3 py-1.5 font-medium">Last viewed</th>
                <th className="px-3 py-1.5 text-right font-medium">Edits</th>
                <th className="py-1.5 pl-3 font-medium">Last edited</th>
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
        <p className="text-sm text-ink-3">No views or edits in this period.</p>
      )}
    </section>
  );
}

/* Timeline ---------------------------------------------------------------------------------------------------- */

type Ev = PageActivity["events"][number];

/** What the row says after the name, from the event's kind and detail. */
function describe(e: Ev): string {
  const d = e.detail as Record<string, unknown>;
  const q = (v: unknown) => (typeof v === "string" ? `“${v || "Untitled"}”` : "");
  switch (e.kind) {
    case "view":
      return e.count > 1 ? `viewed this, opened ${e.count} times` : "viewed this";
    case "edit":
      return `edited ${[d.body ? "the text" : "", d.props ? "properties" : ""].filter(Boolean).join(" and ") || "this"}${e.count > 1 ? ` (${e.count} saves)` : ""}`;
    case "renamed":
      return d.from !== undefined && d.to !== undefined ? `renamed it from ${q(d.from)} to ${q(d.to)}` : "renamed it";
    case "shared":
      return d.action === "link.create" ? "created a public link" : `shared this${typeof d.level === "string" ? ` (${d.level})` : ""}`;
    case "unshared":
      return d.action === "link.revoke" ? "turned off the public link" : "removed someone's access";
    case "permission":
      return d.action === "access.restrict" ? "restricted access" : d.action === "access.inherit" ? "let it inherit access" : "changed access";
    case "comment":
      return d.action === "visitor.comment" ? "commented through the public link" : "commented";
    case "exported":
      return `exported it${typeof d.format === "string" ? ` as ${d.format}` : ""}`;
    case "duplicated":
      return "duplicated it";
    case "other":
      return typeof d.action === "string" ? d.action : "changed this";
    default:
      return KIND_LABEL[e.kind].toLowerCase();
  }
}

function Timeline({ pageId, people, person, setPerson }: { pageId: string; people: Data["people"]; person: string; setPerson: (v: string) => void }) {
  const [filters, setFilters] = useState<string[]>([]);
  const [rows, setRows] = useState<{ key: string; events: Ev[]; more: boolean; error?: string; loading: boolean }>({ key: "", events: [], more: false, loading: true });
  const key = `${pageId}|${filters.join(",")}|${person}`;
  const fetchPage = useCallback(
    async (offset: number) => {
      const r = await getPageActivity(pageId, { filters, userId: person || null, offset }).catch(() => null);
      return r?.ok ? ({ ok: true, events: r.data.events, more: r.data.more } as const) : ({ ok: false, error: r && !r.ok ? r.error : "Couldn't load the activity. Try again." } as const);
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
        <h3 className="text-sm font-semibold text-ink">Activity</h3>
        <select aria-label="Filter by person" value={person} onChange={(e) => setPerson(e.target.value)} className="h-8 max-w-48 rounded-sm border border-line-input bg-field px-2 text-sm text-ink max-sm:h-11 max-sm:text-base">
          <option value="">Everyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Event types">
        {KIND_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filters.includes(f.id)}
            onClick={() => toggle(f.id)}
            className={cx("h-7 rounded-full border px-2.5 text-xs font-medium transition-colors", filters.includes(f.id) ? "border-accent bg-accent-soft text-ink" : "border-line text-ink-3 hover:bg-hover hover:text-ink")}
          >
            {f.label}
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
                <span className="font-medium text-ink">{e.name ?? (e.kind === "comment" ? "A link visitor" : "Someone")}</span> {describe(e)}
              </span>
              <span className="text-right text-xs text-ink-3">
                <When at={e.at} className="block text-ink-2" />
                <span className="num hidden min-[480px]:block">{stamp(e.at)}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-ink-3">Nothing matches.</p>
      )}
      {rows.more && fresh ? (
        <button type="button" onClick={more} disabled={rows.loading} className="h-8 w-fit rounded-sm px-3 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-50">
          {rows.loading ? "Loading…" : "Load more"}
        </button>
      ) : null}
    </section>
  );
}
