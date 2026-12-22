"use client";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { selectClass } from "@/components/ui/Input";
import { getTaskTable, setTaskTable } from "@/server/calendar-row-actions";

type Data = Extract<Awaited<ReturnType<typeof getTaskTable>>, { ok: true }>["data"];

/** The person's Task table (decision 21): saved on change. Used in the calendar settings gear and, until one is chosen, in the slot popover. */
export function TaskTableSelect({ onSaved, className = "" }: { onSaved?: (sourceId: string | null) => void; className?: string }) {
  const t = useTranslations("calendar.taskTable");
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getTaskTable().then((r) => (r.ok ? setD(r.data) : setError(r.error)));
  }, []);
  const save = async (v: string) => {
    const [tableId, dateFieldId] = v.startsWith("t:") ? v.slice(2).split(":") : [];
    const r = await setTaskTable(tableId ? { tableId, dateFieldId } : v || null);
    if (r.ok) (setD(r.data), setError(null), onSaved?.(r.data.sourceId));
    else setError(r.error);
  };
  if (!d) return error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : <div className="h-9 animate-pulse rounded-md bg-surface" aria-hidden />;
  return (
    <>
      <select aria-label={t("label")} title={t("label")} value={d.sourceId ?? ""} onChange={(e) => save(e.target.value)} className={`${selectClass} ${className}`}>
        <option value="">{d.choices.length || d.tables.length ? t("choose") : t("none")}</option>
        {d.choices.length ? <optgroup label={t("onCalendar")}>{d.choices.map((s) => <option key={s.sourceId} value={s.sourceId}>{s.name || s.tableName || t("untitled")}</option>)}</optgroup> : null}
        {d.tables.length ? <optgroup label={t("other")}>{d.tables.map((x) => <option key={x.tableId} value={`t:${x.tableId}:${x.dateFieldId}`}>{x.teamspace ? `${x.name} · ${x.teamspace}` : x.name}</option>)}</optgroup> : null}
      </select>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </>
  );
}
