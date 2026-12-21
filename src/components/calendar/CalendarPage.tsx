"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCalendarController } from "@fullcalendar/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight, IconInbox } from "@/components/ui/icons";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import type { ItemRef, MoveInput, NewItemDraft, Range } from "@/lib/calendar/contracts";
import { addDays, itemDays } from "@/lib/calendar/agenda";
import { toInstant, wallIn } from "@/lib/calendar/zones";
import { isMac, isTyping, shortcutFor, type ShortcutId } from "@/lib/shortcuts";
import { zonedToUtc } from "@/lib/reminders";
import { refreshCalendarNowAction, updateCalendarPrefsAction } from "@/server/calendar-actions";
import type { CalendarPrefs, CalendarSetup } from "@/server/calendar/range";
import type { CalendarView, MovedItem, SelectedRange } from "./CalendarGrid";
import { itemClass, type CalendarItemData } from "./CalendarItem";
import { CalendarHeader } from "./CalendarHeader";
import { EventDialog } from "./EventDialog";
import { EventDrawer, ScopeDialog } from "./EventDrawer";
import { GoogleCalendarList } from "./GoogleCalendarList";
import { MiniMonth } from "./MiniMonth";
import { PhoneAgenda } from "./PhoneAgenda";
import { QuickCreate } from "./QuickCreate";
import { ScheduleDialog } from "@/components/meetings/start/ScheduleDialog";
import { usePlatformChoice } from "@/components/meetings/start/PlatformPicker";
import type { MeetingFormContext } from "@/components/meetings/start/StartDialog";
import { RowDrawer } from "./RowDrawer";
import { SettingsMenu } from "./SettingsMenu";
import { SourceList } from "./SourceList";
import { StatusLine } from "./StatusLine";
import { UndatedPanel } from "./UndatedPanel";
import { useEventDrag } from "./useEventDrag";
import { useRowDrag } from "./useRowDrag";
import { useCalendarRange } from "./useCalendarRange";

// The grid reads "now" and the time zone in the browser, so it is drawn on the client only (no server markup to mismatch).
const CalendarGrid = dynamic(() => import("./CalendarGrid").then((m) => m.CalendarGrid), { ssr: false, loading: () => <GridSkeleton /> });

const VIEW_TYPE: Record<CalendarView, string> = { day: "timeGridDay", week: "timeGridWeek", month: "dayGridMonth", agenda: "timeGridWeek" };
const DAY = 86_400_000;
const CONNECT = "/api/connections/google?return=/calendar";

function GridSkeleton() {
  return (
    <SkeletonGroup label="Loading calendar" className="flex h-full flex-col gap-2 p-2">
      <Skeleton className="h-10 w-full" />
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex gap-2">
          <Skeleton className="h-16 w-12" />
          <Skeleton className="h-16 flex-1" style={{ opacity: 1 - i * 0.12 }} />
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** True under 768px (the phone agenda replaces the grid); false on the server. */
function usePhone() {
  return useSyncExternalStore(
    (cb) => {
      const q = window.matchMedia("(max-width: 767px)");
      q.addEventListener("change", cb);
      return () => q.removeEventListener("change", cb);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

/** The next free half hour as a draft, 30 minutes long; on another day (`day`, the one Day view shows), 9:00 that day. */
function nextSlot(tz: string, day?: string): NewItemDraft {
  const today = wallIn(new Date(), tz);
  const now = day && day !== today.date ? { date: day, time: "08:30" } : today;
  const [h, m] = now.time.split(":").map(Number);
  const mins = m < 30 ? h * 60 + 30 : (h + 1) * 60;
  const date = mins >= 1440 ? new Date(Date.parse(`${now.date}T00:00:00Z`) + DAY).toISOString().slice(0, 10) : now.date;
  const t = mins % 1440;
  const start = zonedToUtc(`${date}T${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`, tz) ?? new Date();
  return { kind: "event", title: "", start: start.toISOString(), end: new Date(start.getTime() + 30 * 60_000).toISOString(), allDay: false };
}

/** Day view: the day before or after, beside the open day; its heading moves there. */
function DaySide({ date, dir, items, timeZone, onGo, onOpen }: { date: string; dir: -1 | 1; items: CalendarItemData[]; timeZone: string; onGo: () => void; onOpen: (i: CalendarItemData) => void }) {
  const label = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${date}T12:00:00Z`)).replace(",", "");
  const key = (i: CalendarItemData) => (i.allDay ? 0 : Date.parse(i.start));
  const day = items.filter((i) => { const d = itemDays(i, timeZone); return d.first <= date && date <= d.last; }).sort((a, b) => key(a) - key(b));
  return (
    <section aria-label={label} className="flex w-[168px] shrink-0 flex-col opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100 max-[1099px]:hidden">
      <button type="button" aria-label={`${dir < 0 ? "Previous" : "Next"} day, ${label}`} onClick={onGo} className={cx("flex h-10 items-center gap-1 rounded-md px-2 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink", dir > 0 && "justify-end")}>
        {dir < 0 ? <IconChevronLeft size={16} /> : null}
        {label}
        {dir > 0 ? <IconChevronRight size={16} /> : null}
      </button>
      <ul className="pbs-cal min-h-0 flex-1 overflow-y-auto">
        {day.map((i) => (
          <li key={i.id}>
            <button type="button" onClick={() => onOpen(i)} className={cx("pbs-cal-li w-full text-left", itemClass(i))}>
              <span className="pbs-cal-dot shrink-0" />
              <span className="pbs-cal-title min-w-0 flex-1">{i.title || "(No title)"}</span>
              {i.allDay ? null : <span className="pbs-cal-time">{wallIn(new Date(i.start), timeZone).time}</span>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const norm = (s: string, allDay: boolean) => (allDay ? s.slice(0, 10) : new Date(s).toISOString());

export function CalendarPage({ setup, meetingContext }: { setup: CalendarSetup; meetingContext: MeetingFormContext }) {
  const timeZone = setup.timeZone;
  const router = useRouter();
  const controller = useCalendarController();
  const phone = usePhone();
  const toast = useUndo(8000);
  const [prefs, setPrefs] = useState<CalendarPrefs>(setup.prefs);
  const [view, setView] = useState<CalendarView>(setup.prefs.defaultView === "agenda" ? "week" : setup.prefs.defaultView);
  const [title, setTitle] = useState("");
  const [range, setRange] = useState<Range | null>(null);
  const [anchorDate, setAnchorDate] = useState(() => wallIn(new Date(), timeZone).date);
  const [panelOpen, setPanelOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [undatedOpen, setUndatedOpen] = useState(false);
  const [undatedTick, setUndatedTick] = useState(0);
  const undatedRef = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { data, loading, error, refetch } = useCalendarRange(range);
  const newRef = useRef<HTMLButtonElement>(null);

  const [quick, setQuick] = useState<{ draft: NewItemDraft; anchor: { x: number; y: number } } | null>(null);
  const [dialog, setDialog] = useState<NewItemDraft | null>(null);
  const [openEvent, setOpenEvent] = useState<Extract<ItemRef, { type: "event" }> | null>(null);
  const [openRow, setOpenRow] = useState<Extract<ItemRef, { type: "row" }> | null>(null);
  const [meeting, setMeeting] = useState<NewItemDraft | null>(null);
  const [platform, setPlatform] = usePlatformChoice(meetingContext.defaultPlatform);
  useEffect(() => {
    const on = () => void refetch();
    window.addEventListener("pbs-calendar-changed", on);
    return () => window.removeEventListener("pbs-calendar-changed", on);
  }, [refetch]);
  // The grid's select mirror (the outlined "New event" block) stays until the selection is cleared: clear it once nothing is being created.
  // ponytail: v7's controller has no unselect(); this reaches its api (private field). Replace when the controller exposes it.
  useEffect(() => {
    if (!quick && !dialog && !meeting) (controller as unknown as { calendarApi?: { unselect(): void } }).calendarApi?.unselect();
  }, [controller, quick, dialog, meeting]);

  const items = useMemo(() => data?.items ?? [], [data]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  // The next meeting today (still to start, or running) gets the accent ring; looked at again each minute.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const nextId = useMemo(() => {
    const today = wallIn(new Date(nowMs), timeZone).date;
    return items
      .filter((i) => !i.allDay && !i.declined && (i.kind === "meeting" || i.meet) && Date.parse(i.end ?? i.start) > nowMs && wallIn(new Date(i.start), timeZone).date === today)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0]?.id;
  }, [items, nowMs, timeZone]);

  // Phone: no grid, so no datesSet; the agenda asks for ranges itself, and starts with a fortnight around today.
  useEffect(() => {
    if (!phone || range) return;
    const today = wallIn(new Date(), timeZone).date;
    const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
    setRange({ from: toInstant(day(-3), timeZone), to: toInstant(day(18), timeZone) });
  }, [phone, range, timeZone]);

  const savePrefs = useCallback(async (patch: Partial<CalendarPrefs>) => {
    setPrefs((p) => ({ ...p, ...patch }));
    const r = await updateCalendarPrefsAction(patch);
    if (!r.ok) setNotice(r.error);
  }, []);

  const changeView = useCallback(
    (to: CalendarView) => {
      const v = to === "agenda" ? "week" : to; // the Agenda tab is gone; old links, keys and saved prefs open Week
      setView(v);
      controller.changeView(VIEW_TYPE[v]);
      void savePrefs({ defaultView: v }); // the last view is the default view (decision 11)
    },
    [controller, savePrefs],
  );
  const gotoDate = useCallback((d: string) => { controller.gotoDate(d); setAnchorDate(d); }, [controller]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    const r = await refreshCalendarNowAction();
    if (!r.ok) setNotice(r.error);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  const openNew = useCallback((draft?: NewItemDraft, at?: { x: number; y: number }) => {
    const b = newRef.current?.getBoundingClientRect();
    setQuick({ draft: draft ?? nextSlot(timeZone, view === "day" ? anchorDate : undefined), anchor: at ?? { x: b ? b.right - 372 : 200, y: b ? b.bottom + 8 : 120 } });
  }, [timeZone, view, anchorDate]);

  // Keys (registered in src/lib/shortcuts.ts); never while typing or while a dialog is open.
  useEffect(() => {
    const mac = isMac();
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || isTyping(e.target) || document.querySelector('[role="dialog"]')) return;
      const id = shortcutFor(e, mac) as ShortcutId | undefined;
      if (!id?.startsWith("cal")) return;
      e.preventDefault();
      const run: Partial<Record<ShortcutId, () => void>> = {
        calDay: () => changeView("day"),
        calWeek: () => changeView("week"),
        calMonth: () => changeView("month"),
        calToday: () => controller.today(),
        calNew: () => openNew(),
        calNext: () => controller.next(),
        calPrev: () => controller.prev(),
      };
      run[id]?.();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [changeView, controller, openNew]);

  // ⌘K links: ?view=day|week|month|agenda, ?date=YYYY-MM-DD, ?new=1. Applied once the grid is up, then dropped from the URL.
  const linked = useRef(false);
  useEffect(() => {
    if (!range || linked.current) return;
    linked.current = true;
    const q = new URLSearchParams(window.location.search);
    if (![...q.keys()].some((k) => ["view", "date", "new"].includes(k))) return;
    const v = q.get("view");
    if (v === "day" || v === "week" || v === "month" || v === "agenda") changeView(v);
    const d = q.get("date");
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d)) gotoDate(d);
    if (q.get("new") === "1") openNew();
    window.history.replaceState(null, "", window.location.pathname);
  }, [range, changeView, gotoDate, openNew]);

  /** Quick create anchored beside the pointer, kept on screen. */
  const near = (x: number, y: number) => ({ x: Math.min(x + 12, window.innerWidth - 390), y: Math.min(y, window.innerHeight - 320) });
  const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  const onSelect = (r: SelectedRange) => {
    const allDay = r.allDay;
    // Month view: a click on a day opens that day with everything on it (Aman, 21 Dec); the day's "+" adds. Dragging across days still adds.
    if (view === "month" && allDay && nextDay(r.start.slice(0, 10)) === r.end.slice(0, 10)) {
      gotoDate(r.start.slice(0, 10));
      controller.changeView(VIEW_TYPE.day);
      return;
    }
    const start = allDay ? r.start.slice(0, 10) : new Date(r.start).toISOString();
    const end = allDay ? r.end.slice(0, 10) : new Date(r.end).toISOString();
    openNew({ kind: "event", title: "", start, end, allDay }, r.x !== undefined && r.y !== undefined ? near(r.x, r.y) : undefined);
  };

  const open = (item: CalendarItemData) => {
    const ref = item.ref;
    if (!ref) return;
    if (ref.type === "event") setOpenEvent(ref);
    else if (ref.type === "row") setOpenRow(ref);
    else if (ref.type === "meeting") router.push(`/meetings/${ref.meetingId}`);
  };

  // Events: useEventDrag saves, asks This/All for a repeating one, and shows the one Undo toast. The grid keeps the dropped
  // position; a refusal or Cancel calls revert.
  const drag = useEventDrag({ say: toast.show, onChanged: () => void refetch() });

  // Table rows: useRowDrag saves, springs back on failure and offers Undo through the same toast.
  const rows = useRowDrag({ items, timeZone, onChanged: () => void refetch(), say: toast.show, onUndatedChanged: () => setUndatedTick((n) => n + 1) });
  const closeUndated = () => {
    setUndatedOpen(false);
    requestAnimationFrame(() => undatedRef.current?.focus());
  };
  // A row dragged in from the Undated panel: the day it landed on (and the time, only where the field holds one).
  const onExternalDrop = ({ el, dateStr, allDay }: { el: HTMLElement; dateStr: string; allDay: boolean }) => {
    const { source, row, time } = el.dataset;
    if (!source || !row) return;
    const timed = !allDay && time === "1";
    void rows.dropUndated({ sourceId: source, rowId: row }, { start: timed ? new Date(dateStr).toISOString() : dateStr.slice(0, 10), allDay: !timed });
  };

  const onMove = (m: MovedItem) => {
    const item = byId.get(m.id);
    const ref = item?.ref;
    if (!item || !ref) return m.revert();
    if (ref.type === "row") return void rows.drag(m);
    if (ref.type !== "event") return m.revert();
    const move: MoveInput = { start: norm(m.start, m.allDay), end: m.end ? norm(m.end, m.allDay) : null, allDay: m.allDay, previous: { start: norm(item.start, item.allDay), end: item.end ? norm(item.end, item.allDay) : null, allDay: item.allDay } };
    drag.run(ref, move, m.revert);
  };

  const connection = data?.connection ?? setup.connection;
  const firstSync = connection === "ok" && !setup.hasCalendars && !data?.syncedAt && (data?.calendars.length ?? 0) === 0;
  const showGridSkeleton = !data && !error;

  const panel = (
    <>
      <MiniMonth date={anchorDate} view={view} weekStartsOn={prefs.weekStartsOn} timeZone={timeZone} onPick={(d) => { gotoDate(d); setPanelOpen(false); }} />
      <SourceList statuses={data?.sources ?? []} onChanged={refetch} />
      <GoogleCalendarList onChanged={refetch} />
      <div className="mt-auto">
        <StatusLine syncedAt={data?.syncedAt ?? null} calendars={data?.calendars ?? []} sources={data?.sources ?? []} connection={connection} />
      </div>
    </>
  );

  return (
    <div data-page-width="full" className="flex h-[calc(100dvh-7.5rem)] min-h-[520px] flex-col gap-3 min-[768px]:-mb-12 min-[768px]:h-[calc(100dvh-1.5rem)]">
      {phone ? null : <CalendarHeader
        title={title}
        view={view}
        timeZone={timeZone}
        refreshing={refreshing}
        panelOpen={panelOpen}
        undatedOpen={undatedOpen}
        undatedRef={undatedRef}
        onUndated={() => (undatedOpen ? closeUndated() : setUndatedOpen(true))}
        newRef={newRef}
        settings={<SettingsMenu prefs={prefs} onChange={savePrefs} />}
        onToday={() => controller.today()}
        onPrev={() => controller.prev()}
        onNext={() => controller.next()}
        onView={changeView}
        onScope={(s) => s === "team" && router.push("/calendar/team")}
        onRefresh={refresh}
        onPanel={() => setPanelOpen((o) => !o)}
        onNew={() => openNew()}
      />}
      {connection === "reconnect" ? (
        <div role="status" className="flex items-center gap-3 rounded-md bg-warning-soft px-3 py-2 text-sm text-ink">
          <span className="flex-1">Reconnect Google to refresh your events.</span>
          <Button size="sm" asChild><a href={CONNECT}>Reconnect</a></Button>
        </div>
      ) : null}
      {connection === "none" ? (
        <div className="flex items-center gap-3 rounded-md bg-surface px-3 py-2.5 text-sm text-ink">
          <ServiceLogo id="google_calendar" size={20} decorative />
          <span className="flex-1">Connect your Google account to see your events.</span>
          <Button size="sm" variant="primary" asChild><a href={CONNECT}>Connect Google</a></Button>
        </div>
      ) : null}
      {data?.truncated ? <p role="status" className="rounded-md bg-surface px-3 py-2 text-sm text-ink-2">Showing the first {2000} items of this range. Pick a shorter range to see everything.</p> : null}
      {notice ? (
        <p role="alert" className="flex items-center gap-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          <span className="flex-1">{notice}</span>
          <button type="button" className="font-medium underline" onClick={() => setNotice(null)}>Dismiss</button>
        </p>
      ) : null}
      {error && !data ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="relative flex min-h-0 flex-1 gap-4">
        <aside aria-label="Calendar panel" className={cx("w-[248px] shrink-0 flex-col gap-4 overflow-y-auto min-[1100px]:static min-[1100px]:flex min-[1100px]:p-0 min-[1100px]:shadow-none", panelOpen ? "absolute inset-y-0 left-0 z-20 flex rounded-md bg-canvas p-3 shadow-md" : "hidden", phone && "hidden")}>
          {panel}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 justify-center gap-3">
        {view === "day" && !phone ? <DaySide date={addDays(anchorDate, -1)} dir={-1} items={items} timeZone={timeZone} onGo={() => controller.prev()} onOpen={open} /> : null}
        <div className={cx("relative min-h-0 min-w-0 flex-1", view === "day" && !phone && "max-w-[720px]", connection === "reconnect" && "pbs-cal-stale")}>
          {phone ? (
            <PhoneAgenda items={items} timeZone={timeZone} onOpen={open} onCreate={() => openNew()} onRefresh={refresh} refreshing={refreshing} settings={<><IconButton ref={undatedRef} label="Undated" icon={<IconInbox size={16} />} onClick={() => setUndatedOpen(true)} className="size-11" /><SettingsMenu prefs={prefs} onChange={savePrefs} /></>} onRange={(from, to) => setRange({ from, to })} />
          ) : (
            <>
              <CalendarGrid
                controller={controller}
                items={items}
                view={setup.prefs.defaultView}
                timeZone={timeZone}
                key={timeZone}
                firstDay={prefs.weekStartsOn}
                weekends={prefs.showWeekends}
                nextId={nextId}
                secondZone={prefs.secondaryTimezone}
                refDate={anchorDate}
                editable
                onRange={(r) => {
                  setTitle(r.title);
                  setView(r.view);
                  const from = toInstant(r.start, timeZone);
                  const to = toInstant(r.end, timeZone);
                  // Day view also loads the day before and after, for the two side columns.
                  const pad = r.view === "day" ? DAY : 0;
                  setRange({ from: new Date(Date.parse(from) - pad).toISOString(), to: new Date(Date.parse(to) + pad).toISOString() });
                  // The anchor is the first day shown (the middle of a month, so the mini month names the right month).
                  const first = (r.start.length === 10 ? r.start : wallIn(new Date(from), timeZone).date);
                  setAnchorDate(r.view === "month" ? new Date(Date.parse(`${first}T00:00:00Z`) + 14 * DAY).toISOString().slice(0, 10) : first);
                }}
                onSelect={onSelect}
                dayAdd={(d, at) => openNew({ kind: "event", title: "", start: d, end: nextDay(d), allDay: true }, near(at.x, at.y))}
                onItemClick={(id) => { const i = byId.get(id); if (i) open(i); }}
                onItemMove={onMove}
                onItemResize={onMove}
                onExternalDrop={onExternalDrop}
                noItemsText={firstSync ? "Connecting to Google Calendar…" : "Nothing scheduled"}
              />
              {showGridSkeleton ? <div className="absolute inset-0 bg-canvas"><GridSkeleton /></div> : null}
            </>
          )}
        </div>
        {view === "day" && !phone ? <DaySide date={addDays(anchorDate, 1)} dir={1} items={items} timeZone={timeZone} onGo={() => controller.next()} onOpen={open} /> : null}
        </div>
        {undatedOpen ? <UndatedPanel version={undatedTick} phone={phone} onClose={closeUndated} onOpen={(r) => setOpenRow({ type: "row", ...r, hasEnd: false })} onVisibility={() => void refetch()} /> : null}
      </div>
      <UndoStatus status={toast.status} toast />
      <QuickCreate draft={quick?.draft ?? null} anchor={quick?.anchor ?? null} timeZone={timeZone} onClose={() => setQuick(null)} onSaved={(row) => { setQuick(null); void refetch(); if (row) setOpenRow(row); }} onMore={(d) => { setQuick(null); if (d.kind === "meeting") setMeeting(d); else setDialog(d); }} />
      <EventDialog draft={dialog} timeZone={timeZone} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void refetch(); }} />
      <EventDrawer item={openEvent} timeZone={timeZone} onClose={() => setOpenEvent(null)} onChanged={() => void refetch()} />
      <RowDrawer item={openRow} timeZone={timeZone} onClose={() => setOpenRow(null)} onChanged={() => void refetch()} />
      <ScopeDialog open={drag.pending !== null} onChoose={drag.choose} onCancel={drag.cancel} />
      <ScheduleDialog
        {...meetingContext}
        open={meeting !== null}
        onOpenChange={(o) => !o && setMeeting(null)}
        platform={platform}
        onPlatform={setPlatform}
        prefill={meeting ? { start: meeting.start, end: meeting.end, title: meeting.title } : null}
        onScheduled={(m) => { toast.show(m); void refetch(); }}
      />
    </div>
  );
}
