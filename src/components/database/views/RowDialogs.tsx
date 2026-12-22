"use client";

/* The questions asked before rows leave a table: move to Trash (TB-1, TB-17) and Move to table (TB-1). */
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { listLinkableDatabases } from "@/server/relation-actions";
import { countSubItems, moveRowsToTable, previewMoveRows } from "@/server/row-actions";

/** `ask(ids, go)` runs `go` at once for up to 10 rows without sub-items; else asks first. */
export function useTrashConfirm() {
  const t = useTranslations("databaseViews.trashRows");
  const [q, setQ] = useState<{ rows: number; subs: number; go: (withSubItems: boolean) => void } | null>(null);
  const ask = async (ids: string[], go: (withSubItems: boolean) => void) => {
    const r = await countSubItems(ids);
    const subs = r.ok ? r.data : 0;
    if (!subs && ids.length <= 10) return go(false);
    setQ({ rows: ids.length, subs, go });
  };
  const answer = (withSubItems: boolean) => {
    q?.go(withSubItems);
    setQ(null);
  };
  const dialog = q ? (
    <Dialog
      open
      onOpenChange={(o) => !o && setQ(null)}
      title={t("title", { count: q.rows })}
      description={q.subs ? t("subItems", { count: q.subs }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={() => setQ(null)}>{t("cancel")}</Button>
          {q.subs ? (
            <>
              <Button variant="secondary" onClick={() => answer(false)}>{t("keep")}</Button>
              <Button variant="danger" onClick={() => answer(true)}>{t("also", { count: q.subs })}</Button>
            </>
          ) : (
            <Button variant="danger" onClick={() => answer(false)}>{t("confirm")}</Button>
          )}
        </>
      }
    />
  ) : null;
  return { ask, dialog };
}

type Preview = Extract<Awaited<ReturnType<typeof previewMoveRows>>, { ok: true }>["data"];

/** `open(ids, databaseId)`: table picker, then what follows and what is lost, then the move. */
export function useMoveRows(onMoved: (targetId: string) => void) {
  const t = useTranslations("databaseViews.moveRows");
  const [q, setQ] = useState<{ ids: string[]; tables: { id: string; title: string }[]; target: string; preview: Preview | null; error: string; busy: boolean } | null>(null);
  const open = async (ids: string[], databaseId: string) => {
    const tables = (await listLinkableDatabases()).filter((d) => d.id !== databaseId);
    setQ({ ids, tables, target: "", preview: null, error: "", busy: false });
  };
  const pick = async (target: string) => {
    if (!q) return;
    setQ({ ...q, target, preview: null, error: "" });
    if (!target) return;
    const r = await previewMoveRows(q.ids, target);
    setQ((now) => (now && now.target === target ? { ...now, preview: r.ok ? r.data : null, error: r.ok ? "" : r.error } : now));
  };
  const move = async () => {
    if (!q?.target) return;
    setQ({ ...q, busy: true });
    const r = await moveRowsToTable(q.ids, q.target);
    if (!r.ok) return setQ({ ...q, busy: false, error: r.error });
    const target = q.target;
    setQ(null);
    onMoved(target);
  };
  const dialog = q ? (
    <Dialog
      open
      onOpenChange={(o) => !o && setQ(null)}
      title={t("title", { count: q.ids.length })}
      footer={
        <>
          <Button variant="ghost" onClick={() => setQ(null)}>{t("cancel")}</Button>
          <Button variant="primary" disabled={!q.preview || q.busy} onClick={() => void move()}>{t("move")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-ink-2">
        <select aria-label={t("table")} value={q.target} onChange={(e) => void pick(e.target.value)} className="h-9 rounded-sm border border-line-input bg-surface px-2 text-base text-ink">
          <option value="">{t("choose")}</option>
          {q.tables.map((d) => (
            <option key={d.id} value={d.id}>{d.title || t("untitled")}</option>
          ))}
        </select>
        {q.preview ? (
          <>
            {q.preview.dropped.length ? (
              <div>
                <p className="font-medium text-danger-ink">{t("lost")}</p>
                <ul className="list-disc pl-5">
                  {q.preview.dropped.map((d) => (
                    <li key={d.name}>{t("lostField", { name: d.name, count: d.rows })}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {q.preview.matched.length ? <p>{t("kept", { names: q.preview.matched.join(", ") })}</p> : null}
            {q.preview.subItems ? <p>{t("subItems", { count: q.preview.subItems })}</p> : null}
          </>
        ) : null}
        {q.error ? <p role="alert" className="text-danger-ink">{q.error}</p> : null}
      </div>
    </Dialog>
  ) : null;
  return { open, dialog };
}
