"use client";

/*
 * PBS-7.2.8: Notion-style bulk editing for table, board and list views. Rows are selected (table: gutter
 * checkboxes; board/list: Cmd-click toggles, Shift-click selects a range), and a floating bar sets one property
 * on all of them (Add or Replace for list types), duplicates them or moves them to Trash. Cell writes go through
 * setCells (one call, one optimistic step); relations through setRelationLinks.
 */
import { isTypingTarget } from "@/lib/typing-target";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { MenuAt, nativeMenuWanted, useMenuAt } from "@/components/ui/MenuAt";
import { itemClass } from "../AddMenu";
import { duplicatePage, trashPage } from "@/server/actions";
import { updateProp } from "@/server/database-actions";
import { setRelationLinks } from "@/server/relation-actions";
import { setCells } from "@/server/template-actions";
import type { TableRow } from "@/server/views";
import { REGISTRY } from "@/lib/props/registry";
import type { Prop, PropOption } from "@/lib/props/types";
import { bulkValues, canAdd, nextSelection, type BulkMode, type CellSnap } from "@/lib/bulk-edit";
import { tableChanged } from "@/components/editor/components/data";
import { Button } from "@/components/ui/Button";
import { IconArrowUpRight, IconChevronDown, IconChevronLeft, IconClose, IconCopy, IconPencil, IconText, IconTrash } from "@/components/ui/icons";
import { chevTrigger, cx } from "@/components/ui/cx";
import { Cell, TYPE_ICON } from "../cells";
import { typeItem } from "../toolbar/styles";
import type { ViewProps, ViewState } from "../DatabaseView";
import type { T } from "./labels";
import { useMoveRows, useTrashConfirm } from "./RowDialogs";

type CellWrite = { rowId: string; propId: string; value: unknown };
type Act = ViewProps["act"];
type CellProp = Parameters<typeof Cell>[0]["prop"];

const fixRows = (s: ViewState, fix: (r: TableRow) => TableRow): ViewState => ({
  ...s,
  data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, rows: g.rows.map(fix), sub: g.sub?.map((x) => ({ ...x, rows: x.rows.map(fix) })) })) },
});

/** Many cells and titles of one table: one optimistic step, one setCells call. */
export function writeCells(t: T, act: Act, databaseId: string, cells: CellWrite[], titles: { rowId: string; title: string }[] = []) {
  if (!cells.length && !titles.length) return;
  const cellMap = new Map<string, Record<string, unknown>>();
  for (const c of cells) cellMap.set(c.rowId, { ...(cellMap.get(c.rowId) ?? {}), [c.propId]: c.value });
  const titleMap = new Map(titles.map((x) => [x.rowId, x.title]));
  return act(
    (s) =>
      fixRows(s, (r) => {
        const cp = cellMap.get(r.id);
        const nt = titleMap.get(r.id);
        return cp || nt !== undefined ? { ...r, ...(nt !== undefined ? { title: nt } : {}), ...(cp ? { props: { ...r.props, ...cp } } : {}) } : r;
      }),
    async () => {
      const r = await setCells(databaseId, { cells, titles }, true);
      if (!r.ok) return r;
      // The rest were saved (the view's reload brings them in); the view's act shows this as a toast.
      const n = r.data.rejected.length;
      if (n) return { ok: false as const, local: true, error: t("bulk.cellsFailed", { count: n, error: r.data.rejected[0].error }) };
      return r;
    },
  );
}

const linkId = (x: unknown) => (typeof x === "string" ? x : String((x as { id: unknown }).id));

/** Sets `prop` to `value` on every row. List types can Add (each row keeps its own items) or Replace. */
export function applyToRows(t: T, act: Act, databaseId: string, rows: Pick<TableRow, "id" | "props">[], prop: Prop, value: unknown, mode: BulkMode = "replace") {
  const out = bulkValues(rows.map((r) => ({ id: r.id, value: r.props[prop.id] ?? null })), value, mode);
  if (prop.type !== "relation") return writeCells(t, act, databaseId, out.map((x) => ({ rowId: x.rowId, propId: prop.id, value: x.value })));
  const by = new Map(out.map((x) => [x.rowId, x.value]));
  return act(
    (s) => fixRows(s, (r) => (by.has(r.id) ? { ...r, props: { ...r.props, [prop.id]: by.get(r.id) ?? [] } } : r)),
    async () => {
      // ponytail: links live in row_links, not setCells, so one setRelationLinks per row; add a batch action if bulk link edits get large.
      let last: Awaited<ReturnType<typeof setRelationLinks>> | null = null;
      for (const [rowId, v] of by) {
        last = await setRelationLinks(rowId, prop.id, (Array.isArray(v) ? v : []).map(linkId), true);
        if (!last.ok) return last;
      }
      for (const id of new Set([databaseId, prop.config?.relation?.databaseId])) if (id) tableChanged(id);
      return last ?? { ok: true as const };
    },
  );
}

/** Selected row ids, kept in display order and dropped when a row leaves the view. Escape clears (outside popovers). */
export function useRowSelection(order: string[]) {
  const [picked, setPicked] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const selected = useMemo(() => {
    const p = new Set(picked);
    return order.filter((id) => p.has(id));
  }, [order, picked]);
  const set = useMemo(() => new Set(selected), [selected]);
  const any = selected.length > 0;
  useEffect(() => {
    if (!any) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as Element | null)?.closest?.("[role=dialog], [role=menu], [data-radix-popper-content-wrapper]")) setPicked([]);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [any]);
  return {
    selected,
    has: (id: string) => set.has(id),
    pick: (id: string, how: "only" | "toggle" | "range") => {
      setPicked(nextSelection(order, selected, anchor.current, id, how));
      if (how !== "range") anchor.current = id;
    },
    setAll: (on: boolean) => setPicked(on ? order : []),
    /** Board and list: Cmd/Ctrl+A with focus in the view selects every card (the bulk bar shows); typing fields keep their own. */
    selectAllKeys: {
      onKeyDown: (e: React.KeyboardEvent) => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "a" || isTypingTarget(e.target) || !order.length) return;
        e.preventDefault();
        setPicked(order);
      },
    },
    clear: () => setPicked([]),
  };
}
export type RowSelection = ReturnType<typeof useRowSelection>;

/** Board and list cards: Cmd/Ctrl-click toggles a card, Shift-click selects a range; a plain click opens the row as before. */
export const selectOnClick = (sel: RowSelection, id: string, enabled: boolean) =>
  enabled
    ? {
        onClickCapture: (e: React.MouseEvent) => {
          if (!(e.metaKey || e.ctrlKey || e.shiftKey) || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          sel.pick(id, e.shiftKey ? "range" : "toggle");
        },
      }
    : {};

/** Right-click on a card (board, list; as Notion): a picked card keeps the picks, else it becomes the only pick; the bar's own actions then open at the pointer (BulkBar renders them). */
export function useCardMenu(sel: RowSelection, enabled: boolean) {
  const m = useMenuAt();
  const onMenu = (e: React.MouseEvent<HTMLElement>, id: string) => {
    if (!enabled || nativeMenuWanted(e)) return;
    if (!sel.has(id)) sel.pick(id, "only");
    m.open(e, undefined);
  };
  return { ...m, onMenu };
}

const bulkEditable = (p: Prop) => p.type !== "title" && (REGISTRY[p.type]?.editable || (p.type === "relation" && Boolean(p.config?.relation?.databaseId)));

/** Hands each Edit property change to the table's undo (TableView); before and after values of every row. */
type OnStep = (before: CellSnap, after: CellSnap) => void;

/** The selected rows with their bulk actions (duplicate, move to Trash); shared by the floating bar and the table action bar. */
export function useBulkRows(v: ViewProps, sel: RowSelection, onTrashed?: (ids: string[]) => void) {
  const rows = useMemo(() => {
    const all = new Map(v.state.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]).map((r) => [r.id, r]));
    return sel.selected.map((id) => all.get(id)).filter((r): r is TableRow => Boolean(r));
  }, [v.state.data.groups, sel.selected]);
  const ids = rows.map((r) => r.id);
  const duplicate = () =>
    v.act(
      (s) => s,
      async () => {
        for (const id of ids) {
          const r = await duplicatePage(id);
          if (!r.ok) return r;
        }
        tableChanged(v.databaseId);
        return { ok: true as const };
      },
    );
  const confirm = useTrashConfirm();
  const moving = useMoveRows((target) => {
    sel.clear();
    tableChanged(v.databaseId);
    tableChanged(target);
  });
  const move = () => void moving.open(ids, v.databaseId);
  const trash = () => void confirm.ask(ids, trashNow);
  const trashNow = (withSubItems: boolean) => {
    const gone = new Set(ids);
    sel.clear();
    void v.act(
      (s) => ({
        ...s,
        data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, count: g.count - g.rows.filter((r) => gone.has(r.id)).length, rows: g.rows.filter((r) => !gone.has(r.id)), sub: g.sub?.map((x) => ({ ...x, rows: x.rows.filter((r) => !gone.has(r.id)) })) })) },
      }),
      async () => {
        for (const id of ids) {
          const r = await trashPage(id, withSubItems);
          if (!r.ok) return r;
        }
        onTrashed?.(ids);
        tableChanged(v.databaseId);
        return { ok: true as const };
      },
    );
  };
  return { rows, duplicate, trash, move, dialogs: <>{confirm.dialog}{moving.dialog}</> };
}

/** The floating bar for 1+ selected rows (as Notion). Hidden for read-only viewers. */
export function BulkBar({ v, sel, onStep, onTrashed, menu }: { v: ViewProps; sel: RowSelection; onStep?: OnStep; onTrashed?: (ids: string[]) => void; menu?: ReturnType<typeof useCardMenu> }) {
  const t = useTranslations("databaseViews");
  const { rows, duplicate, trash, move, dialogs } = useBulkRows(v, sel, onTrashed);
  if (v.readOnly || !rows.length) return <>{dialogs}</>;
  return (
    <>
    {dialogs}
    {menu ? (
      <MenuAt at={menu.at} close={menu.close}>
        <DM.Item className={itemClass} onSelect={() => void duplicate()}>
          <IconCopy size={14} /> {t("bulk.duplicate")}
        </DM.Item>
        <DM.Item className={itemClass} onSelect={move}>
          <IconArrowUpRight size={14} /> {t("bulk.move")}
        </DM.Item>
        <DM.Item className={cx(itemClass, "text-danger-ink")} onSelect={trash}>
          <IconTrash size={14} /> {t("bulk.trash")}
        </DM.Item>
        <DM.Item className={itemClass} onSelect={sel.clear}>
          <IconClose size={14} /> {t("bulk.clearSelection")}
        </DM.Item>
      </MenuAt>
    ) : null}
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex justify-center px-3 md:bottom-6">
      <div role="toolbar" aria-label={t("bulk.toolbar", { count: rows.length })} className="pop-in pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-overlay p-1 shadow-lg">
        <span className="num px-2 text-sm font-medium whitespace-nowrap text-ink">{t("bulk.selected", { count: rows.length })}</span>
        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
        <EditProperty v={v} rows={rows} onStep={onStep} />
        <Button variant="ghost" size="sm" onClick={() => void duplicate()}>
          <IconCopy size={14} /> {t("bulk.duplicate")}
        </Button>
        <Button variant="ghost" size="sm" onClick={move}>
          <IconArrowUpRight size={14} /> {t("bulk.move")}
        </Button>
        <Button variant="ghost" size="sm" onClick={trash} className="text-danger-ink hover:bg-danger-soft hover:text-danger-ink">
          <IconTrash size={14} /> {t("bulk.trash")}
        </Button>
        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />
        <Button variant="ghost" size="sm" onClick={sel.clear} aria-label={t("bulk.clearSelection")} title={t("bulk.clearTip")}>
          <IconClose size={14} /> {t("bulk.clear")}
        </Button>
      </div>
    </div>
    </>
  );
}

function EditProperty({ v, rows, onStep }: { v: ViewProps; rows: TableRow[]; onStep?: OnStep }) {
  const t = useTranslations("databaseViews");
  const [open, setOpen] = useState(false);
  const [propId, setPropId] = useState<string | null>(null);
  const [mode, setMode] = useState<BulkMode>("add");
  const [draft, setDraft] = useState<unknown>(null);
  // The rows as they were when the property was picked, so Add is always "theirs + mine" (removing a chip undoes it).
  const [base, setBase] = useState<Pick<TableRow, "id" | "props">[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const prop = v.state.props.find((p) => p.id === propId) ?? null;
  const addable = prop ? canAdd(prop.type, prop.type === "person" ? prop.config?.person?.limit === 1 : prop.type === "relation" && prop.config?.relation?.limit === 1) : false;

  // Open the column's own editor straight away.
  useEffect(() => {
    if (!propId) return;
    const t = requestAnimationFrame(() => {
      const ctrl = box.current?.querySelector<HTMLElement>("input:not([type=checkbox]), button, input");
      ctrl?.focus();
      if (ctrl?.tagName === "BUTTON") ctrl.click();
    });
    return () => cancelAnimationFrame(t);
  }, [propId]);

  const apply = (value: unknown, m = mode) => {
    setDraft(value);
    if (!prop) return;
    const how = addable ? m : "replace";
    const after = bulkValues(base.map((r) => ({ id: r.id, value: r.props[prop.id] ?? null })), value, how);
    onStep?.({ cells: rows.map((r) => ({ rowId: r.id, propId: prop.id, value: r.props[prop.id] ?? null })), titles: [] }, { cells: after.map((x) => ({ rowId: x.rowId, propId: prop.id, value: x.value })), titles: [] });
    return applyToRows(t, v.act, v.databaseId, base, prop, value, how);
  };
  const choose = (p: Prop) => {
    setPropId(p.id);
    setDraft(null);
    setMode("add");
    setBase(rows.map((r) => ({ id: r.id, props: r.props })));
  };

  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setPropId(null))}>
      <RP.Trigger asChild>
        <Button variant="ghost" size="sm" className={chevTrigger}>
          <IconPencil size={14} /> {t("bulk.editProperty")} <IconChevronDown size={16} />
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content side="top" align="start" sideOffset={8} collisionPadding={12} className="pop-in z-50 flex w-72 flex-col gap-1 rounded-md bg-overlay p-1 text-base">
          {!prop ? (
            <div className="flex max-h-72 flex-col overflow-y-auto">
              <p className="px-2 pt-1 pb-1 text-xs font-medium text-ink-3">{t("bulk.setOn", { count: rows.length })}</p>
              {v.state.props.filter(bulkEditable).map((p) => {
                const Icon = TYPE_ICON[p.type as keyof typeof TYPE_ICON] ?? IconText;
                return (
                  <button key={p.id} type="button" className={typeItem} onClick={() => choose(p)}>
                    <Icon size={14} className="text-ink-3" /> <span className="truncate">{p.name}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1">
                <button type="button" aria-label={t("bulk.back")} onClick={() => setPropId(null)} className="grid size-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
                  <IconChevronLeft size={14} />
                </button>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{prop.name}</span>
                {addable ? (
                  <span role="radiogroup" aria-label={t("bulk.howToApply")} className="flex rounded-full bg-active p-0.5">
                    {(["add", "replace"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={mode === m}
                        onClick={() => (setMode(m), draft !== null && void apply(draft, m))}
                        className={cx("h-6 rounded-full px-2 text-xs font-medium transition-colors", mode === m ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
                      >
                        {m === "add" ? t("bulk.add") : t("bulk.replace")}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
              <div ref={box} className="rounded-sm border border-line-input">
                <Cell
                  prop={prop as CellProp}
                  value={draft}
                  people={v.people}
                  label={t("bulk.cellLabel", { name: prop.name, count: rows.length })}
                  row={prop.type === "relation" ? rows[0] : undefined}
                  onChange={(val) => void apply(val)}
                  onLinks={async (items) => void (await apply(items))}
                  onOptions={(options: PropOption[]) => v.act(v.mapProp(prop.id, (p) => ({ ...p, options })), () => updateProp(prop.id, { options }))}
                />
              </div>
              <p className="px-1 text-xs text-ink-3">
                {rows.length === 1
                  ? addable && mode === "add" ? t("bulk.addsOne") : t("bulk.setsOne")
                  : addable && mode === "add" ? t("bulk.addsMany", { count: rows.length }) : t("bulk.setsMany", { count: rows.length })}
              </p>
            </>
          )}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
