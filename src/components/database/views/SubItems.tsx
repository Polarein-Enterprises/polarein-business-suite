"use client";

/*
 * TB-17 sub-items on a row of a table or list view. The grip is the one entry point: drag it onto another row (mouse, long
 * press, or Space with the arrows) to nest this row under it, or open it for "Make sub-item of" and "Move out". The server
 * refuses loops, rows of another table and a chain over 5 levels (src/server/relations.ts).
 */
import { useDraggable } from "@dnd-kit/core";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { tableChanged } from "@/components/editor/components/data";
import { DragCard, handles, noNativeDrag, useDropTarget, type DragData } from "@/components/dnd/DndProvider";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconGrip } from "@/components/ui/icons";
import { parentRef, wouldLoop } from "@/lib/views/sub-items";
import { searchRelationTargets, setRelationLinks } from "@/server/relation-actions";
import type { TableRow } from "@/server/views";
import type { ViewProps } from "../DatabaseView";

type Parent = { id: string; title: string };
const scopeOf = (databaseId: string) => `nest:${databaseId}`;
const item = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover max-sm:min-h-11";

/** The write behind the drop and both menu actions. */
export function useNesting(v: ViewProps, parentPropId: string | undefined, say: (text: string) => void) {
  const t = useTranslations("databaseViews.subItems");
  const rows = () => v.state.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]);
  const setParent = useCallback(
    (childId: string, parent: Parent | null) => {
      if (!parentPropId || v.readOnly) return;
      const all = rows();
      if (parent && wouldLoop(all, parentPropId, childId, parent.id)) return say(t("insideItself"));
      const child = all.find((r) => r.id === childId);
      if (child && (parentRef(child, parentPropId)?.id ?? null) === (parent?.id ?? null)) return;
      void v.act(v.mapRow(childId, (r) => ({ ...r, props: { ...r.props, [parentPropId]: parent ? [parent] : [] } })), async () => {
        const res = await setRelationLinks(childId, parentPropId, parent ? [parent.id] : [], true);
        if (res.ok) tableChanged(v.databaseId);
        return res;
      });
    },
    [v, parentPropId, say, t], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return parentPropId && !v.readOnly ? { parentPropId, databaseId: v.databaseId, setParent } : null;
}
export type Nesting = NonNullable<ReturnType<typeof useNesting>>;

/** A row (tr or li) that another row can be dropped on. */
export function NestRow({ as: Tag, nest, row, className, children, ...rest }: { as: "tr" | "li"; nest: Nesting | null; row: TableRow } & React.HTMLAttributes<HTMLElement> & { "data-row"?: number }) {
  const { setNodeRef, isOver } = useDropTarget({
    accepts: ["row"],
    scope: scopeOf(nest?.databaseId ?? ""),
    label: row.title,
    disabled: !nest,
    onDrop: (d) => d.id && d.id !== row.id && nest?.setParent(d.id, { id: row.id, title: row.title }),
  });
  return (
    <Tag ref={setNodeRef as never} className={cx(className, isOver && "bg-accent-soft outline-2 -outline-offset-2 outline-(--accent-mark)")} {...rest}>
      {children}
    </Tag>
  );
}

export function SubItemGrip({ nest, row, className }: { nest: Nesting; row: TableRow; className?: string }) {
  const t = useTranslations("databaseViews.subItems");
  const td = useTranslations("databaseViews");
  const name = row.title || td("untitled");
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Parent[] | null>(null);
  const d = useDraggable({
    id: `${scopeOf(nest.databaseId)}:${row.id}`,
    data: {
      kind: "row",
      id: row.id,
      scope: scopeOf(nest.databaseId),
      label: name,
      overlay: () => (
        <DragCard className="w-max px-2 text-sm">
          <span className="truncate">{name}</span>
        </DragCard>
      ),
    } satisfies DragData,
  });
  const h = handles(d.listeners, true); // Enter opens the menu, Space picks the row up
  const current = parentRef(row, nest.parentPropId);
  useEffect(() => {
    if (!open || !picking) return;
    let live = true;
    const run = setTimeout(
      () =>
        void searchRelationTargets(nest.databaseId, q, 0, { rowId: row.id, propId: nest.parentPropId }).then((r) => live && setFound(r.rows.filter((x) => x.id !== row.id).map((x) => ({ id: x.id, title: x.title })))),
      q ? 200 : 0,
    );
    return () => ((live = false), clearTimeout(run));
  }, [open, picking, q, nest.databaseId, nest.parentPropId, row.id]);
  const done = (parent: Parent | null) => {
    setOpen(false);
    nest.setParent(row.id, parent);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => (setOpen(o), setPicking(false), setQ(""), setFound(null))}
      className="w-64 p-1"
      label={t("menu", { name })}
      trigger={
        <button
          ref={d.setNodeRef}
          type="button"
          {...d.attributes}
          {...h.pointer}
          // Kept from the grid, whose Enter and Space would act on the focused cell instead.
          onKeyDown={(e) => (h.keys.onKeyDown(e), !d.isDragging && (e.key === "Enter" || e.key === " ") && e.stopPropagation())}
          {...noNativeDrag}
          aria-label={t("menu", { name })}
          title={t("handle")}
          className={cx("grid size-5 shrink-0 cursor-grab touch-manipulation place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink max-sm:size-11 pointer-coarse:size-11", className)}
        >
          <IconGrip size={14} />
        </button>
      }
    >
      {picking ? (
        <div className="flex flex-col gap-1">
          <Input autoFocus type="search" aria-label={t("search")} placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && found?.[0] && done(found[0])} />
          <div className="flex max-h-64 flex-col overflow-y-auto">
            {found?.map((p) => (
              <button key={p.id} type="button" className={item} onClick={() => done(p)}>
                <span className="truncate">{p.title || td("untitled")}</span>
              </button>
            ))}
            {found && !found.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{t("none")}</p> : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col">
          <button type="button" className={item} onClick={() => setPicking(true)}>
            <IconArrowUpRight size={14} className="rotate-90" /> {t("makeSubItemOf")}
          </button>
          {current ? (
            <button type="button" className={item} onClick={() => done(null)}>
              <IconArrowUpRight size={14} className="-rotate-90" /> {t("moveOut")}
            </button>
          ) : null}
        </div>
      )}
    </Popover>
  );
}

/** TB-17 logic 2: the parent's title in grey by a child shown at the top level. */
export function OutsideParent({ title }: { title: string }) {
  const t = useTranslations("databaseViews.subItems");
  return (
    <span title={t("parent", { name: title })} className="max-w-32 shrink-0 truncate px-1 text-xs text-ink-3">
      <span className="sr-only">{t("parent", { name: title })}</span>
      <span aria-hidden>{title}</span>
    </span>
  );
}
