/* Teamspace overview parts fed by Reckon (src/server/reckon.ts). Server components: no state, just the numbers. */
import { getTranslations } from "next-intl/server";
import { formatDate, formatRelative } from "@/lib/format";
import { getUserLocale } from "@/i18n/request";
import type { ReckonStatus } from "@/lib/reckon-progress";
import { ProgressBar } from "@/components/ui/ProgressBar";
import type { ReckonSync } from "@/server/reckon";

export { ProgressBar };

const ORDER: ReckonStatus[] = ["done", "in_review", "in_progress", "todo", "backlog", "cancelled"];

/** Headline %, bar, counts by Reckon status, and the "Synced from Reckon" line. */
export async function ReckonSummary({ sync, statusLabel, showProgress = true }: { sync: ReckonSync; statusLabel: string; showProgress?: boolean }) {
  const t = await getTranslations("workspace.teamspace.progress");
  const loc = await getUserLocale();
  const link = (
    <a href={sync.url} target="_blank" rel="noreferrer" className="text-accent-text underline decoration-(--link-line) underline-offset-2 hover:decoration-current">
      {t("openReckon")}
    </a>
  );
  if (!sync.ok) {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3 text-base">
          <span className="text-ink-3">{sync.reason === "not_found" ? t("notFound") : t("unavailable")}</span>
          <span className="text-ink-2">{statusLabel}</span>
        </div>
        {showProgress ? <ProgressBar percent={null} label={t("work")} /> : null}
        <p className="text-sm text-ink-3">{t("reckonLater")} {link}</p>
      </div>
    );
  }
  const p = sync.progress;
  const counts = ORDER.filter((s) => p.byStatus[s] > 0 || s === "done").map((s) => `${p.byStatus[s]} ${t(`reckonStatus.${s}`).toLowerCase()}`);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 text-base">
        <span className={p.percent === null ? "text-ink-3" : "num font-semibold text-ink"}>
          {p.percent === null ? t("noTasks") : showProgress ? t("percent", { percent: p.percent }) : t("tasksDone", { done: p.done, total: p.total })}
          {p.percent === null || !showProgress ? null : <span className="num font-normal text-ink-3">{t("ofTasks", { done: p.done, total: p.total })}</span>}
        </span>
        <span className="text-ink-2">{statusLabel}</span>
      </div>
      {showProgress ? <ProgressBar percent={p.percent} label={t("work")} /> : null}
      <p className="num text-sm text-ink-2">
        {counts.join(" · ")}
        {p.byStatus.cancelled ? <span className="text-ink-3"> {t("cancelledNote")}</span> : null}
      </p>
      <p className="text-sm text-ink-3">
        {t("synced", { when: formatRelative(sync.fetchedAt, loc, Date.now()).toLowerCase() })} {link}
      </p>
    </div>
  );
}

/** One hairline row per Reckon milestone: name, done/total, thin bar, %, due date. */
export async function ReckonModules({ milestones, showProgress = true }: { milestones: Extract<ReckonSync, { ok: true }>["progress"]["milestones"]; showProgress?: boolean }) {
  const t = await getTranslations("workspace.teamspace.progress");
  const loc = await getUserLocale();
  if (!milestones.length) return <p className="text-base text-ink-3">{t("noMilestones")}</p>;
  return (
    <ul className="flex flex-col">
      {milestones.map((m, i) => (
        <li key={m.id} style={{ "--i": i } as React.CSSProperties} className="enter grid grid-cols-[minmax(0,1fr)_64px] items-center gap-x-4 gap-y-1 border-t border-line py-2.5 first:border-t-0 min-[640px]:grid-cols-[minmax(0,1fr)_56px_96px_40px_88px]">
          <span className="truncate text-base text-ink">{m.name}</span>
          <span className="num text-right text-sm text-ink-2">
            {m.done}/{m.total}
          </span>
          <span className="col-span-2 min-[640px]:col-span-1">{showProgress ? <ProgressBar percent={m.percent} label={t("of", { name: m.name })} thin /> : null}</span>
          <span className="num hidden text-right text-sm text-ink-2 min-[640px]:block">{showProgress ? (m.percent === null ? "—" : `${m.percent}%`) : null}</span>
          <span className="num hidden text-right text-sm text-ink-3 min-[640px]:block">{m.dueDate ? formatDate(m.dueDate, loc, { locale: "en-IN", timeZone: "UTC" }) : t("noDue")}</span>
        </li>
      ))}
    </ul>
  );
}
