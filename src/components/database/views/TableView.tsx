"use client";

/*
 * 7.2 table view (TB-3, TB-4, TB-8): the rows of one saved view as a table. Columns follow the view's order and
 * visibility; groups and sub-groups show as header rows with their counts and calculations; each group shows the
 * view's load limit with "Load more"; the first N columns can be frozen. Cell and column edits go through the
 * shell's optimistic `act`. Column drag reorders the view's columns (@dnd-kit/sortable).
 */
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DragCard, noNativeDrag, type DragData } from "@/components/dnd/DndProvider";
import { updatePageMeta } from "@/server/actions";
import { addProp, changePropType, deleteProp, setCell, updateProp } from "@/server/database-actions";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconChevronDown, IconChevronRight, IconEyeOff, IconPencil, IconPlus, IconSort, IconText, IconTrash } from "@/components/ui/icons";
import { convertColumn, PROP_TYPES, TYPE_LABEL } from "@/lib/db-props";
import type { Prop, PropOption, PropType } from "@/lib/props/types";
import { ALL, groupPath, type ViewGroup } from "@/lib/views/apply";
import { visibleProps, type GroupBy, type ViewSpec } from "@/lib/views/spec";
import { openSend } from "@/components/share/SendDialog";
import type { TableRow } from "@/server/views";
import { Cell, OptionChip, TitleInput, TYPE_ICON } from "../cells";
import { CalcCell } from "../toolbar/CalcFooter";
import { PropEditor, PropTableContext } from "../PropEditor";
import { dangerItem, popClass, typeItem } from "../toolbar/styles";
import type { ViewProps } from "../DatabaseView";

type CellProp = Parameters<typeof Cell>[0]["prop"];
const WIDTH: Partial<Record<PropType, number>> = { title: 280, number: 120, checkbox: 96, date: 150 };
// "default" follows the workspace density token (--row-table); a view's compact/tall wins over it (§4.4).
const ROW_H = { compact: "h-8", default: "h-(--row-table)", tall: "h-12" } as const;
const iconOf = (t: PropType) => TYPE_ICON[t as keyof typeof TYPE_ICON] ?? IconText;

export function TableView({ databaseId, spec, setSpec, state, act, mapRow, mapProp, people, readOnly: ro, specReadOnly, commentCounts, newRow, adding, loadMore }: ViewProps) {
  const cols = visibleProps(spec, state.props);
  const widthOf = (p: Prop) => spec.props.find((v) => v.id === p.id)?.width ?? WIDTH[p.type] ?? 180;
  const titleProp = state.props.find((p) => p.type === "title");
  const rowH = ROW_H[spec.rowHeight];
  const { data } = state;
  const grouped = !(data.groups.length === 1 && data.groups[0].key === ALL);

  // Frozen columns stick to the left edge; their offsets add up the widths before them.
  const frozenLeft = new Map<string, number>();
  cols.slice(0, spec.frozen).reduce((x, p) => (frozenLeft.set(p.id, x), x + widthOf(p)), 0);
  const setOptions = (propId: string) => (options: PropOption[]) => act(mapProp(propId, (p) => ({ ...p, options })), () => updateProp(propId, { options }));
  const calcFor = (propId: string) => (fn: ViewSpec["calcs"][string] | null) => {
    const calcs = { ...spec.calcs };
    if (fn) calcs[propId] = fn;
    else delete calcs[propId];
    setSpec({ calcs });
  };

  /*
   * Column drag (@dnd-kit/sortable): headers slide aside on the list spring, and the body cells follow through a
   * CSS variable per column that the header writes, so no row re-renders while the pointer moves.
   */
  const table = useRef<HTMLTableElement>(null);
  const [colDrag, setColDrag] = useState<string | null>(null);
  const mine = (d: unknown): d is DragData => (d as DragData | undefined)?.kind === "column" && (d as DragData).scope === databaseId;
  useDndMonitor({
    onDragStart: ({ active }) => mine(active.data.current) && setColDrag(active.data.current.id ?? null),
    onDragCancel: () => setColDrag(null),
    onDragEnd: ({ active, over }) => {
      setColDrag(null);
      const a = active.data.current;
      const o = over?.data.current as DragData | undefined;
      if (!mine(a) || !a.id || !o?.id || a.id === o.id || specReadOnly) return;
      const list = spec.props.filter((v) => v.id !== a.id);
      const moving = spec.props.find((v) => v.id === a.id) ?? { id: a.id, visible: true };
      const forward = spec.props.findIndex((v) => v.id === a.id) < spec.props.findIndex((v) => v.id === o.id);
      const at = list.findIndex((v) => v.id === o.id) + (forward ? 1 : 0);
      setSpec({ props: [...list.slice(0, at), moving, ...list.slice(at)] });
    },
  });
  const cellStyle = (p: Prop): React.CSSProperties | undefined => {
    const left = frozenLeft.get(p.id);
    const frozen = left !== undefined ? { position: "sticky" as const, left, zIndex: 1, background: "var(--canvas)" } : undefined;
    if (!colDrag) return frozen;
    return { ...frozen, transform: `translateX(var(--dx-${p.id}, 0px))`, opacity: p.id === colDrag ? 0.4 : undefined, transition: "transform var(--duration-spring-list) var(--ease-spring-list)" };
  };
  const frozenEdge = (p: Prop) => spec.frozen > 0 && cols[spec.frozen - 1]?.id === p.id && "border-r border-line";
  const tableWidth = cols.reduce((n, p) => n + widthOf(p), 0) + 48;

  const rowEl = (r: TableRow, i: number) => (
    <tr key={r.id} style={{ "--i": i } as React.CSSProperties} className={cx("enter group border-b border-(--row-line) hover:text-ink", rowH)}>
      {cols.map((p) => (
        <td key={p.id} style={cellStyle(p)} className={cx("overflow-hidden p-0 align-middle", rowH, frozenEdge(p))}>
          {p.type === "title" ? (
            <span className="flex items-center">
              <TitleInput
                readOnly={ro}
                data-row-title={r.id}
                aria-label={`${titleProp?.name ?? "Name"} of row`}
                value={r.title}
                onCommit={(title) => act(mapRow(r.id, (x) => ({ ...x, title })), () => updatePageMeta(r.id, { title }))}
                className="h-9 w-full min-w-0 bg-transparent px-2 font-medium text-ink outline-none placeholder:text-ink-3 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3"
              />
              <Link
                href={`/p/${r.id}`}
                className="mr-1 flex h-6 shrink-0 items-center gap-1 rounded-xs border border-line-strong px-1.5 text-xs text-ink-2 opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100"
              >
                <IconArrowUpRight size={12} /> Open
              </Link>
              <button
                type="button"
                onClick={() => openSend({ pageId: r.id })}
                aria-label={`Send ${r.title || "Untitled"}`}
                className="mr-1 flex h-6 shrink-0 items-center rounded-xs border border-line-strong px-1.5 text-xs text-ink-2 opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100"
              >
                Send
              </button>
              <Link
                href={`/p/${r.id}?comments=1`}
                aria-label={commentCounts[r.id] ? `${commentCounts[r.id]} comment${commentCounts[r.id] === 1 ? "" : "s"} on ${r.title || "Untitled"}` : `Comment on ${r.title || "Untitled"}`}
                className={cx(
                  "num mr-1 flex h-6 shrink-0 items-center gap-1 px-1 text-xs text-ink-3 hover:text-ink focus-visible:opacity-100",
                  commentCounts[r.id] ? null : "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
                )}
              >
                <svg width={13} height={13} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M3.6 4.4h12.8v9H9.2l-3.6 2.8v-2.8h-2z" />
                </svg>
                {commentCounts[r.id] || null}
              </Link>
            </span>
          ) : (
            <div inert={ro || undefined} className="contents">
              <Cell
                prop={p as CellProp}
                value={r.props[p.id] ?? null}
                row={r}
                people={people}
                label={`${p.name} of ${r.title || "Untitled"}`}
                onChange={(v) => act(mapRow(r.id, (x) => ({ ...x, props: { ...x.props, [p.id]: v } })), () => setCell(r.id, p.id, v))}
                onOptions={setOptions(p.id)}
              />
            </div>
          )}
        </td>
      ))}
      <td />
    </tr>
  );

  const more = (g: ViewGroup, path: string) =>
    g.count > g.rows.length ? (
      <tr>
        <td colSpan={cols.length + 1} className="p-0">
          <button type="button" onClick={() => loadMore(path, g.rows.length)} className="num flex h-9 w-full items-center gap-2 px-2 text-left text-sm text-ink-3 hover:text-ink">
            <IconChevronDown size={14} /> Load more <span>({g.count - g.rows.length} more)</span>
          </button>
        </td>
      </tr>
    ) : null;

  const calcRow = (calcs: Record<string, unknown>, key: string) =>
    cols.some((p) => spec.calcs[p.id]) || !specReadOnly ? (
      <tr key={key} className="group/calc border-b border-(--row-line)">
        {cols.map((p) => (
          <td key={p.id} style={cellStyle(p)} className={cx("p-0", frozenEdge(p))}>
            <CalcCell prop={p} fn={spec.calcs[p.id]} value={calcs[p.id] as never} onChange={calcFor(p.id)} readOnly={specReadOnly} />
          </td>
        ))}
        <td />
      </tr>
    ) : null;

  const toggle = (which: "group" | "subGroup", key: string) => {
    const g = spec[which];
    if (!g) return;
    const collapsed = g.collapsed.includes(key) ? g.collapsed.filter((k) => k !== key) : [...g.collapsed, key];
    setSpec({ [which]: { ...g, collapsed } as GroupBy });
  };
  const groupHeader = (g: ViewGroup, by: GroupBy, which: "group" | "subGroup", depth: number) => {
    const p = state.props.find((x) => x.id === by.propId);
    const option = p?.options.find((o) => o.id === g.key);
    const open = !by.collapsed.includes(g.key);
    return (
      <tr className="border-b border-line">
        <td colSpan={cols.length + 1} className="p-0">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => toggle(which, g.key)}
            className={cx("sticky left-0 flex h-10 items-center gap-2 px-2 text-left text-base text-ink-2 hover:text-ink", depth && "pl-8")}
          >
            {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            {option ? <OptionChip option={option} /> : <span className="font-semibold text-ink">{g.label}</span>}
            <span className="num text-sm text-ink-3">{g.count}</span>
          </button>
        </td>
      </tr>
    );
  };

  return (
    <div className="flex flex-col">
      <div className="pbs-scroll-fade max-h-[calc(100dvh-320px)] min-h-48 overflow-auto">
        <table ref={table} className="num table-fixed border-collapse text-base" style={{ width: tableWidth }}>
          <colgroup>
            {cols.map((p) => (
              <col key={p.id} style={{ width: widthOf(p) }} />
            ))}
            <col style={{ width: 48 }} />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-canvas" inert={ro || undefined}>
            <tr className="border-b border-line">
              <PropTableContext.Provider value={{ props: state.props, rows: state.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]), people }}>
              <SortableContext items={cols.map((p) => `col:${p.id}`)} strategy={horizontalListSortingStrategy}>
                {cols.map((p) => (
                  <SortableTh key={p.id} prop={p} scope={databaseId} table={table} style={cellStyle(p)} className={frozenEdge(p) || undefined}>
                    <ColumnMenu
                      prop={p}
                      sort={spec.sorts.find((s) => s.propId === p.id) ?? null}
                      onRename={(name) => act(mapProp(p.id, (x) => ({ ...x, name })), () => updateProp(p.id, { name }))}
                      onType={(type) =>
                        act(
                          (s) => {
                            const rows = s.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]);
                            const out = convertColumn(p as never, type as never, rows.map((r) => r.props[p.id] ?? null));
                            const next = new Map(rows.map((r, i) => [r.id, out.values[i]]));
                            const fix = (r: TableRow) => (next.has(r.id) ? { ...r, props: { ...r.props, [p.id]: next.get(r.id) } } : r);
                            return {
                              props: s.props.map((x) => (x.id === p.id ? { ...x, type, options: out.options } : x)),
                              data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, rows: g.rows.map(fix), sub: g.sub?.map((x) => ({ ...x, rows: x.rows.map(fix) })) })) },
                            };
                          },
                          () => changePropType(p.id, type as never),
                        )
                      }
                      onDelete={() => act((s) => ({ ...s, props: s.props.filter((x) => x.id !== p.id) }), () => deleteProp(p.id))}
                      onSort={(dir) => setSpec({ sorts: [{ propId: p.id, dir }, ...spec.sorts.filter((s) => s.propId !== p.id)].slice(0, 10) })}
                      onHide={specReadOnly ? undefined : () => setSpec({ props: spec.props.map((v) => (v.id === p.id ? { ...v, visible: false } : v)) })}
                    />
                  </SortableTh>
                ))}
              </SortableContext>
              </PropTableContext.Provider>
              <th scope="col" className="h-8 p-0">
                <AddColumn
                  onAdd={(name, type) =>
                    act(
                      (s) => ({ ...s, props: [...s.props, { id: `new-${Date.now()}`, name, type, options: [], config: {}, description: null }] }),
                      () => addProp(databaseId, { name, type: type as never }),
                    )
                  }
                  count={state.props.length}
                />
              </th>
            </tr>
          </thead>
          <tbody>
            {grouped
              ? data.groups.map((g) => (
                  <Fragment key={g.key}>
                    {groupHeader(g, spec.group!, "group", 0)}
                    {spec.group!.collapsed.includes(g.key) ? null : g.sub ? (
                      g.sub.map((s) => (
                        <Fragment key={s.key}>
                          {groupHeader(s, spec.subGroup!, "subGroup", 1)}
                          {spec.subGroup!.collapsed.includes(s.key) ? null : (
                            <>
                              {s.rows.map(rowEl)}
                              {more(s, groupPath(g.key, s.key))}
                            </>
                          )}
                        </Fragment>
                      ))
                    ) : (
                      <>
                        {g.rows.map(rowEl)}
                        {more(g, g.key)}
                      </>
                    )}
                    {spec.group!.collapsed.includes(g.key) ? null : calcRow(g.calcs, `calc:${g.key}`)}
                  </Fragment>
                ))
              : (
                  <>
                    {data.groups[0].rows.map(rowEl)}
                    {more(data.groups[0], ALL)}
                  </>
                )}
            <tr hidden={ro}>
              <td colSpan={cols.length + 1} className="p-0">
                <button type="button" onClick={newRow} disabled={adding} className="flex h-9 w-full items-center gap-2 px-2 text-left text-base text-ink-3 hover:text-ink disabled:opacity-45">
                  <IconPlus size={14} /> New
                </button>
              </td>
            </tr>
          </tbody>
          <tfoot className="sticky bottom-0 bg-canvas">{calcRow(data.calcs, "calc:all")}</tfoot>
        </table>
      </div>
    </div>
  );
}

/* ---------- column header: drag to reorder, menu to rename, change type, sort, hide, delete ---------- */

/**
 * A column header that drags to reorder: grab it anywhere (4 px of travel, so a click still opens the menu), or
 * focus it and press Space. It writes its slide to `--dx-<id>` on the table, which the column's cells follow.
 */
function SortableTh({ prop, scope, table, style, className, children }: { prop: Prop; scope: string; table: RefObject<HTMLTableElement | null>; style?: React.CSSProperties; className?: string; children: ReactNode }) {
  const Icon = iconOf(prop.type);
  const s = useSortable({
    id: `col:${prop.id}`,
    transition: { duration: 400, easing: "var(--ease-spring-list)" },
    attributes: { role: "columnheader", roleDescription: "sortable column" },
    data: {
      kind: "column",
      id: prop.id,
      label: prop.name,
      scope,
      accepts: ["column"],
      overlay: () => (
        <DragCard className="gap-1.5 px-2 text-sm text-ink-2">
          <Icon size={14} />
          <span className="truncate">{prop.name}</span>
        </DragCard>
      ),
    } satisfies DragData & { accepts: DragData["kind"][] },
  });
  const x = s.transform?.x ?? 0;
  useLayoutEffect(() => {
    table.current?.style.setProperty(`--dx-${prop.id}`, `${x}px`);
  }, [table, prop.id, x]);
  return (
    <th
      ref={s.setNodeRef}
      scope="col"
      {...s.attributes}
      {...s.listeners}
      {...noNativeDrag}
      style={{ ...(style?.position ? { position: style.position, left: style.left, zIndex: 2, background: style.background } : {}), transform: CSS.Translate.toString(s.transform), transition: s.transition }}
      className={cx("relative h-8 touch-manipulation p-0 text-left font-normal outline-offset-[-2px]", s.isDragging && "opacity-40", className)}
    >
      {children}
    </th>
  );
}

function ColumnMenu({
  prop,
  sort,
  onRename,
  onType,
  onDelete,
  onSort,
  onHide,
}: {
  prop: Prop;
  sort: { propId: string; dir: "asc" | "desc" } | null;
  onRename: (name: string) => void;
  onType: (t: PropType) => void;
  onDelete: () => void;
  onSort: (dir: "asc" | "desc") => void;
  onHide?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(prop.name);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const Icon = iconOf(prop.type);
  const commit = () => {
    const n = name.trim();
    if (n && n !== prop.name) onRename(n);
    else setName(prop.name);
  };
  return (
    <RP.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setConfirm(false);
        if (o) setName(prop.name);
        else commit();
      }}
    >
      <RP.Trigger className="flex h-8 w-full min-w-0 items-center gap-1.5 px-2 text-sm text-ink-3 outline-none hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3">
        <Icon size={14} className="shrink-0" />
        <span className="truncate">{prop.name}</span>
        {sort ? <span aria-label={sort.dir === "asc" ? "sorted ascending" : "sorted descending"}>{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className={popClass}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commit();
                setOpen(false);
              }
            }}
            maxLength={100}
            aria-label="Column name"
            autoFocus
          />
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-xs text-ink-3">Type</p>
            {prop.type === "title" ? (
              <p className="px-2 text-sm text-ink-3">The title column is each row&apos;s page name.</p>
            ) : (
              <div className="grid grid-cols-2">
                {PROP_TYPES.filter((t) => t !== "title").map((t) => {
                  const TI = iconOf(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={t === prop.type}
                      className={cx(typeItem, t === prop.type && "font-semibold text-ink")}
                      onClick={() => {
                        if (t !== prop.type) onType(t);
                        setOpen(false);
                      }}
                    >
                      <TI size={14} /> {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="flex flex-col border-t border-line pt-2">
            {prop.type !== "title" ? (
              <button type="button" className={typeItem} onClick={() => (setOpen(false), setEditing(true))}>
                <IconPencil size={14} /> Edit property
              </button>
            ) : null}
            <button type="button" className={typeItem} onClick={() => (onSort("asc"), setOpen(false))}>
              <IconSort size={14} /> Sort ascending
            </button>
            <button type="button" className={typeItem} onClick={() => (onSort("desc"), setOpen(false))}>
              <IconSort size={14} /> Sort descending
            </button>
            {onHide && prop.type !== "title" ? (
              <button type="button" className={typeItem} onClick={() => (onHide(), setOpen(false))}>
                <IconEyeOff size={14} /> Hide in view
              </button>
            ) : null}
            {prop.type !== "title" ? (
              confirm ? (
                <span className="flex items-center gap-2 px-2 pt-1">
                  <span className="flex-1 text-sm text-ink-2">Delete it and its values?</span>
                  <Button size="sm" variant="danger" onClick={() => (onDelete(), setOpen(false))}>
                    Delete
                  </Button>
                </span>
              ) : (
                <button type="button" className={dangerItem} onClick={() => setConfirm(true)}>
                  <IconTrash size={14} /> Delete column
                </button>
              )
            ) : null}
          </div>
        </RP.Content>
      </RP.Portal>
      {editing ? <PropEditor prop={prop} open onOpenChange={setEditing} /> : null}
    </RP.Root>
  );
}

function AddColumn({ onAdd, count }: { onAdd: (name: string, type: PropType) => void; count: number }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setName(""))}>
      <RP.Trigger aria-label="Add a column" className="grid h-8 w-full place-items-center text-ink-3 outline-none hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-ink-3">
        <IconPlus size={14} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={2} collisionPadding={12} className={popClass}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder={`Column ${count}`} aria-label="New column name" autoFocus />
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-xs text-ink-3">Pick a type to add it</p>
            <div className="grid grid-cols-2">
              {PROP_TYPES.filter((t) => t !== "title").map((t) => {
                const TI = iconOf(t);
                return (
                  <button
                    key={t}
                    type="button"
                    className={typeItem}
                    onClick={() => {
                      onAdd(name.trim() || (TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t), t);
                      setOpen(false);
                    }}
                  >
                    <TI size={14} /> {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t}
                  </button>
                );
              })}
            </div>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
