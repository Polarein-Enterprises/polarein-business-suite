"use client";

/*
 * 7.4 The "N views" meta text on a page's breadcrumb row (editors and full access only: it renders nothing for anyone else).
 * Hover shows who edited last and when; click opens the analytics panel, which this mounts for pages that have no
 * page menu of their own (databases, dashboards). Server: getPageStats (src/server/page-tools.ts).
 */
import { useEffect, useState } from "react";
import type { PageStats as Stats } from "@/server/analytics";
import { getPageStats } from "@/server/page-tools";
import { PageAnalytics, openPageAnalytics, relative } from "./Analytics";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * The row above a page or table title (Add icon, Add cover, Add comment, Add description). It fills the gap under the
 * breadcrumb row, so it never adds a line: shown on hover or focus of the title block, always on touch.
 */
export const headerHoverRow =
  "pointer-events-none -mb-3 -ml-2.5 flex h-7 items-center gap-1 opacity-0 transition-opacity group-hover/header:pointer-events-auto group-hover/header:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100";

/** "N views" on the breadcrumb row; on phones it drops into the right end of the gap under that row (the row is `relative`). */
export const crumbMeta =
  "num mr-1 w-fit shrink-0 rounded-sm px-1 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:absolute max-sm:top-full max-sm:right-0 max-sm:z-10 max-sm:mt-1 max-sm:mr-0";

export function PageStats({ pageId, mountPanel = false, className }: { pageId: string; mountPanel?: boolean; className?: string }) {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    let live = true;
    getPageStats(pageId).then((r) => live && setStats(r.ok ? r.data : null), () => {});
    return () => {
      live = false;
    };
  }, [pageId]);
  if (!stats) return null;
  const last = stats.lastEdit ? `Last edited by ${stats.lastEdit.name ?? "someone"}, ${relative(stats.lastEdit.at)} (${new Date(stats.lastEdit.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })})` : "No edits yet";
  return (
    <>
      <Tooltip content={last} side="bottom" align="end">
        <button type="button" onClick={openPageAnalytics} className={className ?? "num mr-1 w-fit shrink-0 rounded-sm px-1 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink"}>
          {stats.views.toLocaleString()} {stats.views === 1 ? "view" : "views"}
        </button>
      </Tooltip>
      {mountPanel ? <PageAnalytics pageId={pageId} /> : null}
    </>
  );
}
