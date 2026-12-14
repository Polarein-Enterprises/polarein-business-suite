"use client";

/* Wraps the sidebar Trash link: drop a page (a tree row or a page link) on it to trash it, with Undo for about 5 s. */
import { usePathname, useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { restorePage, trashPage } from "@/server/actions";
import { clearOfflineDoc } from "@/lib/offline-cleanup";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { useDropTarget } from "@/components/dnd/DndProvider";

export function TrashDrop({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { status, show } = useUndo();
  const [, start] = useTransition();
  const { setNodeRef, isOver } = useDropTarget({
    accepts: ["page"],
    label: "Trash",
    onDrop: ({ page }) => {
      if (!page) return;
      const title = page.title || "Untitled";
      start(async () => {
        const r = await trashPage(page.id);
        if (!r.ok) return show(r.error);
        void clearOfflineDoc(page.id);
        if (pathname === `/p/${page.id}`) router.push("/");
        show(`Moved ${title} to Trash`, () =>
          start(async () => {
            const u = await restorePage(page.id);
            show(u.ok ? `Restored ${title}` : u.error);
          }),
        );
      });
    },
  });
  return (
    <div ref={setNodeRef} data-over={isOver || undefined} className="drop-target rounded-xs">
      {children}
      <UndoStatus status={status} toast />
    </div>
  );
}
