"use client";

import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/format";
import { useCalendarLocale } from "./formats";
import FullCalendar, { type CalendarController, type DateSelectInfo, type EventDropInfo, type EventClickInfo, type DatesSetInfo, type EventInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import "@fullcalendar/react/skeleton.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { zonedToUtc } from "@/lib/reminders";
import { wallIn } from "@/lib/calendar/zones";
import { swipeGate } from "@/lib/swipe-gate";
import { touchSwipe } from "@/lib/calendar/swipe";
import { CalendarItem, itemClass, type CalendarItemData } from "./CalendarItem";
import "./calendar.css";

/*
 * The one FullCalendar wrapper (v7, MIT packages only: core, react, and its daygrid/timegrid/list/interaction subpaths).
 * No stock theme: skeleton.css gives structure, calendar.css gives the look from globals.css tokens. Callers pass items
 * and get callbacks; nothing in here knows about Google or tables. `timeZone` is a named IANA zone (never the browser's):
 * timed items are instants and shift with it, all-day items are dates and never do.
 */
export type CalendarView = "day" | "week" | "month" | "agenda";
/** "agenda" is a saved pref from before the Agenda tab was dropped (Rohit's review, 21 Dec): it opens Week. */
const VIEW_TYPE: Record<CalendarView, string> = { day: "timeGridDay", week: "timeGridWeek", month: "dayGridMonth", agenda: "timeGridWeek" };
export const viewOf = (type: string): CalendarView => (Object.entries(VIEW_TYPE).find(([, t]) => t === type)?.[0] as CalendarView | undefined) ?? "week";

/** x and y are the pointer's screen position, where the quick-create popover anchors. */
export type SelectedRange = { start: string; end: string; allDay: boolean; x?: number; y?: number };
export type MovedItem = { id: string; start: string; end: string | null; allDay: boolean; revert: () => void };

export type CalendarGridProps = {
  controller: CalendarController;
  items: CalendarItemData[];
  view: CalendarView;
  /** Time zone name, e.g. "Asia/Kolkata". */
  timeZone: string;
  /** Date the grid opens on, "2026-12-21". */
  initialDate?: string;
  /** 0 Sunday, 1 Monday. */
  firstDay?: 0 | 1;
  weekends?: boolean;
  /** Items per day in month view before "+N more". */
  dayMaxEvents?: number | boolean;
  selectable?: boolean;
  editable?: boolean;
  nowIndicator?: boolean;
  onSelect?: (r: SelectedRange) => void;
  onItemClick?: (id: string) => void;
  onItemMove?: (m: MovedItem) => void;
  onItemResize?: (m: MovedItem) => void;
  onRange?: (info: { start: string; end: string; title: string; view: CalendarView }) => void;
  /** A second time column in the gutter: the same hours in this zone (CA-10). `refDate` is the day it is worked out for. */
  secondZone?: string | null;
  refDate?: string;
  /** Table calendar view (PBS-7.4 T14). A FullCalendar view type that overrides `view`, e.g. "dayGridWeek". */
  viewType?: string;
  /** "auto" lets the rows grow with their cards instead of filling a fixed box. */
  height?: string;
  /** Day numbers link to the Day view (the Calendar page); the table view has no Day view. */
  navLinks?: boolean;
  /** Draws an item's content instead of CalendarItem (the table view's cards). */
  renderItem?: (item: CalendarItemData, ctx: { timeText: string; timeClass: string; titleClass: string }) => React.ReactNode;
  /** A "+" on each day of a month or week grid; hover or touch. `at` is the click's screen position. */
  dayAdd?: (date: string, at: { x: number; y: number }) => void;
  /** The item drawn with the accent ring (the next meeting today). */
  nextId?: string;
  /** Text for an empty list view. */
  noItemsText?: string;
  /** Something dragged in from outside (the Undated panel) was dropped on a day or slot. `el` is the dragged element. */
  onExternalDrop?: (d: { el: HTMLElement; dateStr: string; allDay: boolean }) => void;
};

/** "10 AM" from the grid's slot label as minutes since midnight, or null. */
const slotMinutes = (text: string) => {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/i.exec(text.trim());
  return m ? ((+m[1] % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + +(m[2] ?? 0) : null;
};
const hm12 = (time: string) => {
  const h = +time.slice(0, 2);
  return `${h % 12 || 12}${time.slice(2) === ":00" ? "" : time.slice(2)} ${h < 12 ? "AM" : "PM"}`;
};

/** A day cell's date as "2026-12-21". The grid hands it over as local midnight, so toISOString() would give the day before east of UTC. */
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The day's "+" sits inside the day number's link (navLinks) and on the cell the grid selects from. Both listen natively, so a
 * React stopPropagation (and React's onClick) comes too late: native listeners keep its presses to itself and run `onClick`.
 */
const ownClicks = (onClick: (e: MouseEvent) => void) => (el: HTMLElement | null) => {
  if (!el) return;
  const stop = (e: Event) => e.stopPropagation();
  const click = (e: MouseEvent) => (e.stopPropagation(), onClick(e));
  const types = ["pointerdown", "mousedown", "touchstart"];
  for (const t of types) el.addEventListener(t, stop);
  el.addEventListener("click", click);
  return () => (types.forEach((t) => el.removeEventListener(t, stop)), el.removeEventListener("click", click));
};

const toInput = (d: CalendarItemData): EventInput => ({
  id: d.id,
  title: d.title,
  start: d.start,
  end: d.end,
  allDay: d.allDay,
  editable: d.editable ?? false,
  extendedProps: { item: d },
});
/** The select mirror (the draft block while dragging across empty slots) is an event without an item. */
const DRAFT: CalendarItemData = { id: "", kind: "event", title: "", start: "", allDay: false, colour: "blue" };
const itemOf = (e: { extendedProps: Record<string, unknown> }) => (e.extendedProps.item as CalendarItemData | undefined) ?? DRAFT;

export function CalendarGrid({ controller, items, view, timeZone, initialDate, firstDay = 1, weekends = true, dayMaxEvents = 4, selectable = true, editable = true, nowIndicator = true, onSelect, onItemClick, onItemMove, onItemResize, onRange, secondZone, refDate, viewType, height = "100%", navLinks = true, renderItem, dayAdd, noItemsText, nextId, onExternalDrop }: CalendarGridProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const t = useTranslations("calendar.grid");
  const loc = useCalendarLocale();
  // Faint "+" at the half hour under the pointer on an empty stretch of a day column. It only shows; the click is the grid's own select.
  const [plus, setPlus] = useState<{ x: number; y: number } | null>(null);
  const hover = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const lane = t.closest(".pbs-cal-lane");
    if (!lane || t.closest(".pbs-cal-item") || e.buttons) return setPlus(null);
    const r = lane.getBoundingClientRect();
    if (r.height < 400) return setPlus(null); // the all-day band, not a timed column
    const min = Math.floor(((e.clientY - r.top) / r.height) * 48) * 30;
    const w = wrap.current!.getBoundingClientRect();
    setPlus({ x: r.left - w.left + 6, y: r.top - w.top + (min / 1440) * r.height + 3 });
  };
  const events = useMemo(() => items.map(toInput), [items]);
  // Velocity tilt: while an item is dragged its mirror leans (at most 4°) the way the pointer moves, and settles when it stops.
  const tilt = useRef<(() => void) | null>(null);
  const tiltStart = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const root = document.documentElement;
    let last: { x: number; t: number } | null = null;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const move = (e: PointerEvent | MouseEvent) => {
      const now = performance.now();
      if (last && now > last.t) root.style.setProperty("--cal-tilt", `${Math.max(-4, Math.min(4, ((e.clientX - last.x) / (now - last.t)) * 4)).toFixed(2)}deg`); // 1 px/ms is the full 4°
      last = { x: e.clientX, t: now };
      clearTimeout(rest);
      rest = setTimeout(() => root.style.setProperty("--cal-tilt", "0deg"), 80);
    };
    window.addEventListener("pointermove", move);
    tilt.current = () => (window.removeEventListener("pointermove", move), clearTimeout(rest), root.style.removeProperty("--cal-tilt"));
  };
  const tiltStop = () => {
    tilt.current?.();
    tilt.current = null;
  };
  useEffect(() => tiltStop, []);
  // Slide: a new range in the same view comes in from the side it is going to (calendar.css; off under reduced motion). Not on first load or a view switch.
  const shown = useRef<{ type: string; start: number } | null>(null);
  const slide = (type: string, start: number) => {
    const was = shown.current;
    shown.current = { type, start };
    const el = wrap.current;
    if (!el) return;
    delete el.dataset.slide;
    if (!was || was.type !== type || was.start === start) return;
    void el.offsetWidth; // restart the animation when ranges change in quick succession
    el.dataset.slide = start > was.start ? "next" : "prev";
  };
  // Swipe or sideways trackpad scroll: one gesture moves one range. Not while an item is dragged, nor from inside something that itself scrolls sideways.
  const busy = useRef(false);
  const scrollsX = (t: EventTarget | null) => {
    for (let el = t as HTMLElement | null; el && el !== wrap.current; el = el.parentElement) if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
    return false;
  };
  const go = (dir: number) => (dir > 0 ? controller.next() : controller.prev());
  const touch = useRef<{ x: number; y: number; t: number } | null>(null);
  const touchStart = (e: React.TouchEvent) => {
    touch.current = e.touches.length === 1 && !scrollsX(e.target) ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp } : null;
  };
  const touchEnd = (e: React.TouchEvent) => {
    const s = touch.current;
    touch.current = null;
    if (!s || busy.current) return;
    const dir = touchSwipe(s, { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY, t: e.timeStamp });
    if (dir) go(dir);
  };
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const gate = swipeGate(); // one swipe, one range; a new swipe during the last one's inertia still counts (src/lib/swipe-gate.ts)
    // The browser keeps sending a trackpad's wheel events to the element the cursor was over when scrolling began, until the
    // mouse moves. Changing the range replaces that day cell, so later swipes went to a node no longer in the page and never
    // reached this listener. Listen on such a removed node too, until the mouse moves and the browser picks a live target again.
    const orphans = new Set<EventTarget>();
    const onOrphan = (e: Event) => void (!(e.target as Node).isConnected && wheel(e as WheelEvent));
    const release = () => {
      for (const t of orphans) t.removeEventListener("wheel", onOrphan);
      orphans.clear();
    };
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || busy.current || scrollsX(e.target)) return;
      e.preventDefault(); // else the browser's own back/forward swipe fires
      const dir = gate.feed(e.deltaX, e.timeStamp);
      if (!dir) return;
      if (e.target && !orphans.has(e.target)) (orphans.add(e.target), e.target.addEventListener("wheel", onOrphan, { passive: false }));
      go(dir);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("mousemove", release);
    return () => (el.removeEventListener("wheel", wheel), window.removeEventListener("mousemove", release), release());
  }, [controller]);
  const moved = (i: EventDropInfo): MovedItem => ({ id: i.event.id, start: i.event.startStr, end: i.event.endStr || null, allDay: i.event.allDay, revert: i.revert });
  return (
    <div ref={wrap} className={["pbs-cal-wrap relative", height !== "auto" && "h-full", renderItem && "pbs-cal-cards"].filter(Boolean).join(" ")} onTouchStart={touchStart} onTouchEnd={touchEnd} onAnimationEnd={(e) => e.animationName.startsWith("pbs-cal-slide") && delete e.currentTarget.dataset.slide} onMouseMove={hover} onMouseLeave={() => setPlus(null)} onScrollCapture={() => setPlus(null)}>
    {plus ? <span aria-hidden className="pbs-cal-plus" style={{ left: plus.x, top: plus.y }}>+</span> : null}
    <FullCalendar
      controller={controller}
      plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
      scopeClass="pbs-cal"
      initialView={viewType ?? VIEW_TYPE[view]}
      initialDate={initialDate}
      headerToolbar={false}
      height={height}
      timeZone={timeZone}
      firstDay={firstDay}
      weekends={weekends}
      nowIndicator={nowIndicator}
      selectable={selectable}
      selectMirror
      editable={editable}
      droppable={Boolean(onExternalDrop)}
      drop={onExternalDrop ? (i) => onExternalDrop({ el: i.draggedEl, dateStr: i.dateStr, allDay: i.allDay }) : undefined}
      eventResizableFromStart={false}
      dayMaxEvents={dayMaxEvents}
      navLinks={navLinks}
      navLinkDayClick="timeGridDay"
      events={events}
      slotDuration="01:00:00"
      snapDuration="00:15:00"
      slotMinHeight={48}
      slotEventOverlap={false}
      scrollTime="07:30:00"
      eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
      slotHeaderFormat={{ hour: "numeric", hour12: true }}
      dayHeaderFormat={{ weekday: "short" }}
      views={{ timeGrid: { dayHeaderFormat: { weekday: "short", day: "numeric" } }, timeGridWeek: { titleFormat: { year: "numeric", month: "long", day: "numeric" } }, dayGridWeek: { titleFormat: { year: "numeric", month: "long", day: "numeric" } }, listWeek: { titleFormat: { year: "numeric", month: "long", day: "numeric" } } }}
      // Structure and look: class names only, styled in calendar.css.
      viewClass="pbs-cal-view"
      tableClass="pbs-cal-table"
      dayHeaderAlign="center"
      dayHeaderClass="pbs-cal-dayhead"
      dayHeaderInnerClass="pbs-cal-dayhead-in"
      dayHeaderDividerClass="pbs-cal-divider"
      allDayDividerClass="pbs-cal-divider"
      slotHeaderDividerClass="pbs-cal-slotdiv"
      dayCellClass={({ isToday, isOther }) => ["pbs-cal-cell", isToday && "is-today", isOther && "is-other"].filter(Boolean).join(" ")}
      dayLaneClass="pbs-cal-lane"
      dayCellTopInnerClass={({ isToday }) => ["pbs-cal-daynum", isToday && "is-today"].filter(Boolean).join(" ")}
      slotLaneClass="pbs-cal-slot"
      slotHeaderClass="pbs-cal-slothead"
      slotHeaderInnerClass={({ isFirst }) => (isFirst ? "pbs-cal-slothead-in is-first" : "pbs-cal-slothead-in")}
      dayCellTopClass="pbs-cal-daytop"
      allDayHeaderClass="pbs-cal-allday-head"
      nowIndicatorLineClass="pbs-cal-now"
      nowIndicatorDotClass="pbs-cal-now-dot"
      highlightClass="pbs-cal-highlight"
      moreLinkClass="pbs-cal-more"
      popoverClass="pbs-cal-popover"
      eventClass={({ event, isMirror, isDragging, isShort }) => (itemOf(event) === DRAFT ? `${itemClass(DRAFT)} pbs-cal-draft` : itemClass(itemOf(event)) + (nextId && event.id === nextId ? " pbs-cal-next" : "") + (isMirror && isDragging ? " pbs-cal-dragging" : "")) + (isShort ? " is-short" : "")}
      blockEventClass="pbs-cal-block"
      rowEventClass="pbs-cal-row"
      columnEventClass="pbs-cal-col"
      listItemEventClass="pbs-cal-li"
      listItemEventBeforeClass="pbs-cal-dot"
      columnEventAfterClass={({ isEndResizable }) => isEndResizable && "pbs-cal-resize-y"}
      rowEventAfterClass={({ isEndResizable }) => isEndResizable && "pbs-cal-resize-x"}
      blockEventInnerClass="pbs-cal-inner"
      listItemEventInnerClass="pbs-cal-inner"
      eventTimeClass="pbs-cal-time"
      eventTitleClass="pbs-cal-title"
      listDayHeaderClass="pbs-cal-listhead"
      listDayClass="pbs-cal-listday"
      slotHeaderContent={({ text }) => {
        const label = text.replace(/(\d)(AM|PM)/i, "$1 $2");
        const min = secondZone && refDate ? slotMinutes(label) : null;
        // The day ends at 12 AM as it starts: the last hour (11 PM) also labels the grid's bottom line.
        if (min === null || !secondZone || !refDate) return /^11 PM$/i.test(label) ? <>{label}<span className="pbs-cal-slothead-end">12 AM</span></> : label;
        const at = zonedToUtc(`${refDate}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`, timeZone);
        return (
          <span className="pbs-cal-2zone">
            <span className="pbs-cal-2zone-b">{at ? hm12(wallIn(at, secondZone).time) : ""}</span>
            <span>{label}</span>
          </span>
        );
      }}
      eventContent={({ event, timeText, timeClass, titleClass }) => (renderItem && itemOf(event) !== DRAFT ? renderItem(itemOf(event), { timeText, timeClass, titleClass }) : <CalendarItem item={itemOf(event)} timeText={timeText} timeClass={timeClass} titleClass={titleClass} />)}
      dayCellTopContent={({ text, date }) => (
        <>
          {dayAdd ? (
            <button
              type="button"
              aria-label={t("addOn", { date: dayOf(date) })}
              className="pbs-cal-add"
              ref={ownClicks((e) => dayAdd((e.currentTarget as Element).closest("[data-date]")?.getAttribute("data-date")?.slice(0, 10) ?? dayOf(date), { x: e.clientX, y: e.clientY }))}
            >
              +
            </button>
          ) : null}
          {/* The first of a month reads "1 Jan". */}
          {date.getDate() === 1 && /^\d+$/.test(text) ? `1 ${formatDate(new Date(`${dayOf(date)}T00:00:00Z`), loc, { locale: "en", timeZone: "UTC" }, { month: "short" })}` : text}
        </>
      )}
      noEventsContent={noItemsText}
      dayHeaderContent={({ weekdayText, dayNumberText, isToday, view: v }) => (
        <>
          <span className={v.type === "dayGridMonth" ? "pbs-cal-wd is-plain" : "pbs-cal-wd"}>{weekdayText}</span>
          {dayNumberText && v.type !== "dayGridMonth" ? <span className={isToday ? "pbs-cal-num is-today" : "pbs-cal-num"}>{dayNumberText}</span> : null}
        </>
      )}
      select={(i: DateSelectInfo) => onSelect?.({ start: i.startStr, end: i.endStr, allDay: i.allDay, x: i.jsEvent?.clientX, y: i.jsEvent?.clientY })}
      eventClick={(i: EventClickInfo) => onItemClick?.(i.event.id)}
      eventDragStart={() => ((busy.current = true), tiltStart())}
      eventDragStop={() => ((busy.current = false), tiltStop())}
      eventResizeStart={() => void (busy.current = true)}
      eventResizeStop={() => void (busy.current = false)}
      eventDrop={(i) => onItemMove?.(moved(i))}
      eventResize={(i) => onItemResize?.(moved(i as unknown as EventDropInfo))}
      datesSet={(i: DatesSetInfo) => (slide(i.view.type, +i.start), onRange?.({ start: i.startStr, end: i.endStr, title: i.view.title, view: viewOf(i.view.type) }))}
    />
    </div>
  );
}
