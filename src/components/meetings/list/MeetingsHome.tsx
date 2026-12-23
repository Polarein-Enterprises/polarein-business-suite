"use client";

/*
 * 7.3 Meetings home (spec "Meetings list, details and search", MT-1, MT-10, MT-12; plan 8.1): header with the
 * New meeting split button, Schedule and Upload; search (300 ms after typing stops, hits say where they matched);
 * filters kept in the URL (browser only, not saved); then one list: Live now, Today, Upcoming and Past (grouped by day,
 * past 30 at a time) beside a rail with the person's action items and what waits for them.
 * Keys: / search, N new meeting, S schedule, U upload, arrows or J and K move between rows.
 */
import "./search-expand.css";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { AgendaDay } from "./AgendaDay";
import { AskBox } from "./AskBox";
import { FilterBar } from "./FilterBar";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { Kbd } from "@/components/ui/Kbd";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { IconAtRisk, IconCalendar, IconChevronDown, IconChevronLeft, IconChevronRight, IconMenu, IconPlus, IconSearch, IconUpload, IconVideo } from "@/components/ui/icons";
import type { HomeRails } from "@/server/meetings/home";
import { deleteMeetingForever, listMeetings, restoreMeeting, searchMeetings } from "@/server/meeting-actions";
import type { PlatformId } from "@/lib/integrations";
import { Popover } from "@/components/ui/Popover";
import { Dialog } from "@/components/ui/Dialog";
import type { MeetingListItem, MeetingSearchHit } from "@/server/meetings/service";
import { useWords } from "../words";
import { usePlatformChoice } from "../start/PlatformPicker";
import { ScheduleDialog } from "../start/ScheduleDialog";
import { StartDialog, type MeetingFormContext, type StartContext } from "../start/StartDialog";
import { UploadDialog } from "../start/UploadDialog";
import { HomeRail } from "./HomeRail";
import { MeetingRow } from "./MeetingRow";
import { groupByDay, meetingTitle, shortDate, splitSections } from "./sections";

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
  const t = useTranslations("meetings.home");
  const words = useWords();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { status: toast, show } = useUndo(5000);
  const [platform, setPlatform] = usePlatformChoice(ctx.defaultPlatform);
  const [dialog, setDialog] = useState<"start" | "schedule" | "upload" | null>(startContext ? "start" : scheduleContext ? "schedule" : openDialog);
  const [page, setPage] = useState(initial);
  // router.refresh() (after Schedule, Cancel, ...) hands down a new first page: show it.
  useEffect(() => setPage(initial), [initial]);
  const [more, setMore] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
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

  const loadMore = async () => {
    if (!page.nextCursor || more.busy) return;
    setMore({ busy: true, error: null });
    const r = await listMeetings({ ...filter, past: filter.status ? undefined : true, cursor: page.nextCursor });
    if (!r.ok) return setMore({ busy: false, error: r.error });
    setPage((p) => ({ items: [...p.items, ...r.data.items], nextCursor: r.data.nextCursor }));
    setMore({ busy: false, error: null });
  };

  const sections = splitSections([...live, ...upcoming, ...page.items], ctx.timeZone, now, words);
  const empty = !sections.live.length && !sections.today.length && !sections.upcoming.length && !sections.past.length && !error;

  const hasRail = rails.items.length > 0 || rails.attention.length > 0;
  const plannedDays = groupByDay([...sections.today, ...sections.upcoming], ctx.timeZone, now, words);

  const tzAt = (m: { heldAt: string }) => new Date(m.heldAt);
  const day = (g: { label: string; items: MeetingListItem[] }, start: number) => (
    <AgendaDay key={g.label} label={g.label} at={tzAt(g.items[0])} timeZone={ctx.timeZone} now={now}>
      {g.items.map((m, i) => <MeetingRow key={m.id} m={m} i={start + i} timeZone={ctx.timeZone} now={now} showContext />)}
    </AgendaDay>
  );
  const searching = hits === null && Boolean(q.trim()); // typed, first answer not here yet
  const showMain = hits === null && !searching && !filter.trash;
  let n = 0;
  const strip = (title: string, items: MeetingListItem[], dated: boolean, tail?: React.ReactNode) =>
    items.length || tail || title === t("today") ? (
      <Strip key={title} title={title} count={items.length}>
        {items.map((m) => (
          <ul key={m.id} className="flex w-[340px] max-w-[calc(100vw-56px)] shrink-0 snap-start flex-col">
            <MeetingRow m={m} i={n++} timeZone={ctx.timeZone} now={now} withDate={dated} showContext card />
          </ul>
        ))}
        {!items.length && !tail ? <p className="text-sm text-ink-3">{t("nothingToday")}</p> : null}
        {tail}
      </Strip>
    ) : null;

  return (
    <div className="flex max-w-[1120px] flex-col gap-6">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <h1 className="text-title font-semibold">{t("title")}</h1>
        <span className="flex-1" />
        <nav aria-label={t("view")} className="inline-flex rounded-full bg-active p-0.5 text-sm font-medium">
          <span aria-current="page" className="inline-flex h-8 items-center gap-1.5 rounded-full bg-surface-raised px-3 text-ink shadow-sm pointer-coarse:h-10">
            <IconMenu size={14} aria-hidden />
            <span className="max-sm:sr-only">{t("list")}</span>
          </span>
          <Link href="/meetings/calendar" className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-ink-3 hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:h-10">
            <IconCalendar size={14} aria-hidden />
            <span className="max-sm:sr-only">{t("calendar")}</span>
          </Link>
        </nav>
        {canStart ? <NewMeetingMenu blocked={Boolean(blocked)} onPick={setDialog} /> : null}
      </header>
      {canStart && blocked ? (
        <p role="status" className="flex items-center gap-3 rounded-md bg-surface px-4 py-3 text-base text-ink-2">
          <IconAtRisk size={16} className="shrink-0 text-warning" />
          {t("noProvider")}
        </p>
      ) : null}

      <div className={cx("grid grid-cols-[minmax(0,1fr)] items-start gap-x-12 gap-y-6", showMain && (hasRail || ask) && "min-[1024px]:grid-cols-[minmax(0,1fr)_300px] min-[1024px]:grid-rows-[auto_auto_auto_1fr]")}>
        {filter.trash ? null : (
          <label className="mtg-search relative block min-[1024px]:col-span-full">
            <span className="sr-only">{t("search")}</span>
            <IconSearch size={14} className="mtg-search-icon pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
            <input
              ref={searchRef}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && (setQ(""), searchRef.current?.blur())}
              placeholder={t("searchPlaceholder")}
              maxLength={200}
              className={cx(fieldClass, "border-line-input h-11 pr-9 pl-8.5 text-base min-[768px]:h-10")}
            />
            <Kbd aria-hidden className="absolute top-1/2 right-3 -translate-y-1/2 max-[767px]:hidden">/</Kbd>
          </label>
        )}
        {showMain && ask ? (
          <div className="flex flex-col gap-2 min-[1024px]:col-start-2 min-[1024px]:row-start-3">
            <h2 className="text-md font-semibold text-ink max-[1023px]:sr-only">{t("askHeading")}</h2>
            <AskBox />
          </div>
        ) : null}
        {showMain ? (
          <div className="flex min-w-0 flex-col gap-3 min-[1024px]:col-span-full">
            <FilterBar filter={filter} setFilter={setFilter} clear={clearFilters} filtered={filtered} ctx={ctx} meId={meId} pageTitle={pageTitle} pending={pending} />
          </div>
        ) : null}

        {filter.trash ? (
          <div className="min-[1024px]:col-span-full">
            <TrashList items={initial.items} timeZone={ctx.timeZone} onChanged={(m) => (show(m), router.refresh())} />
          </div>
        ) : searching ? (
          <SkeletonGroup className="flex max-w-[760px] flex-col gap-5 py-2.5 min-[1024px]:col-span-full">
            {[38, 52, 30].map((w) => (
              <div key={w} className="flex flex-col gap-2">
                <Skeleton className="h-4" w={`${w}%`} />
                <Skeleton className="h-3.5" w={`${w + 40}%`} />
              </div>
            ))}
          </SkeletonGroup>
        ) : hits !== null ? (
          <div className="min-[1024px]:col-span-full">
            <SearchResults q={q.trim()} hits={hits} error={searchError} timeZone={ctx.timeZone} />
          </div>
        ) : (
          <>
            <div ref={listRef} onKeyDown={moveRow} className={cx("flex min-w-0 flex-col gap-6 transition-opacity", pending && "opacity-60", (hasRail || ask) && "min-[1024px]:row-span-2 min-[1024px]:row-start-3")} aria-busy={pending || undefined}>
              {error ? (
                <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
                  <IconAtRisk size={16} className="mt-px shrink-0" />
                  {error}
                </p>
              ) : null}

              {empty ? (
                filtered ? (
                  <p className="py-2 text-base text-ink-2">{t("noMatchFilters")}</p>
                ) : (
                  <EmptyState canStart={canStart} />
                )
              ) : (
                <>
                  {/* Rohit's review (21 Dec): Today on top, then Upcoming, then Past, each a row that scrolls sideways. */}
                  {strip(t("today"), [...sections.live, ...sections.today], false)}
                  {strip(t("upcoming"), sections.upcoming, true)}
                  {strip(
                    t("past"),
                    sections.past.flatMap((g) => g.items),
                    true,
                    page.nextCursor ? (
                      <div className="flex w-40 shrink-0 snap-start flex-col items-center justify-center gap-2 rounded-md bg-surface-sunken p-4">
                        <Button onClick={() => void loadMore()} disabled={more.busy}>
                          {more.busy ? t("loading") : t("loadMore")}
                        </Button>
                        {more.error ? <p className="text-sm text-danger-ink">{more.error}</p> : null}
                      </div>
                    ) : null,
                  )}
                </>
              )}
              <Link href="/meetings?trash=1" className="w-fit rounded-xs text-sm text-ink-3 underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:py-3">
                {t("trash")}
              </Link>
            </div>
            <div className={cx("min-w-0", ask ? "min-[1024px]:col-start-2 min-[1024px]:row-start-4" : "min-[1024px]:col-start-2 min-[1024px]:row-start-3")}>
              <HomeRail rails={rails} timeZone={ctx.timeZone} now={now} />
            </div>
          </>
        )}
      </div>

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

/*
 * One section of the home: a heading and a row that scrolls sideways (Rohit's review, 21 Dec). The row snaps to cards and
 * fades where it is cut; the two arrows (only when something is off-screen) page it for mouse and keyboard, and
 * focusing a card scrolls it into view. On phones the row runs to the screen edges and cards start on the page's inset.
 */
function Strip({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const t = useTranslations("meetings.home");
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ back: false, on: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const next = { back: el.scrollLeft > 4, on: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 };
      setEdge((e) => (e.back === next.back && e.on === next.on ? e : next));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => (el.removeEventListener("scroll", read), ro.disconnect());
  }, [count]);
  const page = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * Math.max(240, ref.current.clientWidth - 120), behavior: "smooth" });
  const arrow = "inline-grid size-7 place-items-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:opacity-30 disabled:hover:bg-transparent pointer-coarse:hidden";
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex h-7 items-center gap-1">
        <h2 className="flex-1 text-sm font-medium text-ink-3">
          {title}
          {count > 1 ? <span className="num ml-1.5 font-normal text-ink-4">{count}</span> : null}
        </h2>
        {edge.back || edge.on ? (
          <>
            <button type="button" aria-label={t("stripBack", { section: title })} disabled={!edge.back} onClick={() => page(-1)} className={arrow}>
              <IconChevronLeft size={14} />
            </button>
            <button type="button" aria-label={t("stripOn", { section: title })} disabled={!edge.on} onClick={() => page(1)} className={arrow}>
              <IconChevronRight size={14} />
            </button>
          </>
        ) : null}
      </div>
      <div ref={ref} className="pbs-scroll-fade flex snap-x snap-proximity items-stretch gap-3 overflow-x-auto max-sm:-mx-(--main-px) max-sm:scroll-px-(--main-px) max-sm:px-(--main-px)">
        {children}
      </div>
    </section>
  );
}

/** The one primary action: Start now, Schedule for later, or add an existing recording. Each dialog has its own video platform choice. */
function NewMeetingMenu({ blocked, onPick }: { blocked: boolean; onPick: (d: "start" | "schedule" | "upload") => void }) {
  const t = useTranslations("meetings.home");
  const [open, setOpen] = useState(false);
  const item = "flex min-h-10 w-full items-center gap-3 rounded-[8px] px-2 text-left text-sm font-medium text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-50 pointer-coarse:min-h-11";
  const go = (d: "start" | "schedule" | "upload") => (setOpen(false), onPick(d));
  const rows = [
    { d: "start" as const, label: t("startNow"), key: "N", icon: <IconVideo size={16} />, tint: "bg-accent-soft text-accent-text", off: blocked },
    { d: "schedule" as const, label: t("schedule"), key: "S", icon: <IconCalendar size={16} />, tint: "bg-hover text-ink-2", off: false },
    { d: "upload" as const, label: t("upload"), key: "U", icon: <IconUpload size={16} />, tint: "bg-hover text-ink-2", off: blocked },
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
          {t("newMeeting")}
          <span aria-hidden className="mx-0.5 h-4 w-px bg-current opacity-30" />
          <IconChevronDown size={14} />
        </Button>
      }
    >
      <div role="menu" aria-label={t("newMeeting")} className="flex flex-col" onKeyDown={nav} ref={(el) => void (open && el && !el.contains(document.activeElement) && el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus())}>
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

const rowLink = "rounded-md transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

function SearchResults({ q, hits, error, timeZone }: { q: string; hits: MeetingSearchHit[]; error: string | null; timeZone: string }) {
  const t = useTranslations("meetings.home");
  const words = useWords();
  if (error) return <p role="alert" className="text-sm text-danger-ink">{error}</p>;
  if (!hits.length)
    return (
      <div className="flex flex-col gap-1 py-2" aria-live="polite">
        <p className="text-base text-ink-2">{t("searchNone", { query: q })}</p>
        {/[a-z]/i.test(q) ? <p className="text-sm text-ink-3">{t("hindi")}</p> : null}
      </div>
    );
  return (
    <ul className="-mx-2 flex max-w-[776px] flex-col gap-0.5" aria-live="polite" aria-label={t("results")}>
      {hits.map((h) => {
        const at = new Date(h.heldAt);
        const where = (h.where === "Transcript" || h.where === "Speaker") && h.atMs !== null ? t("whereAt", { where: t(`where.${h.where}`), time: clock(h.atMs) }) : t(`where.${h.where}`);
        const href = h.segmentId ? `/meetings/${h.id}?seg=${h.segmentId}&q=${encodeURIComponent(q)}` : `/meetings/${h.id}`;
        return (
          <li key={`${h.id}${h.where}`}>
            <Link href={href} className={cx(rowLink, "flex flex-col gap-0.5 px-2 py-2.5")}>
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-base font-medium text-ink">{meetingTitle(h.title, at, timeZone, words)}</span>
                <span className="num shrink-0 text-sm text-ink-3">{shortDate(at, timeZone, words.loc)}</span>
              </span>
              <span className="flex items-start gap-2 text-sm">
                <span className="num inline-flex h-5 shrink-0 items-center rounded-full bg-accent-soft px-2 text-xs font-medium text-accent-text">{where}</span>
                {h.where === "Title" ? null : <span className="line-clamp-2 text-ink-2">{h.snippet}</span>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Only text: the header's New meeting is on screen whenever the person can start one. */
function EmptyState({ canStart }: { canStart: boolean }) {
  const t = useTranslations("meetings.home");
  return (
    <div className="flex flex-col items-start gap-2 py-2">
      <h2 className="text-md font-semibold text-ink">{canStart ? t("emptyOwn") : t("emptyShared")}</h2>
      {canStart ? null : <p className="max-w-md text-base text-ink-3">{t("emptyHint")}</p>}
    </div>
  );
}

/** Trash (owner's deleted meetings): Restore, or Delete forever after a confirm (audio files go too). */
function TrashList({ items, timeZone, onChanged }: { items: MeetingListItem[]; timeZone: string; onChanged: (message: string) => void }) {
  const t = useTranslations("meetings.home");
  const words = useWords();
  const [confirm, setConfirm] = useState<MeetingListItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (m: MeetingListItem, forever: boolean) => {
    setError(null);
    const r = await (forever ? deleteMeetingForever(m.id) : restoreMeeting(m.id));
    if (!r.ok) return setError(r.error);
    setConfirm(null);
    onChanged(forever ? t("deleted") : t("restored"));
  };
  return (
    <section aria-label={t("trash")} className="flex max-w-[760px] flex-col gap-2">
      <div className="flex items-center gap-3">
        <h2 className="text-md font-semibold text-ink">{t("trash")}</h2>
        <Link href="/meetings" className="text-sm font-medium text-accent-text underline-offset-4 hover:underline">{t("back")}</Link>
      </div>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      {items.length ? (
        <ul className="flex flex-col divide-y divide-line-faint">
          {items.map((m) => (
            <li key={m.id} className="flex items-center gap-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base text-ink">{meetingTitle(m.title, new Date(m.heldAt), timeZone, words)}</span>
                <span className="num text-sm text-ink-3">{shortDate(m.heldAt, timeZone, words.loc)}</span>
              </span>
              <Button size="sm" variant="secondary" onClick={() => void run(m, false)}>{t("restore")}</Button>
              <Button size="sm" variant="ghost" className="text-danger-ink" onClick={() => setConfirm(m)}>{t("deleteForever")}</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-ink-3">{t("trashEmpty")}</p>
      )}
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm ? t("deleteTitle", { title: meetingTitle(confirm.title, new Date(confirm.heldAt), timeZone, words) }) : t("deleteThis")}
        description={t("deleteBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>{t("cancel")}</Button>
            <Button variant="danger" onClick={() => confirm && void run(confirm, true)}>{t("deleteForever")}</Button>
          </>
        }
      />
    </section>
  );
}
