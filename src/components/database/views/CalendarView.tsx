"use client";

/*
 * 7.2 calendar view (TB-3, workspace-plan 3B): month or week grid backed by a table's date property.
 * Dragging a card onto another day reschedules its date (preserving time and range length) through @dnd-kit
 * and the shell's optimistic `act`. Weekend visibility, Monday/Sunday start and open-in mode persist in spec.
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo, useState } from "react";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { DragCard, handles, noNativeDrag, useDropTarget, type DragData } from "@/components/dnd/DndProvider";
import { addRow, setCell } from "@/server/database-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { formatDate, numberFormatOf } from "@/lib/props/registry";
import { addDays } from "@/lib/views/apply";
import {
  formatDayNumber,
  formatMonthHeading,
  formatShortDay,
  isWeekend,
  monthGrid,
  monthOf,
  dropDate,
  placeRowsOnDays,
  rowDateSpan,
  shiftMonth,
  todayIn,
  weekGrid,
  weekdayLabels,
} from "@/lib/views/calendar";
import { visibleProps, type ViewSpec } from "@/lib/views/spec";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconChevronLeft, IconChevronRight, IconPlus, IconSliders } from "@/components/ui/icons";
import type { ViewProps, ViewState } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { allRows, CardFields, RowLink, useRowOpen, ViewBar } from "./cards";

type CalSpec = NonNullable<ViewSpec["calendar"]>;

export function CalendarView(v: ViewProps) {
  const { databaseId, spec, setSpec, state, act, mapRow, people, readOnly: ro, specReadOnly } = v;
  const dateProps = useMemo(() => state.props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time"), [state.props]);
  const defaultDate = dateProps.find((p) => p.type === "date") ?? dateProps[0];
  const cal: CalSpec = useMemo(
    () => ({
      datePropId: spec.calendar?.datePropId && dateProps.some((p) => p.id === spec.calendar!.datePropId) ? spec.calendar.datePropId : (defaultDate?.id ?? ""),
      weekends: spec.calendar?.weekends ?? true,
      start: spec.calendar?.start ?? "monday",
    }),
    [spec.calendar, dateProps, defaultDate],
  );
  const dateProp = dateProps.find((p) => p.id === cal.datePropId);
  const writable = Boolean(!ro && dateProp?.type === "date");

  const today = useMemo(() => todayIn(), []);
  const [mode, setMode] = useState<"month" | "week">("month");
  const [cursor, setCursor] = useState(today);
  const activeMonth = monthOf(cursor);
  const { link, peek } = useRowOpen(v);
  const fields = visibleProps(spec, state.props).filter((p) => p.type !== "title" && p.id !== dateProp?.id);
  const rows = allRows(state);

  // M4: the server sends the rows of the month grid on screen; ask for another when it moves.
  const grid = useMemo(() => monthGrid(activeMonth, cal.start).days, [activeMonth, cal.start]);
  const { setWindow } = v;
  const have = state.data.window;
  useEffect(() => {
    const w = { start: grid[0], end: grid[grid.length - 1] };
    if (setWindow && (have?.start !== w.start || have?.end !== w.end)) setWindow(w);
  }, [grid, have?.start, have?.end]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleDays = useMemo(() => {
    const all = mode === "month" ? monthGrid(activeMonth, cal.start).days : weekGrid(cursor, cal.start);
    return cal.weekends ? all : all.filter((d) => !isWeekend(d));
  }, [mode, activeMonth, cursor, cal.start, cal.weekends]);

  const byDay = useMemo(() => (dateProp ? placeRowsOnDays(rows, dateProp, visibleDays) : new Map()), [rows, dateProp, visibleDays]);
  const labels = weekdayLabels(cal.start, cal.weekends);
  const cols = cal.weekends ? 7 : 5;

  const [dragging, setDragging] = useState<string | null>(null);
  useDndMonitor({
    onDragStart: ({ active }) => {
      const d = active.data.current as DragData | undefined;
      if (d?.kind === "row" && d.scope === databaseId) setDragging(d.id ?? null);
    },
    onDragCancel: () => setDragging(null),
    onDragEnd: ({ active, over }) => {
      setDragging(null);
      const d = active.data.current as DragData | undefined;
      const day = (over?.data.current as { day?: string } | undefined)?.day;
      if (d?.kind !== "row" || d.scope !== databaseId || !day || !writable || !dateProp || !d.id) return;
      const row = rows.find((r) => r.id === d.id);
      if (!row) return;
      const next = dropDate(row.props[dateProp.id] ?? null, day, d.day);
      if (next === row.props[dateProp.id]) return;
      void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [dateProp.id]: next } })), () => setCell(row.id, dateProp.id, next));
    },
  });

  const newOn = (day: string) => {
    if (!writable || !dateProp) return;
    void act(
      (s) => s,
      async () => {
        const r = await addRow(databaseId);
        if (!r.ok) return r;
        return setCell(r.data, dateProp.id, day);
      },
    );
  };

  const shift = (delta: number) => {
    if (mode === "month") {
      const next = shiftMonth(activeMonth, delta);
      setCursor(`${next}-01`);
    } else {
      setCursor(addDays(cursor, delta * 7));
    }
  };

  const heading = mode === "month" ? formatMonthHeading(activeMonth) : `${formatShortDay(visibleDays[0] ?? cursor)} – ${formatShortDay(visibleDays.at(-1) ?? cursor)}`;
  const unscheduled = dateProp ? rows.filter((r) => !rowDateSpan(r, dateProp)) : rows;

  const setCal = (patch: Partial<CalSpec>) => setSpec({ calendar: { ...cal, ...patch } });

  return (
    <div className="flex flex-col">
      <ViewBar>
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1">
          <h3 className="num mr-1 min-w-0 truncate text-lg font-semibold text-ink">{heading}</h3>
          <IconButton label="Previous" icon={<IconChevronLeft size={15} />} size="sm" onClick={() => shift(-1)} className="max-sm:size-11" />
          <IconButton label="Next" icon={<IconChevronRight size={15} />} size="sm" onClick={() => shift(1)} className="max-sm:size-11" />
          <Button size="sm" onClick={() => setCursor(today)} className="ml-1">
            Today
          </Button>
          <div role="radiogroup" aria-label="Calendar span" className="ml-2 flex rounded-full bg-active p-0.5">
            {(["month", "week"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={cx("h-6 rounded-full px-2 text-xs font-medium capitalize transition-colors", mode === m ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
        <CalendarSettings spec={spec} setSpec={setSpec} cal={cal} setCal={setCal} dateProps={dateProps} disabled={specReadOnly} />
      </ViewBar>

      {!dateProp ? (
        <p className="py-3 text-sm text-ink-3">Add a Date column to show rows on a calendar.</p>
      ) : (
        <>
          {/* Phones: an agenda, one row per day that has rows (and today), in date order. */}
          <div className="mt-1 grid border-t border-l border-line max-sm:grid-cols-1! max-sm:border-l-0" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {labels.map((l) => (
              <div key={l} className="border-r border-b border-line px-2 py-1.5 text-right text-xs font-medium text-ink-3 max-sm:hidden">
                {l}
              </div>
            ))}
            {visibleDays.map((day) => (
              <DayCell
                key={day}
                day={day}
                inMonth={mode === "week" || monthOf(day) === activeMonth}
                isToday={day === today}
                scope={databaseId}
                writable={writable}
                entries={byDay.get(day) ?? []}
                fields={fields}
                people={people}
                link={link}
                dragging={dragging}
                onNew={() => newOn(day)}
              />
            ))}
          </div>
          {unscheduled.length ? (
            <details className="mt-3 text-sm">
              <summary className="num w-fit cursor-pointer rounded-sm px-2 py-1 text-ink-3 hover:bg-hover hover:text-ink">
                No {dateProp.name.toLowerCase()} ({unscheduled.length})
              </summary>
              <ul className="mt-2 flex flex-wrap gap-2">
                {unscheduled.map((r) => (
                  <li key={r.id} className="relative min-w-0 max-w-full truncate rounded-sm border border-line bg-surface-raised px-2.5 py-1 shadow-xs hover:border-line-strong">
                    <RowLink row={r} link={link(r)} className="text-sm" />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
      {peek}
    </div>
  );
}

function DayCell({
  day,
  inMonth,
  isToday,
  scope,
  writable,
  entries,
  fields,
  people,
  link,
  dragging,
  onNew,
}: {
  day: string;
  inMonth: boolean;
  isToday: boolean;
  scope: string;
  writable: boolean;
  entries: { row: TableRow; isStart: boolean; isEnd: boolean }[];
  fields: Prop[];
  people: ViewProps["people"];
  link: ReturnType<typeof useRowOpen>["link"];
  dragging: string | null;
  onNew: () => void;
}) {
  const target = { accepts: ["row" as const], scope, label: day, disabled: !writable, day };
  const { setNodeRef, isOver } = useDropTarget(target);
  const dayLabel = day.endsWith("-01") ? formatDate(day, { format: "full" }).replace(/\s+\d{4}$/, "") : formatDayNumber(day);
  return (
    <div
      ref={setNodeRef}
      data-over={isOver || undefined}
      className={cx(
        "drop-target group flex min-h-28 min-w-0 flex-col gap-1 border-r border-b border-line p-1.5 max-sm:min-h-0 max-sm:border-r-0 max-sm:py-2",
        isWeekend(day) && "bg-surface max-sm:bg-transparent",
        (!inMonth || (!entries.length && !isToday)) && "max-sm:hidden",
      )}
    >
      <div className="flex flex-row-reverse items-center justify-between gap-1 max-sm:flex-row">
        <span
          className={cx(
            "num inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-xs max-sm:text-sm",
            isToday ? "bg-accent font-semibold text-accent-ink max-sm:bg-transparent max-sm:px-0 max-sm:text-accent-text" : inMonth ? "text-ink-2" : "text-ink-4",
          )}
        >
          <span className="max-sm:hidden">{dayLabel}</span>
          <span className="sm:hidden">{formatDate(day, { format: "full" })}</span>
        </span>
        {writable ? (
          <button type="button" onClick={onNew} aria-label={`New row on ${day}`} className="grid size-6 place-items-center rounded-sm text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100 max-sm:size-11">
            <IconPlus size={12} />
          </button>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        {entries.map(({ row }) => (
          <CalCard key={row.id} row={row} day={day} scope={scope} fields={fields} people={people} link={link(row)} draggable={writable} dimmed={dragging === row.id} />
        ))}
      </div>
    </div>
  );
}

function CalCard({
  row,
  day,
  scope,
  fields,
  people,
  link,
  draggable,
  dimmed,
}: {
  row: TableRow;
  /** The day this copy of the card sits on. */
  day: string;
  scope: string;
  fields: Prop[];
  people: ViewProps["people"];
  link: ReturnType<ReturnType<typeof useRowOpen>["link"]>;
  draggable: boolean;
  dimmed: boolean;
}) {
  const label = row.title || "Untitled";
  const body = (
    <div className="flex min-w-0 flex-col gap-1 px-1.5 py-0.5">
      <RowLink row={row} link={link} className="truncate text-sm font-medium" />
      <CardFields row={row} props={fields.slice(0, 2)} people={people} />
    </div>
  );
  const d = useDraggable({
    id: `row:${row.id}:${day}`,
    disabled: !draggable,
    attributes: { roleDescription: "draggable calendar item" },
    data: {
      kind: "row",
      id: row.id,
      day,
      label,
      scope,
      page: { id: row.id, title: label },
      overlay: () => <DragCard className="px-2 py-1 text-sm font-medium">{label}</DragCard>,
    } satisfies DragData,
  });
  const h = handles(d.listeners);
  return (
    <div
      ref={d.setNodeRef}
      {...(draggable ? h.pointer : {})}
      {...noNativeDrag}
      className={cx("relative min-w-0 touch-manipulation rounded-xs border border-transparent bg-accent-soft transition-colors hover:border-(--accent-mark)", dimmed && "opacity-40")}
    >
      {body}
    </div>
  );
}

function CalendarSettings({
  spec,
  setSpec,
  cal,
  setCal,
  dateProps,
  disabled,
}: {
  spec: ViewSpec;
  setSpec: (p: Partial<ViewSpec>) => void;
  cal: CalSpec;
  setCal: (p: Partial<CalSpec>) => void;
  dateProps: Prop[];
  disabled: boolean;
}) {
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label="Calendar options" icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="Calendar options">
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="cal-date">Show calendar by</label>
            <select id="cal-date" value={cal.datePropId} onChange={(e) => setCal({ datePropId: e.target.value })} className={selectClass}>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label htmlFor="cal-start">Week starts on</label>
            <select id="cal-start" value={cal.start} onChange={(e) => setCal({ start: e.target.value as CalSpec["start"] })} className={selectClass}>
              <option value="monday">Monday</option>
              <option value="sunday">Sunday</option>
            </select>
            <label htmlFor="cal-open">Open rows in</label>
            <select id="cal-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">Side peek</option>
              <option value="center">Centre peek</option>
              <option value="full">Full page</option>
            </select>
            <label htmlFor="cal-weekends" className="col-span-2 flex items-center gap-2">
              <input id="cal-weekends" type="checkbox" checked={cal.weekends} onChange={(e) => setCal({ weekends: e.target.checked })} className={checkClass} />
              Show weekends
            </label>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
