"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { IconPlus, IconRefresh } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { Segmented } from "@/components/ui/Segmented";
import { addDays, busyDays, dayStart, groupByDay, weekStart, ymdIn, type AgendaItem } from "@/lib/calendar/agenda";
import { AgendaList, dayLabel, type AgendaGroup } from "./AgendaList";
import type { CalendarItemData } from "./CalendarItem";
import { useOnline } from "./useOnline";
import { WeekStrip } from "./WeekStrip";

/*
 * Phone agenda under 768 px (PBS-7.4.11): Today | Week, week strip with dots, day headers, Join, "+" button, pull to refresh,
 * Load earlier / later, offline line. The page owns the data: `onRange(from, to)` asks for instants (to exclusive) and `items`
 * comes back. Opening an item, and what "+" opens, are the page's too, so drawers and dialogs are the same as on desktop.
 */
type Mode = "today" | "week";
const PULL_PX = 72;

export function PhoneAgenda({ items, timeZone, onOpen, onCreate, onRange, onRefresh, refreshing, settings }: { onRefresh: () => void; refreshing: boolean; settings: ReactNode; items: CalendarItemData[]; timeZone: string; onOpen: (item: CalendarItemData) => void; onCreate: () => void; onRange: (from: string, to: string) => void }) {
  const online = useOnline();
  const today = useMemo(() => ymdIn(Date.now(), timeZone), [timeZone]);
  const [mode, setMode] = useState<Mode>("today");
  const [selected, setSelected] = useState(today);
  // The loaded days (inclusive). It always covers the strip's week; Load earlier/later add seven days.
  const [loaded, setLoaded] = useState(() => ({ from: weekStart(today), to: addDays(today, 6) }));
  const [listFrom, setListFrom] = useState(today);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pulling, setPulling] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const startY = useRef<number | null>(null);

  const ask = (r: { from: string; to: string }) => onRange(dayStart(r.from, timeZone), dayStart(addDays(r.to, 1), timeZone));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- ask only on a new range; onRange is the page's callback
  useEffect(() => ask(loaded), [loaded.from, loaded.to, timeZone]);
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000); // "Join" appears without a reload
    return () => clearInterval(t);
  }, []);

  const all = items as AgendaItem[];
  const busy = useMemo(() => busyDays(all, timeZone, loaded), [all, timeZone, loaded]);
  const days = useMemo(() => groupByDay(all, timeZone, today, mode === "today" ? { from: selected, to: selected } : { from: listFrom, to: loaded.to }), [all, timeZone, today, mode, selected, listFrom, loaded.to]);
  const groups: AgendaGroup[] = days.map((d) => ({
    id: `day-${d.date}`,
    heading: `${d.today ? "Today · " : ""}${dayLabel(d.date, { weekday: "long", day: "numeric", month: "short" })}`,
    items: d.items,
    leading: "time",
    empty: d.today || mode === "today" ? "Nothing scheduled" : undefined,
  }));
  if (mode === "today" && !groups.length) groups.push({ id: `day-${selected}`, heading: dayLabel(selected, { weekday: "long", day: "numeric", month: "short" }), items: [], leading: "time", empty: "Nothing scheduled" });

  const pick = (d: string) => {
    setSelected(d);
    if (mode === "week") document.getElementById(`day-${d}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const month = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "short", year: "numeric" }).format(new Date(`${selected}T00:00:00Z`));
  const refresh = () => {
    setPulling(true);
    ask(loaded);
    setTimeout(() => setPulling(false), 800);
  };

  return (
    <div className="fixed inset-x-0 top-14 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 flex flex-col bg-canvas md:hidden" data-testid="phone-agenda">
      <header className="flex items-center justify-between gap-2 px-4 py-2">
        <h1 className="min-w-0 truncate text-title font-semibold">{month}</h1>
        <span className="flex items-center gap-1">
          <Segmented label="Agenda range" value={mode} onChange={setMode} options={[{ value: "today", label: "Today" }, { value: "week", label: "Week" }]} />
          <IconButton label="Refresh" aria-busy={refreshing} icon={<IconRefresh size={16} className={cx(refreshing && "animate-spin")} />} onClick={() => (refresh(), onRefresh())} disabled={refreshing} className="size-11" />
          {settings}
        </span>
      </header>
      <WeekStrip monday={weekStart(mode === "today" ? selected : today)} selected={selected} today={today} busy={busy} onPick={pick} />
      {!online ? <p role="status" className="bg-surface-sunken px-4 py-2 text-sm text-ink-2">Offline. Showing what was saved</p> : null}
      {pulling ? <p role="status" className="px-4 py-1 text-center text-sm text-ink-3">Refreshing</p> : null}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-24 pt-3"
        onTouchStart={(e) => { startY.current = scroller.current?.scrollTop === 0 ? e.touches[0].clientY : null; }}
        onTouchEnd={(e) => {
          if (startY.current != null && e.changedTouches[0].clientY - startY.current > PULL_PX) refresh();
          startY.current = null;
        }}
      >
        {mode === "week" ? (
          <div className="flex justify-center pb-2">
            <Button variant="ghost" size="lg" className="text-accent" onClick={() => { const f = addDays(listFrom, -7); setListFrom(f); if (f < loaded.from) setLoaded({ ...loaded, from: f }); }}>Load earlier</Button>
          </div>
        ) : null}
        <AgendaList groups={groups} timeZone={timeZone} nowMs={nowMs} onOpen={onOpen} />
        {mode === "week" ? (
          <div className="flex justify-center pt-2">
            <Button variant="ghost" size="lg" className="text-accent" onClick={() => setLoaded({ ...loaded, to: addDays(loaded.to, 7) })}>Load later</Button>
          </div>
        ) : null}
      </div>
      <Button variant="primary" aria-label="New" disabled={!online} onClick={onCreate} className="absolute bottom-4 right-4 size-14 rounded-full shadow-md">
        <IconPlus size={24} />
      </Button>
    </div>
  );
}
