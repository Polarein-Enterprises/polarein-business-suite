/* Teamspace overview progress "From a table" (src/server/teamspace-progress.ts). Server component: just the numbers. */
import Link from "next/link";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { TableSync } from "@/server/teamspace-progress";

/** Headline %, bar, counts per status option, and the "Open <table>" link. Same layout as ReckonSummary. */
export function TableSummary({ sync, statusLabel, showProgress = true }: { sync: TableSync; statusLabel: string; showProgress?: boolean }) {
  const link = sync.table ? (
    <Link href={`/p/${sync.table.id}`} className="text-accent-text underline decoration-(--link-line) underline-offset-2 hover:decoration-current">
      Open {sync.table.title}
    </Link>
  ) : null;
  if (!sync.ok) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-base">
          <span className="text-ink-3">{sync.table ? "This table has no status column" : "The progress table is gone"}</span>
          <span className="text-ink-2">{statusLabel}</span>
        </div>
        {showProgress ? <ProgressBar percent={null} label="Work progress" /> : null}
        <p className="text-sm text-ink-3">Pick another table under Edit details ▸ Progress source. {link}</p>
      </div>
    );
  }
  const p = sync.progress;
  const counts = p.byStatus.filter((s) => s.count > 0).map((s) => `${s.count} ${s.name.toLowerCase()}`);
  const cancelled = p.byStatus.some((s) => s.cancelled && s.count > 0);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-base">
        <span className={p.percent === null ? "text-ink-3" : "num font-semibold text-ink"}>
          {p.percent === null ? "No rows yet" : showProgress ? `${p.percent}% done` : `${p.done} of ${p.total} tasks done`}
          {p.percent === null || !showProgress ? null : <span className="num font-normal text-ink-3"> · {p.done} of {p.total} tasks</span>}
        </span>
        <span className="text-ink-2">{statusLabel}</span>
      </div>
      {showProgress ? <ProgressBar percent={p.percent} label="Work progress" /> : null}
      {counts.length ? (
        <p className="num text-sm text-ink-2">
          {counts.join(" · ")}
          {cancelled ? <span className="text-ink-3"> (cancelled not counted)</span> : null}
        </p>
      ) : null}
      <p className="text-sm text-ink-3">From the {sync.table.title} table · {link}</p>
    </div>
  );
}
