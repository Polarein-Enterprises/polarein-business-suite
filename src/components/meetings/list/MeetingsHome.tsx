"use client";

/*
 * 7.3 Meetings home (spec "Meetings list, details and search", MT-1, MT-10, MT-12; plan 8.1): header with the
 * New meeting split button, Schedule and Upload; search (300 ms after typing stops, hits say where they matched);
 * filters kept in the URL (browser only, not saved); then Live now, Today, Upcoming and Recent (grouped by day,
 * 30 at a time) beside a rail with the person's action items and what waits for them.
 * Keys: / search, N new meeting, S schedule, U upload, arrows or J and K move between rows.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Segmented } from "@/components/editor/components/Settings";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { AskBox } from "./AskBox";
import { Popover } from "@/components/ui/Popover";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { Kbd } from "@/components/ui/Kbd";
import { IconAtRisk, IconCalendar, IconChevronDown, IconClose, IconFilter, IconPlus, IconSearch, IconUpload, IconVideo } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { dateParts, displayTitle } from "@/lib/meetings/templates";
import type { HomeRails } from "@/server/meetings/home";
import { deleteMeetingForever, listMeetings, restoreMeeting, searchMeetings } from "@/server/meeting-actions";
import { Dialog } from "@/components/ui/Dialog";
import type { MeetingListItem, MeetingSearchHit } from "@/server/meetings/service";
import { PagePicker } from "../start/PagePicker";
import { usePlatformChoice } from "../start/PlatformPicker";
import { ScheduleDialog } from "../start/ScheduleDialog";
import { StartDialog, type MeetingFormContext, type StartContext } from "../start/StartDialog";
import { UploadDialog } from "../start/UploadDialog";
import { HomeRail } from "./HomeRail";
import { MeetingRow } from "./MeetingRow";
import { groupByDay, splitSections } from "./sections";

export type ListFilter = {
  mine?: true;
  templateId?: string;
  personId?: string;
  status?: "scheduled" | "recording" | "paused" | "processing" | "ready" | "failed" | "cancelled";
  linkedPageId?: string;
  contextType?: "teamspace" | "page" | "client" | "personal";
  teamspaceId?: string;
  platform?: PlatformId;
  from?: string;
  to?: string;
  trash?: true;
};
export type Page = { items: MeetingListItem[]; nextCursor: string | null };

const STATUS_OPTIONS: [string, string][] = [
  ["scheduled", "Scheduled"],
  ["recording", "Live"],
  ["paused", "Paused"],
  ["processing", "Processing"],
  ["ready", "Ended"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
];
const CONTEXT_OPTIONS: [string, string][] = [
  ["teamspace", "Teamspace"],
  ["page", "Page or row"],
  ["client", "Client"],
  ["personal", "Personal"],
];
const filterSelect = cx(fieldClass, "border-line-input h-11 w-auto max-w-40 px-2 text-sm min-[768px]:h-8");
const moreSelect = cx(fieldClass, "border-line-input h-11 w-full px-2 text-base min-[768px]:h-8 min-[768px]:text-sm");

/** 754000 → "12:34"; an hour or more → "1:02:03". */
const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
};

export function MeetingsHome({
  meId,
  filter,
  pageTitle,
  initial,
  error,
  live,
  upcoming,
  rails,
  canStart,
  blocked,
  consentText,
  maxUploadMb,
  ctx,
  startContext,
  scheduleContext,
  openDialog = null,
  ask = false,
}: {
  ask?: boolean;
  openDialog?: "start" | "schedule" | null;
  meId: string;
  filter: ListFilter;
  pageTitle: string | null;
  initial: Page;
  error: string | null;
  live: MeetingListItem[];
  upcoming: MeetingListItem[];
  rails: HomeRails;
  canStart: boolean;
  blocked: string | null;
  consentText: string;
  maxUploadMb: number;
  ctx: MeetingFormContext;
  startContext?: StartContext | null;
  scheduleContext?: StartContext | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { status: toast, show } = useUndo(5000);
  const [platform, setPlatform] = usePlatformChoice(ctx.defaultPlatform);
  const [dialog, setDialog] = useState<"start" | "schedule" | "upload" | null>(startContext ? "start" : scheduleContext ? "schedule" : openDialog);
  const [page, setPage] = useState(initial);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [tabPick, setTabPick] = useState<"upcoming" | "past" | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MeetingSearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const now = useMemo(() => new Date(), []);
  const ready = canStart && !blocked;

  useEffect(() => {
    const query = q.trim();
    if (!query) return void (setHits(null), setSearchError(null));
    let current = true;
    const t = setTimeout(
      () =>
        void searchMeetings(query).then((r) => {
          if (!current) return;
          setHits(r.ok ? r.data : []);
          setSearchError(r.ok ? null : r.error);
        }),
      300,
    );
    return () => ((current = false), clearTimeout(t));
  }, [q]);

  // Keyboard: / search, N new meeting, S schedule (not while typing or with a dialog open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || dialog || el?.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
      if (e.key === "/") (e.preventDefault(), searchRef.current?.focus());
      else if (ready && e.key.toLowerCase() === "n") (e.preventDefault(), setDialog("start"));
      else if (ready && e.key.toLowerCase() === "s") (e.preventDefault(), setDialog("schedule"));
      else if (ready && e.key.toLowerCase() === "u") (e.preventDefault(), setDialog("upload"));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dialog, ready]);

  const moveRow = (e: React.KeyboardEvent) => {
    const down = e.key === "ArrowDown" || e.key === "j";
    if (!down && e.key !== "ArrowUp" && e.key !== "k") return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || (e.target as HTMLElement).closest("input, select, textarea")) return;
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, at + (down ? 1 : -1)))]?.focus();
  };

  const setFilter = (patch: Partial<ListFilter> & { pageTitle?: string | null }) => {
    const next = { ...filter, ...patch };
    const sp = new URLSearchParams();
    if (next.mine) sp.set("mine", "1");
    if (next.templateId) sp.set("type", next.templateId);
    if (next.personId) sp.set("person", next.personId);
    if (next.status) sp.set("status", next.status);
    if (next.contextType) sp.set("context", next.contextType);
    if (next.teamspaceId) sp.set("team", next.teamspaceId);
    if (next.platform) sp.set("platform", next.platform);
    if (next.linkedPageId) sp.set("page", next.linkedPageId);
    const pt = "pageTitle" in patch ? patch.pageTitle : pageTitle;
    if (next.linkedPageId && pt) sp.set("pt", pt);
    if (next.trash) sp.set("trash", "1");
    if (next.from) sp.set("from", next.from);
    if (next.to) sp.set("to", next.to);
    const qs = sp.toString();
    startTransition(() => router.replace(qs ? `/meetings?${qs}` : "/meetings", { scroll: false }));
  };
  const clearFilters = () => startTransition(() => router.replace("/meetings", { scroll: false }));
  const filtered = Object.values(filter).some(Boolean);
  const moreCount = [filter.templateId, filter.personId, filter.status, filter.linkedPageId].filter(Boolean).length;

  const loadMore = async () => {
    if (!page.nextCursor || more.busy) return;
    setMore({ busy: true, error: null });
    const r = await listMeetings({ ...filter, past: filter.status ? undefined : true, cursor: page.nextCursor });
    if (!r.ok) return setMore({ busy: false, error: r.error });
    setPage((p) => ({ items: [...p.items, ...r.data.items], nextCursor: r.data.nextCursor }));
    setMore({ busy: false, error: null });
  };

  const sections = splitSections([...live, ...upcoming, ...page.items], ctx.timeZone, now);
  const empty = !sections.live.length && !sections.today.length && !sections.upcoming.length && !sections.past.length && !error;
  const row = (m: MeetingListItem, i: number, withDate = false) => <MeetingRow key={m.id} m={m} i={i} timeZone={ctx.timeZone} now={now} withDate={withDate} />;
  const h2 = "px-2 pb-1 text-sm font-medium text-ink-3";

  const hasRail = rails.items.length > 0 || rails.attention.length > 0;
  const planned = sections.today.length + sections.upcoming.length;
  const upcomingCount = sections.live.length + planned;
  const tab = tabPick ?? (upcomingCount || !sections.past.length ? "upcoming" : "past");
  const plannedDays = groupByDay([...sections.today, ...sections.upcoming], ctx.timeZone, now);
  const tabButton = (id: "upcoming" | "past", label: string) => (
    <button
      key={id}
      id={`tab-${id}`}
      role="tab"
      type="button"
      aria-selected={tab === id}
      aria-controls="meetings-panel"
      tabIndex={tab === id ? 0 : -1}
      onClick={() => setTabPick(id)}
      className={cx("relative h-10 px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)", tab === id ? "text-ink after:absolute after:inset-x-2 after:bottom-[-1px] after:h-0.5 after:bg-accent" : "text-ink-3 hover:text-ink")}
    >
      {label}
    </button>
  );
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = tab === "upcoming" ? "past" : "upcoming";
    setTabPick(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  return (
    <div className="flex max-w-[1120px] flex-col gap-6">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-title font-semibold">Meetings</h1>
        <span className="flex-1" />
        <Button asChild variant="ghost">
          <Link href="/meetings/calendar">Calendar</Link>
        </Button>
        {canStart ? <NewMeetingMenu blocked={Boolean(blocked)} onPick={setDialog} /> : null}
        {canStart && blocked ? (
          <p className="flex w-full items-center gap-2 text-sm text-ink-3 sm:justify-end">
            <IconAtRisk size={14} className="shrink-0" />
            {blocked}
          </p>
        ) : null}
      </header>

      {filter.trash ? null : (
        <div className="flex flex-col gap-3">
          <label className="relative block">
            <span className="sr-only">Search meetings</span>
            <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
            <input
              ref={searchRef}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && (setQ(""), searchRef.current?.blur())}
              placeholder="Search titles, notes, summaries and transcripts"
              maxLength={200}
              className={cx(fieldClass, "border-line-input h-11 pr-3 pl-8.5 text-base min-[768px]:h-9")}
            />
          </label>
          {ask && hits === null ? <AskBox /> : null}
          {hits === null ? (
            <div className={cx("flex flex-wrap items-center gap-2 border-b border-line transition-opacity", pending && "opacity-60")}>
              <div role="tablist" aria-label="Meetings" onKeyDown={onTabKey} className="flex gap-1">
                {tabButton("upcoming", "Upcoming")}
                {tabButton("past", "Past")}
              </div>
              <span className="flex-1" />
              <div className="flex items-center gap-2 pb-1.5">
                <Segmented label="Whose meetings" value={filter.mine ? "mine" : "all"} onChange={(v) => setFilter({ mine: v === "mine" || undefined })} options={[["all", "All"], ["mine", "Mine"]]} />
                {ctx.teamspaces.length ? (
                  <select aria-label="Teamspace" value={filter.teamspaceId ?? ""} onChange={(e) => setFilter({ teamspaceId: e.target.value || undefined })} className={filterSelect}>
                    <option value="">Any teamspace</option>
                    {ctx.teamspaces.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <Popover
                  align="end"
                  className="w-80 p-3"
                  trigger={
                    <Button size="sm" variant={moreCount ? "secondary" : "ghost"} icon={<IconFilter size={14} />}>
                      More filters{moreCount ? <span className="num ml-1 text-xs text-accent">{moreCount}</span> : null}
                    </Button>
                  }
                >
                  <div className="flex flex-col gap-3">
                    <MoreField label="Context">
                      <select value={filter.contextType ?? ""} onChange={(e) => setFilter({ contextType: (e.target.value || undefined) as ListFilter["contextType"] })} className={moreSelect}>
                        <option value="">Any context</option>
                        {CONTEXT_OPTIONS.map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </MoreField>
                    <MoreField label="Video platform">
                      <div role="group" aria-label="Video platform" className="flex flex-wrap gap-1.5">
                        {PLATFORM_IDS.map((p) => (
                          <Tooltip key={p} content={PLATFORM_LABEL[p]}>
                            <button type="button" aria-pressed={filter.platform === p} aria-label={PLATFORM_LABEL[p]} onClick={() => setFilter({ platform: filter.platform === p ? undefined : p })} className={cx("inline-flex h-8 min-w-9 items-center justify-center rounded-sm border px-2", filter.platform === p ? "border-(--accent-mark) bg-hover" : "border-line-input hover:bg-hover")}>
                              <ServiceLogo id={SERVICE_FOR[p]} size={16} decorative />
                            </button>
                          </Tooltip>
                        ))}
                      </div>
                    </MoreField>
                    <MoreField label="Type">
                      <select value={filter.templateId ?? ""} onChange={(e) => setFilter({ templateId: e.target.value || undefined })} className={moreSelect}>
                        <option value="">Any type</option>
                        {ctx.templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </MoreField>
                    <MoreField label="Person">
                      <select value={filter.personId ?? ""} onChange={(e) => setFilter({ personId: e.target.value || undefined })} className={moreSelect}>
                        <option value="">Anyone</option>
                        {ctx.people.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.id === meId ? `${p.name} (you)` : p.name}
                          </option>
                        ))}
                      </select>
                    </MoreField>
                    <MoreField label="Status">
                      <select value={filter.status ?? ""} onChange={(e) => setFilter({ status: (e.target.value || undefined) as ListFilter["status"] })} className={moreSelect}>
                        <option value="">Any status</option>
                        {STATUS_OPTIONS.map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </MoreField>
                    <div className="flex flex-col items-start gap-1 text-xs font-medium text-ink-3">
                      Project or client
                      <PagePicker value={filter.linkedPageId ? { id: filter.linkedPageId, title: pageTitle ?? "Linked page" } : null} onChange={(p) => setFilter({ linkedPageId: p?.id, pageTitle: p?.title ?? null })} placeholder="Any page" />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <MoreField label="From">
                        <input type="date" value={filter.from ?? ""} max={filter.to} onChange={(e) => setFilter({ from: e.target.value || undefined })} className={cx(moreSelect, "num")} />
                      </MoreField>
                      <MoreField label="To">
                        <input type="date" value={filter.to ?? ""} min={filter.from} onChange={(e) => setFilter({ to: e.target.value || undefined })} className={cx(moreSelect, "num")} />
                      </MoreField>
                    </div>
                  </div>
                </Popover>
                {filtered ? (
                  <Button size="sm" variant="ghost" icon={<IconClose size={12} />} onClick={clearFilters}>
                    Clear
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {filter.trash ? (
        <TrashList items={initial.items} timeZone={ctx.timeZone} onChanged={(m) => (show(m), router.refresh())} />
      ) : hits !== null ? (
        <SearchResults q={q.trim()} hits={hits} error={searchError} timeZone={ctx.timeZone} />
      ) : (
        <div className={cx("grid items-start gap-10", hasRail && "min-[1024px]:grid-cols-[minmax(0,1fr)_280px] min-[1024px]:gap-12")}>
          <div ref={listRef} onKeyDown={moveRow} id="meetings-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className={cx("flex min-w-0 flex-col gap-8 transition-opacity", pending && "opacity-60")} aria-busy={pending || undefined}>
            {error ? (
              <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
                <IconAtRisk size={16} className="mt-px shrink-0" />
                {error}
              </p>
            ) : null}

            {empty ? (
              filtered ? (
                <div className="flex flex-col items-start gap-2 py-6">
                  <p className="text-base text-ink-2">No meetings match these filters.</p>
                  <Button size="sm" onClick={clearFilters}>
                    Clear filters
                  </Button>
                </div>
              ) : (
                <EmptyState canStart={canStart} blocked={blocked} onStart={() => setDialog("start")} />
              )
            ) : tab === "upcoming" ? (
              <>
                {sections.live.length ? (
                  <section aria-label="Live now">
                    <h2 className={h2}>Live now</h2>
                    <ul className="flex flex-col">{sections.live.map((m, i) => row(m, i))}</ul>
                  </section>
                ) : null}
                {plannedDays.map((g) => (
                  <section key={g.label} aria-label={g.label} className="flex flex-col">
                    <h2 className={h2}>{g.label}</h2>
                    <ul className="flex flex-col">{g.items.map((m, i) => row(m, i))}</ul>
                  </section>
                ))}
                {!upcomingCount ? (
                  <div className="flex flex-col items-start gap-2 py-6">
                    <p className="text-base text-ink-3">Nothing planned.</p>
                    {canStart ? (
                      <Button size="sm" variant="secondary" icon={<IconCalendar size={14} />} onClick={() => setDialog("schedule")}>
                        Schedule a meeting
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {sections.past.map((g) => (
                  <section key={g.label} aria-label={g.label} className="flex flex-col">
                    <h2 className={h2}>{g.label}</h2>
                    <ul className="flex flex-col">{g.items.map((m, i) => row(m, i))}</ul>
                  </section>
                ))}
                {!sections.past.length ? <p className="py-6 text-base text-ink-3">No past meetings yet.</p> : null}
                {page.nextCursor ? (
                  <div className="flex flex-col items-center gap-2">
                    <Button onClick={() => void loadMore()} disabled={more.busy}>
                      {more.busy ? "Loading…" : "Load more"}
                    </Button>
                    {more.error ? <p className="text-sm text-danger-ink">{more.error}</p> : null}
                  </div>
                ) : null}
              </>
            )}
            <Link href="/meetings?trash=1" className="w-fit px-2 text-sm text-ink-3 underline-offset-4 hover:text-ink hover:underline">
              Trash
            </Link>
          </div>
          <HomeRail rails={rails} timeZone={ctx.timeZone} now={now} />
        </div>
      )}

      {ready ? (
        <>
          <StartDialog platform={platform} onPlatform={setPlatform} open={dialog === "start"} onOpenChange={(o) => setDialog(o ? "start" : null)} consentText={consentText} startContext={startContext} {...ctx} />
          <UploadDialog open={dialog === "upload"} onOpenChange={(o) => setDialog(o ? "upload" : null)} maxUploadMb={maxUploadMb} {...ctx} />
        </>
      ) : null}
      {canStart ? (
        <ScheduleDialog
          open={dialog === "schedule"}
          onOpenChange={(o) => setDialog(o ? "schedule" : null)}
          startContext={scheduleContext ?? startContext}
          platform={platform}
          onPlatform={setPlatform}
          onScheduled={(m) => (show(m), router.refresh())}
          {...ctx}
        />
      ) : null}
      <UndoStatus status={toast} toast />
    </div>
  );
}

/** The one primary action: Start now, Schedule for later, or add an existing recording. Each dialog has its own video platform choice. */
function NewMeetingMenu({ blocked, onPick }: { blocked: boolean; onPick: (d: "start" | "schedule" | "upload") => void }) {
  const [open, setOpen] = useState(false);
  const item = "flex min-h-10 w-full items-center gap-3 rounded-[8px] px-2 text-left text-sm font-medium text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-50 pointer-coarse:min-h-11";
  const go = (d: "start" | "schedule" | "upload") => (setOpen(false), onPick(d));
  const rows = [
    { d: "start" as const, label: "Start now", key: "N", icon: <IconVideo size={16} />, tint: "bg-accent-soft text-accent", off: blocked },
    { d: "schedule" as const, label: "Schedule for later", key: "S", icon: <IconCalendar size={16} />, tint: "bg-hover text-ink-2", off: false },
    { d: "upload" as const, label: "Upload a recording", key: "U", icon: <IconUpload size={16} />, tint: "bg-hover text-ink-2", off: blocked },
  ];
  // Arrow keys move between the enabled items; Esc is Radix's.
  const nav = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === "ArrowDown" ? (at + 1) % items.length : e.key === "ArrowUp" ? (at - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (to >= 0) (e.preventDefault(), items[to]?.focus());
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-70 max-w-[calc(100vw-24px)] rounded-[12px] border-0 p-1.5 shadow-lg"
      trigger={
        <Button variant="primary" icon={<IconPlus size={14} />}>
          New meeting
          <span aria-hidden className="mx-0.5 h-4 w-px bg-current opacity-30" />
          <IconChevronDown size={14} />
        </Button>
      }
    >
      <div role="menu" aria-label="New meeting" className="flex flex-col" onKeyDown={nav} ref={(el) => void (open && el && !el.contains(document.activeElement) && el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus())}>
        {rows.map((r) => (
          <button key={r.d} type="button" role="menuitem" disabled={r.off} className={item} onClick={() => go(r.d)}>
            <span aria-hidden className={cx("inline-flex size-7 shrink-0 items-center justify-center rounded-[7px]", r.tint)}>{r.icon}</span>
            <span className="flex-1">{r.label}</span>
            <Kbd>{r.key}</Kbd>
          </button>
        ))}
      </div>
    </Popover>
  );
}

function MoreField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-ink-3">
      {label}
      {children}
    </label>
  );
}

const rowLink = "rounded-md transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

function SearchResults({ q, hits, error, timeZone }: { q: string; hits: MeetingSearchHit[]; error: string | null; timeZone: string }) {
  if (error) return <p role="alert" className="text-sm text-danger-ink">{error}</p>;
  if (!hits.length)
    return (
      <div className="flex flex-col gap-1 py-6" aria-live="polite">
        <p className="text-base text-ink-2">No meetings match &ldquo;{q}&rdquo;.</p>
        {/[a-z]/i.test(q) ? <p className="text-sm text-ink-3">For Hindi, try the word in Hindi letters, as it was spoken.</p> : null}
      </div>
    );
  return (
    <ul className="flex max-w-[760px] flex-col" aria-live="polite" aria-label="Search results">
      {hits.map((h) => {
        const at = new Date(h.heldAt);
        const where = (h.where === "Transcript" || h.where === "Speaker") && h.atMs !== null ? `${h.where} at ${clock(h.atMs)}` : h.where;
        const href = h.segmentId ? `/meetings/${h.id}?seg=${h.segmentId}&q=${encodeURIComponent(q)}` : `/meetings/${h.id}`;
        return (
          <li key={`${h.id}${h.where}`}>
            <Link href={href} className={cx(rowLink, "flex flex-col gap-0.5 px-2 py-2.5")}>
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">{displayTitle(h.title, at, timeZone)}</span>
                <span className="num shrink-0 text-sm text-ink-3">{dateParts(at, timeZone).date}</span>
              </span>
              <span className="flex items-baseline gap-2 text-sm">
                <span className="num shrink-0 rounded-sm bg-accent-soft px-1.5 py-px text-xs font-medium text-accent">{where}</span>
                {h.where === "Title" ? null : <span className="line-clamp-2 text-ink-2">{h.snippet}</span>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function EmptyState({ canStart, blocked, onStart }: { canStart: boolean; blocked: string | null; onStart: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 py-8">
      <h2 className="text-md font-semibold text-ink">{canStart ? "No meetings yet" : "Nothing shared with you yet"}</h2>
      {canStart ? null : <p className="max-w-md text-base text-ink-3">Meetings shared with you, or held in a teamspace you belong to, show up here.</p>}
      {canStart ? (
        <Button variant="primary" icon={<IconPlus size={14} />} disabled={Boolean(blocked)} onClick={onStart}>
          Start a meeting
        </Button>
      ) : null}
    </div>
  );
}

/** Trash (owner's deleted meetings): Restore, or Delete forever after a confirm (audio files go too). */
function TrashList({ items, timeZone, onChanged }: { items: MeetingListItem[]; timeZone: string; onChanged: (message: string) => void }) {
  const [confirm, setConfirm] = useState<MeetingListItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (m: MeetingListItem, forever: boolean) => {
    setError(null);
    const r = await (forever ? deleteMeetingForever(m.id) : restoreMeeting(m.id));
    if (!r.ok) return setError(r.error);
    setConfirm(null);
    onChanged(forever ? "Meeting deleted for good" : "Meeting restored");
  };
  return (
    <section aria-label="Trash" className="flex max-w-[760px] flex-col gap-2">
      <div className="flex items-center gap-3">
        <h2 className="text-md font-semibold text-ink">Trash</h2>
        <Link href="/meetings" className="text-sm font-medium text-accent underline-offset-4 hover:underline">Back to meetings</Link>
      </div>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      {items.length ? (
        <ul className="flex flex-col divide-y divide-line-faint">
          {items.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base text-ink">{displayTitle(m.title, new Date(m.heldAt), timeZone)}</span>
                <span className="num text-sm text-ink-3">{dateParts(new Date(m.heldAt), timeZone).date}</span>
              </span>
              <Button size="sm" variant="secondary" onClick={() => void run(m, false)}>Restore</Button>
              <Button size="sm" variant="ghost" className="text-danger-ink" onClick={() => setConfirm(m)}>Delete forever</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-ink-3">Trash is empty.</p>
      )}
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? `Delete "${displayTitle(confirm.title, new Date(confirm.heldAt), timeZone)}" forever?` : "Delete this meeting forever?"}
        description="The notes, transcript, summary and audio are removed. This can't be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => confirm && void run(confirm, true)}>Delete forever</Button>
          </>
        }
      />
    </section>
  );
}
