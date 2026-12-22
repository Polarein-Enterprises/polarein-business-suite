"use client";

/* "Blocked by" cells: a warning when a blocker isn't done yet (a Status in Complete, or a ticked Checkbox in its table). */
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { openBlockers } from "@/server/more-actions";
import { IconWarning } from "@/components/ui/icons";

/** How many of the linked rows still block this one; 0 for any column that isn't a "Blocked by" one. */
export function useOpenBlockers(on: boolean | undefined, ids: string[]): number {
  const key = on ? ids.join(",") : "";
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!key) return void setN(0);
    let live = true;
    void openBlockers(key.split(",")).then((open) => live && setN(open.length)).catch(() => live && setN(0));
    return () => {
      live = false;
    };
  }, [key]);
  return n;
}

export function OpenBlockersBadge({ n }: { n: number }) {
  const t = useTranslations("database.blockers");
  return (
    <span role="img" aria-label={t("label", { count: n, s: "s" })} title={t("title", { count: n, ending: t("othersEnding") })} className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs px-1.5 text-sm font-medium" style={{ background: "var(--tag-amber-bg)", color: "var(--tag-amber-ink)" }}>
      <IconWarning size={12} /> {t("open", { count: n })}
    </span>
  );
}
