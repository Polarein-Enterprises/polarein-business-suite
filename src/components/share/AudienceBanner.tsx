"use client";

/*
 * 7.6 AC-16: "Visible outside the firm: Vareeka Jewels (2 people). Public link on." Shown to people who can open the page, never to
 * clients (the server returns nothing for them). Click opens Share. Reads on load, when the tab is focused, and when the Share popover closes (pbs:audience-changed).
 */
import { useCallback, useEffect, useState } from "react";
import { OPEN_SHARE_EVENT } from "@/components/share/SharePopover";
import { getPageAudienceSummary } from "@/server/access-summary-actions";

export type Audience = { clients: { company: string; count: number }[]; groups: number; publicLink: boolean };

/** The sentence, or null when nothing outside the firm can see the page. */
export function audienceLine(s: Audience | null): string | null {
  if (!s || (!s.clients.length && !s.publicLink)) return null;
  const who = s.clients.map((c) => `${c.company} (${c.count} ${c.count === 1 ? "person" : "people"})`).join(", ");
  return ["Visible outside the firm:", who ? `${who}.` : null, s.publicLink ? "Public link on." : null].filter(Boolean).join(" ");
}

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
  const line = audienceLine(useAudience(pageId));
  if (!line) return null;
  return (
    <button type="button" role="note" className="flex min-h-11 w-full items-center rounded-sm bg-info-soft px-3 py-2 text-left text-sm text-info-ink hover:underline sm:min-h-0" onClick={() => window.dispatchEvent(new Event(OPEN_SHARE_EVENT))}>
      {line}
    </button>
  );
}

/** The line a dialog shows before a file leaves the app for Drive. */
export const driveNote = (line: string) => `${line.replace("Visible outside the firm: ", "This page is visible to ")} A file in Drive keeps your Drive sharing, not PBS's.`;
