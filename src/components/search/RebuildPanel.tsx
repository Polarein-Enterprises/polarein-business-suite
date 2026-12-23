"use client";
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime, formatNumber } from "@/lib/format";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { searchAdminStatus, startSearchRebuild } from "@/server/search-actions";
import type { SearchAdminStatus } from "@/server/search/admin";

/** Settings ▸ Search and alerts, admins only: how much is indexed, and Rebuild. Polls while a rebuild runs. */
export function RebuildPanel() {
  const t = useTranslations("workspaceTools.search");
  const loc = useUserLocale();
  const [s, setS] = useState<SearchAdminStatus | null>(null);
  const [err, setErr] = useState("");
  const [asking, setAsking] = useState(false);
  const load = useCallback(async () => {
    const r = await searchAdminStatus();
    if (r.ok) setS(r.data);
  }, []);
  useEffect(() => void load(), [load]);
  const running = s?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [running, load]);
  if (!s) return null;
  const browser = new Intl.DateTimeFormat().resolvedOptions();
  const pct = s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-3">
      <span className="num">{t("indexed", { documents: formatNumber(s.documents, loc, browser.locale), pages: formatNumber(s.pages, loc, browser.locale) })}</span>
      {running ? (
        <span className="flex items-center gap-2" role="status">
          <span className="h-1.5 w-32 overflow-hidden rounded-full bg-hover"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
          <span className="num">{s.done}/{s.total}</span>
        </span>
      ) : s.status === "failed" ? (
        <span className="text-danger" title={s.error ?? undefined}>{t("rebuildFailed")}</span>
      ) : s.finishedAt ? (
        <span>{t("rebuilt", { date: formatDateTime(s.finishedAt, loc, browser, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) })}</span>
      ) : null}
      {err ? <span className="text-danger">{err}</span> : null}
      <Button size="sm" disabled={running} onClick={() => setAsking(true)} className="ml-auto pointer-coarse:h-11">
        {t("rebuild")}
      </Button>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title={t("rebuildConfirm")}
        description={t("rebuildConfirmHint")}
        footer={
          <>
            <Button variant="ghost" className="pointer-coarse:h-11" onClick={() => setAsking(false)}>{t("cancel")}</Button>
            <Button
              variant="primary"
              className="pointer-coarse:h-11"
              onClick={async () => {
                setAsking(false);
                setErr("");
                const r = await startSearchRebuild();
                if (!r.ok) setErr(r.error);
                await load();
              }}
            >
              {t("rebuildGo")}
            </Button>
          </>
        }
      />
    </div>
  );
}
