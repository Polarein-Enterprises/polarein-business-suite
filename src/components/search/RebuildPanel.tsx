"use client";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { searchAdminStatus, startSearchRebuild } from "@/server/search-actions";
import type { SearchAdminStatus } from "@/server/search/admin";

/** Admins only: how much is indexed, and Rebuild. Polls while a rebuild runs. */
export function RebuildPanel() {
  const [s, setS] = useState<SearchAdminStatus | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const r = await searchAdminStatus();
    if (r.ok) setS(r.data);
  }, []);
  useEffect(() => void load(), [load]);
  const running = s?.status === "running";
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [running, load]);
  if (!s) return null;
  const pct = s.total ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4 text-sm text-ink-3">
      <span className="num">{s.documents.toLocaleString()} indexed · {s.pages.toLocaleString()} pages</span>
      {running ? (
        <span className="flex items-center gap-2" role="status">
          <span className="h-1.5 w-32 overflow-hidden rounded-full bg-hover"><span className="block h-full bg-accent" style={{ width: `${pct}%` }} /></span>
          <span className="num">{s.done}/{s.total}</span>
        </span>
      ) : s.status === "failed" ? (
        <span className="text-danger" title={s.error ?? undefined}>Last rebuild failed</span>
      ) : s.finishedAt ? (
        <span>Rebuilt {new Date(s.finishedAt).toLocaleString()}</span>
      ) : null}
      {err ? <span className="text-danger">{err}</span> : null}
      <Button
        size="sm"
        disabled={running}
        onClick={async () => {
          setErr("");
          const r = await startSearchRebuild();
          if (!r.ok) setErr(r.error);
          await load();
        }}
        className="ml-auto pointer-coarse:h-11"
      >
        Rebuild search
      </Button>
    </div>
  );
}
