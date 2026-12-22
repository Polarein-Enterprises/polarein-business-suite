"use client";

/*
 * The comment icon on a table row: a popover at the icon with that row's comments (the row page's own threads,
 * through the same collab doc and thread store). The row opened full size keeps the normal comments panel.
 */
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useState, type ComponentType } from "react";
import { IconComments } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import type { Level } from "@/lib/access";
import type { InlineComments } from "@/components/page/Editor";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level; inline: InlineComments }>;

export function RowCommentsButton({ rowId, title, count, level, userName }: { rowId: string; title: string; count: number; level: Level; userName: string }) {
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState<number | null>(null);
  useEffect(() => setLive(null), [count]);
  const t = useTranslations("database.rowComments");
  const n = live ?? count;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="start"
      className="w-[380px] p-0"
      trigger={
        <button
          type="button"
          aria-label={n ? t("count", { count: n, title: title || t("untitled"), s: "s" }) : t("add", { title: title || t("untitled") })}
          className="num mr-1 flex h-6 shrink-0 items-center gap-1 rounded-xs px-1 text-xs text-ink-3 hover:bg-hover hover:text-ink"
        >
          <IconComments size={13} />
          {n || null}
        </button>
      }
    >
      {/* The popover sits in a portal, but React events still bubble to the row: keep clicks and typing from reaching the grid (Escape still closes). */}
      <div onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}>
        <Editor pageId={rowId} userName={userName} level={level} inline={{ onClose: () => setOpen(false), onCount: setLive }} />
      </div>
    </Popover>
  );
}
