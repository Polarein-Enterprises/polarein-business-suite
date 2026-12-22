"use client";

/*
 * Right-click a tag (a Select / Multi-select / Status option) to change it where it sits: rename, colour, delete, and
 * "Edit options" for the whole list. The change goes through the cell's own onOptions, so it saves like any option edit.
 */
import { useTranslations } from "next-intl";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { Popover as RP } from "radix-ui";
import type { PropOption } from "@/lib/props/types";
import { OPTION_COLORS, TAG_BG, TAG_INK, type AnyProp } from "@/lib/props/registry";
import { IconPencil, IconTrash } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
// Lazy: PropEditor → cell-registry → cells → OptionMenu would be an import cycle.
const PropEditor = lazy(() => import("./PropEditor").then((m) => ({ default: m.PropEditor })));
import { CreatedBy, useLibrary } from "./option-library";
import { popClass, typeItem, dangerItem } from "./toolbar/styles";

export function OptionMenu({ prop, option, onOptions, children }: { prop: AnyProp; option: PropOption; onOptions?: (o: PropOption[]) => Promise<unknown>; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(option.name);
  const [editing, setEditing] = useState(false);
  const t = useTranslations("database.optionMenu");
  const { names } = useLibrary(open);
  if (!onOptions) return <>{children}</>;
  const put = (patch: Partial<PropOption>) => void onOptions(prop.options.map((o) => (o.id === option.id ? { ...o, ...patch } : o)));
  const commit = () => name.trim() && name.trim() !== option.name && put({ name: name.trim() });
  return (
    <>
      <RP.Root open={open} onOpenChange={(o) => (!o && commit(), setOpen(o))}>
        <RP.Anchor asChild>
          <span
            className="inline-flex min-w-0"
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setName(option.name);
              setOpen(true);
            }}
          >
            {children}
          </span>
        </RP.Anchor>
        <RP.Portal>
          <RP.Content align="start" sideOffset={4} collisionPadding={12} className={cx(popClass, "w-72!")} onClick={(e) => e.stopPropagation()}>
            <CreatedBy option={option} names={names} />
            <input
              autoFocus
              value={name}
              maxLength={100}
              aria-label={t("name")}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (commit(), setOpen(false));
              }}
              className="mb-2 h-8 w-full rounded-sm border border-line-input bg-transparent px-2 text-base text-ink outline-none"
            />
            <div role="radiogroup" aria-label={t("colour")} className="mb-2 flex flex-wrap gap-1.5 px-1">
              {OPTION_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={option.color === c}
                  aria-label={t(`color.${c}`)}
                  onClick={() => put({ color: c })}
                  className={cx("size-6 rounded-full outline-offset-2 hover:scale-110", option.color === c && "outline-2 outline-(--accent-mark)")}
                  style={{ background: TAG_BG[c], boxShadow: `inset 0 0 0 1.5px ${TAG_INK[c]}` }}
                />
              ))}
            </div>
            <button type="button" className={typeItem} onClick={() => (commit(), setOpen(false), setEditing(true))}>
              <IconPencil size={14} /> {t("editOptions")}
            </button>
            <button type="button" className={dangerItem} onClick={() => (setOpen(false), void onOptions(prop.options.filter((o) => o.id !== option.id)))}>
              <IconTrash size={14} /> {t("delete")}
            </button>
          </RP.Content>
        </RP.Portal>
      </RP.Root>
      {editing ? <Suspense fallback={null}><PropEditor prop={prop} open onOpenChange={(o) => !o && setEditing(false)} /></Suspense> : null}
    </>
  );
}
