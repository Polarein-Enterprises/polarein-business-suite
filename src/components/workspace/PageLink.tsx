"use client";

/* A link to a page that can also be dragged (onto a teamspace to move it, or onto Trash). A click still opens it. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, type ComponentProps, type ReactNode } from "react";
import { useDraggable } from "@dnd-kit/core";
import { DragCard, handles, noNativeDrag, type DragData } from "@/components/dnd/DndProvider";
import { cx } from "@/components/ui/cx";

export function PageLink({ id, title, glyph, className, ...props }: Omit<ComponentProps<typeof Link>, "href"> & { id: string; title: string; glyph?: ReactNode }) {
  const t = useTranslations("workspace.home");
  const label = title || t("untitled");
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `link:${id}:${useId()}`,
    data: {
      kind: "page",
      label,
      page: { id, title },
      overlay: () => (
        <DragCard className="gap-3">
          {glyph}
          <span className="truncate text-md font-medium">{label}</span>
        </DragCard>
      ),
    } satisfies DragData,
  });
  const h = handles(listeners, true);
  return (
    <Link
      {...props}
      ref={setNodeRef}
      href={`/p/${id}`}
      {...noNativeDrag}
      {...h.pointer}
      aria-roledescription={t("dragPage")}
      aria-describedby={attributes["aria-describedby"]}
      {...h.keys}
      className={cx(className, "touch-manipulation select-none", isDragging && "opacity-40")}
    />
  );
}
