"use client";

/*
 * 7.2 calendar view (TB-3), on the shared FullCalendar wrapper (PBS-7.4 T14): month or week grid backed by a table's
 * date property, an agenda on phones. Dates are plain days, so the grid runs on UTC and all-day items never shift.
 * Dragging a card to another day reschedules its date (keeping time and range length) through the shell's optimistic
 * `act`, with an Undo toast. Weekend visibility, Monday/Sunday start and open-in mode persist in spec.
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCalendarController } from "@fullcalendar/react";
import { setCell } from "@/server/database-actions";
import type { Prop } from "@/lib/props/types";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { addDays } from "@/lib/views/apply";
import { dropDate, resizeDate, rowDateSpan, todayIn, UNDATED } from "@/lib/views/calendar";
import { visibleProps, type ViewSpec } from "@/lib/views/spec";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconCalendar, IconChevronLeft, IconChevronRight, IconPlus, IconSliders } from "@/components/ui/icons";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import type { TableRow } from "@/server/views";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { CalendarGrid, type MovedItem } from "@/components/calendar/CalendarGrid";
import type { CalendarItemData } from "@/components/calendar/CalendarItem";
import type { ViewProps } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { allRows, CardFields, RowLink, useRowOpen, ViewBar } from "./cards";

type CalSpec = NonNullable<ViewSpec["calendar"]>;

export default function CalendarViewImpl(v: ViewProps) {
  const { databaseId, spec, setSpec, state, act, mapRow, people, readOnly: ro, specReadOnly, setWindow, newRow } = v;
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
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

  const tz = state.data.timeZone;
  const today = useMemo(() => todayIn(tz), [tz]);
  const [mode, setMode] = useState<"month" | "week">("month");
  const [title, setTitle] = useState("");
  const controller = useCalendarController();
  const { link, peek } = useRowOpen(v);
  const fields = visibleProps(spec, state.props).filter((p) => p.type !== "title" && p.id !== dateProp?.id);
  const rows = allRows(state);
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const undo = useUndo(8000);

  // Phones get an agenda (the list view lists only days that have rows); everything else the month or week grid.
  const [phone, setPhone] = useState<boolean | null>(null);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 639px)");
    const on = () => setPhone(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  const viewType = phone ? (mode === "month" ? "listMonth" : "listWeek") : mode === "month" ? "dayGridMonth" : "dayGridWeek";
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    if (phone !== null) controller.changeView(viewType);
  }, [viewType]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dates are plain days here, so the grid runs on UTC: all-day items never shift.
  const items = useMemo<CalendarItemData[]>(() => {
    if (!dateProp) return [];
    return rows.flatMap((r) => {
      const span = rowDateSpan(r, dateProp, tz);
      if (!span) return [];
      return [{ id: r.id, kind: "table" as const, title: r.title || t("untitled"), start: span.start, end: span.end > span.start ? addDays(span.end, 1) : undefined, allDay: true, colour: "blue" as const, editable: writable }];
    });
  }, [rows, dateProp, writable, t, tz]);
  // Phones: the agenda always shows today, even with no rows (the list view only lists days that have items).
  const TODAY_EMPTY = "today-empty";
  const shown = useMemo<CalendarItemData[]>(() => {
    if (!phone || items.some((i) => i.start <= today && (i.end ? today < i.end : i.start === today))) return items;
    return [...items, { id: TODAY_EMPTY, kind: "event", title: t("calendar.noRowsToday"), start: today, allDay: true, colour: "gray", editable: false }];
  }, [phone, items, today, t]);
  const unscheduled = dateProp ? rows.filter((r) => !rowDateSpan(r, dateProp, tz)) : rows;
  // Only the first undated rows are sent; the count is of all of them.
  const undated = state.data.undated;
  const notSent = undated ? undated.total - undated.sent : 0;

  // M4: the server sends the rows of the range on screen; ask for another when it moves.
  const have = state.data.window;
  const onRange = useCallback(
    (r: { start: string; end: string; title: string }) => {
      setTitle(r.title);
      const w = { start: r.start.slice(0, 10), end: addDays(r.end.slice(0, 10), -1) };
      if (setWindow && (have?.start !== w.start || have?.end !== w.end)) setWindow(w);
    },
    [setWindow, have?.start, have?.end],
  );

  /** Saves a row's date, with Undo. */
  const setDate = useCallback(
    (row: TableRow, next: string) => {
      if (!dateProp) return;
      const prev = row.props[dateProp.id] ?? null;
      const put = (value: unknown) => void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [dateProp.id]: value } })), () => setCell(row.id, dateProp.id, value, true));
      put(next);
      undo.show(t("calendar.movedTo", { date: formatDate(next.slice(0, 10), loc, { locale: "en-IN", timeZone: "UTC" }) }), () => {
        put(prev);
        undo.show(t("calendar.movedBack"));
      });
    },
    [dateProp, act, mapRow, undo, t, loc],
  );

  // TB-3: an Unscheduled row is dragged onto a day (FullCalendar's own external drag, as the Calendar page's Undated list does).
  const [tray, setTray] = useState<HTMLUListElement | null>(null);
  useEffect(() => {
    if (!tray || !writable || phone) return;
    let d: { destroy: () => void } | undefined;
    let dead = false;
    void import("@fullcalendar/react/interaction").then(({ Draggable }) => {
      if (!dead) d = new Draggable(tray, { itemSelector: "[data-unscheduled]", eventData: () => ({ create: false }) });
    });
    return () => ((dead = true), d?.destroy());
  }, [tray, writable, phone]);
  const onDrop = useCallback(
    ({ el, dateStr }: { el: HTMLElement; dateStr: string }) => {
      const row = rowById.get(el.dataset.unscheduled ?? "");
      if (row && writable) setDate(row, dateStr.slice(0, 10));
    },
    [rowById, writable, setDate],
  );

  const onMove = useCallback(
    (m: MovedItem) => {
      const row = rowById.get(m.id);
      if (!row || !writable || !dateProp) return m.revert();
      const span = rowDateSpan(row, dateProp, tz);
      const prev = row.props[dateProp.id] ?? null;
      const next = dropDate(prev, m.start.slice(0, 10), span?.start);
      if (next === prev) return;
      setDate(row, next);
    },
    [rowById, writable, dateProp, setDate, tz],
  );

  /** TB-3: the chip's right edge sets the last day (FullCalendar's end is the day after it). */
  const onResize = useCallback(
    (m: MovedItem) => {
      const row = rowById.get(m.id);
      if (!row || !writable || !dateProp) return m.revert();
      const prev = row.props[dateProp.id] ?? null;
      const next = resizeDate(prev, "end", m.end ? addDays(m.end.slice(0, 10), -1) : m.start.slice(0, 10));
      if (next !== prev) setDate(row, next);
    },
    [rowById, writable, dateProp, setDate],
  );

  const newOn = (day: string) => {
    if (writable && dateProp) newRow(undefined, { [dateProp.id]: day });
  };

  const setCal = (patch: Partial<CalSpec>) => setSpec({ calendar: { ...cal, ...patch } });

  return (
    <div className="flex flex-col">
      <ViewBar>
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1">
          <h3 className="num mr-1 min-w-0 truncate text-lg font-semibold text-ink">{title}</h3>
          <IconButton label={t("previous")} icon={<IconChevronLeft size={15} />} size="sm" onClick={() => controller.prev()} className="max-sm:size-11" />
          <IconButton label={t("next")} icon={<IconChevronRight size={15} />} size="sm" onClick={() => controller.next()} className="max-sm:size-11" />
          <Button size="sm" onClick={() => controller.today()} className="ml-1">
            {t("today")}
          </Button>
          <div role="radiogroup" aria-label={t("calendar.span")} className="ml-2 flex rounded-full bg-active p-0.5">
            {(["month", "week"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={cx("h-6 rounded-full px-2 text-xs font-medium capitalize transition-colors", mode === m ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
              >
                {t(`calendar.${m}`)}
              </button>
            ))}
          </div>
          {writable && phone ? <IconButton label={t("calendar.newToday")} icon={<IconPlus size={15} />} size="sm" onClick={() => newOn(today)} className="max-sm:size-11" /> : null}
        </div>
        <CalendarSettings spec={spec} setSpec={setSpec} cal={cal} setCal={setCal} dateProps={dateProps} disabled={specReadOnly} />
      </ViewBar>

      {!dateProp ? (
        <p className="py-3 text-sm text-ink-3">{t("calendar.noDate")}</p>
      ) : (
        <>
          {phone === null ? null : (
            <div className="mt-1">
              <CalendarGrid
                controller={controller}
                items={shown}
                view="month"
                viewType={viewType}
                timeZone="UTC"
                initialDate={today}
                firstDay={cal.start === "monday" ? 1 : 0}
                weekends={cal.weekends}
                height="auto"
                dayMaxEvents={false}
                navLinks={false}
                selectable={false}
                editable={writable}
                nowIndicator={false}
                dayAdd={writable && !phone ? newOn : undefined}
                noItemsText={t("calendar.noRows")}
                onItemMove={onMove}
                onItemResize={onResize}
                onExternalDrop={writable && !phone ? onDrop : undefined}
                onRange={onRange}
                renderItem={(item) => {
                  if (item.id === TODAY_EMPTY) return <span className="px-1.5 py-0.5 text-sm text-ink-3">{t("calendar.noRowsToday")}</span>;
                  const row = rowById.get(item.id);
                  if (!row) return null;
                  return (
                    <div className="relative flex min-w-0 flex-col gap-0.5 px-1.5 py-0.5">
                      <RowLink row={row} link={link(row)} className="truncate text-sm font-medium" />
                      <CardFields row={row} props={fields.slice(0, 2)} people={people} />
                    </div>
                  );
                }}
              />
            </div>
          )}
          {unscheduled.length + notSent ? (
            <details className="mt-3 text-sm">
              <summary className="num w-fit cursor-pointer rounded-sm px-2 py-1 text-ink-3 hover:bg-hover hover:text-ink">
                {t("calendar.unscheduled", { name: dateProp.name.toLowerCase(), count: unscheduled.length + notSent })}
              </summary>
              <ul ref={setTray} className="mt-2 flex flex-wrap gap-2">
                {unscheduled.map((r) => (
                  <li
                    key={r.id}
                    data-unscheduled={writable && !phone ? r.id : undefined}
                    className={cx("relative flex min-w-0 max-w-full items-center gap-1 rounded-sm border border-line bg-surface-raised px-2.5 py-1 shadow-xs hover:border-line-strong max-sm:min-h-11", writable && !phone && "cursor-grab")}
                  >
                    <span className="min-w-0 truncate">
                      <RowLink row={r} link={link(r)} className="text-sm" />
                    </span>
                    {writable ? <SetDate name={r.title || t("untitled")} onPick={(day) => setDate(r, day)} /> : null}
                  </li>
                ))}
              </ul>
              {notSent ? (
                <Button size="sm" variant="ghost" onClick={() => v.loadMore(UNDATED, undated!.sent)} className="mt-2 max-sm:h-11">
                  {t("loadMore")} <span className="num text-ink-3">{t("moreCount", { count: notSent })}</span>
                </Button>
              ) : null}
            </details>
          ) : null}
        </>
      )}
      <UndoStatus toast status={undo.status} />
      {peek}
    </div>
  );
}

/** The way to date an Unscheduled row without dragging: keyboard and phones. */
function SetDate({ name, onPick }: { name: string; onPick: (day: string) => void }) {
  const t = useTranslations("databaseViews.calendar");
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  return (
    <Popover
      open={open}
      onOpenChange={(o) => (setOpen(o), setDay(""))}
      className="w-56 p-2"
      label={t("setDateFor", { name })}
      trigger={
        <button type="button" aria-label={t("setDateFor", { name })} title={t("setDate")} className="relative z-10 grid size-6 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink max-sm:-my-1 max-sm:-mr-2 max-sm:size-11">
          <IconCalendar size={13} />
        </button>
      }
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!day) return;
          setOpen(false);
          onPick(day);
        }}
      >
        <Input type="date" autoFocus aria-label={t("setDate")} value={day} onChange={(e) => setDay(e.target.value)} />
        <Button type="submit" size="sm" disabled={!day} className="max-sm:h-11">
          {t("set")}
        </Button>
      </form>
    </Popover>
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
  const t = useTranslations("databaseViews");
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label={t("calendar.options")} icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("calendar.options")}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="cal-date">{t("calendar.showBy")}</label>
            <select id="cal-date" value={cal.datePropId} onChange={(e) => setCal({ datePropId: e.target.value })} className={selectClass}>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label htmlFor="cal-start">{t("calendar.weekStart")}</label>
            <select id="cal-start" value={cal.start} onChange={(e) => setCal({ start: e.target.value as CalSpec["start"] })} className={selectClass}>
              <option value="monday">{t("calendar.monday")}</option>
              <option value="sunday">{t("calendar.sunday")}</option>
            </select>
            <label htmlFor="cal-open">{t("openRowsIn")}</label>
            <select id="cal-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">{t("openIn.side")}</option>
              <option value="center">{t("openIn.center")}</option>
              <option value="full">{t("openIn.full")}</option>
            </select>
            <label htmlFor="cal-weekends" className="col-span-2 flex items-center gap-2">
              <input id="cal-weekends" type="checkbox" checked={cal.weekends} onChange={(e) => setCal({ weekends: e.target.checked })} className={checkClass} />
              {t("calendar.weekends")}
            </label>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
