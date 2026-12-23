"use client";

/* 7.9 AU-13 "Test with a row": what each step would do. Nothing is written or sent. */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { testRows, testWorkflow } from "@/server/workflow-actions";
import { Select } from "./fields";
import { reach } from "./safe";

type Outcome = Extract<Awaited<ReturnType<typeof testWorkflow>>, { ok: true }>["data"];

export function TestDialog({ workflowId, tableId, stepName, onClose }: { workflowId: string; /** None: a schedule, which has no row. */ tableId: string | undefined; stepName: (nodeId: string) => string; onClose: () => void }) {
  const t = useTranslations("workflows.test");
  const [rows, setRows] = useState<{ id: string; title: string }[] | null>(tableId ? null : []);
  const [rowId, setRowId] = useState("");
  const [result, setResult] = useState<Outcome>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!tableId) return;
    void testRows(tableId).then(
      (r) => (r.ok ? (setRows(r.data), setRowId(r.data[0]?.id ?? "")) : (setRows([]), setError(r.error))),
      () => setRows([]),
    );
  }, [tableId]);
  const run = () =>
    start(async () => {
      setError(undefined);
      setResult(undefined);
      const r = await reach(testWorkflow(workflowId, rowId), t("failed"));
      if (r.ok) setResult(r.data);
      else setError(r.error);
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("title")}
      footer={
        <>
          <Button className="max-sm:h-11" onClick={onClose}>{t("close")}</Button>
          <Button variant="primary" className="max-sm:h-11" disabled={pending || Boolean(tableId && !rowId)} onClick={run}>{t("run")}</Button>
        </>
      }
    >
      {tableId ? (
        !rows ? null : rows.length ? (
          <Select label={t("row")} value={rowId} onChange={(v) => (setRowId(v), setResult(undefined))} options={rows.map((r) => ({ id: r.id, name: r.title || "—" }))} />
        ) : (
          <p className="text-sm text-ink-3">{t("noRows")}</p>
        )
      ) : null}
      <p className="text-sm text-ink-3">{t("note")}</p>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      {result ? (
        <ol aria-live="polite" className="flex flex-col">
          {result.map((r) => (
            <li key={r.nodeId} className="flex justify-between gap-3 border-b border-line-faint py-2 text-sm">
              <span className="font-medium text-ink">{stepName(r.nodeId)}</span>
              <span className="text-ink-2">{t(r.outcome)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </Dialog>
  );
}
