"use client";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconEye, IconSearch, IconTable } from "@/components/ui/icons";
import { Field, Input, selectClass } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { COLOR_VAR, OPTION_COLORS } from "@/lib/props/registry";
import { countRowsWithoutDate, createCalendarSource, listDateTables, updateCalendarSource } from "@/server/calendar-source-actions";
import type { DateTable, SourceListItem } from "@/server/calendar/sources";

const SEP = " · ";

/**
 * "+ Add table" (PBS-7.4.2) and the same dialog for "Edit" and "Fix this source": a table or a saved view of one, its date field, an
 * optional end field, a label and a colour. `tableId` preselects a table ("Show on calendar" in a table's ••• menu); `source` edits one.
 */
export function AddSourceDialog({ open, onOpenChange, tableId, source, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; tableId?: string; source?: SourceListItem; onSaved: () => void }) {
  const [tab, setTab] = useState<"table" | "view">("table");
  const [query, setQuery] = useState("");
  const [tables, setTables] = useState<DateTable[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(source?.tableId ?? tableId ?? null);
  const [viewId, setViewId] = useState("");
  const [dateId, setDateId] = useState(source?.dateFieldId ?? "");
  const [endId, setEndId] = useState(source?.endDateFieldId ?? "");
  const [label, setLabel] = useState(source?.name ?? "");
  const [touched, setTouched] = useState(Boolean(source));
  const [colour, setColour] = useState<string>(source?.colour ?? "");
  const [wholeTable, setWholeTable] = useState(false);
  const [counts, setCounts] = useState<{ total: number; withoutDate: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const t = useTranslations("calendar.addSource");
  const tColour = useTranslations("calendar.colour");

  useEffect(() => {
    if (!open) return;
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      const r = await listDateTables(source ? undefined : query);
      if (mine !== seq.current) return;
      if (r.ok) setTables(r.data);
      else setError(r.error);
    }, query ? 200 : 0);
    return () => clearTimeout(t);
  }, [open, query, source]);

  const table = useMemo(() => tables?.find((x) => x.tableId === chosen) ?? null, [tables, chosen]);
  // Picking a table (or a view) picks its first date field; the label follows until the person types one.
  useEffect(() => {
    if (!table || source) return;
    if (!table.fields.some((f) => f.id === dateId)) setDateId(table.fields[0]?.id ?? "");
    if (viewId && !table.views.some((v) => v.id === viewId)) setViewId("");
  }, [table, source, dateId, viewId]);
  const field = table?.fields.find((f) => f.id === dateId);
  useEffect(() => {
    if (!touched && table && field) setLabel(`${table.name}${SEP}${field.name}`.slice(0, 80));
  }, [touched, table, field]);
  // The "112 rows · 14 no date" line, for the chosen table, field and view.
  useEffect(() => {
    setCounts(null);
    if (!open || !chosen || !dateId || (tab === "view" && !source?.viewId && !viewId)) return;
    let live = true;
    void countRowsWithoutDate({ tableId: chosen, dateFieldId: dateId, viewId: wholeTable ? null : source ? source.viewId : tab === "view" ? viewId : null }).then((r) => live && r.ok && setCounts(r.data));
    return () => void (live = false);
  }, [open, chosen, dateId, viewId, tab, source, wholeTable]);

  const colourNow = colour || undefined;
  const canSave = Boolean(table && dateId && label.trim() && (source || tab === "table" || viewId));
  const save = async () => {
    if (!table) return;
    setBusy(true);
    setError(null);
    const endDateFieldId = endId || null;
    const r = source
      ? await updateCalendarSource(source.id, { name: label.trim(), dateFieldId: dateId, endDateFieldId, colour: colourNow as never, useWholeTable: wholeTable || undefined })
      : await createCalendarSource({ kind: tab, tableId: table.tableId, viewId: tab === "view" ? viewId : null, dateFieldId: dateId, endDateFieldId, name: touched ? label.trim() : undefined, colour: colourNow as never });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onSaved();
    onOpenChange(false);
  };

  const others = table?.fields.filter((f) => f.id !== dateId && !field?.range) ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={source ? (source.state === "broken" ? t("fixTitle") : t("editTitle")) : t("addTitle")}
      className="max-w-3xl"
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button variant="primary" onClick={save} disabled={!canSave || busy}>
            {source ? t("save") : t("add")}
          </Button>
        </>
      }
    >
      {!source ? (
        <Segmented
          label={t("source")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "table", label: t("table") },
            { value: "view", label: t("savedView") },
          ]}
        />
      ) : null}
      <div className="grid gap-5 min-[720px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {!source ? (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="relative">
              <IconSearch size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} style={{ paddingLeft: 32 }} />
            </div>
            <div role="radiogroup" aria-label={t("tables")} className="flex max-h-72 flex-col gap-0.5 overflow-auto">
              {tables === null ? <div className="h-12 animate-pulse rounded-sm bg-surface-sunken" aria-hidden /> : null}
              {tables?.length === 0 ? <p className="px-2 py-3 text-sm text-ink-3">{t("none")}</p> : null}
              {tables?.map((x) => (
                <button key={x.tableId} type="button" role="radio" aria-checked={chosen === x.tableId} onClick={() => setChosen(x.tableId)} className={cx("flex items-center gap-2.5 rounded-sm px-2.5 py-2 text-left", chosen === x.tableId ? "bg-accent-soft" : "hover:bg-hover")}>
                  <IconTable size={16} className="shrink-0 text-ink-3" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{x.name}</span>
                    <span className="block truncate text-xs text-ink-3">{[x.teamspace, x.fields.map((f) => f.name).join(", ")].filter(Boolean).join(SEP)}</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-3 tabular-nums">{chosen === x.tableId && counts ? t("rowsWithNoDate", { count: counts.total, noDate: counts.withoutDate ? t("noDate", { separator: SEP, count: counts.withoutDate }) : "" }) : t("rows", { count: x.rows })}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-3">
          {table ? (
            <>
              <h3 className="truncate text-base font-semibold text-ink">{table.name}</h3>
              {tab === "view" && !source ? (
                <Field label={t("savedView")}>
                  {(p) => (
                    <select {...p} className={selectClass} value={viewId} onChange={(e) => setViewId(e.target.value)}>
                      <option value="">{t("chooseView")}</option>
                      {table.views.map((v) => (
                        <option key={v.id} value={v.id}>{v.name}</option>
                      ))}
                    </select>
                  )}
                </Field>
              ) : null}
              {source?.kind === "view" ? (
                <Button size="sm" variant={wholeTable ? "primary" : "secondary"} aria-pressed={wholeTable} icon={<IconEye size={14} />} onClick={() => setWholeTable((w) => !w)} className="self-start">
                  {t("wholeTable")}
                </Button>
              ) : null}
              <Field label={t("dateField")}>
                {(p) => (
                  <select {...p} className={selectClass} value={dateId} onChange={(e) => setDateId(e.target.value)}>
                    {table.fields.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={t("endDateField")}>
                {(p) => (
                  <select {...p} className={selectClass} value={endId} onChange={(e) => setEndId(e.target.value)} disabled={Boolean(field?.range)}>
                    <option value="">{t("noEnd")}</option>
                    {others.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={t("label")}>{(p) => <Input {...p} value={label} maxLength={80} onChange={(e) => (setLabel(e.target.value), setTouched(true))} />}</Field>
              <div role="radiogroup" aria-label={t("colour")} className="flex flex-wrap gap-2">
                {OPTION_COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={colour === c} aria-label={tColour(c)} title={tColour(c)} onClick={() => setColour(c)} style={{ background: COLOR_VAR[c] }} className={cx("size-6 rounded-full outline-offset-2", colour === c ? "outline-2 outline-ink" : "")} />
                ))}
              </div>
            </>
          ) : (
            <p className="px-1 py-3 text-sm text-ink-3">{source ? t("loading") : t("pick")}</p>
          )}
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        </div>
      </div>
    </Dialog>
  );
}
