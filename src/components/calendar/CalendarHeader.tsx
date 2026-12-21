"use client";
import { Button, IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight, IconMenu, IconPlus, IconRefresh } from "@/components/ui/icons";
import { Segmented } from "@/components/ui/Segmented";
import { cx } from "@/components/ui/cx";
import type { ReactNode, Ref } from "react";
import type { CalendarView } from "./CalendarGrid";
import { ZoneLabel } from "./ZoneLabel";

const VIEWS: { value: CalendarView; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "agenda", label: "Agenda" },
];

/** The one header (DESIGN-7.4 §3.1): each control once. */
export function CalendarHeader(p: {
  title: string;
  view: CalendarView;
  timeZone: string;
  refreshing: boolean;
  panelOpen: boolean;
  undatedOpen: boolean;
  undatedRef: Ref<HTMLButtonElement>;
  onUndated: () => void;
  newRef: Ref<HTMLButtonElement>;
  settings: ReactNode;
  onToday: () => void;
  onPrev: () => void;
  onNext: () => void;
  onView: (v: CalendarView) => void;
  onScope: (s: "mine" | "team") => void;
  onRefresh: () => void;
  onPanel: () => void;
  onNew: () => void;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <IconButton label="Show side panel" aria-pressed={p.panelOpen} icon={<IconMenu size={16} />} onClick={p.onPanel} className="min-[1100px]:hidden" />
      <Button size="sm" onClick={p.onToday} shortcut="T">Today</Button>
      <IconButton label="Previous" icon={<IconChevronLeft size={16} />} onClick={p.onPrev} />
      <IconButton label="Next" icon={<IconChevronRight size={16} />} onClick={p.onNext} />
      <h1 className="min-w-0 truncate text-lg font-semibold" aria-live="polite">{p.title}</h1>
      <span className="flex-1" />
      <Segmented label="Calendar" value="mine" onChange={(v) => p.onScope(v)} options={[{ value: "mine", label: "My calendar" }, { value: "team", label: "Team" }]} />
      <Segmented label="View" value={p.view} onChange={p.onView} options={VIEWS} />
      <ZoneLabel timeZone={p.timeZone} />
      <IconButton label="Refresh" aria-busy={p.refreshing} icon={<IconRefresh size={16} className={cx(p.refreshing && "animate-spin")} />} onClick={p.onRefresh} disabled={p.refreshing} />
      {p.settings}
      <Button ref={p.undatedRef} size="sm" aria-pressed={p.undatedOpen} onClick={p.onUndated}>Undated</Button>
      <Button ref={p.newRef} size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={p.onNew} shortcut="N" className="max-[767px]:hidden">New</Button>
    </header>
  );
}
