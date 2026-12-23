"use client";

/*
 * 7.4 The "N views" meta text on a page's breadcrumb row (editors and full access only: it renders nothing for anyone else).
 * Hover shows who edited last and when; click opens the analytics panel, which this mounts for pages that have no
 * page menu of their own (databases, dashboards). Server: getPageStats (src/server/page-tools.ts).
 */
import { useTranslations } from "next-intl";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useEffect, useState } from "react";
import type { PageStats as Stats } from "@/server/analytics";
import { getPageStats } from "@/server/page-tools";
import { PageAnalytics, openPageAnalytics, useRelative } from "./Analytics";
import { Tooltip } from "@/components/ui/Tooltip";

/**
 * The row above a page or table title (Add icon, Add cover, Add comment, Add description). It fills the gap under the
 * breadcrumb row, so it never adds a line: shown on hover or focus of the title block, always on touch.
 */
const hoverReveal =
  "pointer-events-none -ml-2.5 flex items-center gap-1 opacity-0 transition-opacity group-hover/header:pointer-events-auto group-hover/header:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 pointer-coarse:[&_button]:h-11";
/** The gap itself: 28px, 44px on touch so its buttons are full-size targets. */
export const headerGapRow = "-mb-3 flex min-h-7 flex-wrap items-center pointer-coarse:min-h-11"; // wraps only when a phone can't fit both ends
export const headerHoverRow = `${hoverReveal} -mb-3 h-7 pointer-coarse:h-11`;
/** The hover buttons alone, for a gap row (`headerGapRow`) that also holds always-visible controls at its right end. */
export const headerHoverGroup = hoverReveal;
/** "N views" in the gap row on phones: a 44px-tall target flush with the right edge. */
export const gapMeta = "num -mr-2 flex h-11 shrink-0 items-center rounded-sm px-2 text-sm text-ink-3 transition-colors active:bg-active";

/** "N views" on the breadcrumb row; on phones it drops into the right end of the gap under that row (the row is `relative`). */
export const crumbMeta =
  "num mr-1 w-fit shrink-0 rounded-sm px-1 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink max-sm:absolute max-sm:top-full max-sm:right-0 max-sm:z-10 max-sm:mt-1 max-sm:mr-0 max-sm:pointer-coarse:mt-3";

export function PageStats({ pageId, mountPanel = false, className }: { pageId: string; mountPanel?: boolean; className?: string }) {
  const t = useTranslations("page.stats");
  const loc = useUserLocale();
  const relative = useRelative();
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    let live = true;
    getPageStats(pageId).then((r) => live && setStats(r.ok ? r.data : null), () => {});
    return () => {
      live = false;
    };
  }, [pageId]);
  if (!stats) return null;
  const last = stats.lastEdit ? t("lastEdited", { name: stats.lastEdit.name ?? t("someone"), ago: relative(stats.lastEdit.at), at: formatDateTime(stats.lastEdit.at, loc, browserToday()) }) : t("noEdits");
  return (
    <>
      <Tooltip content={last} side="bottom" align="end">
        <button type="button" onClick={openPageAnalytics} className={className ?? "num mr-1 w-fit shrink-0 rounded-sm px-1 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink"}>
          {t("views", { count: stats.views, number: formatNumber(stats.views, loc, browserToday().locale) })}
        </button>
      </Tooltip>
      {mountPanel ? <PageAnalytics pageId={pageId} /> : null}
    </>
  );
}
