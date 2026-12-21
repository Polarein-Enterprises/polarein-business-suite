"use client";

import Link from "next/link";
import { useCalendarController } from "@fullcalendar/react";
import { useCallback, useMemo, useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight } from "@/components/ui/icons";
import { Segmented } from "@/components/ui/Segmented";
import dynamic from "next/dynamic";
import type { CalendarView, MovedItem, SelectedRange } from "./CalendarGrid";
import { EventDialog } from "./EventDialog";
import { EventDrawer } from "./EventDrawer";
import { GoogleCalendarList } from "./GoogleCalendarList";
import { PhoneAgenda } from "./PhoneAgenda";
import { RowDrawer } from "./RowDrawer";
import { sampleItems } from "./sample";
import { SourceList } from "./SourceList";

// The grid reads "now" and the time zone in the browser, so it is drawn on the client only (no server markup to mismatch).
const CalendarGrid = dynamic(() => import("./CalendarGrid").then((m) => m.CalendarGrid), { ssr: false, loading: () => <div className="h-full rounded-md bg-surface" aria-hidden /> });

/*
 * The Calendar page shell (PBS-7.4.1). T0 wires the grid to in-memory sample items and a minimal header (Today, back, forward,
 * title, view switch); T2 replaces the header with CalendarHeader and the items with getCalendarRange. The stub children
 * each belong to a later task and draw nothing yet.
 */
const VIEWS: { value: CalendarView; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "agenda", label: "Agenda" },
];

/** Monday of the week that holds `today` in `timeZone`, as "2026-12-21". */
function mondayOf(timeZone: string) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function CalendarPage({ timeZone }: { timeZone: string }) {
  const controller = useCalendarController();
  const [view, setView] = useState<CalendarView>("week");
  const [title, setTitle] = useState("");
  const monday = useMemo(() => mondayOf(timeZone), [timeZone]);

  const [items, setItems] = useState(() => sampleItems(monday));
  // T0: moves apply to the in-memory sample only; the last gesture is kept on the root as data-last-action so the callbacks can be checked in a browser.
  const [last, setLast] = useState("");
  const move = useCallback((kind: string, m: MovedItem) => {
    setLast(`${kind} ${m.id} ${m.start}${m.end ? ` to ${m.end}` : ""}`);
    setItems((all) => all.map((i) => (i.id === m.id ? { ...i, start: m.start, end: m.end ?? undefined, allDay: m.allDay } : i)));
  }, []);
  const select = useCallback((r: SelectedRange) => setLast(`select ${r.start} to ${r.end}${r.allDay ? " all-day" : ""}`), []);
  const change = (v: CalendarView) => {
    setView(v);
    controller.changeView({ day: "timeGridDay", week: "timeGridWeek", month: "dayGridMonth", agenda: "listWeek" }[v]);
  };
  return (
    <div data-page-width="full" data-last-action={last} className="flex h-[calc(100dvh-7.5rem)] min-h-[520px] flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => controller.today()}>Today</Button>
        <IconButton label="Previous" icon={<IconChevronLeft size={16} />} onClick={() => controller.prev()} />
        <IconButton label="Next" icon={<IconChevronRight size={16} />} onClick={() => controller.next()} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <span className="flex-1" />
        <Segmented label="Calendar" value="mine" onChange={() => {}} options={[{ value: "mine", label: "My calendar" }]} />
        <Link href="/calendar/team" className="inline-flex h-7 items-center rounded-sm px-2.5 text-sm font-medium text-ink-3 hover:bg-hover hover:text-ink">Team</Link>
        <Segmented label="View" value={view} onChange={change} options={VIEWS} />
      </header>
      <div className="flex min-h-0 flex-1 gap-4">
        <aside className="hidden w-[248px] shrink-0 flex-col gap-4 empty:hidden min-[1100px]:flex">
          <SourceList statuses={[]} onChanged={() => {}} />
          <GoogleCalendarList onChanged={() => {}} />
        </aside>
        <div className="min-h-0 min-w-0 flex-1">
          <CalendarGrid
            controller={controller}
            items={items}
            view={view}
            timeZone={timeZone}
            businessHours={[{ daysOfWeek: [1, 2, 3, 4, 5], startTime: "10:00", endTime: "18:30" }]}
            onRange={(r) => setTitle(r.title)}
            onSelect={select}
            onItemMove={(m) => move("move", m)}
            onItemResize={(m) => move("resize", m)}
          />
        </div>
      </div>
      <EventDrawer item={null} timeZone={timeZone} onClose={() => {}} onChanged={() => {}} />
      <RowDrawer item={null} timeZone={timeZone} onClose={() => {}} onChanged={() => {}} />
      <EventDialog draft={null} timeZone={timeZone} onClose={() => {}} onSaved={() => {}} />
      <PhoneAgenda items={items} timeZone={timeZone} onOpen={() => {}} onCreate={() => {}} onRange={() => {}} />
    </div>
  );
}
