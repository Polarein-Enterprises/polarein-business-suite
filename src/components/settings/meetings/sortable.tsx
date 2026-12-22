"use client";

/*
 * Reorderable lists on Settings ▸ Meetings (templates, a template's sections), on the app's one dnd-kit context
 * (src/components/dnd/DndProvider.tsx) as Home's widgets do: drag the grip, or Space on it then the arrow keys.
 */
import { useDndMonitor } from "@dnd-kit/core";
import { arrayMove, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";
import { DragCard, type DragData } from "@/components/dnd/DndProvider";
import { IconGrip } from "@/components/ui/icons";

const LIST_SPRING = { duration: 400, easing: "var(--ease-spring-list)" };

/** One row: spread `ref` and `style` on the row, put `grip` at its start. */
export function useSortRow(scope: string, id: string, label: string, disabled = false) {
  const t = useTranslations("settings.sortable");
  const s = useSortable({
    id: `${scope}:${id}`,
    disabled,
    transition: LIST_SPRING,
    data: { kind: "column", id, label, scope, accepts: ["column"], overlay: () => <DragCard className="h-10 font-medium shadow-none">{label}</DragCard> } satisfies DragData & { accepts: DragData["kind"][] },
  });
  return {
    ref: s.setNodeRef,
    style: { transform: CSS.Translate.toString(s.transform), transition: s.transition } as CSSProperties,
    dragging: s.isDragging,
    grip: disabled ? null : (
      <button
        type="button"
        ref={s.setActivatorNodeRef}
        {...s.attributes}
        {...s.listeners}
        aria-label={t("move", { label })}
        aria-roledescription={t("draggableRow")}
        className="grid size-6 shrink-0 cursor-grab touch-none place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) active:cursor-grabbing max-[767px]:size-9"
      >
        <IconGrip size={14} />
      </button>
    ),
  };
}

/** Calls `onMove(next, movedIndex)` with the reordered list when a row of `scope` is dropped on another. */
export function useSortEnd<T extends { id: string }>(scope: string, list: T[], onMove: (next: T[], at: number) => void) {
  useDndMonitor({
    onDragEnd: ({ active, over }) => {
      const a = active.data.current as DragData | undefined;
      const o = over?.data.current as DragData | undefined;
      if (a?.scope !== scope || o?.scope !== scope || !a.id || !o.id || a.id === o.id) return;
      const from = list.findIndex((x) => x.id === a.id);
      const to = list.findIndex((x) => x.id === o.id);
      if (from < 0 || to < 0) return;
      onMove(arrayMove(list, from, to), to);
    },
  });
}

export const sortIds = (scope: string, list: { id: string }[]) => list.map((x) => `${scope}:${x.id}`);
