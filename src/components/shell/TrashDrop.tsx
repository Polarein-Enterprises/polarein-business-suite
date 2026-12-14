"use client";

/* Wraps the sidebar Trash link: drop a page row on it to trash it, with Undo for about 5 s. */
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { restorePage, trashPage } from "@/server/actions";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { PAGE_MIME, carries, isPageRef, readDrag } from "@/lib/dnd";

export function TrashDrop({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [over, setOver] = useState(false);
  const { status, show } = useUndo();
  const [, start] = useTransition();
  return (
    <div
      onDragOver={(e) => {
        if (!carries(e.dataTransfer, PAGE_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!carries(e.dataTransfer, PAGE_MIME)) return;
        e.preventDefault();
        setOver(false);
        const page = readDrag(e.dataTransfer, PAGE_MIME, isPageRef);
        if (!page) return;
        const title = page.title || "Untitled";
        start(async () => {
          const r = await trashPage(page.id);
          if (!r.ok) return show(r.error);
          if (pathname === `/p/${page.id}`) router.push("/");
          show(`Moved ${title} to Trash`, () =>
            start(async () => {
              const u = await restorePage(page.id);
              show(u.ok ? `Restored ${title}` : u.error);
            }),
          );
        });
      }}
      className={cx("rounded-xs", over && "outline outline-1 -outline-offset-1 outline-ink")}
    >
      {children}
      <UndoStatus status={status} toast />
    </div>
  );
}
