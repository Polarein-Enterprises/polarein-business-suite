"use client";

/*
 * Tables inside table cells:
 * - the "/" menu of a Title or Text cell (useSlash): commands for the row, nothing is typed into the cell;
 * - the Sub-table cell ("▦ 3 items" and a progress bar) and the nested table that opens under its row (SubtableExpand).
 * TableView provides CellCommands; a cell outside a table view (a row page's property list) has none and no "/" menu.
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useRouter } from "next/navigation";
import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPage } from "@/server/actions";
import { ensureRowTable } from "@/server/subtable-actions";
import { tableChanged, CHANGED_EVENT } from "@/components/editor/components/data";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconChevronDown, IconDocument, IconPencil, IconPlus, IconTable, IconText } from "@/components/ui/icons";
import type { AnyProp, AnyRow } from "@/lib/props/registry";
import type { SubtableValue } from "@/lib/subtable";
// Lazy: EmbeddedDatabaseView renders TableView, which renders cells, which import this file.
const EmbeddedDatabaseView = lazy(() => import("./EmbeddedDatabaseView").then((m) => ({ default: m.EmbeddedDatabaseView })));

/** What a table view lets its cells do beyond editing their own value. */
export type CellCommands = {
  databaseId: string;
  /** False in Present mode or without edit access: no commands that change anything. */
  editable: boolean;
  schemaLocked: boolean;
  hasSubtable: boolean;
  openRow: (rowId: string) => void;
  turnInto: (propId: string) => void;
  addColumn: () => void;
  addSubtableColumn: () => Promise<void>;
  say: (text: string) => void;
  /** Sub-table cells open under their row: key `rowId:propId`, value the table's id once known. */
  opened: Record<string, string>;
  toggle: (rowId: string, propId: string, db?: string) => void;
};
export const CellCommandsContext = createContext<CellCommands | null>(null);

type Item = { id: string; label: string; hint?: string; icon: ReactNode; run: () => void | Promise<void> };
type Step = { header?: string; items: Item[] };

/** "/" as the first character of a Title or Text cell: a menu of commands for the row. Returns handlers for the input and the menu to render. */
export function useSlash(a: { rowId?: string; propId?: string; readOnly?: boolean; inputRef: RefObject<HTMLInputElement | null>; reset: () => void }) {
  const cmds = useContext(CellCommandsContext);
  const router = useRouter();
  const tr = useTranslations("database.subtable");
  const [step, setStep] = useState<Step | null>(null);
  const [at, setAt] = useState(0);
  const rowId = a.rowId;
  const on = Boolean(cmds && rowId && a.propId && !a.readOnly);
  const close = () => setStep(null);

  const tableInRow = async () => {
    if (!cmds || !rowId) return;
    cmds.say(tr("adding"));
    const r = await ensureRowTable({ rowId });
    if (!r.ok) return cmds.say(r.error);
    tableChanged(cmds.databaseId);
    if (cmds.hasSubtable) return cmds.say(r.data.placed ? tr("added") : tr("addedUnreachable"));
    setAt(0);
    setStep({
      header: tr("addedAsk"),
      items: [
        { id: "col", label: tr("addColumn"), hint: tr("addColumnHint"), icon: <IconTable size={14} />, run: () => cmds.addSubtableColumn() },
        { id: "no", label: tr("notNow"), icon: <IconText size={14} />, run: () => undefined },
      ],
    });
  };
  const root = (): Item[] =>
    !cmds
      ? []
      : [
          ...(cmds.editable ? [{ id: "table", label: tr("tableInRow"), hint: tr("tableInRowHint"), icon: <IconTable size={14} />, run: tableInRow }] : []),
          ...(cmds.editable
            ? [
                {
                  id: "page",
                  label: tr("subPage"),
                  icon: <IconDocument size={14} />,
                  run: async () => {
                    const r = await createPage({ parentId: rowId });
                    if (r.ok) router.push(`/p/${r.data}`);
                    else cmds.say(r.error);
                  },
                },
              ]
            : []),
          { id: "open", label: tr("openRow"), icon: <IconArrowUpRight size={14} />, run: () => cmds.openRow(rowId!) },
          ...(cmds.schemaLocked ? [] : [{ id: "turn", label: tr("turnInto"), hint: tr("turnIntoHint"), icon: <IconPencil size={14} />, run: () => cmds.turnInto(a.propId!) }, { id: "add", label: tr("addColumnMore"), icon: <IconPlus size={14} />, run: () => cmds.addColumn() }]),
        ];

  const pick = (it: Item) => {
    a.reset(); // nothing goes into the cell
    close();
    void it.run();
  };
  return {
    /** The input's value changed: a "/" that starts the cell opens the menu; anything else closes it (the text stays). */
    change(next: string, prev: string) {
      if (!on) return;
      if (next === "/" && prev !== "/") (setAt(0), setStep({ items: root() }));
      else if (step) close();
    },
    /** True when the key was the menu's. */
    key(e: KeyboardEvent) {
      if (!step) return false;
      const n = step.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((x) => (x + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
      else if (e.key === "Enter" && n) pick(step.items[at]);
      else if (e.key === "Escape") close();
      else return false;
      e.stopPropagation(); // the grid would leave the cell on Escape
      return true;
    },
    menu: step ? (
      <SlashMenu anchor={a.inputRef} step={step} at={at} onHover={setAt} onPick={pick} onClose={close} />
    ) : null,
    close,
  };
}

function SlashMenu({ anchor, step, at, onHover, onPick, onClose }: { anchor: RefObject<HTMLInputElement | null>; step: Step; at: number; onHover: (i: number) => void; onPick: (i: Item) => void; onClose: () => void }) {
  const t = useTranslations("database.subtable");
  return (
    <RP.Root open onOpenChange={(o) => !o && onClose()}>
      <RP.Anchor virtualRef={anchor as RefObject<HTMLElement>} />
      <RP.Portal>
        <RP.Content align="start" sideOffset={4} collisionPadding={12} onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()} className="pop-in z-50 flex w-72 flex-col rounded-md bg-overlay p-1">
          {step.header ? <p className="px-2 py-1.5 text-sm text-ink-2">{step.header}</p> : null}
          <div role="listbox" aria-label={t("commands")} className="flex flex-col">
            {step.items.map((it, i) => (
              <button
                key={it.id}
                type="button"
                role="option"
                aria-selected={i === at}
                onMouseDown={(e) => e.preventDefault()} // the cell keeps focus
                onMouseEnter={() => onHover(i)}
                onClick={() => onPick(it)}
                className={cx("flex min-h-8 items-center gap-2 rounded-sm px-2 py-1 text-left text-base text-ink", i === at && "bg-hover")}
              >
                <span className="text-ink-3">{it.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{it.label}</span>
                  {it.hint ? <span className="block truncate text-xs text-ink-3">{it.hint}</span> : null}
                </span>
              </button>
            ))}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** "▦ 3 items" with a tiny progress bar when the table has a Checkbox or Status; click opens it under the row, Cmd-click opens the row's page at the table. */
export function SubtableCell({ prop, row, label }: { prop: AnyProp; row?: AnyRow; label: string }) {
  const cmds = useContext(CellCommandsContext);
  const [busy, setBusy] = useState(false);
  const t = useTranslations("database.subtable");
  const v = row?.computed?.[prop.id] as SubtableValue | undefined;
  const key = row ? `${row.id}:${prop.id}` : "";
  const open = Boolean(cmds && key in cmds.opened);
  const click = async (e: React.MouseEvent) => {
    if (!row || !cmds) return;
    if (e.metaKey || e.ctrlKey) {
      if (v) window.open(`/p/${row.id}#db-${v.db}`, "_blank");
      return;
    }
    if (v || key in cmds.opened) return cmds.toggle(row.id, prop.id);
    if (!cmds.editable || busy) return;
    setBusy(true);
    const r = await ensureRowTable({ rowId: row.id, propId: prop.id });
    setBusy(false);
    if (!r.ok) return cmds.say(r.error);
    tableChanged(cmds.databaseId);
    cmds.toggle(row.id, prop.id, r.data.databaseId);
  };
  if (!v && !cmds?.editable) return <span className="flex h-9 items-center px-2 text-ink-4">—</span>;
  const pct = v && v.total ? Math.round((v.done / v.total) * 100) : null;
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={open}
      onClick={click}
      title={v ? t("openHint") : t("addHint")}
      className="flex h-9 w-full min-w-0 items-center gap-2 px-2 text-left text-ink-2 outline-none hover:bg-hover focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)"
    >
      <IconChevronDown size={12} className={cx("shrink-0 text-ink-3 transition-transform", !open && "-rotate-90")} />
      {v ? (
        <>
          <span className="num truncate">
            ▦ {t("items", { count: v.n })}
          </span>
          {pct !== null ? (
            <span role="progressbar" aria-label={t("done", { done: String(v.done), total: String(v.total) })} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} title={t("done", { done: String(v.done), total: String(v.total) })} className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-line">
              <span className="block h-full rounded-full bg-(--accent-mark)" style={{ width: `${pct}%` }} />
            </span>
          ) : null}
        </>
      ) : (
        <span className="truncate text-ink-3">▦ {busy ? t("addingShort") : t("addTable")}</span>
      )}
    </button>
  );
}

/** The row's table, open under its row. Its changes refresh the count in the cell (`onChanged`). */
export function SubtableExpand({ databaseId, title, onClose, onChanged }: { databaseId: string; title: string; onClose: () => void; onChanged: () => void }) {
  const timer = useRef<number | undefined>(undefined);
  const t = useTranslations("database.subtable");
  const cb = useRef(onChanged);
  useEffect(() => void (cb.current = onChanged));
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent).detail !== databaseId) return;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => cb.current(), 400);
    };
    window.addEventListener(CHANGED_EVENT, h);
    return () => (window.removeEventListener(CHANGED_EVENT, h), window.clearTimeout(timer.current));
  }, [databaseId]);
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation(); // the outer grid's keys and paste are not for this table
  return (
    <div data-sub onKeyDown={stop} onPaste={stop} className="sticky left-0 my-1 ml-7 w-[min(calc(100%-2rem),56rem)] rounded-md border border-line bg-surface p-2">
      <div className="mb-1 flex items-center justify-between gap-2 px-1">
        <span className="truncate text-sm font-medium text-ink-2">{title}</span>
        <button type="button" onClick={onClose} className="rounded-xs px-1.5 py-0.5 text-xs text-ink-3 hover:bg-hover hover:text-ink">
          {t("collapse")}
        </button>
      </div>
      <Suspense fallback={<p className="px-1 py-2 text-sm text-ink-3">{t("loading")}</p>}>
        <EmbeddedDatabaseView databaseId={databaseId} viewId="" compact />
      </Suspense>
    </div>
  );
}
