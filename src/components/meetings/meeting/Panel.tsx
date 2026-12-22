"use client";
/*
 * 7.3 layout pieces, kept small so the meeting page can be restyled in one place:
 * - Page: the calm document layout, one centred column (the notes) with an optional side panel beside it.
 * - SidePanel: the collapsible right-hand panel (transcript, details). Inline beside the column on wide screens;
 *   a sheet over the page on narrower ones.
 */
import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Sheet } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/Button";
import { IconClose } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

const WIDE = "(min-width: 1100px)";
export function useWide() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(WIDE);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

export function Page({ panel, children }: { panel?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-10">
      <div className="mx-auto w-full min-w-0 max-w-[720px] pb-28">{children}</div>
      {panel}
    </div>
  );
}

export function SidePanel({ open, onClose, title, actions, children }: { open: boolean; onClose: () => void; title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const t = useTranslations("meetings.panel");
  const wide = useWide();
  if (!wide)
    return (
      <Sheet open={open} onOpenChange={(o) => !o && onClose()} title={title} className="flex flex-col">
        <div className="flex min-h-[60dvh] flex-col">{children}</div>
      </Sheet>
    );
  if (!open) return null;
  return (
    <aside aria-label={typeof title === "string" ? title : undefined} className={cx("sticky top-0 flex h-[calc(100dvh-7rem)] w-[380px] shrink-0 flex-col self-start border-l border-line-faint pl-6")}>
      <div className="flex items-center gap-1 pb-3">
        <h2 className="mr-auto text-sm font-medium text-ink-2">{title}</h2>
        {actions}
        <IconButton label={t("close")} size="sm" icon={<IconClose size={14} />} onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>
  );
}
