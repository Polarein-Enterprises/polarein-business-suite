"use client";

/*
 * Page components (docs/components-catalogue.md): one BlockNote block, `component`, whose `kind` picks what it
 * shows and whose `config` (JSON, src/lib/components.ts) holds its settings. Both are block props, so they sync
 * through Yjs and save with the page. Data comes from src/server/component-actions.ts for the person viewing,
 * so a component shows each viewer only what they can open.
 */
import { createReactBlockSpec } from "@blocknote/react";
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
import { COLOR_VAR, textOf, type Prop, type PropOption, type Row } from "@/lib/db-props";
import { agenda, CATALOGUE, doneProgress, filterRows, groupRows, KINDS, localToday, measure, parseConfig, stringifyConfig, tocOf, type Config, type Group, type Kind } from "@/lib/components";
import { fetchTable, tableChanged, useLoad, type TableData } from "./data";
import { Settings } from "./Settings";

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
const fmt = (n: number | null) => (n === null ? "–" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n));
const MEASURE_LABEL = { count: "Count", sum: "Sum", avg: "Average", min: "Min", max: "Max" } as const;
const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--ink-2)", "var(--ink-3)"];
// "No value" (key "") stays grey; other groups without an option colour take the series palette.
const colorOf = (g: Group, i: number) => (g.color ? COLOR_VAR[g.color as keyof typeof COLOR_VAR] : g.key === "" ? "var(--ink-3)" : SERIES[i % SERIES.length]);

function dayLabel(iso: string, today: string) {
  const d = new Date(`${iso}T00:00:00`);
  const t = new Date(`${today}T00:00:00`);
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === t.getFullYear() ? undefined : "numeric" });
}

/** A cell as read-only text, for people who can't edit the table. */
function CellText({ prop, value, people }: { prop: Prop; value: unknown; people: Person[] }) {
  if (value === null || value === undefined) return null;
  if (prop.type === "select" || prop.type === "status" || prop.type === "multi_select") {
    const list = (Array.isArray(value) ? value : [value]).map((id) => prop.options.find((o) => o.id === id)).filter((o): o is PropOption => Boolean(o));
    return <span className="flex gap-1 overflow-hidden">{list.map((o) => <OptionChip key={o.id} option={o} />)}</span>;
  }
  if (prop.type === "person") return <span className="truncate">{(value as string[]).map((id) => people.find((p) => p.id === id)?.name ?? "Former member").join(", ")}</span>;
  if (prop.type === "checkbox") return <span>{value === true ? "✓" : ""}</span>;
  return <span className={cx("truncate", prop.type === "number" && "num")}>{textOf(prop, value)}</span>;
}

/** Shared loading, error and "pick a table" states for table-based components. */
function useTableFor(c: Config) {
  return useLoad(c.tableId, () => fetchTable(c.tableId!));
}
function TableGate({ c, state, children }: { c: Config; state: ReturnType<typeof useTableFor>; children: (d: TableData) => ReactNode }) {
  if (!c.tableId) return <Muted>Choose a table in settings (the gear).</Muted>;
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  return <>{children(state.data)}</>;
}

/* Views --------------------------------------------------------------------------------------------------- */

function TableView({ c }: { c: Config }) {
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
        const change = (row: Row, prop: Prop, v: unknown) => {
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
                    <th className="h-8 px-2 font-normal">{d.props.find((p) => p.type === "title")?.name ?? "Name"}</th>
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
                          {r.title || "Untitled"}
                        </Link>
                      </td>
                      {cols.map((p) => (
                        <td key={p.id} className={cx("h-9 max-w-56 text-ink-2", !d.canEdit && "px-2")}>
                          {d.canEdit ? (
                            <Cell prop={p} value={r.props[p.id] ?? null} people={d.people} label={`${p.name} of ${r.title || "Untitled"}`} onChange={(v) => change(r, p, v)} onOptions={async (options) => (await updateProp(p.id, { options }), tableChanged(d.table.id))} />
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
            {!shown.length ? <Muted>{d.rows.length ? "No rows match the filters." : "This table has no rows yet."}</Muted> : null}
            <p className="flex items-center gap-3 pt-1.5 text-sm text-ink-3">
              <span className="num">{rows.length > shown.length ? `${shown.length} of ${rows.length} rows` : `${rows.length} row${rows.length === 1 ? "" : "s"}`}</span>
              <Link href={`/p/${d.table.id}`} className="inline-flex items-center gap-1 hover:text-ink">
                Open {d.table.title} <IconArrowUpRight size={13} />
              </Link>
            </p>
          </div>
        );
      }}
    </TableGate>
  );
}

function Bars({ groups, total }: { groups: Group[]; total: number }) {
  const max = Math.max(...groups.map((g) => g.value), 0) || 1;
  return (
    <ul className="flex flex-col gap-1.5">
      {groups.map((g, i) => (
        <li key={g.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-ink-2">{g.label}</span>
          <span className="h-3 overflow-hidden rounded-xs">
            <span className="block h-full rounded-xs" style={{ width: `${Math.max(0.5, (100 * g.value) / max)}%`, background: colorOf(g, i), opacity: 0.85 }} />
          </span>
          <span className="num text-right text-ink" title={total ? `${Math.round((100 * g.value) / total)}%` : undefined}>
            {fmt(g.value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Line({ groups }: { groups: Group[] }) {
  const W = 640, H = 160, P = 24;
  const max = Math.max(...groups.map((g) => g.value), 0) || 1;
  const x = (i: number) => (groups.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (groups.length - 1));
  const y = (v: number) => H - P - (v / max) * (H - 2 * P);
  const pts = groups.map((g, i) => `${x(i)},${y(g.value)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} className="h-auto w-full" role="img" aria-label={groups.map((g) => `${g.label}: ${fmt(g.value)}`).join(", ")}>
      <line x1={P} x2={W - P} y1={H - P} y2={H - P} stroke="var(--line)" />
      <polyline points={pts} fill="none" stroke="var(--ink)" strokeWidth={1.6} strokeLinejoin="round" />
      {groups.map((g, i) => (
        <g key={g.key}>
          <circle cx={x(i)} cy={y(g.value)} r={3} fill="var(--canvas)" stroke="var(--ink)" strokeWidth={1.6} />
          <text x={x(i)} y={y(g.value) - 8} textAnchor="middle" fontSize={11} fill="var(--ink-2)">
            {fmt(g.value)}
          </text>
          <text x={x(i)} y={H} textAnchor="middle" fontSize={11} fill="var(--ink-3)">
            {g.label.length > 12 ? `${g.label.slice(0, 11)}…` : g.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Donut({ groups, total }: { groups: Group[]; total: number }) {
  const R = 52, C = 2 * Math.PI * R;
  let at = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 140 140" className="size-36 shrink-0 -rotate-90" role="img" aria-label={groups.map((g) => `${g.label}: ${fmt(g.value)}`).join(", ")}>
        <circle cx={70} cy={70} r={R} fill="none" stroke="var(--line)" strokeWidth={16} />
        {total
          ? groups.map((g, i) => {
              const len = (g.value / total) * C;
              const el = <circle key={g.key} cx={70} cy={70} r={R} fill="none" stroke={colorOf(g, i)} strokeWidth={16} strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-at} />;
              at += len;
              return el;
            })
          : null}
      </svg>
      <ul className="flex min-w-40 flex-1 flex-col gap-1 text-sm">
        {groups.map((g, i) => (
          <li key={g.key} className="flex items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: colorOf(g, i) }} />
            <span className="flex-1 truncate text-ink-2">{g.label}</span>
            <span className="num text-ink">{fmt(g.value)}</span>
            <span className="num w-10 text-right text-ink-3">{total ? `${Math.round((100 * g.value) / total)}%` : ""}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChartView({ c }: { c: Config }) {
  const state = useTableFor(c);
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        if (!c.groupBy) return <Muted>Choose a field to group by in settings.</Muted>;
        const rows = filterRows(d.rows, d.props, c, d.me, localToday());
        const groups = groupRows(rows, d.props, c.groupBy, c.measure, c.valueProp, d.people);
        const total = groups.reduce((a, g) => a + g.value, 0);
        const vp = d.props.find((p) => p.id === c.valueProp);
        if (!groups.length) return <Muted>{d.rows.length ? "No rows match the filters." : "This table has no rows yet."}</Muted>;
        return (
          <div className="flex flex-col gap-2">
            {c.chart === "line" ? <Line groups={groups} /> : c.chart === "donut" ? <Donut groups={groups} total={total} /> : <Bars groups={groups} total={total} />}
            <p className="text-xs text-ink-3">
              {c.measure === "count" ? "Rows" : `${MEASURE_LABEL[c.measure]} of ${vp?.name ?? "a removed column"}`} by {d.props.find((p) => p.id === c.groupBy)?.name ?? "a removed column"} · {rows.length} rows from{" "}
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
  const state = useTableFor(c);
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        const rows = filterRows(d.rows, d.props, c, d.me, localToday());
        const vp = d.props.find((p) => p.id === c.valueProp);
        const value = measure(rows, c.measure, vp);
        return (
          <div className="flex flex-col gap-0.5">
            <span className="num text-3xl font-semibold text-ink">{c.measure !== "count" && !vp ? "–" : fmt(value)}</span>
            <span className="text-sm text-ink-3">
              {c.label || (c.measure === "count" ? `Rows${c.filters.length ? " matching" : ""}` : `${MEASURE_LABEL[c.measure]} of ${vp?.name ?? "… (choose a number column)"}`)} ·{" "}
              <Link href={`/p/${d.table.id}`} className="hover:text-ink">
                {d.table.title}
              </Link>
            </span>
          </div>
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
  const table = useLoad(c.source === "table" ? c.tableId : null, () => fetchTable(c.tableId!));
  const reckonKey = c.source === "reckon" && (c.teamspaceId || c.reckonProject) ? `${c.teamspaceId}|${c.reckonProject}` : null;
  const reckon = useLoad(reckonKey, () => loadReckon({ teamspaceId: c.teamspaceId, project: c.reckonProject }));
  if (c.source === "manual") return <ProgressLine percent={c.value} label={c.label || "Progress"} sub="Set by hand in settings" />;
  if (c.source === "table")
    return (
      <TableGate c={c} state={table}>
        {(d) => {
          const p = doneProgress(filterRows(d.rows, d.props, c, d.me, localToday()), d.props, c.statusProp);
          return <ProgressLine percent={p.percent} label={c.label || d.table.title} sub={p.percent === null && p.total ? "This table has no status or checkbox column to count." : `${p.done} of ${p.total} done`} />;
        }}
      </TableGate>
    );
  if (!reckonKey) return <Muted>Pick a teamspace linked to Reckon, or paste a Reckon project link, in settings.</Muted>;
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
            {r.done} of {r.total} tasks done in Reckon ·{" "}
            <a href={r.url!} target="_blank" rel="noreferrer" className="hover:text-ink">
              Open in Reckon
            </a>
          </>
        ) : (
          "Set on the teamspace"
        )
      }
    />
  );
}

function MyTasksView({ c }: { c: Config }) {
  const today = localToday();
  const state = useLoad(`mytasks:${today}`, () => loadMyTasks(today));
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  const list = state.data.slice(0, c.limit);
  if (!list.length) return <Muted>Nothing open is assigned to you.</Muted>;
  return (
    <ul className="flex flex-col">
      {list.map((t) => (
        <li key={t.id} className="flex items-center gap-3 border-b border-line py-2 text-base">
          <Link href={`/p/${t.id}`} className="min-w-0 flex-1 truncate text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
            {t.title || "Untitled"}
          </Link>
          {t.status ? <span className="shrink-0 text-sm text-ink-3">{t.status}</span> : null}
          <span className="hidden shrink-0 text-sm text-ink-3 min-[640px]:inline">{t.tableTitle}</span>
          <span className={cx("num w-24 shrink-0 text-right text-sm", t.overdue ? "text-off-track-ink" : "text-ink-2")}>{t.due ? dayLabel(t.due, today) : ""}</span>
        </li>
      ))}
      {state.data.length > list.length ? <Muted>{`${state.data.length - list.length} more`}</Muted> : null}
    </ul>
  );
}

function AgendaView({ c }: { c: Config }) {
  const state = useTableFor(c);
  const today = localToday();
  return (
    <TableGate c={c} state={state}>
      {(d) => {
        const dp = d.props.find((p) => p.id === c.dateProp && p.type === "date") ?? d.props.find((p) => p.type === "date");
        if (!dp) return <Muted>This table has no date column.</Muted>;
        const days = agenda(filterRows(d.rows, d.props, c, d.me, today), dp.id, c.days, today);
        if (!days.length) return <Muted>{`Nothing in ${dp.name} for the next ${c.days} days.`}</Muted>;
        return (
          <div className="flex flex-col gap-3">
            {days.map((day) => (
              <section key={day.day} className="flex flex-col">
                <h4 className="text-sm font-semibold text-ink-2">{dayLabel(day.day, today)}</h4>
                <ul className="flex flex-col">
                  {day.rows.map((r) => (
                    <li key={r.id} className="border-b border-line py-1.5">
                      <Link href={`/p/${r.id}`} className="text-base text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
                        {r.title || "Untitled"}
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

const ROLE: Record<string, string> = { owner: "Owner", member: "Member", viewer: "Viewer", guest: "Guest" };

function PeopleView({ c }: { c: Config }) {
  const state = useLoad(`people:${c.teamspaceId ?? ""}`, () => loadPeople(c.teamspaceId));
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  if (!state.data.people.length) return <Muted>No one here yet.</Muted>;
  return (
    <ul className="grid grid-cols-1 gap-x-6 min-[640px]:grid-cols-2">
      {state.data.people.map((p) => (
        <li key={p.id} className="flex items-center gap-3 border-b border-line py-2">
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full border border-line-strong text-sm text-ink-2">
            {p.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <Link href={`/people/${p.id}`} className="truncate text-base text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
              {p.name}
            </Link>
            <span className="truncate text-sm text-ink-3">{[p.title || p.jobTitle, p.role ? ROLE[p.role] : null].filter(Boolean).join(" · ") || p.email}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ChildrenView() {
  const pageId = useContext(HostPageContext);
  const state = useLoad(pageId ? `children:${pageId}` : null, () => loadChildPages(pageId!));
  if (!pageId) return <Muted>Subpages show on the page itself.</Muted>;
  if (state.error) return <Muted>{state.error}</Muted>;
  if (!state.data) return <Loading />;
  if (!state.data.length) return <Muted>No subpages yet. Add one from the + next to this page in the sidebar.</Muted>;
  return (
    <ul className="flex flex-col">
      {state.data.map((p) => (
        <li key={p.id}>
          <Link href={`/p/${p.id}`} className="flex h-8 items-center gap-2 text-base text-ink-2 hover:text-ink">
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
  const [items, setItems] = useState(() => tocOf(editor.document));
  useEffect(() => {
    const off = editor.onChange(() => setItems(tocOf(editor.document)));
    return () => void (typeof off === "function" && off());
  }, [editor]);
  if (!items.length) return <Muted>Add headings to this page and they show here.</Muted>;
  const top = Math.min(...items.map((i) => i.level));
  return (
    <nav aria-label="Table of contents">
      <ul className="flex flex-col">
        {items.map((h) => (
          <li key={h.id} style={{ paddingLeft: (h.level - top) * 16 }}>
            <button
              type="button"
              className="h-7 max-w-full truncate text-left text-base text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink"
              onClick={() => document.querySelector(`.bn-block-outer[data-id="${h.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              {h.text || "Untitled heading"}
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
            title={d.canEdit ? undefined : "You can't add rows to this table."}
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
            {c.label || `New ${d.table.title}`}
          </Button>
          {made ? (
            <span className="text-sm text-ink-3">
              Added to {d.table.title} ·{" "}
              <Link href={`/p/${made}`} className="hover:text-ink">
                Open it
              </Link>
            </span>
          ) : null}
          {error ? <span role="alert" className="text-sm text-off-track-ink">{error}</span> : null}
        </div>
      )}
    </TableGate>
  );
}

function FormView({ c }: { c: Config }) {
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
              <p className="text-base text-ink">{c.thanks || "Thanks, it's in."}</p>
              <Button size="sm" onClick={() => (setDone(false), setDraft({}))}>
                Add another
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
        if (!d.canEdit) return <Muted>{`You can't add rows to ${d.table.title}, so this form is closed to you.`}</Muted>;
        return (
          <form className="flex flex-col gap-3" onSubmit={(e) => (e.preventDefault(), submit())}>
            {fields.map((p) => {
              const req = c.required.includes(p.id);
              return (
                <label key={p.id} className="flex flex-col gap-1">
                  <span className="text-sm text-ink-2">
                    {p.name}
                    {req ? <span className="text-ink-3"> (required)</span> : null}
                  </span>
                  <span className={cx("rounded-sm border", missing.includes(p.id) ? "border-off-track" : "border-line-input")}>
                    {p.type === "title" ? (
                      <input value={(draft[p.id] as string) ?? ""} onChange={(e) => setDraft({ ...draft, [p.id]: e.target.value })} aria-required={req} className="h-9 w-full bg-transparent px-2 text-ink outline-none" />
                    ) : (
                      <Cell prop={p} value={draft[p.id] ?? null} people={d.people} label={p.name} onChange={(v) => setDraft((x) => ({ ...x, [p.id]: v }))} onOptions={async (options) => (await updateProp(p.id, { options }), tableChanged(d.table.id))} />
                    )}
                  </span>
                  {missing.includes(p.id) ? <span className="text-sm text-off-track-ink">Fill this in.</span> : null}
                </label>
              );
            })}
            {error ? <p role="alert" className="text-sm text-off-track-ink">{error}</p> : null}
            <div>
              <Button type="submit" variant="primary" disabled={pending}>
                {c.label || "Submit"}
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
  const kind = (KINDS as readonly string[]).includes(block.props.kind) ? (block.props.kind as Kind) : null;
  const c = useMemo(() => parseConfig(block.props.config), [block.props.config]);
  const item = CATALOGUE.find((i) => i.kind === kind);
  const save = (next: Config) => editor.updateBlock(block.id, { props: { config: stringifyConfig(next) } });
  return (
    <div className="group/component my-1 flex w-full flex-col gap-2 rounded-md border border-line px-4 py-3" contentEditable={false} data-component={kind ?? "unknown"}>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <span className="truncate text-sm font-semibold text-ink-2">{c.title || item?.name || "Component"}</span>
        {editor.isEditable && kind ? <Settings kind={kind} config={c} onChange={save} /> : null}
      </div>
      {kind ? <ComponentBody kind={kind} c={c} editor={editor} /> : <Muted>This component isn't available in this version of PBS.</Muted>}
    </div>
  );
}

/** What a component shows, without its frame: the page block above and the Workspace home's widgets (no editor there). */
export function ComponentBody({ kind, c, editor }: { kind: Kind; c: Config; editor?: DocEditor }) {
  const body: Record<Kind, ReactNode> = {
    table: <TableView c={c} />,
    chart: <ChartView c={c} />,
    kpi: <KpiView c={c} />,
    progress: <ProgressView c={c} />,
    mytasks: <MyTasksView c={c} />,
    agenda: <AgendaView c={c} />,
    people: <PeopleView c={c} />,
    children: <ChildrenView />,
    toc: editor ? <TocView editor={editor} /> : <Muted>The table of contents shows on the page itself.</Muted>,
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
