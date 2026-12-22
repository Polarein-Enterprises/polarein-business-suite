"use client";

/*
 * PBS-7.2 table action bar: one quiet row above the column headers (full page and inline). It shows what the
 * selection can do (a column, rows, a cell) or, with nothing selected, table-level actions. It only renders the
 * buttons it is given; every handler is the one the menus already use. Buttons that don't fit fold into a ⋯ menu.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { IconMore } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import { itemClass, menuClass } from "../AddMenu";

export type BarAction = { id: string; label: string; icon: ReactNode; shortcut?: string; onClick: () => void; danger?: boolean; on?: boolean };

const btn = "flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 text-sm whitespace-nowrap transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark)";

export function TableActionBar({ scope, actions }: { scope: string; actions: BarAction[] }) {
  const t = useTranslations("databaseViews");
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(1000);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // ponytail: button widths are estimated (label vs icon-only), not measured; measure each if labels get long.
  const compact = w < 560;
  const room = Math.max(0, w - (compact ? 90 : 170) - 36);
  const fit = Math.floor(room / (compact ? 32 : 120));
  const shown = fit >= actions.length ? actions : actions.slice(0, Math.max(0, fit));
  const folded = actions.slice(shown.length);
  return (
    <div ref={box} role="toolbar" aria-label={t("actionBar.label")} className="flex h-8 items-center gap-0.5 overflow-hidden border-b border-line bg-canvas px-1.5 text-ink-3">
      <span className="num mr-1 max-w-[40%] shrink-0 truncate px-1 text-xs font-medium text-ink-3 max-[559px]:max-w-28">{scope}</span>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-line" />
      {shown.map((a) => (
        <Tooltip key={a.id} content={a.label} shortcut={a.shortcut}>
          <button type="button" aria-label={a.label} aria-pressed={a.on} onClick={a.onClick} className={cx(btn, a.danger ? "text-danger-ink hover:bg-danger-soft hover:text-danger-ink" : a.on ? "bg-accent-soft text-accent-text" : "text-ink-2", compact && "px-1.5")}>
            {a.icon}
            {compact ? null : <span>{a.label}</span>}
          </button>
        </Tooltip>
      ))}
      {folded.length ? (
        <DM.Root modal={false}>
          <DM.Trigger aria-label={t("actionBar.more")} className={cx(btn, "text-ink-2 data-[state=open]:bg-hover")}>
            <IconMore size={15} />
          </DM.Trigger>
          <DM.Portal>
            <DM.Content align="end" sideOffset={4} collisionPadding={12} className={cx(menuClass, "max-h-80 overflow-auto")}>
              <BarItems actions={folded} />
            </DM.Content>
          </DM.Portal>
        </DM.Root>
      ) : null}
    </div>
  );
}

/** The actions as menu items: the bar's ⋯ fold and the table's right-click menu. */
export function BarItems({ actions }: { actions: BarAction[] }) {
  return actions.map((a) => (
    <DM.Item key={a.id} className={cx(itemClass, a.danger && "text-danger-ink")} onSelect={a.onClick}>
      {a.icon} <span className="flex-1">{a.label}</span>
      {a.shortcut ? <span className="text-xs text-ink-3">{a.shortcut}</span> : null}
    </DM.Item>
  ));
}
