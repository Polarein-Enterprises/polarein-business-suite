"use client";

/*
 * 7.2 timeline view (TB-16, workspace-plan 3B): horizontal bars on a scrollable time axis with zoom
 * (day/week/month/quarter/year), optional left table, today marker, and dependency arrows when a relation
 * property is selected. Clicking a bar opens the row via `useRowOpen`; dragging a bar shifts its dates.
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { setCell } from "@/server/database-actions";
import { setCells } from "@/server/template-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { addDays, ALL } from "@/lib/views/apply";
import { canResizeBar, daysBetween, resizeBar, shiftDateValue, timelineDep, timelineProps, timelineSpan, timelineWindow, todayIn } from "@/lib/views/calendar";
import type { ViewSpec } from "@/lib/views/spec";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconChevronLeft, IconChevronRight, IconSliders } from "@/components/ui/icons";
import type { ViewProps } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { allRows, RowLink, useRowOpen, ViewBar } from "./cards";
import { monthName, type T } from "./labels";

type TlSpec = NonNullable<ViewSpec["timeline"]>;
type Zoom = TlSpec["zoom"];

const PX_PER_DAY: Record<Zoom, number> = { day: 36, week: 16, month: 6, quarter: 2.5, year: 1 };
const ZOOMS: Zoom[] = ["day", "week", "month", "quarter", "year"];
const ROW_H = 36;
const HEADER_H = 32;

function tickDays(t: T, start: string, totalDays: number, zoom: Zoom): { offset: number; label: string }[] {
  const out: { offset: number; label: string }[] = [];
  const step = zoom === "day" ? 1 : zoom === "week" ? 7 : 1;
  for (let i = 0; i <= totalDays; i += step) {
    const d = addDays(start, i);
    const [y, m, day] = d.split("-").map(Number);
    if (zoom === "day") out.push({ offset: i, label: day === 1 ? t("date.dayMonth", { day, month: monthName(t, m) }) : String(day) });
    else if (zoom === "week") out.push({ offset: i, label: t("date.dayMonth", { day, month: monthName(t, m) }) });
    else if (zoom === "month" && day === 1) out.push({ offset: i, label: t("date.monthYear", { month: monthName(t, m), year: String(y) }) });
    else if (zoom === "quarter" && day === 1 && (m - 1) % 3 === 0) out.push({ offset: i, label: t("date.quarterYear", { quarter: Math.floor((m - 1) / 3) + 1, year: String(y) }) });
    else if (zoom === "year" && day === 1 && m === 1) out.push({ offset: i, label: String(y) });
  }
  return out;
}

export function TimelineView(v: ViewProps) {
  const t = useTranslations("databaseViews");
  const { databaseId, spec, setSpec, state, act, mapRow, readOnly: ro, specReadOnly } = v;
  const dateProps = useMemo(() => state.props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time"), [state.props]);
  const relationProps = useMemo(() => state.props.filter((p) => p.type === "relation"), [state.props]);
  // Same pick as the server's window filter (views.ts), so both agree on which dates a bar spans.
  const picked = useMemo(() => timelineProps(spec.timeline, dateProps), [spec.timeline, dateProps]);

  const tl: TlSpec = useMemo(
    () => ({
      startPropId: picked.start?.id ?? "",
      endPropId: picked.end?.id,
      zoom: spec.timeline?.zoom ?? "month",
      showTable: spec.timeline?.showTable ?? true,
      depPropId: timelineDep(spec.timeline, relationProps)?.id,
    }),
    [spec.timeline, relationProps, picked],
  );

  const startProp = dateProps.find((p) => p.id === tl.startPropId);
  const endProp = dateProps.find((p) => p.id === tl.endPropId);
  const writable = Boolean(!ro && startProp?.type === "date");
  const { link, peek } = useRowOpen(v);
  const rows = allRows(state);
  const tz = state.data.timeZone;
  const today = useMemo(() => todayIn(tz), [tz]);
  const scroller = useRef<HTMLDivElement>(null);

  const spans = useMemo(() => {
    const m = new Map<string, { start: string; end: string }>();
    if (!startProp) return m;
    for (const r of rows) {
      const s = timelineSpan(r, startProp, endProp, tz);
      if (s) m.set(r.id, s);
    }
    return m;
  }, [rows, startProp, endProp]);

  // M4: the server sends only rows whose bars touch the window around `anchor`; the axis is that window.
  const { setWindow } = v;
  const have = state.data.window;
  const [anchor, setAnchor] = useState(() => (have ? addDays(have.start, daysBetween(timelineWindow(tl.zoom, today).start, today)) : today));
  const win = useMemo(() => timelineWindow(tl.zoom, anchor), [tl.zoom, anchor]);
  useEffect(() => {
    if (setWindow && (have?.start !== win.start || have?.end !== win.end)) setWindow(win);
  }, [win, have?.start, have?.end]); // eslint-disable-line react-hooks/exhaustive-deps
  const axisStart = win.start;
  const totalDays = daysBetween(win.start, win.end) + 1;
  const page = (dir: -1 | 1) => setAnchor((a) => addDays(a, dir * Math.round(totalDays / 2)));

  const pxDay = PX_PER_DAY[tl.zoom];
  const axisWidth = Math.max(640, Math.round(totalDays * pxDay));
  const todayX = daysBetween(axisStart, today) * pxDay;
  const ticks = useMemo(() => tickDays(t, axisStart, totalDays, tl.zoom), [t, axisStart, totalDays, tl.zoom]);

  const scrollToday = () => {
    if (today < win.start || today > win.end) return setAnchor(today);
    if (!scroller.current) return;
    scroller.current.scrollTo({ left: Math.max(0, todayX - scroller.current.clientWidth / 3), behavior: "smooth" });
  };
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = todayX >= 0 && todayX <= axisWidth ? Math.max(0, todayX - 180) : 0;
  }, [tl.zoom, axisStart]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bar drag to shift dates horizontally.
  const [drag, setDrag] = useState<{ rowId: string; deltaDays: number } | null>(null);
  // L3: the click that ends a drag doesn't open the row.
  const dragged = useRef(false);
  const beginDrag = (e: React.PointerEvent, row: TableRow) => {
    if (!writable || !startProp || e.button !== 0) return;
    const x0 = e.clientX;
    let deltaDays = 0;
    const move = (ev: PointerEvent) => {
      deltaDays = Math.round((ev.clientX - x0) / pxDay);
      setDrag({ rowId: row.id, deltaDays });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (!deltaDays) return;
      dragged.current = true;
      const nextStart = shiftDateValue(row.props[startProp.id], deltaDays, today);
      if (endProp && endProp.type === "date" && endProp.id !== startProp.id && row.props[endProp.id]) {
        const nextEnd = shiftDateValue(row.props[endProp.id], deltaDays, today);
        // L3: start and end in one write, so a failure can't leave them apart.
        void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [startProp.id]: nextStart, [endProp.id]: nextEnd } })), () =>
          setCells(databaseId, { cells: [{ rowId: row.id, propId: startProp.id, value: nextStart }, { rowId: row.id, propId: endProp.id, value: nextEnd }] }, true),
        );
      } else {
        void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [startProp.id]: nextStart } })), () => setCell(row.id, startProp.id, nextStart, true));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  // TB-16: an edge of the bar changes only the first or the last day. With an end column, the right edge writes that column;
  // without one, the start column holds the range.
  const [edge, setEdge] = useState<{ rowId: string; side: "start" | "end"; days: number } | null>(null);
  const resize = (row: TableRow, side: "start" | "end", days: number) => {
    const span = spans.get(row.id);
    if (!writable || !startProp || !span || !days) return;
    const next = resizeBar(row.props, startProp, endProp, span, side, days);
    if (!next) return;
    const { propId: prop, value } = next;
    void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [prop]: value } })), () => setCell(row.id, prop, value, true));
  };
  const beginResize = (e: React.PointerEvent, row: TableRow, side: "start" | "end") => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const x0 = e.clientX;
    let days = 0;
    const move = (ev: PointerEvent) => {
      days = Math.round((ev.clientX - x0) / pxDay);
      setEdge({ rowId: row.id, side, days });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setEdge(null);
      if (days) dragged.current = true;
      resize(row, side, days);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  // A long timeline arrives a page at a time: the next one is asked for as its end comes near the screen.
  const sent = state.data.timeline;
  const more = Boolean(sent && sent.total > rows.length);
  const end = useRef<HTMLDivElement>(null);
  const { loadMore } = v;
  useEffect(() => {
    if (!more || !end.current) return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen.disconnect();
        loadMore(ALL, rows.length);
      },
      { rootMargin: "0px 0px 1500px 0px" },
    );
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dependency arrows (from 3C relation ids stored in row.props[depPropId] or row.relations if attached).
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  const arrows = useMemo(() => {
    if (!tl.depPropId) return [];
    const out: { fromX: number; fromY: number; toX: number; toY: number }[] = [];
    // Lines that reach a row not sent yet end at its place further down.
    const ghosts = new Map((sent?.ghosts ?? []).filter((g) => !rowIndex.has(g.id)).map((g) => [g.id, g]));
    const spanOf = (id: string) => spans.get(id) ?? ghosts.get(id);
    const indexOf = (id: string) => rowIndex.get(id) ?? ghosts.get(id)?.index;
    const linked = (r: TableRow) => {
      const raw = r.props[tl.depPropId!];
      return Array.isArray(raw) ? raw.map((x) => (typeof x === "string" ? x : (x as { id?: string })?.id)).filter((x): x is string => Boolean(x)) : [];
    };
    for (const { id, deps } of [...rows.map((r) => ({ id: r.id, deps: linked(r) })), ...ghosts.values()]) {
      const toSpan = spanOf(id);
      const toIdx = indexOf(id);
      if (!toSpan || toIdx === undefined) continue;
      for (const depId of deps) {
        const fromSpan = spanOf(depId);
        const fromIdx = indexOf(depId);
        if (!fromSpan || fromIdx === undefined) continue;
        const fromX = (daysBetween(axisStart, fromSpan.end) + 1) * pxDay;
        const fromY = HEADER_H + fromIdx * ROW_H + ROW_H / 2;
        const toX = daysBetween(axisStart, toSpan.start) * pxDay;
        const toY = HEADER_H + toIdx * ROW_H + ROW_H / 2;
        out.push({ fromX, fromY, toX, toY });
      }
    }
    return out;
  }, [tl.depPropId, rows, spans, rowIndex, sent, axisStart, pxDay]);

  const setTl = (patch: Partial<TlSpec>) => setSpec({ timeline: { ...tl, ...patch } });

  return (
    <div className="flex flex-col">
      <ViewBar>
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1">
          <Button size="sm" onClick={scrollToday} className="max-sm:h-11">
            {t("today")}
          </Button>
          <IconButton label={t("timeline.earlier")} icon={<IconChevronLeft size={15} />} size="sm" onClick={() => page(-1)} className="max-sm:size-11" />
          <IconButton label={t("timeline.later")} icon={<IconChevronRight size={15} />} size="sm" onClick={() => page(1)} className="max-sm:size-11" />
          <div role="radiogroup" aria-label={t("timeline.zoom")} className="ml-1 flex rounded-full bg-active p-0.5">
            {ZOOMS.map((z) => (
              <button
                key={z}
                type="button"
                role="radio"
                aria-checked={tl.zoom === z}
                onClick={() => !specReadOnly && setTl({ zoom: z })}
                className={cx("h-6 rounded-full px-2 max-sm:h-10 text-xs font-medium transition-colors", tl.zoom === z ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
              >
                {t(`bucket.${z}`)}
              </button>
            ))}
          </div>
          <label className="ml-2 flex max-sm:min-h-11 items-center gap-1.5 text-xs text-ink-2">
            <input type="checkbox" checked={tl.showTable} disabled={specReadOnly} onChange={(e) => setTl({ showTable: e.target.checked })} className={checkClass} />
            {t("timeline.table")}
          </label>
        </div>
        <TimelineSettings spec={spec} setSpec={setSpec} tl={tl} setTl={setTl} dateProps={dateProps} relationProps={relationProps} disabled={specReadOnly} />
      </ViewBar>

      {!startProp ? (
        <p className="py-3 text-sm text-ink-3">{t("timeline.noDateColumn")}</p>
      ) : (
        <div className="flex overflow-hidden rounded-md border border-line">
          {tl.showTable ? (
            <div className="w-56 shrink-0 border-r border-line max-sm:w-36">
              <div className="flex h-8 items-center border-b border-line px-2 text-xs font-medium text-ink-3">{t("timeline.item")}</div>
              {rows.map((r) => (
                <div key={r.id} className="relative flex h-9 min-w-0 items-center border-b border-(--row-line) px-2 last:border-b-0 hover:bg-hover">
                  <RowLink row={r} link={link(r)} className="truncate text-sm font-medium" />
                </div>
              ))}
            </div>
          ) : null}
          <div ref={scroller} className="pbs-scroll-fade relative flex-1 overflow-x-auto">
            <div className="relative" style={{ width: axisWidth, height: HEADER_H + rows.length * ROW_H }}>
              {/* Axis header */}
              <div className="relative h-8 border-b border-line">
                {ticks.map((tick) => (
                  <span key={tick.offset} className="num absolute top-0 flex h-8 items-center border-l border-line-faint pl-1.5 text-xs whitespace-nowrap text-ink-3" style={{ left: tick.offset * pxDay }}>
                    {tick.label}
                  </span>
                ))}
              </div>
              {/* Gridlines under the bars, one per tick */}
              <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0" style={{ top: HEADER_H }}>
                {ticks.map((tick) => (
                  <span key={tick.offset} className="absolute inset-y-0 w-px bg-line-faint" style={{ left: tick.offset * pxDay }} />
                ))}
              </div>
              {/* Today line */}
              {todayX >= 0 && todayX <= axisWidth ? <div aria-hidden className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-(--accent-mark)" style={{ left: todayX }} /> : null}
              {/* Dependency arrows */}
              {arrows.length ? (
                <svg className="pointer-events-none absolute inset-0 z-10 size-full" aria-hidden>
                  {arrows.map((a, i) => {
                    const mx = (a.fromX + a.toX) / 2;
                    return <path key={i} d={`M ${a.fromX} ${a.fromY} C ${mx} ${a.fromY}, ${mx} ${a.toY}, ${a.toX} ${a.toY}`} fill="none" stroke="var(--ink-3)" strokeWidth={1.25} />;
                  })}
                </svg>
              ) : null}
              {/* Rows & bars */}
              {rows.map((r, i) => {
                const span = spans.get(r.id);
                const shift = drag?.rowId === r.id ? drag.deltaDays : 0;
                // Bars that run past either edge of the window are cut at it.
                const from = span ? Math.max(0, daysBetween(axisStart, span.start) + shift) : 0;
                const to = span ? Math.min(totalDays, daysBetween(axisStart, span.end) + shift + 1) : 0;
                const grow = edge?.rowId === r.id ? edge : null;
                const left = from * pxDay + (grow?.side === "start" ? Math.min(grow.days * pxDay, (to - from - 1) * pxDay) : 0);
                const width = span ? Math.max(24, (to - from) * pxDay + (grow ? (grow.side === "start" ? -grow.days : grow.days) * pxDay : 0)) : 0;
                // ponytail: ~6.5 px per 12 px character; a title that won't fit goes after the bar, as in Notion.
                const inside = width - 16 >= (r.title || t("untitled")).length * 6.5;
                return (
                  <div key={r.id} className="relative h-9 border-b border-(--row-line) last:border-b-0" style={{ top: 0 }}>
                    {span ? (
                      <div
                        onPointerDown={(e) => {
                          dragged.current = false;
                          beginDrag(e, r);
                        }}
                        onClickCapture={(e) => {
                          if (!dragged.current) return;
                          dragged.current = false;
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        style={{ left, width }}
                        title={`${r.title || t("untitled")}: ${span.start}${span.end !== span.start ? ` → ${span.end}` : ""}`}
                        className={cx(
                          "absolute top-1.5 flex h-6 min-w-0 items-center rounded-sm border border-accent/35 bg-accent-soft px-2 text-xs text-ink transition-colors hover:border-(--accent-mark)",
                          writable && "cursor-grab active:cursor-grabbing",
                          drag?.rowId === r.id && "opacity-75",
                        )}
                      >
                        {inside ? <RowLink row={r} link={link(r)} className="truncate text-xs font-medium" /> : null}
                        {writable
                          ? (["start", "end"] as const).filter((side) => canResizeBar(side, startProp!, endProp)).map((side) => (
                              <span
                                key={side}
                                role="slider"
                                tabIndex={0}
                                aria-label={t(`timeline.${side}Edge`, { title: r.title || t("untitled") })}
                                aria-valuetext={side === "start" ? span.start : span.end}
                                aria-valuenow={daysBetween(axisStart, side === "start" ? span.start : span.end)}
                                onPointerDown={(e) => beginResize(e, r, side)}
                                onKeyDown={(e) => {
                                  const days = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                                  if (!days) return;
                                  e.preventDefault();
                                  resize(r, side, days);
                                }}
                                className={cx("absolute inset-y-0 w-2 cursor-ew-resize touch-none rounded-sm hover:bg-accent/40 focus-visible:bg-accent/60", side === "start" ? "left-0 pointer-coarse:-left-11" : "right-0 pointer-coarse:-right-11", "pointer-coarse:-inset-y-1.5 pointer-coarse:w-11")}
                              />
                            ))
                          : null}
                      </div>
                    ) : null}
                    {span && !inside ? (
                      <span className={cx("absolute top-1.5 flex h-6 items-center text-xs font-medium whitespace-nowrap text-ink", writable && "pointer-coarse:ml-11")} style={{ left: left + width + 6 }}>
                        <RowLink row={r} link={link(r)} className="text-xs font-medium" />
                      </span>
                    ) : null}
                    {span ? null : (
                      <span className="flex h-full items-center px-3 text-xs text-ink-3" style={{ marginLeft: Math.max(0, todayX - 40) }}>
                        {i === 0 || !tl.showTable ? t("timeline.noDateNamed", { name: r.title || t("untitled") }) : t("timeline.noDate")}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {startProp && more ? (
        <div ref={end} className="py-2">
          <Button size="sm" variant="ghost" onClick={() => loadMore(ALL, rows.length)} className="max-sm:h-11">
            {t("loadMore")} <span className="num text-ink-3">{t("moreCount", { count: sent!.total - rows.length })}</span>
          </Button>
        </div>
      ) : null}
      {peek}
    </div>
  );
}

function TimelineSettings({
  spec,
  setSpec,
  tl,
  setTl,
  dateProps,
  relationProps,
  disabled,
}: {
  spec: ViewSpec;
  setSpec: (p: Partial<ViewSpec>) => void;
  tl: TlSpec;
  setTl: (p: Partial<TlSpec>) => void;
  dateProps: Prop[];
  relationProps: Prop[];
  disabled: boolean;
}) {
  const t = useTranslations("databaseViews");
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label={t("timeline.options")} icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("timeline.options")}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="tl-start">{t("timeline.start")}</label>
            <select id="tl-start" value={tl.startPropId} onChange={(e) => setTl({ startPropId: e.target.value })} className={selectClass}>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label htmlFor="tl-end">{t("timeline.end")}</label>
            <select id="tl-end" value={tl.endPropId ?? ""} onChange={(e) => setTl({ endPropId: e.target.value || undefined })} className={selectClass}>
              <option value="">{t("timeline.sameAsStart")}</option>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {relationProps.length ? (
              <>
                <label htmlFor="tl-dep">{t("timeline.dependencies")}</label>
                <select id="tl-dep" value={tl.depPropId ?? ""} onChange={(e) => setTl({ depPropId: e.target.value || undefined })} className={selectClass}>
                  <option value="">{t("none")}</option>
                  {relationProps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <label htmlFor="tl-open">{t("openRowsIn")}</label>
            <select id="tl-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">{t("openIn.side")}</option>
              <option value="center">{t("openIn.center")}</option>
              <option value="full">{t("openIn.full")}</option>
            </select>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
