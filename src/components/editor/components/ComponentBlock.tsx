"use client";

/*
 * Page components (docs/components-catalogue.md): one BlockNote block, `component`, whose `kind` picks what it
 * shows and whose `config` (JSON, src/lib/components.ts) holds its settings. Both are block props, so they sync
 * through Yjs and save with the page. Data comes from src/server/component-actions.ts for the person viewing,
 * so a component shows each viewer only what they can open.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { setCell, updateProp } from "@/server/database-actions";
import { addComponentRow, loadChildPages, loadMyTasks, loadPeople, loadReckon } from "@/server/component-actions";
import { Cell, OptionChip, type Person } from "@/components/database/cells";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconPage, IconTable } from "@/components/ui/icons";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { textOf } from "@/lib/db-props";
import { TIME_ZONE } from "@/lib/props/registry";
import { formatDate, type UserLocale } from "@/lib/format";
import type { Prop, PropOption, Row } from "@/lib/props/types";
import { Bars } from "@/components/charts/Bars";
import { Donut } from "@/components/charts/Donut";
import { Line } from "@/components/charts/Line";
import { BigNumber } from "@/components/charts/Number";
import { fmt } from "@/components/charts/shared";
import { agenda, CATALOGUE, doneProgress, filterRows, formatMeasure, groupRows, KINDS, localToday, measure, parseConfig, stringifyConfig, tocOf, type Config, type Kind } from "@/lib/components";
import { fetchTable, tableChanged, useLoad, useTableStream, type TableData } from "./data";
import { Settings } from "./Settings";
import { EmbeddedDatabaseView } from "@/components/database/EmbeddedDatabaseView";
import { migrateTableComponent } from "@/server/linked-view-actions";

/** The page the editor shows, for components that read it (subpages). Provided by Editor.tsx. */
export const HostPageContext = createContext<string | null>(null);

/* Small pieces ------------------------------------------------------------------------------------------- */

const Muted = ({ children }: { children: ReactNode }) => <p className="py-2 text-sm text-ink-3">{children}</p>;

/** The component's kind, so the first-load skeleton takes the shape of what will replace it. */
const KindContext = createContext<Kind | null>(null);
const skelRows = (n: number, cls: string, meta = false) =>
  Array.from({ length: n }, (_, i) => (
    <div key={i} className={cx("flex items-center gap-3 border-b border-line text-base", cls)}>
      <div className="pbs-skel-line flex-1">
        <Skeleton w={["44%", "62%", "36%"][i % 3]} />
      </div>
      {meta ? <div className="pbs-skel-line w-16 text-sm"><Skeleton w="100%" /></div> : null}
    </div>
  ));
/** First data load: the loaded layout's shape (same row heights and gaps), so nothing jumps when data arrives. */
function Loading() {
  const kind = useContext(KindContext);
  const shape: Partial<Record<Kind, ReactNode>> = {
    table: (
      <div className="flex flex-col">
        {skelRows(1, "h-8 px-2 text-sm", true)}
        {skelRows(3, "h-9 px-2", true)}
        <SkeletonText lines={1} className="w-32 pt-1.5 text-sm" />
      </div>
    ),
    chart: (
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1.5">
          {["72%", "48%", "30%"].map((w) => (
            <div key={w} className="grid h-5 grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3">
              <Skeleton className="h-2.5 w-20" />
              <Skeleton className="h-3" w={w} />
              <Skeleton className="h-2.5 w-6" />
            </div>
          ))}
        </div>
        <SkeletonText lines={1} className="w-48 text-xs" />
      </div>
    ),
    kpi: (
      <div className="flex flex-col gap-0.5">
        <SkeletonText lines={1} className="w-20 text-3xl" />
        <SkeletonText lines={1} className="w-40 text-sm" />
      </div>
    ),
    progress: (
      <div className="flex flex-col gap-1.5">
        <SkeletonText lines={1} className="w-40 text-base" />
        <Skeleton className="h-1.5 w-full rounded-full" />
        <SkeletonText lines={1} className="w-28 text-xs" />
      </div>
    ),
    mytasks: <div className="flex flex-col">{skelRows(3, "py-2", true)}</div>,
    agenda: <div className="flex flex-col">{skelRows(3, "py-1.5")}</div>,
    people: (
      <div className="grid grid-cols-1 gap-x-6 min-[640px]:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="flex items-center gap-3 border-b border-line py-2">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <SkeletonText lines={2} className="w-1/2 text-sm" />
          </div>
        ))}
      </div>
    ),
    children: <div className="flex flex-col">{skelRows(3, "h-8 border-b-0")}</div>,
  };
  return <SkeletonGroup>{(kind && shape[kind]) ?? <SkeletonText lines={2} className="py-2 text-sm" />}</SkeletonGroup>;
}
/** `t` is "editor.component". */
function dayLabel(iso: string, today: string, t: ReturnType<typeof useTranslations>, loc: UserLocale) {
  const d = new Date(`${iso}T00:00:00`);
  const now = new Date(`${today}T00:00:00`);
  const diff = Math.round((d.getTime() - now.getTime()) / 86_400_000);
  if (diff === 0) return t("today");
  if (diff === 1) return t("tomorrow");
  if (diff === -1) return t("yesterday");
  return formatDate(iso, loc, browserToday(), { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/** A cell as read-only text, for people who can't edit the table. */
function CellText({ prop, value, people }: { prop: Prop; value: unknown; people: Person[] }) {
  const t = useTranslations("editor.component");
  const { timeZone, firmTimeZone: relativeIn = TIME_ZONE } = useUserLocale();
  if (value === null || value === undefined) return null;
  if (prop.type === "select" || prop.type === "status" || prop.type === "multi_select") {
    const list = (Array.isArray(value) ? value : [value]).map((id) => prop.options.find((o) => o.id === id)).filter((o): o is PropOption => Boolean(o));
    return <span className="flex gap-1 overflow-hidden">{list.map((o) => <OptionChip key={o.id} option={o} />)}</span>;
  }
  if (prop.type === "person") return <span className="truncate">{(value as string[]).map((id) => people.find((p) => p.id === id)?.name ?? t("formerMember")).join(", ")}</span>;
  if (prop.type === "checkbox") return <span>{value === true ? "✓" : ""}</span>;
  return <span className={cx("truncate", prop.type === "number" && "num")}>{textOf(prop, value, { timeZone, relativeIn })}</span>;
}

/** Shared loading, error and "pick a table" states for table-based components. */
function useTableFor(c: Config) {
  useTableStream(c.tableId);
  return useLoad(c.tableId, () => fetchTable(c.tableId!));
}
function TableGate({ c, state, children }: { c: Config; state: ReturnType<typeof useTableFor>; children: (d: TableData) => ReactNode }) {
  const t = useTranslations("editor.component");
  if (!c.tableId) return <Muted>{t("chooseTable")}</Muted>;
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  return <>{children(state.data)}</>;
}

/* Views --------------------------------------------------------------------------------------------------- */

/** The table component's block, for an editor: its view is claimed per block (M3), like /linked view's. */
const OwnViewContext = createContext<{ hostPageId: string; blockId: string; onClaimed: (viewId: string) => void } | null>(null);

function TableView({ c }: { c: Config }) {
  const own = useContext(OwnViewContext);
  if (c.viewId) return <EmbeddedDatabaseView key={c.viewId} viewId={c.viewId} compact claim={own ?? undefined} />;
  return <LegacyTableView c={c} />;
}

function LegacyTableView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const state = useTableFor(c);
  // Edits show at once; the next load (which carries them) clears the overlay.
  const [local, setLocal] = useState<Record<string, Record<string, unknown>>>({});
  useEffect(() => setLocal({}), [state.data]);
  const [, start] = useTransition();
  const today = localToday();
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        const rows = filterRows(d.rows.map((r) => (local[r.id] ? { ...r, props: { ...r.props, ...local[r.id] } } : r)), d.props, c, d.me, today);
        const cols = (c.fields.length ? c.fields.map((id) => d.props.find((p) => p.id === id)) : d.props.filter((p) => p.type !== "title").slice(0, 4)).filter((p): p is Prop => Boolean(p) && p!.type !== "title");
        const shown = rows.slice(0, c.limit);
        const change = (row: { id: string }, prop: Prop, v: unknown) => {
          setLocal((l) => ({ ...l, [row.id]: { ...l[row.id], [prop.id]: v } }));
          start(async () => {
            const r = await setCell(row.id, prop.id, v);
            if (!r.ok) alert(r.error);
            tableChanged(d.table.id);
          });
        };
        return (
          <div className="flex flex-col">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-base">
                <thead>
                  <tr className="border-b border-line text-sm text-ink-3">
                    <th className="h-8 px-2 font-normal">{d.props.find((p) => p.type === "title")?.name ?? t("name")}</th>
                    {cols.map((p) => (
                      <th key={p.id} className={cx("h-8 px-2 font-normal whitespace-nowrap", p.type === "number" && "text-right")}>
                        {p.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} className="border-b border-line">
                      <td className="h-9 max-w-64 px-2">
                        <Link href={`/p/${r.id}`} className="block truncate text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
                          {r.title || t("untitled")}
                        </Link>
                      </td>
                      {cols.map((p) => (
                        <td key={p.id} className={cx("h-9 max-w-56 text-ink-2", !d.canEdit && "px-2")}>
                          {d.canEdit ? (
                            <Cell prop={p} value={r.props[p.id] ?? null} people={d.people} label={t("cellOf", { column: p.name, row: r.title || t("untitled") })} onChange={(v) => change(r, p, v)} onOptions={async (options) => (await updateProp(p.id, { options }), tableChanged(d.table.id))} />
                          ) : (
                            <CellText prop={p} value={r.props[p.id]} people={d.people} />
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!shown.length ? <Muted>{d.rows.length ? t("noMatch") : t("noRows")}</Muted> : null}
            <p className="flex items-center gap-3 pt-1.5 text-sm text-ink-3">
              <span className="num">{rows.length > shown.length ? t("shownOf", { shown: String(shown.length), total: String(rows.length) }) : t("rowCount", { count: rows.length })}</span>
              <Link href={`/p/${d.table.id}`} className="inline-flex items-center gap-1 hover:text-ink">
                {t("openTable", { title: d.table.title })} <IconArrowUpRight size={13} />
              </Link>
            </p>
          </div>
        );
      }}
    </TableGate>
  );
}

function ChartView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const loc = useUserLocale();
  const format = (n: number | null) => fmt(n, loc);
  const state = useTableFor(c);
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        if (!c.groupBy) return <Muted>{t("chooseGroup")}</Muted>;
        const rows = filterRows(d.rows, d.props, c, d.me, localToday());
        const groups = groupRows(rows, d.props, c.groupBy, c.measure, c.valueProp, d.people);
        const total = groups.reduce((a, g) => a + g.value, 0);
        const vp = d.props.find((p) => p.id === c.valueProp);
        if (!groups.length) return <Muted>{d.rows.length ? t("noMatch") : t("noRows")}</Muted>;
        return (
          <div className="flex flex-col gap-2">
            {c.chart === "line" ? <Line groups={groups} format={format} /> : c.chart === "donut" || c.chart === "pie" ? <Donut groups={groups} total={total} format={format} pie={c.chart === "pie"} /> : <Bars groups={groups} total={total} format={format} />}
            <p className="text-xs text-ink-3">
              {c.measure === "count"
                ? t("chartCount", { group: d.props.find((p) => p.id === c.groupBy)?.name ?? t("removedColumn"), count: String(rows.length) })
                : t("chartMeasure", { measure: t(`measure.${c.measure}`), value: vp?.name ?? t("removedColumn"), group: d.props.find((p) => p.id === c.groupBy)?.name ?? t("removedColumn"), count: String(rows.length) })}{" "}
              <Link href={`/p/${d.table.id}`} className="hover:text-ink">
                {d.table.title}
              </Link>
            </p>
          </div>
        );
      }}
    </TableGate>
  );
}

function KpiView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const loc = useUserLocale();
  const state = useTableFor(c);
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        const rows = filterRows(d.rows, d.props, c, d.me, localToday());
        const vp = d.props.find((p) => p.id === c.valueProp);
        const value = measure(rows, c.measure, vp);
        return (
          <BigNumber key={`${c.measure}:${c.valueProp ?? ""}`} value={c.measure !== "count" && !vp ? "–" : (value ?? "–")} format={(n) => formatMeasure(n, vp, (x) => fmt(x, loc))}>
            {c.label || (c.measure === "count" ? (c.filters.length ? t("rowsMatching") : t("rows")) : t("measureOf", { measure: t(`measure.${c.measure}`), value: vp?.name ?? t("chooseNumber") }))} ·{" "}
            <Link href={`/p/${d.table.id}`} className="hover:text-ink">
              {d.table.title}
            </Link>
          </BigNumber>
        );
      }}
    </TableGate>
  );
}

function ProgressLine({ percent, label, sub }: { percent: number | null; label: string; sub: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-base text-ink">{label}</span>
        <span className="num text-base font-semibold text-ink">{percent === null ? "–" : `${percent}%`}</span>
      </div>
      <ProgressBar percent={percent} label={label} />
      <span className="text-xs text-ink-3">{sub}</span>
    </div>
  );
}

function ProgressView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  useTableStream(c.source === "table" ? c.tableId : null);
  const table = useLoad(c.source === "table" ? c.tableId : null, () => fetchTable(c.tableId!));
  const reckonKey = c.source === "reckon" && (c.teamspaceId || c.reckonProject) ? `${c.teamspaceId}|${c.reckonProject}` : null;
  const reckon = useLoad(reckonKey, () => loadReckon({ teamspaceId: c.teamspaceId, project: c.reckonProject }));
  if (c.source === "manual") return <ProgressLine percent={c.value} label={c.label || t("progress")} sub={t("byHand")} />;
  if (c.source === "table")
    return (
      <TableGate c={c} state={table}>
        {(d) => {
          const p = doneProgress(filterRows(d.rows, d.props, c, d.me, localToday()), d.props, c.statusProp);
          return <ProgressLine percent={p.percent} label={c.label || d.table.title} sub={p.percent === null && p.total ? t("noStatus") : t("doneOf", { done: String(p.done), total: String(p.total) })} />;
        }}
      </TableGate>
    );
  if (!reckonKey) return <Muted>{t("pickReckon")}</Muted>;
  if (reckon.error) return <Muted>{reckon.error}</Muted>;
  if (!reckon.data) return <Loading />;
  const r = reckon.data;
  return (
    <ProgressLine
      percent={r.percent}
      label={c.label || r.name}
      sub={
        r.from === "reckon" ? (
          <>
            {t("reckonDone", { done: String(r.done), total: String(r.total) })}{" "}
            <a href={r.url!} target="_blank" rel="noreferrer" className="hover:text-ink">
              {t("openReckon")}
            </a>
          </>
        ) : (
          t("setOnTeamspace")
        )
      }
    />
  );
}

function MyTasksView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const loc = useUserLocale();
  const today = localToday();
  const state = useLoad(`mytasks:${today}`, () => loadMyTasks(today));
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  const list = state.data.slice(0, c.limit);
  if (!list.length) return <Muted>{t("noTasks")}</Muted>;
  return (
    <ul className="flex flex-col">
      {list.map((task) => (
        <li key={task.id} className="flex items-center gap-3 border-b border-line py-2 text-base">
          <Link href={`/p/${task.id}`} className="min-w-0 flex-1 truncate text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
            {task.title || t("untitled")}
          </Link>
          {task.status ? <span className="shrink-0 text-sm text-ink-3">{task.status}</span> : null}
          <span className="hidden shrink-0 text-sm text-ink-3 min-[640px]:inline">{task.tableTitle}</span>
          <span className={cx("num w-24 shrink-0 text-right text-sm", task.overdue ? "text-danger-ink" : "text-ink-2")}>{task.due ? dayLabel(task.due, today, t, loc) : ""}</span>
        </li>
      ))}
      {state.data.length > list.length ? <Muted>{t("more", { count: String(state.data.length - list.length) })}</Muted> : null}
    </ul>
  );
}

function AgendaView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const loc = useUserLocale();
  const state = useTableFor(c);
  const today = localToday();
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        const dp = d.props.find((p) => p.id === c.dateProp && p.type === "date") ?? d.props.find((p) => p.type === "date");
        if (!dp) return <Muted>{t("noDate")}</Muted>;
        const days = agenda(filterRows(d.rows, d.props, c, d.me, today), dp.id, c.days, today);
        if (!days.length) return <Muted>{t("nothingAhead", { column: dp.name, days: String(c.days) })}</Muted>;
        return (
          <div className="flex flex-col gap-3">
            {days.map((day) => (
              <section key={day.day} className="flex flex-col">
                <h4 className="text-sm font-semibold text-ink-2">{dayLabel(day.day, today, t, loc)}</h4>
                <ul className="flex flex-col">
                  {day.rows.map((r) => (
                    <li key={r.id} className="border-b border-line py-1.5">
                      <Link href={`/p/${r.id}`} className="text-base text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
                        {r.title || t("untitled")}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        );
      }}
    </TableGate>
  );
}

const ROLES = ["owner", "member", "viewer", "guest"];

function PeopleView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const state = useLoad(`people:${c.teamspaceId ?? ""}`, () => loadPeople(c.teamspaceId));
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  if (!state.data.people.length) return <Muted>{t("noPeople")}</Muted>;
  return (
    <ul className="grid grid-cols-1 gap-x-6 min-[640px]:grid-cols-2">
      {state.data.people.map((p) => (
        <li key={p.id} className="flex items-center gap-3 border-b border-line py-2">
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-active text-sm font-medium text-ink-2">
            {p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <Link href={`/people/${p.id}`} className="truncate text-base text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
              {p.name}
            </Link>
            <span className="truncate text-sm text-ink-3">{[p.title || p.jobTitle, p.role && ROLES.includes(p.role) ? t(`role.${p.role}`) : null].filter(Boolean).join(" · ") || p.email}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ChildrenView() {
  const t = useTranslations("editor.component");
  const pageId = useContext(HostPageContext);
  const state = useLoad(pageId ? `children:${pageId}` : null, () => loadChildPages(pageId!));
  if (!pageId) return <Muted>{t("subpagesOnPage")}</Muted>;
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  if (!state.data.length) return <Muted>{t("noSubpages")}</Muted>;
  return (
    <ul className="flex flex-col">
      {state.data.map((p) => (
        <li key={p.id}>
          <Link href={`/p/${p.id}`} className="-mx-1.5 flex h-8 min-w-0 items-center gap-2 rounded-sm px-1.5 text-base text-ink-2 transition-colors hover:bg-hover hover:text-ink">
            <span className="flex w-5 justify-center">{p.iconEmoji ?? (p.kind === "database" ? <IconTable size={16} className="text-ink-3" /> : <IconPage size={16} className="text-ink-3" />)}</span>
            <span className="truncate underline decoration-line-strong underline-offset-4">{p.title}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

type DocEditor = { document: Parameters<typeof tocOf>[0]; onChange: (cb: () => void) => (() => void) | void };

function TocView({ editor }: { editor: DocEditor }) {
  const t = useTranslations("editor.component");
  const [items, setItems] = useState(() => tocOf(editor.document));
  useEffect(() => {
    const off = editor.onChange(() => setItems(tocOf(editor.document)));
    return () => void (typeof off === "function" && off());
  }, [editor]);
  if (!items.length) return <Muted>{t("addHeadings")}</Muted>;
  const top = Math.min(...items.map((i) => i.level));
  return (
    <nav aria-label={t("toc")}>
      <ul className="flex flex-col">
        {items.map((h) => (
          <li key={h.id} style={{ paddingLeft: (h.level - top) * 16 }}>
            <button
              type="button"
              className="-mx-1.5 h-7 max-w-full truncate rounded-sm px-1.5 text-left text-base text-ink-2 transition-colors hover:bg-hover hover:text-ink"
              onClick={() => document.querySelector(`.bn-block-outer[data-id="${h.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              {h.text || t("untitledHeading")}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Splits preset values into the row title and cell values. */
const presets = (c: Config) => {
  const { title, ...values } = c.values;
  return { title: typeof title === "string" ? title : "", values };
};

function ButtonView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const router = useRouter();
  const state = useTableFor(c);
  const [pending, start] = useTransition();
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <TableGate c={c} state={state}>
      {(d) => (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={pending || !d.canEdit}
            title={d.canEdit ? undefined : t("cantAdd")}
            onClick={() =>
              start(async () => {
                setError(null);
                const r = await addComponentRow(d.table.id, { ...presets(c), today: localToday() });
                if (!r.ok) return setError(r.error);
                tableChanged(d.table.id);
                if (c.open) router.push(`/p/${r.data}`);
                else setMade(r.data);
              })
            }
          >
            {c.label || t("newRow", { title: d.table.title })}
          </Button>
          {made ? (
            <span className="text-sm text-ink-3">
              {t("addedTo", { title: d.table.title })}{" "}
              <Link href={`/p/${made}`} className="hover:text-ink">
                {t("openIt")}
              </Link>
            </span>
          ) : null}
          {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
        </div>
      )}
    </TableGate>
  );
}

function FormView({ c }: { c: Config }) {
  const t = useTranslations("editor.component");
  const state = useTableFor(c);
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        if (done)
          return (
            <div className="flex flex-col items-start gap-2">
              <p className="text-base text-ink">{c.thanks || t("thanks")}</p>
              <Button size="sm" onClick={() => (setDone(false), setDraft({}))}>
                {t("addAnother")}
              </Button>
            </div>
          );
        const title = d.props.find((p) => p.type === "title");
        const hidden = new Set(Object.keys(c.values));
        const asked = (c.fields.length ? c.fields.map((id) => d.props.find((p) => p.id === id)) : d.props.filter((p) => p.type !== "title")).filter((p): p is Prop => Boolean(p) && p!.type !== "title" && !hidden.has(p!.id));
        const fields = [...(title && !hidden.has("title") ? [title] : []), ...asked];
        const empty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
        const submit = () => {
          const miss = fields.filter((p) => c.required.includes(p.id) && empty(draft[p.id])).map((p) => p.id);
          setMissing(miss);
          if (miss.length) return;
          start(async () => {
            setError(null);
            const { title: presetTitle, values } = presets(c);
            const { [title?.id ?? "title"]: typed, ...cells } = draft;
            const r = await addComponentRow(d.table.id, { title: typeof typed === "string" && typed.trim() ? typed.trim() : presetTitle, values: { ...cells, ...values }, today: localToday() });
            if (!r.ok) return setError(r.error);
            tableChanged(d.table.id);
            setDone(true);
          });
        };
        if (!d.canEdit) return <Muted>{t("formClosed", { title: d.table.title })}</Muted>;
        return (
          <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), submit())}>
            {fields.map((p) => {
              const req = c.required.includes(p.id);
              return (
                <label key={p.id} className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-ink-2">
                    {p.name}
                    {req ? <span className="font-normal text-ink-3"> {t("required")}</span> : null}
                  </span>
                  <span className={cx("rounded-sm border bg-field shadow-xs transition-[border-color,box-shadow] focus-within:border-accent focus-within:outline-3 focus-within:outline-offset-0 focus-within:outline-(--accent-ring)", missing.includes(p.id) ? "border-danger" : "border-line-input")}>
                    {p.type === "title" ? (
                      <input value={(draft[p.id] as string) ?? ""} onChange={(e) => setDraft({ ...draft, [p.id]: e.target.value })} aria-required={req} className="h-9 w-full bg-transparent px-2 text-ink outline-none" />
                    ) : (
                      <Cell prop={p} value={draft[p.id] ?? null} people={d.people} label={p.name} onChange={(v) => setDraft((x) => ({ ...x, [p.id]: v }))} onOptions={async (options) => (await updateProp(p.id, { options }), tableChanged(d.table.id))} />
                    )}
                  </span>
                  {missing.includes(p.id) ? <span className="text-sm text-danger-ink">{t("fillIn")}</span> : null}
                </label>
              );
            })}
            {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
            <div>
              <Button type="submit" variant="primary" disabled={pending}>
                {c.label || t("submit")}
              </Button>
            </div>
          </form>
        );
      }}
    </TableGate>
  );
}

/* The block ------------------------------------------------------------------------------------------------ */

type BlockEditor = DocEditor & { isEditable: boolean; updateBlock: (id: string, update: { props: { config?: string; kind?: string } }) => unknown };

function ComponentView({ block, editor }: { block: { id: string; props: { kind: string; config: string } }; editor: BlockEditor }) {
  const t = useTranslations("editor.component");
  const kind = (KINDS as readonly string[]).includes(block.props.kind) ? (block.props.kind as Kind) : null;
  const c = useMemo(() => parseConfig(block.props.config), [block.props.config]);
  const item = CATALOGUE.find((i) => i.kind === kind);
  const tc = useTranslations("labels.component");
  // A different table means a different view: the old viewId is dropped and a new one is made below.
  const save = (next: Config) => editor.updateBlock(block.id, { props: { config: stringifyConfig(next.tableId !== c.tableId ? { ...next, viewId: null } : next) } });
  const hostPageId = useContext(HostPageContext);
  const editable = editor.isEditable && Boolean(hostPageId);
  // M5: an old table component (its own filters, sort and columns) becomes a linked view on an editor's first load.
  // The old keys stay in the config, so a reader on an older version still sees the old table.
  const migrate = kind === "table" && editable && !c.viewId && Boolean(c.tableId);
  useEffect(() => {
    if (!migrate || !hostPageId) return;
    let live = true;
    void migrateTableComponent({ hostPageId, hostBlockId: block.id, config: block.props.config }).then((r) => {
      if (live && r.ok) editor.updateBlock(block.id, { props: { config: stringifyConfig({ ...c, viewId: r.data.viewId }) } });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [migrate, hostPageId, block.id]);
  const own = useMemo(
    () => (editable && hostPageId ? { hostPageId, blockId: block.id, onClaimed: (viewId: string) => editor.updateBlock(block.id, { props: { config: stringifyConfig({ ...parseConfig(block.props.config), viewId }) } }) } : null),
    [editable, hostPageId, block.id, block.props.config, editor],
  );
  return (
    <div className="group/component my-1 flex w-full flex-col gap-2 rounded-md border border-line px-4 py-3" contentEditable={false} data-component={kind ?? "unknown"}>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <span className="truncate text-sm font-semibold text-ink-2">{c.title || (item ? tc(`${item.key}.name`) : t("component"))}</span>
        {editor.isEditable && kind ? <Settings kind={kind} config={c} onChange={save} /> : null}
      </div>
      <OwnViewContext.Provider value={own}>{kind ? <ComponentBody kind={kind} c={c} editor={editor} /> : <Muted>{t("unavailable")}</Muted>}</OwnViewContext.Provider>
    </div>
  );
}

/** What a component shows, without its frame: the page block above and the Workspace home's widgets (no editor there). */
export function ComponentBody({ kind, c, editor }: { kind: Kind; c: Config; editor?: DocEditor }) {
  const t = useTranslations("editor.component");
  const body: Record<Kind, ReactNode> = {
    table: <TableView c={c} />,
    chart: <ChartView c={c} />,
    kpi: <KpiView c={c} />,
    progress: <ProgressView c={c} />,
    mytasks: <MyTasksView c={c} />,
    agenda: <AgendaView c={c} />,
    people: <PeopleView c={c} />,
    children: <ChildrenView />,
    toc: editor ? <TocView editor={editor} /> : <Muted>{t("tocOnPage")}</Muted>,
    button: <ButtonView c={c} />,
    form: <FormView c={c} />,
  };
  return <KindContext.Provider value={kind}>{body[kind]}</KindContext.Provider>;
}

export const componentBlock = createReactBlockSpec(
  { type: "component", propSchema: { kind: { default: "table" }, config: { default: "{}" } }, content: "none" },
  {
    // Not selectable, like the board: ProseMirror stays out of clicks, keys and typing inside the component.
    meta: { selectable: false },
    render: ({ block, editor }) => <ComponentView block={block} editor={editor as unknown as BlockEditor} />,
    toExternalHTML: ({ block }) => <p>{CATALOGUE.find((i) => i.kind === block.props.kind)?.name ?? "Component"} (open the page in PBS to see it live)</p>,
  },
);
