"use client";

/* 7.9 AU-13: one approval, for the person asked. Approve or reject once; a row that changed is looked at again first. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { useUserLocale } from "@/i18n/user-locale";
import { formatRelative } from "@/lib/format";
import { decideApproval, getApproval } from "@/server/workflow-actions";
import { reach } from "./safe";

export type Approval = Extract<Awaited<ReturnType<typeof getApproval>>, { ok: true }>["data"];

export function ApprovalView({ approval }: { approval: Approval | null }) {
  const t = useTranslations("workflows.approval");
  const loc = useUserLocale();
  const router = useRouter();
  const [done, setDone] = useState<"approved" | "rejected">();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const inbox = (
    <Button asChild className="max-sm:h-11">
      <Link href="/inbox">{t("inbox")}</Link>
    </Button>
  );
  if (done || !approval)
    return (
      <div role="status" className="flex flex-col items-start gap-3">
        <p className="text-base text-ink">{done ? t(done) : t("gone")}</p>
        {inbox}
      </div>
    );
  const decide = (decision: "approved" | "rejected") =>
    start(async () => {
      const r = await reach(decideApproval(approval.stepId, decision, approval.version), t("failed"));
      if (r.ok) return setDone(decision);
      setError(r.error);
      // Changed, or no longer mine: show how it stands now.
      router.refresh();
    });
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold break-words text-ink">{approval.title}</h1>
        <p className="text-sm text-ink-3" suppressHydrationWarning>
          {t("from", { workflow: approval.workflowName })} · {t("asked", { when: formatRelative(approval.askedAt, loc, Date.now()) })}
        </p>
      </div>
      {approval.rowId || approval.taskRowId ? (
        <div className="flex min-w-0 flex-col">
          {approval.rowId ? (
            <>
              <span className="text-xs font-medium text-ink-3">{t("row")}</span>
              <Link href={`/p/${approval.rowId}`} className="flex min-h-11 items-center self-start rounded-sm text-base font-medium break-words text-ink underline decoration-line-strong underline-offset-4">
                {approval.rowTitle || t("openRow")}
              </Link>
            </>
          ) : null}
          {approval.taskRowId && approval.taskRowId !== approval.rowId ? (
            <Link href={`/p/${approval.taskRowId}`} className="flex min-h-11 items-center self-start text-sm text-ink-2 underline decoration-line-strong underline-offset-4">
              {t("openTask")}
            </Link>
          ) : null}
        </div>
      ) : null}
      {approval.changed ? <p className="rounded-md bg-surface-sunken px-3 py-2 text-sm text-ink">{t("changed")}</p> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="flex gap-2">
        <Button variant="primary" size="lg" className="flex-1 max-sm:h-11 sm:flex-none" disabled={pending} onClick={() => decide("approved")}>{t("approve")}</Button>
        <Button size="lg" className="flex-1 max-sm:h-11 sm:flex-none" disabled={pending} onClick={() => decide("rejected")}>{t("reject")}</Button>
      </div>
    </div>
  );
}
