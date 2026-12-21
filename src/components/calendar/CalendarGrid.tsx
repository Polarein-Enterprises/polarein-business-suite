"use client";

import FullCalendar, { type CalendarController, type DateSelectInfo, type EventDropInfo, type EventClickInfo, type DatesSetInfo, type EventInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import "@fullcalendar/react/skeleton.css";
import { useMemo } from "react";
import { CalendarItem, itemClass, type CalendarItemData } from "./CalendarItem";
import "./calendar.css";

/*
 * The one FullCalendar wrapper (v7, MIT packages only: core, react, and its daygrid/timegrid/list/interaction subpaths).
 * No stock theme: skeleton.css gives structure, calendar.css gives the look from globals.css tokens. Callers pass items
 * and get callbacks; nothing in here knows about Google or tables. `timeZone` is a named IANA zone (never the browser's):
 * timed items are instants and shift with it, all-day items are dates and never do.
 */
export type CalendarView = "day" | "week" | "month" | "agenda";
const VIEW_TYPE: Record<CalendarView, string> = { day: "timeGridDay", week: "timeGridWeek", month: "dayGridMonth", agenda: "listWeek" };
export const viewOf = (type: string): CalendarView => (Object.entries(VIEW_TYPE).find(([, t]) => t === type)?.[0] as CalendarView | undefined) ?? "week";

export type BusinessHours = { daysOfWeek: number[]; startTime: string; endTime: string }[];
export type SelectedRange = { start: string; end: string; allDay: boolean };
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
  businessHours?: BusinessHours;
  /** Items per day in month view before "+N more". */
  dayMaxEvents?: number | boolean;
  selectable?: boolean;
  editable?: boolean;
  nowIndicator?: boolean;
  onSelect?: (r: SelectedRange) => void;
  onItemClick?: (id: string) => void;
  onItemMove?: (m: MovedItem) => void;
  onItemResize?: (m: MovedItem) => void;
  onRange?: (info: { start: string; end: string; title: string }) => void;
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

export function CalendarGrid({ controller, items, view, timeZone, initialDate, firstDay = 1, weekends = true, businessHours, dayMaxEvents = 4, selectable = true, editable = true, nowIndicator = true, onSelect, onItemClick, onItemMove, onItemResize, onRange }: CalendarGridProps) {
  const events = useMemo(() => items.map(toInput), [items]);
  const moved = (i: EventDropInfo): MovedItem => ({ id: i.event.id, start: i.event.startStr, end: i.event.endStr || null, allDay: i.event.allDay, revert: i.revert });
  return (
    <FullCalendar
      controller={controller}
      plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
      scopeClass="pbs-cal"
      initialView={VIEW_TYPE[view]}
      initialDate={initialDate}
      headerToolbar={false}
      height="100%"
      timeZone={timeZone}
      firstDay={firstDay}
      weekends={weekends}
      businessHours={businessHours}
      nowIndicator={nowIndicator}
      selectable={selectable}
      selectMirror
      editable={editable}
      eventResizableFromStart={false}
      dayMaxEvents={dayMaxEvents}
      navLinks
      navLinkDayClick="timeGridDay"
      events={events}
      slotDuration="01:00:00"
      snapDuration="00:15:00"
      slotMinHeight={88}
      slotEventOverlap={false}
      scrollTime="08:00:00"
      eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
      slotHeaderFormat={{ hour: "numeric", hour12: true }}
      dayHeaderFormat={{ weekday: "short" }}
      views={{ timeGrid: { dayHeaderFormat: { weekday: "short", day: "numeric" } } }}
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
      allDayHeaderClass="pbs-cal-allday-head"
      nonBusinessHoursClass="pbs-cal-nonbiz"
      nowIndicatorLineClass="pbs-cal-now"
      nowIndicatorDotClass="pbs-cal-now-dot"
      highlightClass="pbs-cal-highlight"
      moreLinkClass="pbs-cal-more"
      popoverClass="pbs-cal-popover"
      eventClass={({ event }) => (itemOf(event) === DRAFT ? `${itemClass(DRAFT)} pbs-cal-draft` : itemClass(itemOf(event)))}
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
      slotHeaderContent={({ text }) => text.replace(/(\d)(AM|PM)/i, "$1 $2")}
      eventContent={({ event, timeText, timeClass, titleClass }) => <CalendarItem item={itemOf(event)} timeText={timeText} timeClass={timeClass} titleClass={titleClass} />}
      dayHeaderContent={({ weekdayText, dayNumberText, isToday, view: v }) => (
        <>
          <span className={v.type === "dayGridMonth" ? "pbs-cal-wd is-plain" : "pbs-cal-wd"}>{weekdayText}</span>
          {dayNumberText && v.type !== "dayGridMonth" ? <span className={isToday ? "pbs-cal-num is-today" : "pbs-cal-num"}>{dayNumberText}</span> : null}
        </>
      )}
      select={(i: DateSelectInfo) => onSelect?.({ start: i.startStr, end: i.endStr, allDay: i.allDay })}
      eventClick={(i: EventClickInfo) => onItemClick?.(i.event.id)}
      eventDrop={(i) => onItemMove?.(moved(i))}
      eventResize={(i) => onItemResize?.(moved(i as unknown as EventDropInfo))}
      datesSet={(i: DatesSetInfo) => onRange?.({ start: i.startStr, end: i.endStr, title: i.view.title })}
    />
  );
}
