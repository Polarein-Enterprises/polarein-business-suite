"use client";

/* Settings ▸ Organisation ▸ General ▸ Page analytics: record who views pages, on or off (src/server/analytics-actions.ts). */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { setTrackViews } from "@/server/analytics-actions";
import { Section, useReadOnlyNote } from "./autosave";
import { Switch } from "@/components/ui/Switch";

export function OrgAnalyticsToggle({ initial, canManage }: { initial: boolean; canManage: boolean }) {
  const t = useTranslations("settings.org_analytics");
  const readOnlyNote = useReadOnlyNote();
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
    <Section title={t("pageAnalytics")} hint={t("editorsSeeWhoViewed")}>
      <label className="flex w-fit cursor-pointer items-center gap-3 text-sm text-ink">
        <Switch
          checked={on}
          disabled={!canManage}
          onChange={(e) => change(e.target.checked)}
        />
        {t("recordPageViews")}
      </label>
      {!canManage ? <p className="text-sm text-ink-3">{readOnlyNote}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
    </Section>
  );
}
