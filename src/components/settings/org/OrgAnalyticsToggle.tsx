"use client";

/* Settings ▸ Organisation ▸ General ▸ Page analytics: record who views pages, on or off (src/server/analytics-actions.ts). */
import { useState } from "react";
import { setTrackViews } from "@/server/analytics-actions";
import { READ_ONLY_NOTE, Section } from "./autosave";

export function OrgAnalyticsToggle({ initial, canManage }: { initial: boolean; canManage: boolean }) {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState("");
  const change = async (next: boolean) => {
    setOn(next);
    setError("");
    const r = await setTrackViews(next);
    if (!r.ok) {
      setOn(!next);
      setError(r.error);
    }
  };
  return (
    <Section title="Page analytics" hint="Editors see who viewed a page, how often and when, under Analytics in the page menu. Turn this off to stop recording views. Edits, changes and the audit log are still recorded, and views already recorded stay.">
      <label className="flex w-fit cursor-pointer items-center gap-3 text-sm text-ink">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={!canManage}
          onChange={(e) => change(e.target.checked)}
          className="relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark)"
        />
        Record page views
      </label>
      {!canManage ? <p className="text-sm text-ink-3">{READ_ONLY_NOTE}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </Section>
  );
}
