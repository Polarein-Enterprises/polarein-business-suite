"use client";

/* Settings ▸ Organisation ▸ General ▸ Page analytics: record who views pages, on or off (src/server/analytics-actions.ts). */
import { useState } from "react";
import { setTrackViews } from "@/server/analytics-actions";
import { READ_ONLY_NOTE, Section } from "./autosave";
import { Switch } from "@/components/ui/Switch";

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
        <Switch
          checked={on}
          disabled={!canManage}
          onChange={(e) => change(e.target.checked)}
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
