"use client";

/*
 * 7.2 row peek (PBS-7.2.1 `row_open_mode`, workspace-plan 3A): a table row opened over its view, in a side sheet
 * or a centred dialog, with the row page's title, properties and editor. Escape, the backdrop or × closes it;
 * ↑/↓ (or j/k) step to the previous/next row of the view; the bar switches side peek / centre; "Open as page" goes to the full page. Property edits go through RowProps (setCell), whose refresh re-runs the
 * view behind; the title goes through `onTitle`, the view's optimistic edit.
 */
import { useTranslations } from "next-intl";
import { PageFollow } from "@/components/page-tools/PageFollow";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { getEditorDirectory } from "@/server/editor-actions";
import { getPageLock, updatePageOptions } from "@/server/page-tools";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import type { Level } from "@/lib/access";
import { Button } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconCalendar, IconChevronDown, IconChevronUp, IconLock } from "@/components/ui/icons";
import { RepeatMenu } from "./RepeatMenu";
import { RowProps } from "./RowProps";
import { titleEditable } from "@/lib/title";
import { TitleInput, type Person } from "./cells";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; readOnly?: boolean; level?: Level }>;

/** The editor's collab cursor shows my name; fetched once per tab, the first time a peek opens. */
let myName: Promise<string> | null = null;
function useMyName() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    myName ??= getEditorDirectory().then((d) => d.me.name, () => "");
    let live = true;
    void myName.then((n) => live && setName(n));
    return () => void (live = false);
  }, []);
  return name;
}

/** The row page's own lock. Unknown (null) until read, so the body is never editable first and locked after. */
function useRowLock(rowId: string) {
  const [lock, setLock] = useState<{ id: string; locked: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => void getPageLock(rowId).then((r) => live && setLock({ id: rowId, locked: r.ok ? r.data : true }), () => {});
    read();
    window.addEventListener("focus", read); // locked or unlocked in another tab meanwhile
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [rowId]);
  return [lock?.id === rowId ? lock.locked : null, (locked: boolean) => setLock({ id: rowId, locked })] as const;
}

export function RowPeek({
  row,
  props,
  people,
  mode,
  readOnly,
  onTitle,
  onClose,
  rows,
  total,
  onNav,
  onMode,
  addProp,
  onHideProp,
  onChangeDate,
}: {
  row: TableRow;
  props: Prop[];
  people: Person[];
  mode: "side" | "center";
  readOnly: boolean;
  onTitle: (title: string) => void;
  onClose: () => void;
  /** The view's rows in order: ↑/↓ (or the arrows in the bar) step through them without closing the peek. */
  rows?: TableRow[];
  /** The table's real row count (rows holds only what is loaded); shown after "of". */
  total?: number;
  onNav?: (row: TableRow) => void;
  onMode?: (mode: "side" | "center") => void;
  /** "Add a property": the column picker (TableView's AddColumn), shown when the schema isn't locked. */
  addProp?: ReactNode;
  /** "Hide in this view" on a property's label menu: hides it from the view this row was opened from. */
  onHideProp?: (propId: string) => void;
  /** 7.4 Calendar: the one "Change date" button, the keyboard and phone path for a drag. Only passed when the person may change the row's date. */
  onChangeDate?: () => void;
}) {
  const t = useTranslations("database.rowPeek");
  const name = useMyName();
  const tp = useTranslations("page.view");
  const [locked, setLocked] = useRowLock(row.id);
  const { status, show } = useUndo();
  const Shell = mode === "center" ? Dialog : Sheet;
  const at = rows?.findIndex((r) => r.id === row.id) ?? -1;
  const prev = at > 0 ? rows![at - 1] : null;
  const next = at >= 0 && at < rows!.length - 1 ? rows![at + 1] : null;
  useEffect(() => {
    if (!onNav) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      // Typing in the title, a cell editor or the page body keeps its own arrow keys.
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='listbox'], [role='menu']")) return;
      const to = e.key === "ArrowUp" || e.key === "k" ? prev : e.key === "ArrowDown" || e.key === "j" ? next : null;
      if (!to) return;
      e.preventDefault();
      onNav(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNav, prev, next]);
  const bar = "grid size-7 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent";
  return (
    <Shell
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-1 pr-8 text-sm font-normal">
          {onNav && rows ? (
            <>
              <button type="button" className={bar} disabled={!prev} onClick={() => prev && onNav(prev)} aria-label={t("previousRow")} title={t("previousRowKey")}>
                <IconChevronUp size={15} />
              </button>
              <button type="button" className={bar} disabled={!next} onClick={() => next && onNav(next)} aria-label={t("nextRow")} title={t("nextRowKey")}>
                <IconChevronDown size={15} />
              </button>
              <span className="mr-1 text-xs text-ink-4 tabular-nums">
                {t("position", { at: String(at + 1), total: String(Math.max(total ?? 0, rows.length)) })}
              </span>
            </>
          ) : null}
          <Link href={`/p/${row.id}`} className="flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <IconArrowUpRight size={14} /> {t("openAsPage")}
          </Link>
          <PageFollow key={row.id} pageId={row.id} notify={show} />
          {onChangeDate ? (
            <button type="button" onClick={onChangeDate} className="flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-ink-3 transition-colors hover:bg-hover hover:text-ink">
              <IconCalendar size={14} /> {t("changeDate")}
            </button>
          ) : null}
          {onMode ? (
            <span role="radiogroup" aria-label={t("openRowsIn")} className="ml-auto flex items-center rounded-sm border border-line p-0.5 max-sm:hidden">
              {(["side", "center"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => onMode(m)}
                  className={cx("h-6 rounded-xs px-2 text-xs transition-colors", mode === m ? "bg-hover font-medium text-ink" : "text-ink-3 hover:text-ink")}
                >
                  {m === "side" ? t("side") : t("centre")}
                </button>
              ))}
            </span>
          ) : null}
        </span>
      }
      // Phones: full screen either way, so the row reads like a page.
      className={cx(mode === "center" ? "max-w-3xl! sm:min-h-[min(640px,85dvh)]" : "sm:inset-y-0! sm:right-0! sm:w-[min(760px,92vw)] sm:rounded-r-none!", "max-sm:h-dvh max-sm:max-h-dvh! max-sm:rounded-none max-sm:border-t-0 max-sm:pt-[max(20px,env(safe-area-inset-top))]")}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          {row.iconEmoji ? <span className="text-3xl leading-none">{row.iconEmoji}</span> : null}
          <TitleInput
            value={row.title}
            readOnly={readOnly || locked !== false || !titleEditable(props)}
            onCommit={onTitle}
            mentionRow={row.id}
            aria-label={t("rowTitle")}
            // A long title ends in an ellipsis; hovering shows all of it.
            title={titleEditable(props) ? row.title || undefined : t("titleFrom", { title: row.title })}
            className="h-11 w-full min-w-0 truncate bg-transparent text-2xl font-bold text-ink outline-none placeholder:text-ink-4 min-[640px]:text-3xl"
          />
          {locked && !readOnly ? (
            <Button
              variant="ghost"
              size="sm"
              className="shrink-0 pointer-coarse:min-h-11"
              icon={<IconLock size={14} />}
              title={tp("unlockHint")}
              onClick={() => {
                setLocked(false);
                void updatePageOptions(row.id, { locked: false }).then((r) => {
                  if (!r.ok) (setLocked(true), show(r.error));
                });
              }}
            >
              {tp("locked")}
            </Button>
          ) : null}
          <RepeatMenu key={row.id} rowId={row.id} />
        </div>
        {/* The database link above the list leads back to the table this peek sits on, so it's dropped here. */}
        <div inert={readOnly || undefined} className="[&_section>a]:hidden">
          <RowProps key={row.id} rowId={row.id} database={{ id: "", title: "" }} props={props} values={row.props} people={people} computed={row.computed} meta={row.meta} footer={readOnly ? null : addProp} canEditSchema={!readOnly && Boolean(addProp)} onHide={onHideProp} />
        </div>
        {name !== null && locked !== null ? (
          // As the full page: a locked body is read-only and inert.
          <div inert={locked || undefined} className={cx(locked && "[&_.bn-formatting-toolbar]:hidden [&_.bn-side-menu]:hidden")}>
            <Editor key={row.id} pageId={row.id} userName={name} readOnly={readOnly || locked} level={readOnly ? "view" : "edit"} />
          </div>
        ) : null}
        <UndoStatus status={status} toast />
      </div>
    </Shell>
  );
}
