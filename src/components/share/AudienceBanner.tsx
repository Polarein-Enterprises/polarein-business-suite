"use client";

/*
 * 7.6 AC-16: "Visible outside the firm: Vareeka Jewels (2 people). Public link on." Shown to people who can open the page, never to
 * clients (the server returns nothing for them). Click opens Share. Reads on load, when the tab is focused, and when the Share popover closes (pbs:audience-changed).
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { audienceLine, type Audience } from "@/components/share/audience";
import { OPEN_SHARE_EVENT } from "@/components/share/SharePopover";
import { getPageAudienceSummary } from "@/server/access-summary-actions";

export { audienceLine, type Audience };

export function useAudience(pageId: string) {
  const [a, setA] = useState<Audience | null>(null);
  const load = useCallback(() => pageId && void getPageAudienceSummary(pageId).then((r) => setA(r.ok ? r.data : null)), [pageId]);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    window.addEventListener("pbs:audience-changed", load); // the Share popover fires this when it closes
    return () => {
      window.removeEventListener("focus", load);
      window.removeEventListener("pbs:audience-changed", load);
    };
  }, [load]);
  return a;
}

export function AudienceBanner({ pageId }: { pageId: string }) {
  const t = useTranslations("drive.audience");
  const line = audienceLine(t, useAudience(pageId));
  if (!line) return null;
  return (
    <button type="button" role="note" className="flex min-h-11 w-full items-center rounded-sm bg-info-soft px-3 py-2 text-left text-sm text-info-ink hover:underline sm:min-h-0" onClick={() => window.dispatchEvent(new Event(OPEN_SHARE_EVENT))}>
      {line}
    </button>
  );
}
