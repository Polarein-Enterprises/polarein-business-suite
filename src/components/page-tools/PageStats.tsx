"use client";

/*
 * 7.4 The "N views" line under a page's title (editors and full access only: it renders nothing for anyone else).
 * Hover shows who edited last and when; click opens the analytics panel, which this mounts for pages that have no
 * page menu of their own (databases, dashboards). Server: getPageStats (src/server/page-tools.ts).
 */
import { useEffect, useState } from "react";
import type { PageStats as Stats } from "@/server/analytics";
import { getPageStats } from "@/server/page-tools";
import { PageAnalytics, openPageAnalytics, relative } from "./Analytics";
import { Tooltip } from "@/components/ui/Tooltip";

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
      <Tooltip content={last} side="bottom" align="start">
        <button type="button" onClick={openPageAnalytics} className={className ?? "num -ml-1 w-fit rounded-sm px-1 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink"}>
          {stats.views.toLocaleString()} {stats.views === 1 ? "view" : "views"}
        </button>
      </Tooltip>
      {mountPanel ? <PageAnalytics pageId={pageId} /> : null}
    </>
  );
}
