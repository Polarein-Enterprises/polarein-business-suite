"use client";

/*
 * 7.2 timeline view (TB-16, workspace-plan 3B): horizontal bars on a scrollable time axis with zoom
 * (day/week/month/quarter/year), optional left table, today marker, and dependency arrows when a relation
 * property is selected. Clicking a bar opens the row via `useRowOpen`; dragging a bar shifts its dates.
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { setCell } from "@/server/database-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { addDays } from "@/lib/views/apply";
import { daysBetween, rowDateSpan, shiftDateValue, todayIn } from "@/lib/views/calendar";
import type { ViewSpec } from "@/lib/views/spec";
import { IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconSliders } from "@/components/ui/icons";
import type { ViewProps } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { allRows, RowLink, useRowOpen, ViewBar } from "./cards";

type TlSpec = NonNullable<ViewSpec["timeline"]>;
type Zoom = TlSpec["zoom"];

const PX_PER_DAY: Record<Zoom, number> = { day: 36, week: 16, month: 6, quarter: 2.5, year: 1 };
const ZOOMS: [Zoom, string][] = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["year", "Year"],
];
const ROW_H = 36;
const HEADER_H = 32;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function tickDays(start: string, totalDays: number, zoom: Zoom): { offset: number; label: string }[] {
  const out: { offset: number; label: string }[] = [];
  const step = zoom === "day" ? 1 : zoom === "week" ? 7 : 1;
  for (let i = 0; i <= totalDays; i += step) {
    const d = addDays(start, i);
    const [y, m, day] = d.split("-").map(Number);
    if (zoom === "day") out.push({ offset: i, label: day === 1 ? `${day} ${MONTHS[m - 1]}` : String(day) });
    else if (zoom === "week") out.push({ offset: i, label: `${day} ${MONTHS[m - 1]}` });
    else if (zoom === "month" && day === 1) out.push({ offset: i, label: `${MONTHS[m - 1]} ${y}` });
    else if (zoom === "quarter" && day === 1 && (m - 1) % 3 === 0) out.push({ offset: i, label: `Q${Math.floor((m - 1) / 3) + 1} ${y}` });
    else if (zoom === "year" && day === 1 && m === 1) out.push({ offset: i, label: String(y) });
  }
  return out;
}

export function TimelineView(v: ViewProps) {
  const { spec, setSpec, state, act, mapRow, readOnly: ro, specReadOnly } = v;
  const dateProps = useMemo(() => state.props.filter((p) => p.type === "date" || p.type === "created_time" || p.type === "edited_time"), [state.props]);
  const relationProps = useMemo(() => state.props.filter((p) => p.type === "relation"), [state.props]);
  const defaultStart = dateProps.find((p) => /start/i.test(p.name)) ?? dateProps.find((p) => p.type === "date") ?? dateProps[0];
  const defaultEnd = dateProps.find((p) => /end|due/i.test(p.name) && p.id !== defaultStart?.id);

  const tl: TlSpec = useMemo(
    () => ({
      startPropId: spec.timeline?.startPropId && dateProps.some((p) => p.id === spec.timeline!.startPropId) ? spec.timeline.startPropId : (defaultStart?.id ?? ""),
      endPropId: spec.timeline?.endPropId && dateProps.some((p) => p.id === spec.timeline!.endPropId) ? spec.timeline.endPropId : defaultEnd?.id,
      zoom: spec.timeline?.zoom ?? "month",
      showTable: spec.timeline?.showTable ?? true,
      depPropId: spec.timeline?.depPropId && relationProps.some((p) => p.id === spec.timeline!.depPropId) ? spec.timeline.depPropId : relationProps.find((p) => /block/i.test(p.name))?.id,
    }),
    [spec.timeline, dateProps, relationProps, defaultStart, defaultEnd],
  );

  useEffect(() => {
    if (!spec.timeline && defaultStart && !specReadOnly) {
      setSpec({ timeline: { startPropId: defaultStart.id, ...(defaultEnd ? { endPropId: defaultEnd.id } : {}), zoom: "month", showTable: true } });
    }
  }, [spec.timeline, defaultStart?.id, specReadOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const startProp = dateProps.find((p) => p.id === tl.startPropId);
  const endProp = dateProps.find((p) => p.id === tl.endPropId);
  const writable = Boolean(!ro && startProp?.type === "date");
  const { link, peek } = useRowOpen(v);
  const rows = allRows(state);
  const today = useMemo(() => todayIn(), []);
  const scroller = useRef<HTMLDivElement>(null);

  const spans = useMemo(() => {
    const m = new Map<string, { start: string; end: string }>();
    if (!startProp) return m;
    for (const r of rows) {
      const s = rowDateSpan(r, startProp);
      if (!s) continue;
      const e = endProp ? rowDateSpan(r, endProp) : null;
      const end = e && e.end >= s.start ? e.end : s.end;
      m.set(r.id, { start: s.start, end });
    }
    return m;
  }, [rows, startProp, endProp]);

  const { axisStart, totalDays } = useMemo(() => {
    const all = [...spans.values()];
    const min = all.reduce((a, b) => (b.start < a ? b.start : a), today);
    const max = all.reduce((a, b) => (b.end > a ? b.end : a), today);
    const s = addDays(min, -14);
    const e = addDays(max, 30);
    return { axisStart: s, totalDays: Math.max(60, daysBetween(s, e)) };
  }, [spans, today]);

  const pxDay = PX_PER_DAY[tl.zoom];
  const axisWidth = Math.max(640, Math.round(totalDays * pxDay));
  const todayX = daysBetween(axisStart, today) * pxDay;
  const ticks = useMemo(() => tickDays(axisStart, totalDays, tl.zoom), [axisStart, totalDays, tl.zoom]);

  const scrollToday = () => {
    if (!scroller.current) return;
    scroller.current.scrollTo({ left: Math.max(0, todayX - scroller.current.clientWidth / 3), behavior: "smooth" });
  };
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = Math.max(0, todayX - 180);
  }, [tl.zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  // Bar drag to shift dates horizontally.
  const [drag, setDrag] = useState<{ rowId: string; deltaDays: number } | null>(null);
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
      const nextStart = shiftDateValue(row.props[startProp.id], deltaDays, today);
      if (endProp && endProp.type === "date" && endProp.id !== startProp.id && row.props[endProp.id]) {
        const nextEnd = shiftDateValue(row.props[endProp.id], deltaDays, today);
        void act(
          mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [startProp.id]: nextStart, [endProp.id]: nextEnd } })),
          async () => {
            const a = await setCell(row.id, startProp.id, nextStart);
            return a.ok ? setCell(row.id, endProp.id, nextEnd) : a;
          },
        );
      } else {
        void act(mapRow(row.id, (r) => ({ ...r, props: { ...r.props, [startProp.id]: nextStart } })), () => setCell(row.id, startProp.id, nextStart));
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  };

  // Dependency arrows (from 3C relation ids stored in row.props[depPropId] or row.relations if attached).
  const rowIndex = useMemo(() => new Map(rows.map((r, i) => [r.id, i])), [rows]);
  const arrows = useMemo(() => {
    if (!tl.depPropId) return [];
    const out: { fromX: number; fromY: number; toX: number; toY: number }[] = [];
    for (const r of rows) {
      const raw = r.props[tl.depPropId];
      const deps = Array.isArray(raw) ? raw.map((x) => (typeof x === "string" ? x : (x as { id?: string })?.id)).filter((x): x is string => Boolean(x)) : [];
      const toSpan = spans.get(r.id);
      const toIdx = rowIndex.get(r.id);
      if (!toSpan || toIdx === undefined) continue;
      for (const depId of deps) {
        const fromSpan = spans.get(depId);
        const fromIdx = rowIndex.get(depId);
        if (!fromSpan || fromIdx === undefined) continue;
        const fromX = (daysBetween(axisStart, fromSpan.end) + 1) * pxDay;
        const fromY = HEADER_H + fromIdx * ROW_H + ROW_H / 2;
        const toX = daysBetween(axisStart, toSpan.start) * pxDay;
        const toY = HEADER_H + toIdx * ROW_H + ROW_H / 2;
        out.push({ fromX, fromY, toX, toY });
      }
    }
    return out;
  }, [tl.depPropId, rows, spans, rowIndex, axisStart, pxDay]);

  const setTl = (patch: Partial<TlSpec>) => setSpec({ timeline: { ...tl, ...patch } });

  return (
    <div className="flex flex-col">
      <ViewBar>
        <div className="mr-auto flex items-center gap-2">
          <button type="button" onClick={scrollToday} className="h-7 rounded-xs border border-line px-2 text-xs text-ink-2 hover:border-line-strong hover:text-ink">
            Today
          </button>
          <div role="radiogroup" aria-label="Zoom" className="flex rounded-xs border border-line p-0.5">
            {ZOOMS.map(([z, label]) => (
              <button
                key={z}
                type="button"
                role="radio"
                aria-checked={tl.zoom === z}
                onClick={() => !specReadOnly && setTl({ zoom: z })}
                className={cx("h-6 rounded-xs px-2 text-xs", tl.zoom === z ? "border border-line-strong font-medium text-ink" : "text-ink-3 hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="ml-2 flex items-center gap-1.5 text-xs text-ink-2">
            <input type="checkbox" checked={tl.showTable} disabled={specReadOnly} onChange={(e) => setTl({ showTable: e.target.checked })} className={checkClass} />
            Table
          </label>
        </div>
        <TimelineSettings spec={spec} setSpec={setSpec} tl={tl} setTl={setTl} dateProps={dateProps} relationProps={relationProps} disabled={specReadOnly} />
      </ViewBar>

      {!startProp ? (
        <p className="border-y border-line py-3 text-sm text-ink-3">Add a Date column to show rows on a timeline.</p>
      ) : (
        <div className="flex overflow-hidden border-y border-line">
          {tl.showTable ? (
            <div className="w-56 shrink-0 border-r border-line">
              <div className="flex h-8 items-center border-b border-line px-2 text-xs text-ink-3">Item</div>
              {rows.map((r) => (
                <div key={r.id} className="relative flex h-9 items-center border-b border-(--row-line) px-2 last:border-b-0">
                  <RowLink row={r} link={link(r)} className="truncate text-sm font-medium" />
                </div>
              ))}
            </div>
          ) : null}
          <div ref={scroller} className="pbs-scroll-fade relative flex-1 overflow-x-auto">
            <div className="relative" style={{ width: axisWidth, height: HEADER_H + rows.length * ROW_H }}>
              {/* Axis header */}
              <div className="relative h-8 border-b border-line">
                {ticks.map((t) => (
                  <span key={t.offset} className="num absolute top-0 flex h-8 items-center border-l border-(--line-faint) pl-1.5 text-xs text-ink-3" style={{ left: t.offset * pxDay }}>
                    {t.label}
                  </span>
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
                const left = span ? (daysBetween(axisStart, span.start) + shift) * pxDay : 0;
                const width = span ? Math.max(24, (daysBetween(span.start, span.end) + 1) * pxDay) : 0;
                return (
                  <div key={r.id} className="relative h-9 border-b border-(--row-line) last:border-b-0" style={{ top: 0 }}>
                    {span ? (
                      <div
                        onPointerDown={(e) => beginDrag(e, r)}
                        style={{ left, width }}
                        title={`${r.title || "Untitled"}: ${span.start}${span.end !== span.start ? ` → ${span.end}` : ""}`}
                        className={cx(
                          "absolute top-1.5 flex h-6 items-center rounded-xs border border-line-strong bg-canvas px-2 text-xs hover:border-ink",
                          writable && "cursor-grab active:cursor-grabbing",
                          drag?.rowId === r.id && "opacity-75",
                        )}
                      >
                        <RowLink row={r} link={link(r)} className="truncate text-xs font-medium" />
                      </div>
                    ) : (
                      <span className="flex h-full items-center px-3 text-xs text-ink-3" style={{ marginLeft: Math.max(0, todayX - 40) }}>
                        {i === 0 || !tl.showTable ? `${r.title || "Untitled"} (no date)` : "No date"}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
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
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label="Timeline options" icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="Timeline options">
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="tl-start">Start date</label>
            <select id="tl-start" value={tl.startPropId} onChange={(e) => setTl({ startPropId: e.target.value })} className={selectClass}>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label htmlFor="tl-end">End date</label>
            <select id="tl-end" value={tl.endPropId ?? ""} onChange={(e) => setTl({ endPropId: e.target.value || undefined })} className={selectClass}>
              <option value="">Same as start</option>
              {dateProps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {relationProps.length ? (
              <>
                <label htmlFor="tl-dep">Dependencies</label>
                <select id="tl-dep" value={tl.depPropId ?? ""} onChange={(e) => setTl({ depPropId: e.target.value || undefined })} className={selectClass}>
                  <option value="">None</option>
                  {relationProps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <label htmlFor="tl-open">Open rows in</label>
            <select id="tl-open" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">Side peek</option>
              <option value="center">Centre peek</option>
              <option value="full">Full page</option>
            </select>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
