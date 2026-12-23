/* Teamspace overview progress "From a table" (src/server/teamspace-progress.ts). Server component: just the numbers. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { TableSync } from "@/server/teamspace-progress";

/** Headline %, bar, counts per status option, and the "Open <table>" link. Same layout as ReckonSummary. */
export function TableSummary({ sync, statusLabel, showProgress = true }: { sync: TableSync; statusLabel: string; showProgress?: boolean }) {
  const t = useTranslations("workspace.teamspace.progress");
  const link = sync.table ? (
    <Link href={`/p/${sync.table.id}`} className="text-accent-text underline decoration-(--link-line) underline-offset-2 hover:decoration-current">
      {t("open", { title: sync.table.title })}
    </Link>
  ) : null;
  if (!sync.ok) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-base">
          <span className="text-ink-3">{sync.table ? t("noStatus") : t("gone")}</span>
          <span className="text-ink-2">{statusLabel}</span>
        </div>
        {showProgress ? <ProgressBar percent={null} label={t("work")} /> : null}
        <p className="text-sm text-ink-3">{t("pickAnother")} {link}</p>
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
          {p.percent === null ? t("noRows") : showProgress ? t("percent", { percent: p.percent }) : t("tasksDone", { done: p.done, total: p.total })}
          {p.percent === null || !showProgress ? null : <span className="num font-normal text-ink-3">{t("ofTasks", { done: p.done, total: p.total })}</span>}
        </span>
        <span className="text-ink-2">{statusLabel}</span>
      </div>
      {showProgress ? <ProgressBar percent={p.percent} label={t("work")} /> : null}
      {counts.length ? (
        <p className="num text-sm text-ink-2">
          {counts.join(" · ")}
          {cancelled ? <span className="text-ink-3"> {t("cancelledNote")}</span> : null}
        </p>
      ) : null}
      {sync.table ? <p className="text-sm text-ink-3">{t("fromTable", { title: sync.table.title })} {link}</p> : null}
    </div>
  );
}
