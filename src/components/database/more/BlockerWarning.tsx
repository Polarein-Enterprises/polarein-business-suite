"use client";

/* "Blocked by" cells: a warning when a blocker isn't done yet (a Status in Complete, or a ticked Checkbox in its table). */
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
  return (
    <span role="img" aria-label={`${n} blocker${n === 1 ? "" : "s"} not done`} title={`${n} blocker${n === 1 ? " isn't" : "s aren't"} done yet`} className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs px-1.5 text-sm font-medium" style={{ background: "var(--tag-amber-bg)", color: "var(--tag-amber-ink)" }}>
      <IconWarning size={12} /> {n} open
    </span>
  );
}
