"use client";

/* 7.9 AU-13: a workflow's runs, and one run step by step with its error and "Retry from here". */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Skeleton } from "@/components/ui/Skeleton";
import { IconChevronLeft } from "@/components/ui/icons";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate, formatRelative } from "@/lib/format";
import { cancelRun, getRun, listRuns, retryStep } from "@/server/workflow-actions";
import { treeOf, type Tree } from "./graph";
import { reach } from "./safe";

type Run = Extract<Awaited<ReturnType<typeof listRuns>>, { ok: true }>["data"][number];
type Detail = Extract<Awaited<ReturnType<typeof getRun>>, { ok: true }>["data"];

const chip = (status: string) => cx("rounded-sm px-1.5 py-0.5 text-xs font-medium", status === "failed" ? "bg-danger-soft text-danger-ink" : "bg-hover text-ink-2");
const statusKey = (s: string) => (s === "failed" ? "failedStatus" : s);

function useWhen() {
  const loc = useUserLocale();
  return (iso: string) => formatDate(iso, loc, Intl.DateTimeFormat().resolvedOptions(), { dateStyle: "medium", timeStyle: "short" });
}

export function Runs({ workflowId }: { workflowId: string }) {
  const t = useTranslations("workflows.run");
  const loc = useUserLocale();
  const [runs, setRuns] = useState<Run[]>();
  const [failed, setFailed] = useState<string>();
  const [open, setOpen] = useState<string>();
  const load = useCallback(() => {
    listRuns(workflowId).then(
      (r) => (r.ok ? (setRuns(r.data), setFailed(undefined)) : setFailed(r.error)),
      () => setFailed(t("failed")),
    );
  }, [workflowId, t]);
  useEffect(load, [load]);

  if (open) return <RunDetail runId={open} onBack={() => (setOpen(undefined), load())} />;
  if (failed)
    return (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-sm text-danger-ink">{failed}</p>
        <Button onClick={load}>{t("retry")}</Button>
      </div>
    );
  if (!runs) return <div aria-busy aria-label={t("loading")}><Skeleton className="h-11 w-full" /></div>;
  if (!runs.length) return <p className="py-8 text-center text-sm text-ink-3">{t("empty")}</p>;
  return (
    <ul className="flex flex-col">
      {runs.map((r) => (
        <li key={r.id} className="border-b border-line-faint">
          <button type="button" onClick={() => setOpen(r.id)} className="flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-2 text-left transition-colors hover:bg-hover focus-visible:bg-hover">
            <span className="min-w-0 flex-1 basis-40 truncate text-sm font-medium text-ink">{r.rowId ? (r.rowTitle ?? t("hiddenRow")) : t("noRow")}</span>
            <span className={chip(r.status)}>{t(statusKey(r.status))}</span>
            <span className="num text-xs text-ink-3" suppressHydrationWarning>{formatRelative(r.startedAt, loc, Date.now())}</span>
            {r.error ? <span className="basis-full text-xs break-words text-danger-ink">{r.error}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The steps a run reached, in the order of the graph. */
function inOrder(run: Detail) {
  const order: string[] = [];
  const walk = (t: Tree) => {
    order.push(t.id);
    for (const l of t.lines) if (l.child) walk(l.child);
  };
  const { root, loose } = treeOf(run.graph);
  if (root) walk(root);
  return [...order, ...loose].flatMap((id) => run.steps.filter((s) => s.nodeId === id));
}

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }) {
  const t = useTranslations("workflows.run");
  const types = useTranslations("workflows.type");
  const when = useWhen();
  const [run, setRun] = useState<Detail>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const load = useCallback(async () => {
    try {
      const r = await getRun(runId);
      if (r.ok) setRun(r.data);
      else setError(r.error);
    } catch {
      setError(t("failed"));
    }
  }, [runId, t]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await reach(fn(), t("failed"));
      setError(r.ok ? undefined : r.error);
      await load();
    });
  const open = run?.status === "running" || run?.status === "waiting";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="max-sm:h-11" icon={<IconChevronLeft size={14} />} onClick={onBack}>{t("back")}</Button>
        {run ? (
          <>
            <span className="min-w-0 truncate text-sm font-medium text-ink">{run.rowId ? (run.rowTitle ?? t("hiddenRow")) : t("noRow")}</span>
            <span className={chip(run.status)}>{t(statusKey(run.status))}</span>
          </>
        ) : null}
        {open ? (
          <Button size="sm" className="ml-auto max-sm:h-11" disabled={pending} onClick={() => confirm(t("confirmCancel")) && act(() => cancelRun(runId))}>{t("cancel")}</Button>
        ) : null}
      </div>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      {!run ? (
        error ? null : <Skeleton className="h-24 w-full" />
      ) : (
        <ol className="flex flex-col">
          {inOrder(run).map((s) => {
            const node = run.graph.nodes.find((n) => n.id === s.nodeId);
            const title = node?.type === "approval" ? String((node.config as { title?: string }).title ?? "") : "";
            return (
              <li key={s.id} className="flex flex-col gap-1 border-b border-line-faint py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-ink">{node ? types(node.type) : s.nodeId}</span>
                  {title ? <span className="min-w-0 truncate text-sm text-ink-3">{title}</span> : null}
                  <span className={chip(s.status)}>{t(statusKey(s.status))}</span>
                  {s.status === "failed" && run.status === "failed" ? (
                    <Button size="sm" className="ml-auto max-sm:h-11" disabled={pending} onClick={() => act(() => retryStep(s.id))}>{t("retryStep")}</Button>
                  ) : null}
                </div>
                {s.error ? <p className="text-sm break-words text-danger-ink">{s.error}</p> : null}
                {s.note ? <p className="text-sm break-words text-ink-3">{s.note}</p> : null}
                {s.assignee && !s.decision ? <p className="text-sm text-ink-3">{t("askedOf", { name: s.assignee })}</p> : null}
                {s.decision ? <p className="text-sm text-ink-3">{t(s.decision)}{s.assignee ? ` · ${s.assignee}` : ""}</p> : null}
                {s.resumeAt && s.status === "waiting" ? <p className="num text-sm text-ink-3" suppressHydrationWarning>{t("resumes", { when: when(s.resumeAt) })}</p> : null}
                {s.attempts > 1 ? <p className="text-xs text-ink-3">{t("attempts", { count: s.attempts })}</p> : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
