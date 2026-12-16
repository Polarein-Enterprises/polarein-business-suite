"use client";

/*
 * 7.3 Meetings home (spec "Meetings list, details and search", MT-1, MT-10, MT-12; plan 8.1): header with the
 * New meeting split button, Schedule and Upload; search (300 ms after typing stops, hits say where they matched);
 * filters kept in the URL (browser only, not saved); then Live now, Today, Upcoming and Recent (grouped by day,
 * 30 at a time) beside a rail with the person's action items and what waits for them.
 * Keys: / search, N new meeting, S schedule, arrows or J and K move between rows.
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
import { IconAtRisk, IconCalendar, IconChevronDown, IconClose, IconFilter, IconPlus, IconSearch, IconUpload } from "@/components/ui/icons";
import { PLATFORM_IDS, PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { dateParts, displayTitle } from "@/lib/meetings/templates";
import type { HomeRails } from "@/server/meetings/home";
import { deleteMeetingForever, listMeetings, restoreMeeting, searchMeetings } from "@/server/meeting-actions";
import { Dialog } from "@/components/ui/Dialog";
import type { MeetingListItem, MeetingSearchHit } from "@/server/meetings/service";
import { PagePicker } from "../start/PagePicker";
import { stateText, usePlatformChoice, type PlatformChoice } from "../start/PlatformPicker";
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
const filterSelect = cx(fieldClass, "border-line-input h-11 w-auto max-w-44 px-2 text-sm min-[768px]:h-8");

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
  ask = false,
}: {
  ask?: boolean;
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
  const [dialog, setDialog] = useState<"start" | "schedule" | "upload" | null>(startContext ? "start" : scheduleContext ? "schedule" : null);
  const [page, setPage] = useState(initial);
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
  const planned = sections.today.length + sections.upcoming.length;
  const empty = !sections.live.length && !planned && !sections.past.length && !error;
  const row = (m: MeetingListItem, i: number, withDate = false) => <MeetingRow key={m.id} m={m} i={i} timeZone={ctx.timeZone} now={now} withDate={withDate} />;
  const h2 = "px-2 pb-1 text-md font-semibold text-ink";

  return (
    <div className="flex max-w-[1120px] flex-col gap-6">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-title font-semibold">Meetings</h1>
        <span className="flex-1" />
        {canStart ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" icon={<IconUpload size={14} />} disabled={Boolean(blocked)} onClick={() => setDialog("upload")}>
              Upload recording
            </Button>
            <Button asChild variant="ghost">
              <Link href="/meetings/calendar">Calendar</Link>
            </Button>
            <Button variant="secondary" icon={<IconCalendar size={14} />} onClick={() => setDialog("schedule")} shortcut="S">
              Schedule
            </Button>
            <NewMeetingButton disabled={Boolean(blocked)} platforms={ctx.platforms} platform={platform} onPick={(p) => (setPlatform(p), setDialog("start"))} onStart={() => setDialog("start")} />
          </div>
        ) : null}
        {canStart && blocked ? (
          <p className="flex w-full items-center gap-2 text-sm text-ink-3 sm:justify-end">
            <IconAtRisk size={14} className="shrink-0" />
            {blocked}
          </p>
        ) : null}
      </header>

      {filter.trash ? null : <div className="flex flex-col gap-3">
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
          <div className={cx("flex items-center gap-2 transition-opacity max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:pb-1 max-sm:*:shrink-0 sm:flex-wrap", pending && "opacity-60")}>
            <Segmented label="Whose meetings" value={filter.mine ? "mine" : "all"} onChange={(v) => setFilter({ mine: v === "mine" || undefined })} options={[["all", "All I can see"], ["mine", "Mine"]]} />
            <select aria-label="Context" value={filter.contextType ?? ""} onChange={(e) => setFilter({ contextType: (e.target.value || undefined) as ListFilter["contextType"] })} className={filterSelect}>
              <option value="">Any context</option>
              {CONTEXT_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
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
            <select aria-label="Video platform" value={filter.platform ?? ""} onChange={(e) => setFilter({ platform: (e.target.value || undefined) as PlatformId | undefined })} className={filterSelect}>
              <option value="">Any platform</option>
              {PLATFORM_IDS.map((p) => (
                <option key={p} value={p}>
                  {PLATFORM_LABEL[p]}
                </option>
              ))}
            </select>
            <span className="flex items-center gap-1.5 text-sm text-ink-3">
              <input type="date" aria-label="From date" value={filter.from ?? ""} max={filter.to} onChange={(e) => setFilter({ from: e.target.value || undefined })} className={cx(filterSelect, "num")} />
              to
              <input type="date" aria-label="To date" value={filter.to ?? ""} min={filter.from} onChange={(e) => setFilter({ to: e.target.value || undefined })} className={cx(filterSelect, "num")} />
            </span>
            <Popover
              align="end"
              className="w-72 p-3"
              trigger={
                <Button size="sm" variant={moreCount ? "secondary" : "ghost"} icon={<IconFilter size={14} />}>
                  More filters{moreCount ? <span className="num ml-1 text-xs text-accent-text">{moreCount}</span> : null}
                </Button>
              }
            >
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-3">
                  Type
                  <select value={filter.templateId ?? ""} onChange={(e) => setFilter({ templateId: e.target.value || undefined })} className={cx(filterSelect, "w-full max-w-none text-base")}>
                    <option value="">Any type</option>
                    {ctx.templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-3">
                  Person
                  <select value={filter.personId ?? ""} onChange={(e) => setFilter({ personId: e.target.value || undefined })} className={cx(filterSelect, "w-full max-w-none text-base")}>
                    <option value="">Anyone</option>
                    {ctx.people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.id === meId ? `${p.name} (you)` : p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-3">
                  Status
                  <select value={filter.status ?? ""} onChange={(e) => setFilter({ status: (e.target.value || undefined) as ListFilter["status"] })} className={cx(filterSelect, "w-full max-w-none text-base")}>
                    <option value="">Any status</option>
                    {STATUS_OPTIONS.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col items-start gap-1 text-xs font-medium text-ink-3">
                  Project or client
                  <PagePicker value={filter.linkedPageId ? { id: filter.linkedPageId, title: pageTitle ?? "Linked page" } : null} onChange={(p) => setFilter({ linkedPageId: p?.id, pageTitle: p?.title ?? null })} placeholder="Any page" />
                </div>
              </div>
            </Popover>
            {filtered ? (
              <Button size="sm" variant="ghost" icon={<IconClose size={12} />} onClick={clearFilters}>
                Clear
              </Button>
            ) : null}
            <Button asChild size="sm" variant="ghost" className="ml-auto">
              <Link href="/meetings?trash=1">Trash</Link>
            </Button>
          </div>
        ) : null}
      </div>}

      {filter.trash ? (
        <TrashList items={initial.items} timeZone={ctx.timeZone} onChanged={(m) => (show(m), router.refresh())} />
      ) : hits !== null ? (
        <SearchResults q={q.trim()} hits={hits} error={searchError} timeZone={ctx.timeZone} />
      ) : (
        <div className="grid items-start gap-10 min-[1024px]:grid-cols-[minmax(0,1fr)_280px] min-[1024px]:gap-12">
          <div ref={listRef} onKeyDown={moveRow} className={cx("flex min-w-0 flex-col gap-8 transition-opacity", pending && "opacity-60")} aria-busy={pending || undefined}>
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
                <EmptyState canStart={canStart} blocked={blocked} onStart={() => setDialog("start")} onSchedule={() => setDialog("schedule")} />
              )
            ) : null}

            {sections.live.length ? (
              <section aria-label="Live now">
                <h2 className={h2}>Live now</h2>
                <ul className="flex flex-col">{sections.live.map((m, i) => row(m, i))}</ul>
              </section>
            ) : null}

            {!empty ? (
              planned ? (
                <>
                  {sections.today.length ? (
                    <section aria-label="Today">
                      <h2 className={h2}>Today</h2>
                      <ul className="flex flex-col">{sections.today.map((m, i) => row(m, i))}</ul>
                    </section>
                  ) : null}
                  {sections.upcoming.length ? (
                    <section aria-label="Upcoming">
                      <h2 className={h2}>Upcoming</h2>
                      {groupByDay(sections.upcoming, ctx.timeZone, now).map((g) => (
                        <div key={g.label} className="flex flex-col pt-2 first:pt-0">
                          <h3 className="px-2 pt-1 pb-0.5 text-xs font-medium text-ink-3">{g.label}</h3>
                          <ul className="flex flex-col">{g.items.map((m, i) => row(m, i))}</ul>
                        </div>
                      ))}
                    </section>
                  ) : null}
                </>
              ) : !filter.status ? (
                <section aria-label="Today and upcoming">
                  <h2 className={h2}>Upcoming</h2>
                  <p className="flex flex-wrap items-center gap-x-2 px-2 text-base text-ink-3">
                    Nothing planned.
                    {canStart ? (
                      <button type="button" onClick={() => setDialog("schedule")} className="font-medium text-accent-text underline-offset-4 hover:underline">
                        Schedule a meeting
                      </button>
                    ) : null}
                  </p>
                </section>
              ) : null
            ) : null}

            {sections.past.length ? (
              <section aria-label="Recent">
                <h2 className={h2}>{filter.status ? "Meetings" : "Recent"}</h2>
                {sections.past.map((g) => (
                  <div key={g.label} className="flex flex-col pt-2 first:pt-0">
                    <h3 className="px-2 pt-1 pb-0.5 text-xs font-medium text-ink-3">{g.label}</h3>
                    <ul className="flex flex-col">{g.items.map((m, i) => row(m, i))}</ul>
                  </div>
                ))}
                {page.nextCursor ? (
                  <div className="flex flex-col items-center gap-2 pt-6">
                    <Button onClick={() => void loadMore()} disabled={more.busy}>
                      {more.busy ? "Loading…" : "Load more"}
                    </Button>
                    {more.error ? <p className="text-sm text-danger-ink">{more.error}</p> : null}
                  </div>
                ) : null}
              </section>
            ) : null}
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

/** Split button: the main part opens Start with the person's platform, the caret picks another (it remembers the choice). */
function NewMeetingButton({ disabled, platforms, platform, onPick, onStart }: { disabled: boolean; platforms: MeetingFormContext["platforms"]; platform: PlatformChoice; onPick: (p: PlatformChoice) => void; onStart: () => void }) {
  const [open, setOpen] = useState(false);
  const item = "flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none";
  return (
    <div className="inline-flex">
      <Button variant="primary" icon={<IconPlus size={14} />} disabled={disabled} onClick={onStart} className="rounded-r-none" title={`New meeting with ${platform === "none" ? "no video link" : PLATFORM_LABEL[platform]}`} shortcut="N">
        New meeting
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        className="w-64 p-1"
        trigger={
          <Button variant="primary" aria-label="Choose video platform" disabled={disabled} className="rounded-l-none border-l border-l-accent-ink/30 px-1.5">
            <IconChevronDown size={14} />
          </Button>
        }
      >
        <div role="menu" aria-label="Video platform" className="flex flex-col">
          <p className="px-2.5 pt-1.5 pb-1 text-xs text-ink-3">Create the meeting with</p>
          {platforms.map((p) => (
            <button key={p.id} type="button" role="menuitemradio" aria-checked={platform === p.id} className={item} onClick={() => (setOpen(false), onPick(p.id))}>
              <span className="flex-1">{PLATFORM_LABEL[p.id]}</span>
              <span className={cx("text-xs", p.state === "ready" ? "text-success-ink" : "text-ink-3")}>{stateText(p)}</span>
            </button>
          ))}
          <button type="button" role="menuitemradio" aria-checked={platform === "none"} className={item} onClick={() => (setOpen(false), onPick("none"))}>
            <span className="flex-1">No video link (in person)</span>
          </button>
        </div>
      </Popover>
    </div>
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
                <span className="num shrink-0 rounded-sm bg-accent-soft px-1.5 py-px text-xs font-medium text-accent-text">{where}</span>
                {h.where === "Title" ? null : <span className="line-clamp-2 text-ink-2">{h.snippet}</span>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function EmptyState({ canStart, blocked, onStart, onSchedule }: { canStart: boolean; blocked: string | null; onStart: () => void; onSchedule: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 py-8">
      <h2 className="text-md font-semibold text-ink">{canStart ? "No meetings yet" : "Nothing shared with you yet"}</h2>
      <p className="max-w-md text-base text-ink-3">
        {canStart ? "Schedule one for later, or start recording now to get a transcript, notes and action items." : "Meetings shared with you, or held in a teamspace you belong to, show up here."}
      </p>
      {canStart ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<IconPlus size={14} />} disabled={Boolean(blocked)} onClick={onStart}>
            New meeting
          </Button>
          <Button variant="secondary" icon={<IconCalendar size={14} />} onClick={onSchedule}>
            Schedule
          </Button>
          {blocked ? <p className="w-full text-sm text-ink-3">{blocked}</p> : null}
        </div>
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
        <Link href="/meetings" className="text-sm font-medium text-accent-text underline-offset-4 hover:underline">Back to meetings</Link>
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
