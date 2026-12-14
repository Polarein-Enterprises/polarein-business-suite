/* Teamspace overview parts fed by Reckon (src/server/reckon.ts). Server components: no state, just the numbers. */
import { RECKON_STATUS_LABEL, type ReckonStatus } from "@/lib/reckon-progress";
import { formatDay, timeAgo } from "@/lib/teamspace";
import type { ReckonSync } from "@/server/reckon";

/** 1 px outline with an ink fill; `thin` for module rows. */
export function ProgressBar({ percent, label, thin }: { percent: number | null; label: string; thin?: boolean }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className={`${thin ? "h-1.5" : "h-2"} rounded-xs border border-ink-3`}>
      <div className="h-full bg-ink" style={{ width: `${percent ?? 0}%` }} />
    </div>
  );
}

const ORDER: ReckonStatus[] = ["done", "in_review", "in_progress", "todo", "backlog", "cancelled"];

/** Headline %, bar, counts by Reckon status, and the "Synced from Reckon" line. */
export function ReckonSummary({ sync, statusLabel }: { sync: ReckonSync; statusLabel: string }) {
  const link = (
    <a href={sync.url} target="_blank" rel="noreferrer" className="underline decoration-line underline-offset-2 hover:text-ink">
      Open in Reckon
    </a>
  );
  if (!sync.ok) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-base">
          <span className="text-ink-3">{sync.reason === "not_found" ? "Reckon project not found" : "Reckon unavailable"}</span>
          <span className="text-ink-2">{statusLabel}</span>
        </div>
        <ProgressBar percent={null} label="Work progress" />
        <p className="text-sm text-ink-3">Progress comes from Reckon and will show when it can be read. {link}</p>
      </div>
    );
  }
  const p = sync.progress;
  const counts = ORDER.filter((s) => p.byStatus[s] > 0 || s === "done").map((s) => `${p.byStatus[s]} ${RECKON_STATUS_LABEL[s].toLowerCase()}`);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-base">
        <span className={p.percent === null ? "text-ink-3" : "num font-semibold text-ink"}>
          {p.percent === null ? "No tasks in Reckon yet" : `${p.percent}% done`}
          {p.percent === null ? null : <span className="num font-normal text-ink-3"> · {p.done} of {p.total} tasks</span>}
        </span>
        <span className="text-ink-2">{statusLabel}</span>
      </div>
      <ProgressBar percent={p.percent} label="Work progress" />
      <p className="num text-sm text-ink-2">
        {counts.join(" · ")}
        {p.byStatus.cancelled ? <span className="text-ink-3"> (cancelled not counted)</span> : null}
      </p>
      <p className="text-sm text-ink-3">
        Synced from Reckon · updated {timeAgo(new Date(sync.fetchedAt)).toLowerCase()} · {link}
      </p>
    </div>
  );
}

/** One hairline row per Reckon milestone: name, done/total, thin bar, %, due date. */
export function ReckonModules({ milestones }: { milestones: Extract<ReckonSync, { ok: true }>["progress"]["milestones"] }) {
  if (!milestones.length) return <p className="text-base text-ink-3">No milestones in Reckon.</p>;
  return (
    <ul className="flex flex-col">
      {milestones.map((m) => (
        <li key={m.id} className="grid grid-cols-[minmax(0,1fr)_64px] items-center gap-x-4 gap-y-1 border-t border-line py-2.5 first:border-t-0 min-[640px]:grid-cols-[minmax(0,1fr)_56px_96px_40px_88px]">
          <span className="truncate text-base text-ink">{m.name}</span>
          <span className="num text-right text-sm text-ink-2">
            {m.done}/{m.total}
          </span>
          <span className="col-span-2 min-[640px]:col-span-1">
            <ProgressBar percent={m.percent} label={`${m.name} progress`} thin />
          </span>
          <span className="num hidden text-right text-sm text-ink-2 min-[640px]:block">{m.percent === null ? "—" : `${m.percent}%`}</span>
          <span className="num hidden text-right text-sm text-ink-3 min-[640px]:block">{m.dueDate ? formatDay(m.dueDate) : "No due date"}</span>
        </li>
      ))}
    </ul>
  );
}
