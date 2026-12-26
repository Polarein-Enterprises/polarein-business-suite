"use client";

import { reckonParts } from "./engine/client";
import { scrollToReport, useFirstShown } from "./presence";

/** Reckon's logo beside a page's title while a report is on that page. */
export function ReckonBadge({ pageId }: { pageId: string }) {
  const el = useFirstShown(pageId);
  const Badge = reckonParts?.ReckonBadge;
  if (!Badge || !el) return null;
  return (
    <span className="pbs-reckon flex h-[1lh] shrink-0 items-center" data-reckon-badge>
      <Badge onClick={() => scrollToReport(el)} />
    </span>
  );
}

/** Under a table's own page: the report of a block written in the table's description shows here, after the grid. */
export const ReckonSlot = ({ tableId }: { tableId: string }) => <div data-reckon-slot={tableId} className="empty:hidden min-[768px]:pb-12 max-[767px]:pb-[39px]" />;
