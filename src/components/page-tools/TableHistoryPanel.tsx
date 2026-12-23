"use client";

/*
 * Table history (7.2): saved versions of a table by time and author, what each holds (rows, columns, views), a manual
 * "Save version", and Restore. Restore saves the current state first, so it can itself be undone from here.
 */
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { listTableVersions, previewTableVersion, restoreDeletedField, restoreTableVersion, saveTableVersion } from "@/server/table-version-actions";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { useFormatWhen } from "./HistoryPanel";

type Version = Extract<Awaited<ReturnType<typeof listTableVersions>>, { ok: true }>["data"][number];
type Summary = Extract<Awaited<ReturnType<typeof previewTableVersion>>, { ok: true }>["data"];

export function TableHistoryPanel({ tableId, open, onOpenChange, locked, onRestored }: { tableId: string; open: boolean; onOpenChange: (o: boolean) => void; locked: boolean; onRestored?: () => void }) {
  const t = useTranslations("page.tableHistory");
  const when = useFormatWhen();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  const load = useCallback(
    (pick?: string) =>
      listTableVersions(tableId).then((r) => {
        if (!r.ok) return setError(r.error);
        setVersions(r.data);
        setSelected((s) => pick ?? s ?? r.data[0]?.id ?? null);
      }),
    [tableId],
  );
  useEffect(() => {
    if (open) {
      setError("");
      void load();
    }
  }, [open, load]);

  useEffect(() => {
    setSummary(null);
    if (!selected) return;
    let live = true;
    void previewTableVersion(selected).then((r) => live && (r.ok ? setSummary(r.data) : setError(r.error)));
    return () => void (live = false);
  }, [selected]);

  const save = () =>
    start(async () => {
      const r = await saveTableVersion(tableId);
      if (!r.ok) return setError(r.error);
      setError("");
      await load(r.data);
    });
  const field = versions?.find((v) => v.id === selected)?.field;
  const restoreField = () =>
    start(async () => {
      const r = await restoreDeletedField(selected!);
      if (!r.ok) return setError(r.error);
      onOpenChange(false);
      onRestored?.();
    });
  const restore = () =>
    start(async () => {
      const r = await restoreTableVersion(selected!);
      if (!r.ok) return setError(r.error);
      onRestored?.();
      // Stays open to say what was not put back.
      if (r.data.left) return setError(t("leftElsewhere", { count: r.data.left }));
      onOpenChange(false);
    });

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      description={t("note")}
      className="sm:w-[640px]"
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto self-center text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
          <Button variant="secondary" disabled={pending} onClick={save}>
            {t("save")}
          </Button>
          {field ? (
            <Button variant="secondary" disabled={pending || locked} onClick={restoreField} title={locked ? t("unlockFirst") : undefined}>
              {t("restoreField", { name: field })}
            </Button>
          ) : null}
          <Button variant="primary" disabled={!selected || pending || locked} onClick={restore} title={locked ? t("unlockFirst") : undefined}>
            {pending ? t("working") : t("restore")}
          </Button>
        </>
      }
    >
      {versions && !versions.length ? (
        <p className="text-base text-ink-3">{t("none")}</p>
      ) : (
        <div className="grid h-full min-h-[300px] gap-4 sm:grid-cols-[220px_minmax(0,1fr)]">
          <ul aria-label={t("versions")} className="flex max-h-[60dvh] flex-col gap-px overflow-y-auto sm:max-h-none">
            {(versions ?? []).map((v) => (
              <li key={v.id}>
                <button type="button" aria-current={selected === v.id} onClick={() => setSelected(v.id)} className={cx("flex w-full min-w-0 flex-col items-start rounded-sm px-3 py-2 text-left transition-colors", selected === v.id ? "bg-accent-soft text-ink" : "text-ink-2 hover:bg-hover hover:text-ink")}>
                  <span className="num text-base">{when(v.at)}</span>
                  <span className="w-full truncate text-sm text-ink-3">{v.label ?? (v.auto ? t("automatic") : t("saved"))}{v.by ? `, ${v.by}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-3 rounded-md border border-line p-4 text-base text-ink-2">
            {summary ? (
              <>
                <p className="num text-ink">
                  {t("summary", { rows: summary.rows, trashed: summary.trashed || 0, columns: summary.columns.length, views: summary.views })}
                </p>
                <p className="text-sm text-ink-3">{summary.columns.join(", ") || t("noColumns")}</p>
              </>
            ) : (
              <p className="text-sm text-ink-3">{selected ? t("loading") : ""}</p>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
