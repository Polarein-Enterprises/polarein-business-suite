"use client";

/*
 * 7.2 board view (TB-3, PBS-7.2.3): one column per group of the view's group property (status, select,
 * multi-select, person or checkbox), cards in each. Dragging a card to another column writes the group property
 * (boardMove, src/lib/views/board.ts) through the shell's optimistic `act`: the card lands in its new column at
 * once and the server's refresh confirms it. Drag is the app's @dnd-kit context: grab a card anywhere, or focus
 * its grip and press Space (arrows pick a column, Space drops, Escape cancels).
 * ponytail: no reordering inside a column, no column drag (manual group order) and no swimlanes; a sub-group's
 * rows show flat in their column. Add them with a position-per-view store.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { DragCard, handles, noNativeDrag, useDropTarget, type DragData } from "@/components/dnd/DndProvider";
import { setCell } from "@/server/database-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import { ALL, EMPTY } from "@/lib/views/apply";
import { boardGroupable, boardMove } from "@/lib/views/board";
import { COLUMN_TOTAL_FNS, kindOf, visibleProps, type GroupBy, type ViewSpec } from "@/lib/views/spec";
import { useUserLocale } from "@/i18n/user-locale";
import { itemClass, menuClass } from "../AddMenu";
import { formatCalc } from "../toolbar/CalcFooter";
import { IconCheck, IconChevronDown, IconGrip, IconMore, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { OptionChip } from "../cells";
import type { ViewProps, ViewState } from "../DatabaseView";
import { CardFields, CardPreview, cardOf, LayoutMenu, RowLink, useRowOpen, ViewBar, type Card } from "./cards";
import { BulkBar, selectOnClick, useCardMenu, useRowSelection } from "./BulkBar";
import { groupLabel } from "./labels";

type Group = ViewState["data"]["groups"][number];
const COL_W = { s: "w-56", m: "w-64", l: "w-80" } as const;
const rowsOf = (g: Group) => (g.sub ? g.sub.flatMap((s) => s.rows) : g.rows);

export function BoardView(v: ViewProps) {
  const t = useTranslations("databaseViews");
  const { databaseId, spec, setSpec, state, act, people, readOnly: ro, specReadOnly, loadMore, newRow } = v;
  const groupProp = spec.group ? state.props.find((p) => p.id === spec.group!.propId) : undefined;
  const candidate = state.props.find((p) => p.type === "status") ?? state.props.find(boardGroupable);

  // A new board has no group yet: group it by the first status (else select, person…) property.
  useEffect(() => {
    if (!spec.group && candidate && !specReadOnly) setSpec({ group: { propId: candidate.id, hideEmpty: false, order: "asc", collapsed: [], auto: true } });
  }, [spec.group, candidate?.id, specReadOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const { link, peek } = useRowOpen(v);
  const rowOrder = useMemo(() => state.data.groups.flatMap(rowsOf).map((r) => r.id), [state.data.groups]);
  const rowSel = useRowSelection(rowOrder);
  // Stable between renders so the memoized cards below skip work while another card is dragged or selected.
  const card = useMemo(() => cardOf(spec), [spec.card]); // eslint-disable-line react-hooks/exhaustive-deps
  const fields = useMemo(() => visibleProps(spec, state.props).filter((p) => p.type !== "title"), [spec.props, state.props]); // eslint-disable-line react-hooks/exhaustive-deps
  const writable = Boolean(groupProp && boardGroupable(groupProp) && !ro);
  const [dragging, setDragging] = useState<string | null>(null);
  // Handlers a card reads when it renders or is clicked: a ref keeps the card's props stable (link and selection are new closures every render).
  const cardMenu = useCardMenu(rowSel, !ro);
  const latest = useRef({ link, rowSel, selectable: !ro, menu: cardMenu.onMenu });
  latest.current = { link, rowSel, selectable: !ro, menu: cardMenu.onMenu };

  /** Moves a row between columns in the shown result, so the card lands before the server confirms. */
  const moveCard = (row: TableRow, from: string, to: string, value: unknown) => (s: ViewState): ViewState => {
    const moved = { ...row, props: { ...row.props, [groupProp!.id]: value } };
    const groups = s.data.groups.map((g) => {
      if (g.key === from) return { ...g, count: g.count - 1, rows: g.rows.filter((r) => r.id !== row.id), sub: g.sub?.map((x) => ({ ...x, rows: x.rows.filter((r) => r.id !== row.id) })) };
      if (g.key === to) return g.sub ? { ...g, count: g.count + 1, sub: g.sub.map((x, i) => (i ? x : { ...x, rows: [moved, ...x.rows] })) } : { ...g, count: g.count + 1, rows: [moved, ...g.rows] };
      return g;
    });
    return { ...s, data: { ...s.data, groups } };
  };

  useDndMonitor({
    onDragStart: ({ active }) => {
      const d = active.data.current as (DragData & { from?: string }) | undefined;
      if (d?.kind === "row" && d.scope === databaseId) setDragging(d.id ?? null);
    },
    onDragCancel: () => setDragging(null),
    onDragEnd: ({ active, over }) => {
      setDragging(null);
      const d = active.data.current as (DragData & { from: string }) | undefined;
      const to = (over?.data.current as { group?: string } | undefined)?.group;
      if (d?.kind !== "row" || d.scope !== databaseId || to === undefined || !groupProp || !d.id) return;
      const row = state.data.groups.flatMap(rowsOf).find((r) => r.id === d.id);
      const move = row && boardMove(groupProp, row.props[groupProp.id] ?? null, d.from, to);
      if (!row || !move) return;
      void act(moveCard(row, d.from, to, move.value), () => setCell(row.id, groupProp.id, move.value, true));
    },
  });

  const newIn = (key: string) => {
    if (!groupProp) return newRow();
    const move = boardMove(groupProp, null, EMPTY, key);
    newRow(undefined, move ? { [groupProp.id]: move.value } : key === EMPTY ? { [groupProp.id]: null } : {});
  };

  // TB-8: a number field each column totals in its header ("12 cards, 4.2 L").
  const numbers = state.props.filter((p) => kindOf({ type: p.type, config: p.config ?? {} }) === "number");
  const total = numbers.find((p) => p.id === spec.columnTotal?.propId);
  const totalPick = numbers.length ? { fields: numbers, prop: total, fn: total ? spec.columnTotal!.fn : undefined, set: (columnTotal: ViewSpec["columnTotal"]) => setSpec({ columnTotal }) } : undefined;

  const bar = (
    <ViewBar>
      <LayoutMenu spec={spec} setSpec={setSpec} props={state.props} disabled={specReadOnly} cards />
    </ViewBar>
  );
  if (!groupProp || state.data.groups[0]?.key === ALL) {
    return (
      <div className="flex flex-col">
        {bar}
        <p className="py-3 text-sm text-ink-3">
          {candidate ? t("board.grouping") : t("board.needsGroup")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col" {...rowSel.selectAllKeys}>
      {bar}
      <div className="pbs-scroll-fade flex min-h-48 gap-3 overflow-x-auto overscroll-x-contain pb-3 max-sm:snap-x max-sm:snap-mandatory">
        {state.data.groups.map((g) => (
          <Column
            key={g.key}
            group={g}
            prop={groupProp}
            bucket={spec.group?.bucket}
            scope={databaseId}
            accepts={writable}
            total={totalPick}
            width={COL_W[card.size]}
            onNew={writable && (g.key === EMPTY || boardMove(groupProp, null, EMPTY, g.key)) ? () => newIn(g.key) : undefined}
            onMore={g.sub ? undefined : () => loadMore(g.key, g.rows.length)}
          >
            {rowsOf(g).map((r, i) => (
              <BoardCard key={r.id} row={r} i={i} from={g.key} scope={databaseId} card={card} fields={fields} people={people} draggable={writable} dimmed={dragging === r.id} props={state.props} selected={rowSel.has(r.id)} openIn={spec.openIn} latest={latest} />
            ))}
          </Column>
        ))}
      </div>
      {peek}
      <BulkBar v={v} sel={rowSel} menu={cardMenu} />
    </div>
  );
}

function Column({
  group: g,
  prop,
  bucket,
  scope,
  accepts,
  width,
  onNew,
  onMore,
  total,
  children,
}: {
  total?: { fields: Prop[]; prop?: Prop; fn?: (typeof COLUMN_TOTAL_FNS)[number]; set: (v: ViewSpec["columnTotal"]) => void };
  group: Group;
  prop: Prop;
  bucket?: GroupBy["bucket"];
  scope: string;
  accepts: boolean;
  width: string;
  onNew?: () => void;
  onMore?: () => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  const label = g.label ? groupLabel(t, g, prop, bucket) : t("group.noValue");
  // `group` rides along on the target's data: the board's drag monitor reads it to know where the card landed.
  const target = { accepts: ["row" as const], scope, label, disabled: !accepts, group: g.key };
  const { setNodeRef, isOver } = useDropTarget(target);
  const option = prop.options.find((o) => o.id === g.key);
  const shown = rowsOf(g).length;
  return (
    <section ref={setNodeRef} aria-label={label} data-over={isOver || undefined} className={cx("drop-target flex shrink-0 snap-start flex-col gap-2 rounded-md bg-surface p-1.5", width)}>
      <header className="flex h-8 min-w-0 items-center gap-2 px-1">
        {option ? <OptionChip option={option} /> : <span className="min-w-0 truncate text-sm font-semibold text-ink">{label}</span>}
        <span className="num text-sm text-ink-3">{g.count}</span>
        {total?.prop && total.fn && g.total !== undefined ? (
          <span className="num min-w-0 truncate text-sm font-medium text-ink-2" title={`${t(`calc.${total.fn}`)}: ${total.prop.name}`}>
            <span aria-hidden className="mr-2 text-ink-4">·</span>
            {formatCalc(t, loc, total.fn, g.total, total.prop)}
          </span>
        ) : null}
        {total ? (
          <DM.Root modal={false}>
            <DM.Trigger aria-label={t("board.columnMenu", { name: label })} className="ml-auto grid size-7 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink max-sm:size-11">
              <IconMore size={14} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={4} collisionPadding={12} className={cx(menuClass, "max-h-80 overflow-auto")}>
                <DM.Label className="px-2 py-1 text-xs text-ink-3">{t("board.columnTotal")}</DM.Label>
                <DM.Item className={itemClass} onSelect={() => total.set(undefined)}>
                  <span className="flex-1">{t("none")}</span>
                  {total.prop ? null : <IconCheck size={14} />}
                </DM.Item>
                {total.fields.map((p) => (
                  <DM.Group key={p.id}>
                    <DM.Label className="truncate px-2 pt-2 pb-1 text-xs text-ink-3">{p.name}</DM.Label>
                    {COLUMN_TOTAL_FNS.map((fn) => (
                      <DM.Item key={fn} className={itemClass} onSelect={() => total.set({ propId: p.id, fn })}>
                        <span className="flex-1">{t(`calc.${fn}`)}</span>
                        {total.prop?.id === p.id && total.fn === fn ? <IconCheck size={14} /> : null}
                      </DM.Item>
                    ))}
                  </DM.Group>
                ))}
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        ) : null}
      </header>
      {children}
      {onMore && g.count > shown ? (
        <button type="button" onClick={onMore} className="num flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconChevronDown size={14} /> {t("loadMore")} <span>{t("moreCount", { count: g.count - shown })}</span>
        </button>
      ) : null}
      {onNew ? (
        <button type="button" onClick={onNew} className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconPlus size={14} /> {t("new")}
        </button>
      ) : null}
    </section>
  );
}

type Latest = { current: { link: ReturnType<typeof useRowOpen>["link"]; rowSel: ReturnType<typeof useRowSelection>; selectable: boolean; menu: ReturnType<typeof useCardMenu>["onMenu"] } };

const BoardCard = memo(function BoardCard({
  row,
  i,
  from,
  scope,
  card,
  fields,
  props,
  people,
  draggable,
  dimmed,
  selected,
  latest,
}: {
  selected: boolean;
  row: TableRow;
  i: number;
  from: string;
  scope: string;
  card: Card;
  fields: Prop[];
  props: Prop[];
  people: ViewProps["people"];
  draggable: boolean;
  dimmed: boolean;
  /** Part of the memo key: the link's click behaviour depends on it. */
  openIn: ViewProps["spec"]["openIn"];
  latest: Latest;
}) {
  const t = useTranslations("databaseViews");
  const label = row.title || t("untitled");
  const link = latest.current.link(row);
  const body = (
    <>
      <CardPreview row={row} card={card} props={props} />
      <div className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
        <RowLink row={row} link={link} className="text-base font-medium" />
        <CardFields row={row} props={fields} people={people} />
      </div>
    </>
  );
  return <DragShell row={row} i={i} from={from} scope={scope} label={label} body={body} draggable={draggable} dimmed={dimmed} selected={selected} latest={latest} />;
});

/**
 * The draggable wrapper. dnd-kit re-renders every draggable on each pointer move; `body` is the same element between
 * those renders, so React skips the card's contents and only this shell updates.
 */
function DragShell({ row, i, from, scope, label, body, draggable, dimmed, selected, latest }: { row: TableRow; i: number; from: string; scope: string; label: string; body: ReactNode; draggable: boolean; dimmed: boolean; selected: boolean; latest: Latest }) {
  const t = useTranslations("databaseViews");
  const d = useDraggable({
    id: `row:${row.id}`,
    disabled: !draggable,
    attributes: { roleDescription: t("board.draggable") },
    data: {
      kind: "row",
      id: row.id,
      label,
      scope,
      from,
      page: { id: row.id, title: label },
      overlay: () => <DragCard className="flex-col items-stretch gap-0 overflow-hidden rounded-md border border-line p-0">{body}</DragCard>,
    } satisfies DragData & { from: string },
  });
  const h = handles(d.listeners);
  return (
    <div
      ref={d.setNodeRef}
      style={{ "--i": i } as React.CSSProperties}
      {...(draggable ? h.pointer : {})}
      {...noNativeDrag}
      onClickCapture={(e) => latest.current.rowSel && selectOnClick(latest.current.rowSel, row.id, latest.current.selectable).onClickCapture?.(e)}
      onContextMenu={(e) => latest.current.menu(e, row.id)}
      className={cx(
        "enter group relative flex touch-manipulation flex-col overflow-hidden rounded-md border border-line bg-surface-raised lift",
        dimmed && "opacity-40",
        selected && "border-(--accent-mark) bg-accent-soft outline-1 outline-(--accent-mark) hover:border-(--accent-mark)",
      )}
    >
      {body}
      {draggable ? (
        <button
          type="button"
          {...d.attributes}
          {...h.keys}
          aria-label={t("board.move", { name: label })}
          className="absolute top-1 right-1 z-10 grid size-6 place-items-center rounded-xs text-ink-4 opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:opacity-100"
        >
          <IconGrip size={14} />
        </button>
      ) : null}
    </div>
  );
}
