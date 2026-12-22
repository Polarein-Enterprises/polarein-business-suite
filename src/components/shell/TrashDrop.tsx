"use client";

/*
 * Wraps the sidebar Trash link: drop a page (a tree row or a page link) on it to trash it, with Undo for about 5 s.
 * `whileDragging`: the link shows only while a page is being dragged (the footer's Trash lives in the account menu).
 */
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition, type ReactNode } from "react";
import { restorePage, trashPage } from "@/server/actions";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { useActiveDrag, useDropTarget } from "@/components/dnd/DndProvider";

export function TrashDrop({ children, whileDragging = false }: { children: ReactNode; whileDragging?: boolean }) {
  const t = useTranslations("shell.trash");
  const router = useRouter();
  const pathname = usePathname();
  const { status, show } = useUndo();
  const [, start] = useTransition();
  const drag = useActiveDrag();
  // Toggling `disabled` with the drag makes dnd-kit measure the zone once it is on screen.
  const hidden = whileDragging && drag?.kind !== "page";
  const { setNodeRef, isOver } = useDropTarget({
    disabled: hidden,
    accepts: ["page"],
    label: t("label"),
    onDrop: ({ page }) => {
      if (!page) return;
      const title = page.title || t("untitled");
      start(async () => {
        const r = await trashPage(page.id);
        if (!r.ok) return show(r.error);
        if (pathname === `/p/${page.id}`) router.push("/");
        show(t("moved", { title }), () =>
          start(async () => {
            const u = await restorePage(page.id);
            show(u.ok ? t("restored", { title }) : u.error);
          }),
        );
      });
    },
  });
  return (
    <>
      {hidden ? null : (
        <div ref={setNodeRef} data-over={isOver || undefined} className="drop-target rounded-sm">
          {children}
        </div>
      )}
      <UndoStatus status={status} toast />
    </>
  );
}
