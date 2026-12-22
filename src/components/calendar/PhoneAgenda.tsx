"use client";
import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { IconPlus } from "@/components/ui/icons";
import { Segmented } from "@/components/ui/Segmented";
import { shiftDay, touchSwipe } from "@/lib/calendar/swipe";
import { swipeGate } from "@/lib/swipe-gate";
import { addDays, busyDays, dayStart, groupByDay, weekStart, ymdIn, type AgendaItem } from "@/lib/calendar/agenda";
import { AgendaList, dayLabel, type AgendaGroup } from "./AgendaList";
import type { CalendarItemData } from "./CalendarItem";
import { useOnline } from "./useOnline";
import { MiniMonth } from "./MiniMonth";
import { WeekStrip } from "./WeekStrip";

/*
 * Phone agenda under 768 px (PBS-7.4.11): Today | Week | Month, week strip with dots, day headers, Join, "+" button, pull to refresh,
 * Load earlier / later, offline line. The page owns the data: `onRange(from, to)` asks for instants (to exclusive) and `items`
 * comes back. Opening an item, and what "+" opens, are the page's too, so drawers and dialogs are the same as on desktop.
 */
type Mode = "today" | "week" | "month";
const UNIT = { today: "day", week: "week", month: "month" } as const;
const PULL_PX = 72;

export function PhoneAgenda({ items, timeZone, onOpen, onCreate, onRange, settings }: { settings: ReactNode; items: CalendarItemData[]; timeZone: string; onOpen: (item: CalendarItemData) => void; onCreate: () => void; onRange: (from: string, to: string) => void }) {
  const online = useOnline();
  const t = useTranslations("calendar.phone");
  const loc = useCalendarLocale();
  const today = useMemo(() => ymdIn(Date.now(), timeZone), [timeZone]);
  const [mode, setMode] = useState<Mode>("today");
  const [selected, setSelected] = useState(today);
  // Week mode's list (inclusive); Load earlier/later add seven days.
  const [list, setList] = useState(() => ({ from: weekStart(today), to: addDays(weekStart(today), 6) }));
  const [slide, setSlide] = useState<"next" | "prev" | undefined>();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pulling, setPulling] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const startY = useRef<number | null>(null);

  // The days to have loaded: the strip's week, the week list, or the month grid's six weeks.
  const loaded = useMemo(() => {
    const ws = weekStart(selected);
    if (mode === "month") { const m = weekStart(`${selected.slice(0, 7)}-01`); return { from: m, to: addDays(m, 41) }; }
    if (mode === "week") return { from: list.from < ws ? list.from : ws, to: list.to > addDays(ws, 6) ? list.to : addDays(ws, 6) };
    return { from: ws, to: addDays(ws, 6) };
  }, [mode, selected, list]);
  const ask = (r: { from: string; to: string }) => onRange(dayStart(r.from, timeZone), dayStart(addDays(r.to, 1), timeZone));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- ask only on a new range; onRange is the page's callback
  useEffect(() => ask(loaded), [loaded.from, loaded.to, timeZone]);
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000); // "Join" appears without a reload
    return () => clearInterval(t);
  }, []);

  const all = items as AgendaItem[];
  const busy = useMemo(() => busyDays(all, timeZone, loaded), [all, timeZone, loaded]);
  const days = useMemo(() => groupByDay(all, timeZone, today, mode === "week" ? list : { from: selected, to: selected }), [all, timeZone, today, mode, selected, list]);
  const groups: AgendaGroup[] = days.map((d) => ({
    id: `day-${d.date}`,
    heading: d.today ? t("todayHeading", { date: dayLabel(d.date, { weekday: "long", day: "numeric", month: "short" }, loc) }) : dayLabel(d.date, { weekday: "long", day: "numeric", month: "short" }, loc),
    items: d.items,
    leading: "time",
    empty: d.today || mode !== "week" ? t("nothing") : undefined,
  }));
  if (mode !== "week" && !groups.length) groups.push({ id: `day-${selected}`, heading: dayLabel(selected, { weekday: "long", day: "numeric", month: "short" }, loc), items: [], leading: "time", empty: t("nothing") });

  const pick = (d: string) => {
    setSelected(d);
    if (mode === "week") document.getElementById(`day-${d}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const month = formatDate(new Date(`${selected}T00:00:00Z`), loc, gb(), { month: "short", year: "numeric" });
  const swipe = useRef<{ x: number; y: number; t: number } | null>(null);
  const move = (dir: number) => {
    const next = shiftDay(selected, UNIT[mode], dir);
    setSelected(next);
    if (mode === "week") { const f = weekStart(next); setList({ from: f, to: addDays(f, 6) }); }
    setSlide(undefined);
    requestAnimationFrame(() => setSlide(dir > 0 ? "next" : "prev"));
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const gate = swipeGate();
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      const dir = gate.feed(e.deltaX, e.timeStamp);
      if (dir) moveRef.current(dir);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const refresh = () => {
    setPulling(true);
    ask(loaded);
    setTimeout(() => setPulling(false), 800);
  };

  return (
    <div ref={root} onTouchStart={(e) => { swipe.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: e.timeStamp } : null; }} onTouchEnd={(e) => { const s = swipe.current; swipe.current = null; const d = s && touchSwipe(s, { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY, t: e.timeStamp }); if (d) move(d); }} className="fixed inset-x-0 top-14 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 flex flex-col bg-canvas md:hidden" data-testid="phone-agenda">
      <header className="flex items-center justify-between gap-2 px-4 py-2">
        <h1 className="min-w-0 truncate text-title font-semibold">{month}</h1>
        <span className="flex items-center gap-1">
          <Segmented className="*:h-11" label={t("range")} value={mode} onChange={(m) => { setMode(m); if (m === "week") { const f = weekStart(selected); setList({ from: f, to: addDays(f, 6) }); } }} options={[{ value: "today", label: t("today") }, { value: "week", label: t("week") }, { value: "month", label: t("month") }]} />
          {settings}
        </span>
      </header>
      <div className="pbs-cal-wrap flex min-h-0 flex-1 flex-col" data-slide={slide} onAnimationEnd={(e) => e.animationName.startsWith("pbs-cal-slide") && setSlide(undefined)}>
      <div className="pbs-cal-view flex min-h-0 flex-1 flex-col">
      {mode === "month" ? (
        <div className="border-b border-line px-2 py-1"><MiniMonth tall date={selected} view="day" weekStartsOn={1} timeZone={timeZone} busy={busy} onPick={pick} /></div>
      ) : <WeekStrip monday={weekStart(selected)} selected={selected} today={today} busy={busy} onPick={pick} />}
      {!online ? <p role="status" className="bg-surface-sunken px-4 py-2 text-sm text-ink-2">{t("offline")}</p> : null}
      {pulling ? <p role="status" className="px-4 py-1 text-center text-sm text-ink-3">{t("refreshing")}</p> : null}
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
            <Button variant="ghost" size="lg" className="text-accent" onClick={() => { setList({ ...list, from: addDays(list.from, -7) }); }}>{t("earlier")}</Button>
          </div>
        ) : null}
        <AgendaList groups={groups} timeZone={timeZone} nowMs={nowMs} onOpen={onOpen} />
        {mode === "week" ? (
          <div className="flex justify-center pt-2">
            <Button variant="ghost" size="lg" className="text-accent" onClick={() => setList({ ...list, to: addDays(list.to, 7) })}>{t("later")}</Button>
          </div>
        ) : null}
      </div>
      </div>
      </div>
      <Button variant="primary" aria-label={t("new")} disabled={!online} onClick={onCreate} className="absolute bottom-4 right-4 size-14 rounded-full shadow-md">
        <IconPlus size={24} />
      </Button>
    </div>
  );
}
