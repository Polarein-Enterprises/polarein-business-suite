"use client";

/*
 * 7.2.19 workload view (PRD TB-20): open work per person per day or week, from a person and a date property, with
 * overloaded cells in the danger ink. The page's rows are cut to the view's load limit, so this asks previewView for
 * every row that passes the view's filters and search (applyView on the server) up to the window's end, then buckets
 * them with src/lib/views/workload.ts. A cell lists its rows; each opens in the row peek. The person column stays
 * frozen while the grid scrolls sideways (touch included).
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo, useState } from "react";
import { previewView } from "@/server/view-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { addDays, ALL } from "@/lib/views/apply";
import { isWeekend, todayIn, weekStartDay } from "@/lib/views/calendar";
import { kindOf, MAX_CONDITIONS, type FilterGroup, type ViewSpec } from "@/lib/views/spec";
import { bucketWorkload, capacityFor, DEFAULT_HOURS, DEFAULT_ITEMS, isEffortProp, resolveWorkload, UNASSIGNED, workloadColumns, type Cell, type Column, type Workload } from "@/lib/views/workload";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconChevronLeft, IconChevronRight, IconSliders } from "@/components/ui/icons";
import { useUserLocale } from "@/i18n/user-locale";
import { formatNumber, type UserLocale } from "@/lib/format";
import type { ViewProps } from "../DatabaseView";
import { checkClass, inputClass, popClass, selectClass } from "../toolbar/styles";
import { RowLink, useRowOpen, ViewBar } from "./cards";
import { dayText, monthName, type T } from "./labels";

type WSpec = NonNullable<ViewSpec["workload"]>;
const hours = (loc: UserLocale, n: number) => formatNumber(n, loc, "en-IN", { maximumFractionDigits: 1 });
const fmt = (t: T, loc: UserLocale, w: Workload, n: number) => (w.effort ? `${hours(loc, n)} h` : t("workload.items", { count: n }));
/** "05 Sep 2026", as formatShortDay (src/lib/views/calendar.ts) writes it, in the language's month names. */
const shortDay = (t: T, day: string) => dayText(t, day, day.slice(8, 10));

export function WorkloadView(v: ViewProps) {
  const t = useTranslations("databaseViews");
  const { databaseId, spec, setSpec, state, people, specReadOnly } = v;
  const w = useMemo(() => resolveWorkload(spec, state.props), [spec, state.props]);
  const stored: WSpec = spec.workload ?? { unit: "day", weeks: 2, capacity: {} };
  const setW = (patch: Partial<WSpec>) => setSpec({ workload: { ...stored, ...patch } });

  const tz = v.state.data.timeZone;
  const today = useMemo(() => todayIn(tz), [tz]);
  const [page, setPage] = useState(0);
  const start = addDays(w.unit === "day" ? today : weekStartDay(today, "monday"), page * w.weeks * 7);
  const cols = useMemo(() => workloadColumns(start, w.unit, w.weeks, w.weekends), [start, w.unit, w.weeks, w.weekends]);
  const end = cols.at(-1)?.end ?? start;

  // Every row the view's filters keep (not just the first loadLimit), trimmed to dates up to the window's end.
  const q = v.search ?? "";
  const [rows, setRows] = useState<TableRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dateId = w.date?.id;
  useEffect(() => {
    let live = true;
    const f = spec.filter;
    const filter: FilterGroup =
      dateId && f.op === "and" && f.children.length < MAX_CONDITIONS ? { ...f, children: [...f.children, { propId: dateId, op: "on_or_before", value: end }] } : f;
    void previewView(databaseId, { ...spec, filter, group: null, subGroup: null }, { search: q, shown: { [ALL]: 100_000 } }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setRows(r.data.groups.flatMap((g) => g.rows));
        setError(null);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [databaseId, spec, q, end, dateId, state.data]);

  const lanes = useMemo(() => {
    const names = new Map(people.map((p) => [p.id, p.name]));
    const label = (k: string) => (k === UNASSIGNED ? t("workload.unassigned") : (names.get(k) ?? t("workload.former")));
    return bucketWorkload(rows ?? [], w, cols, tz)
      .map((l) => ({ ...l, label: label(l.key) }))
      .sort((a, b) => (a.key === UNASSIGNED ? 1 : b.key === UNASSIGNED ? -1 : a.label.localeCompare(b.label)));
  }, [rows, w, cols, people, t, tz]);

  const { link, peek } = useRowOpen(v);
  const [openCell, setOpenCell] = useState<string | null>(null);
  const heading = `${shortDay(t, cols[0]?.start ?? start)} – ${shortDay(t, end)}`;

  return (
    <div className="flex flex-col">
      <ViewBar>
        <div className="mr-auto flex min-w-0 flex-wrap items-center gap-1">
          <h3 className="num mr-1 min-w-0 truncate text-lg font-semibold text-ink">{heading}</h3>
          <IconButton label={t("previous")} icon={<IconChevronLeft size={15} />} size="sm" onClick={() => setPage(page - 1)} />
          <IconButton label={t("next")} icon={<IconChevronRight size={15} />} size="sm" onClick={() => setPage(page + 1)} />
          <Button size="sm" onClick={() => setPage(0)} className="ml-1">
            {t("today")}
          </Button>
          <div role="radiogroup" aria-label={t("workload.columns")} className="ml-2 flex rounded-full bg-active p-0.5">
            {(["day", "week"] as const).map((u) => (
              <button
                key={u}
                type="button"
                role="radio"
                aria-checked={w.unit === u}
                onClick={() => (setPage(0), setW({ unit: u }))}
                className={cx("h-6 rounded-full px-2 text-xs font-medium transition-colors", w.unit === u ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
              >
                {u === "day" ? t("workload.days") : t("workload.weeks")}
              </button>
            ))}
          </div>
        </div>
        <WorkloadSettings spec={spec} setSpec={setSpec} w={w} setW={setW} props={state.props} lanes={lanes} disabled={specReadOnly} />
      </ViewBar>

      {!w.person || !w.date ? (
        <p className="py-3 text-sm text-ink-3">{t("workload.needsColumns")}</p>
      ) : error ? (
        <p className="py-3 text-sm text-danger-ink">{error}</p>
      ) : (
        <div className="mt-1 overflow-x-auto overscroll-x-contain border-t border-line" style={{ touchAction: "pan-x pan-y" }}>
          <table className="w-full border-separate border-spacing-0 text-sm" style={{ minWidth: `calc(10rem + ${cols.length} * 3.5rem)` }}>
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 z-10 w-40 border-r border-b border-line bg-canvas px-2 text-left text-xs font-medium text-ink-3">
                  {w.person.name}
                </th>
                {cols.map((c) => (
                  <th key={c.key} scope="col" className={cx("h-(--row-table) border-b border-line px-1 py-1 text-center text-xs font-medium", c.start === today || (c.start <= today && today <= c.end) ? "text-accent-text" : "text-ink-3", w.unit === "day" && isWeekend(c.start) && "bg-surface")}>
                    {w.unit === "day" ? (
                      <span className="num flex flex-col items-center gap-0.5 leading-tight">
                        <span>{t(`weekday.${new Date(`${c.start}T00:00:00Z`).getUTCDay()}`)}</span>
                        <span className={cx("inline-grid h-5 min-w-5 place-items-center rounded-full px-1", c.start === today && "bg-accent font-semibold text-accent-ink")}>{Number(c.start.slice(8, 10))}</span>
                      </span>
                    ) : (
                      <span className="num">{t("date.dayMonth", { day: c.start.slice(8, 10), month: monthName(t, Number(c.start.slice(5, 7))) })}</span>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows === null ? (
                <tr>
                  <td colSpan={cols.length + 1} className="h-(--row-table) px-2 text-ink-3">
                    {t("workload.loading")}
                  </td>
                </tr>
              ) : !lanes.length ? (
                <tr>
                  <td colSpan={cols.length + 1} className="h-(--row-table) px-2 text-ink-3">
                    {t("workload.empty")}
                  </td>
                </tr>
              ) : (
                lanes.map((l) => (
                  <tr key={l.key}>
                    <th scope="row" className="sticky left-0 z-10 h-(--row-table) max-w-40 truncate border-r border-b border-line bg-canvas px-2 text-left font-normal text-ink">
                      {l.label}
                    </th>
                    {cols.map((c) => {
                      const id = `${l.key}:${c.key}`;
                      return (
                        <WorkCell
                          key={c.key}
                          w={w}
                          col={c}
                          cell={l.cells[c.key]}
                          who={l.label}
                          open={openCell === id}
                          setOpen={(o) => setOpenCell(o ? id : null)}
                          link={(r) => {
                            const x = link(r);
                            return { ...x, onClick: (e: React.MouseEvent) => (setOpenCell(null), x.onClick(e)) };
                          }}
                        />
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
      {peek}
    </div>
  );
}

function WorkCell({
  w,
  col,
  cell,
  who,
  open,
  setOpen,
  link,
}: {
  w: Workload;
  col: Column;
  cell: Cell<TableRow>;
  who: string;
  open: boolean;
  setOpen: (o: boolean) => void;
  link: ReturnType<typeof useRowOpen>["link"];
}) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  const base = "h-(--row-table) border-b border-(--row-line) p-0 text-center";
  if (!cell.rows.length) return <td className={base} />;
  const tip = `${fmt(t, loc, w, cell.load)} / ${fmt(t, loc, w, cell.capacity)}`;
  const when = w.unit === "day" ? shortDay(t, col.start) : t("date.weekOf", { day: shortDay(t, col.start) });
  return (
    <td className={base}>
      <RP.Root open={open} onOpenChange={setOpen}>
        <RP.Trigger asChild>
          <button
            type="button"
            title={tip}
            aria-label={t(cell.over ? "workload.cellOver" : "workload.cell", { who, when, load: tip })}
            className={cx(
              "num size-full touch-manipulation px-1 outline-none transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent-mark) aria-expanded:bg-active",
              cell.over ? "bg-danger-soft font-semibold text-danger-ink hover:bg-active" : "text-ink-2 hover:bg-hover hover:text-ink",
            )}
          >
            {w.effort ? hours(loc, cell.load) : cell.load}
          </button>
        </RP.Trigger>
        <RP.Portal>
          <RP.Content align="center" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("workload.when", { who, when })}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-sm font-medium text-ink">{who}</span>
              <span className="text-sm text-ink-3">{when}</span>
            </div>
            <p className={cx("num text-sm", cell.over ? "text-danger-ink" : "text-ink-3")}>
              {cell.over ? t("workload.overCapacity", { load: tip }) : tip}
            </p>
            <ul className="-mx-1 flex max-h-72 flex-col overflow-y-auto">
              {cell.rows.map((r) => (
                <li key={r.id} className="relative flex h-(--row-menu) min-w-0 items-center rounded-sm px-2 hover:bg-hover">
                  <RowLink row={r} link={link(r)} className="truncate text-sm" />
                </li>
              ))}
            </ul>
          </RP.Content>
        </RP.Portal>
      </RP.Root>
    </td>
  );
}

function WorkloadSettings({
  spec,
  setSpec,
  w,
  setW,
  props,
  lanes,
  disabled,
}: {
  spec: ViewSpec;
  setSpec: (p: Partial<ViewSpec>) => void;
  w: Workload;
  setW: (p: Partial<WSpec>) => void;
  props: Prop[];
  lanes: { key: string; label: string }[];
  disabled: boolean;
}) {
  const t = useTranslations("databaseViews");
  const persons = props.filter((p) => p.type === "person" || p.type === "created_by" || p.type === "edited_by");
  const dates = props.filter((p) => kindOf(p) === "date");
  const efforts = props.filter(isEffortProp);
  const opens = props.filter((p) => p.type === "status" || p.type === "checkbox");
  const unit = w.effort ? "h" : t("workload.itemsUnit");
  const opts = (list: Prop[]) => list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>);
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label={t("workload.options")} icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("workload.options")}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="wl-person">{t("workload.peopleFrom")}</label>
            <select id="wl-person" value={w.person?.id ?? ""} onChange={(e) => setW({ personPropId: e.target.value })} className={selectClass}>
              {opts(persons)}
            </select>
            <label htmlFor="wl-date">{t("workload.datesFrom")}</label>
            <select id="wl-date" value={w.date?.id ?? ""} onChange={(e) => setW({ datePropId: e.target.value })} className={selectClass}>
              {opts(dates)}
            </select>
            <label htmlFor="wl-effort">{t("workload.measure")}</label>
            <select id="wl-effort" value={w.effort?.id ?? ""} onChange={(e) => setW({ effortPropId: e.target.value || undefined })} className={selectClass}>
              <option value="">{t("workload.countRows")}</option>
              {opts(efforts)}
            </select>
            <label htmlFor="wl-open">{t("workload.openMeans")}</label>
            <select id="wl-open" value={w.open?.id ?? ""} onChange={(e) => setW({ openPropId: e.target.value || null })} className={selectClass}>
              <option value="">{t("workload.everyRow")}</option>
              {opens.map((p) => (
                <option key={p.id} value={p.id}>
                  {t(p.type === "status" ? "workload.notComplete" : "workload.uncheckedName", { name: p.name })}
                </option>
              ))}
            </select>
            <label htmlFor="wl-weeks">{t("workload.weeksShown")}</label>
            <input id="wl-weeks" type="number" min={1} max={12} defaultValue={w.weeks} onBlur={(e) => setW({ weeks: Math.min(12, Math.max(1, Math.round(Number(e.target.value)) || 2)) })} className={cx(inputClass, "w-20")} />
            <label htmlFor="wl-weekends">{t("workload.weekends")}</label>
            <input id="wl-weekends" type="checkbox" checked={w.weekends} onChange={(e) => setW({ weekends: e.target.checked })} className={checkClass} />
            <label htmlFor="wl-open-in">{t("openRowsIn")}</label>
            <select id="wl-open-in" value={spec.openIn} onChange={(e) => setSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">{t("openIn.side")}</option>
              <option value="center">{t("openIn.center")}</option>
              <option value="full">{t("openIn.full")}</option>
            </select>
          </div>
          {lanes.some((l) => l.key !== UNASSIGNED) ? (
            <div className="flex flex-col gap-2 border-t border-line pt-2">
              <span className="text-sm text-ink-3">
                {w.unit === "week"
                  ? t("workload.capacityWeek", { unit })
                  : t("workload.capacityDay", { unit, count: w.effort ? DEFAULT_HOURS : DEFAULT_ITEMS })}
              </span>
              <div className="grid max-h-56 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 overflow-y-auto text-sm text-ink-2">
                {lanes
                  .filter((l) => l.key !== UNASSIGNED)
                  .map((l) => (
                    <label key={`${w.unit}:${l.key}`} className="contents">
                      <span className="truncate">{l.label}</span>
                      <input
                        type="number"
                        min={0}
                        max={w.unit === "week" ? 7000 : 1000}
                        step="any"
                        defaultValue={(w.unit === "week" ? w.weekCapacity : w.capacity)[l.key] ?? ""}
                        placeholder={String(w.unit === "week" ? capacityFor({ ...w, weekCapacity: {} }, l.key, "week") : capacityFor({ ...w, capacity: {} }, l.key, "day"))}
                        onBlur={(e) => {
                          const field = w.unit === "week" ? "weekCapacity" : "capacity";
                          const raw = e.target.value.trim();
                          const n = Number(raw);
                          const next = { ...w[field] };
                          if (raw === "" || !Number.isFinite(n) || n < 0) delete next[l.key];
                          else next[l.key] = Math.min(w.unit === "week" ? 7000 : 1000, n);
                          if (JSON.stringify(next) !== JSON.stringify(w[field])) setW({ [field]: next });
                        }}
                        className={cx(inputClass, "w-20")}
                      />
                    </label>
                  ))}
              </div>
            </div>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
