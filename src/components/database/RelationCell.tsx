"use client";

/*
 * 7.2 relation cell (TB-5, package 3C): renders linked rows as clickable chips (or "Restricted row" when the
 * viewer lacks access to the target), and opens a popover picker searching the target table via
 * `searchRelationTargets`. Writes go through `setRelationLinks` (updating `row_links` on both sides).
 */
import { OpenBlockersBadge, useOpenBlockers } from "./more/BlockerWarning";
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { searchRelationTargets, setRelationLinks } from "@/server/relation-actions";
import type { LinkItem } from "@/server/relations";
import type { AnyProp } from "@/lib/props/registry";
import { cx } from "@/components/ui/cx";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { IconCheck, IconPlus } from "@/components/ui/icons";

type TargetOption = { id: string; title: string; iconEmoji: string | null };

export function normalizeLinks(value: unknown): LinkItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((x): LinkItem | null => {
      if (typeof x === "string") return { id: x, title: x };
      if (x && typeof x === "object" && "id" in x && typeof (x as { id: unknown }).id === "string") {
        const o = x as { id: string; title?: unknown; restricted?: unknown };
        return { id: o.id, title: typeof o.title === "string" ? o.title : "Untitled", ...(o.restricted ? { restricted: true } : {}) };
      }
      return null;
    })
    .filter((x): x is LinkItem => Boolean(x));
}

/** Esc from a cell picker inside a table grid puts focus back on the grid, so the arrow keys keep moving the cell. */
export function useGridReturn() {
  const trigger = useRef<HTMLButtonElement>(null);
  const escaped = useRef(false);
  return {
    trigger,
    onEscapeKeyDown: () => void (escaped.current = true),
    onCloseAutoFocus: (e: Event) => {
      const grid = escaped.current ? trigger.current?.closest<HTMLElement>("[data-grid]") : null;
      escaped.current = false;
      if (!grid) return;
      e.preventDefault();
      grid.focus({ preventScroll: true });
    },
  };
}

export function RelationDisplay({ value }: { value: unknown }) {
  const items = normalizeLinks(value);
  if (!items.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {items.map((item) =>
        item.restricted ? (
          <span key={item.id} className="inline-flex h-5 max-w-40 shrink-0 items-center rounded-xs bg-hover px-1.5 text-sm text-ink-3">
            <span className="truncate">Restricted row</span>
          </span>
        ) : (
          <Link
            key={item.id}
            href={`/p/${item.id}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-xs bg-hover px-1.5 text-sm font-medium text-ink-2 underline-offset-2 transition-colors hover:bg-active hover:text-ink hover:underline"
          >
            <span className="truncate">{item.title || "Untitled"}</span>
          </Link>
        ),
      )}
    </span>
  );
}

/** The empty-query target list, fetched when the pointer reaches a cell so the picker opens with options; reused for 5 s. */
const warm = new Map<string, { at: number; p: ReturnType<typeof searchRelationTargets> }>();
function emptyTargets(id: string) {
  const hit = warm.get(id);
  if (hit && Date.now() - hit.at < 5000) return hit.p;
  const p = searchRelationTargets(id, "");
  warm.set(id, { at: Date.now(), p });
  p.catch(() => warm.delete(id));
  return p;
}

export function RelationCell({
  prop,
  value,
  rowId,
  label,
  onLinks,
}: {
  prop: AnyProp;
  value: unknown;
  rowId?: string;
  label: string;
  /** A view's write path (act + mapRow, M6): saves the links and merges the recomputed rows. */
  onLinks?: (items: LinkItem[]) => Promise<void>;
}) {
  const targetDbId = prop.config?.relation?.databaseId;
  const limitOne = prop.config?.relation?.limit === 1;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [options, setOptions] = useState<TargetOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<LinkItem[] | null>(null);
  const [, start] = useTransition();
  const toast = useUndo(6000);
  const back = useGridReturn();

  useEffect(() => setDraft(null), [value]);
  const current = draft ?? normalizeLinks(value);
  const selectedIds = new Set(current.map((c) => c.id));
  const stillBlocked = useOpenBlockers(prop.config?.relation?.blockedBy, current.map((c) => c.id));

  useEffect(() => {
    if (!open || !targetDbId) return;
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      (q ? searchRelationTargets(targetDbId, q) : emptyTargets(targetDbId))
        .then((rows) => live && setOptions(rows))
        .catch(() => live && setOptions([]))
        .finally(() => live && setLoading(false));
    }, q ? 120 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, targetDbId, q]);

  if (!targetDbId || !rowId) {
    return (
      <span className="flex h-9 items-center px-2 text-sm text-ink-3">
        {targetDbId ? <RelationDisplay value={value} /> : "Configure relation"}
      </span>
    );
  }

  const toggle = (opt: TargetOption) => {
    const exists = selectedIds.has(opt.id);
    const next: LinkItem[] = exists
      ? current.filter((c) => c.id !== opt.id)
      : limitOne
        ? [{ id: opt.id, title: opt.title || "Untitled" }]
        : [...current, { id: opt.id, title: opt.title || "Untitled" }];

    setDraft(next);
    if (limitOne && !exists) setOpen(false);
    if (onLinks) return void onLinks(next);
    start(async () => {
      const r = await setRelationLinks(
        rowId,
        prop.id,
        next.map((n) => n.id),
      );
      if (!r.ok) {
        setDraft(null);
        toast.show(r.error);
      }
    });
  };

  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setQ(""))}>
      <RP.Trigger
        ref={back.trigger}
        aria-label={label}
        onPointerEnter={() => void emptyTargets(targetDbId).catch(() => {})}
        className="flex h-9 w-full min-w-0 items-center gap-1 overflow-hidden px-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:rounded-sm data-[state=open]:outline-1 data-[state=open]:-outline-offset-1 data-[state=open]:outline-(--accent-mark)"
      >
        {current.length ? (
          <>
            <RelationDisplay value={current} />
            {stillBlocked ? <OpenBlockersBadge n={stillBlocked} /> : null}
          </>
        ) : (
          <span className="flex items-center gap-1 text-sm text-ink-3 opacity-0 group-hover:opacity-100">
            <IconPlus size={12} /> Link
          </span>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} onEscapeKeyDown={back.onEscapeKeyDown} onCloseAutoFocus={back.onCloseAutoFocus} className="pop-in z-50 flex w-64 flex-col rounded-md bg-overlay p-1">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            // Same close rules as the other pickers (cells.tsx PickSearch): Enter on empty or Tab closes, Backspace on empty unlinks the last row.
            onKeyDown={(e) => {
              const last = current[current.length - 1];
              if (e.key === "Enter") {
                e.preventDefault();
                if (!q.trim()) setOpen(false);
                else if (options[0]) toggle(options[0]);
                setQ("");
              } else if (e.key === "Backspace" && !q && last) {
                e.preventDefault();
                toggle({ id: last.id, title: last.title, iconEmoji: null });
              } else if (e.key === "Tab") setOpen(false);
            }}
            placeholder="Search rows…"
            aria-label="Search related rows"
            className="mb-1 h-8 w-full border-b border-line bg-transparent px-2 text-base text-ink outline-none placeholder:text-ink-4"
          />
          <div className="flex max-h-64 flex-col overflow-y-auto">
            {options.map((opt) => {
              const on = selectedIds.has(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(opt)}
                  className={cx(
                    "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-base text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark)",
                  )}
                >
                  <span className="flex-1 truncate">
                    {opt.iconEmoji ? `${opt.iconEmoji} ` : ""}
                    {opt.title || "Untitled"}
                  </span>
                  {on ? <IconCheck size={14} className="text-accent-text" /> : null}
                </button>
              );
            })}
            {loading && !options.length ? <p className="px-2 py-1.5 text-sm text-ink-3">Loading…</p> : null}
            {!loading && !options.length ? <p className="px-2 py-1.5 text-sm text-ink-3">No rows match.</p> : null}
          </div>
        </RP.Content>
      </RP.Portal>
      {toast.status ? <UndoStatus status={toast.status} toast /> : null}
    </RP.Root>
  );
}
