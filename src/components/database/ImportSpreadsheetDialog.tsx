"use client";

/*
 * 7.2.12 & 7.2.20 Import wizard for CSV and .xlsx files (POST /api/databases/import):
 * - Parses multiple sheets on the server, infers column types, lets the person pick types / column mapping
 * - Detects duplicates on email, phone or a chosen column with per-row or bulk merge/skip/keep, and shows
 *   which fields a merge changes before anything is written
 * The file is sent again for each step; the rows stay on the server. Cells it can't read are listed, not fatal.
 */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { TYPE_LABEL } from "@/lib/db-props";
import { defaultTarget, MAPPABLE_TYPES } from "@/lib/import-mapping";
import {
  IMPORTABLE_TYPES,
  MAX_IMPORT_BYTES,
  type CellError,
  type DateOrder,
  type DuplicateMatch,
  type DuplicateResolution,
  type MergeMode,
  type SheetPreview,
  type UnmatchedCells,
} from "@/lib/import-types";
import type { Prop, PropType } from "@/lib/props/types";

type ImportResult = {
  databaseId: string;
  inserted: number;
  merged: number;
  skipped: number;
  textColumns: string[];
  unmatched: UnmatchedCells;
  cellErrors: CellError[];
  cellErrorCount: number;
};

// Fields: 44 px and 16 px text on phones (no iOS zoom), compact from 768 px, as Input.
const selectClass = cx(fieldClass.replace("w-full ", ""), "h-11 min-w-0 border-line-input px-3 text-base min-[768px]:h-7 min-[768px]:px-2 min-[768px]:text-sm");
/** Each step's buttons: pinned to the bottom of the scrolling body so they stay reachable on a phone. */
const actionsClass = "sticky bottom-0 flex justify-end gap-2 bg-overlay pt-3";

function CellErrorList({ errors, total }: { errors: CellError[]; total: number }) {
  if (!total) return null;
  return (
    <div className="flex flex-col gap-1 rounded-sm bg-danger-soft px-2 py-1.5 text-xs">
      <p className="font-medium text-ink">
        {total} {total === 1 ? "cell" : "cells"} couldn’t be read and {total === 1 ? "is" : "are"} left empty
      </p>
      <ul className="max-h-32 overflow-y-auto text-ink-3">
        {errors.map((e, i) => (
          <li key={i} className="truncate">
            {e.sheet} row {e.row} · {e.column} · “{e.value}”: {e.error}
          </li>
        ))}
        {total > errors.length ? <li>and {total - errors.length} more</li> : null}
      </ul>
    </div>
  );
}

export function ImportSpreadsheetDialog({
  open,
  onOpenChange,
  databaseId,
  existingProps,
  teamspaceId = null,
  parentId = null,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Set when opened from a table: "Into this table", or new tables next to it. */
  databaseId?: string;
  existingProps?: Prop[];
  teamspaceId?: string | null;
  parentId?: string | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"upload" | "configure" | "duplicates" | "done">("upload");
  const [file, setFile] = useState<File | null>(null);
  const [dateOrder, setDateOrder] = useState<DateOrder>("dmy");
  const [sheets, setSheets] = useState<SheetPreview[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<Set<number>>(new Set([0]));
  const [mode, setMode] = useState<"new" | "existing">(databaseId ? "existing" : "new");
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [mappings, setMappings] = useState<Record<string, { targetPropId: string; newType: PropType }>>({});
  const [matchPropId, setMatchPropId] = useState<string>("auto");
  const [matches, setMatches] = useState<DuplicateMatch[]>([]);
  const [checkErrors, setCheckErrors] = useState<{ errors: CellError[]; total: number }>({ errors: [], total: 0 });
  const [defaultRes, setDefaultRes] = useState<DuplicateResolution>("skip");
  const [mergeMode, setMergeMode] = useState<MergeMode>("fill");
  const [decisions, setDecisions] = useState<Record<string, DuplicateResolution>>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // Formula, rollup, file and other read-only columns can't be filled; Person and Relation fill by name / title.
  const targets = (existingProps ?? []).filter((p) => MAPPABLE_TYPES.includes(p.type));
  const matchTargets = targets.filter((p) => IMPORTABLE_TYPES.includes(p.type));

  const reset = () => {
    setStep("upload");
    setFile(null);
    setSheets([]);
    setSelectedSheets(new Set([0]));
    setMappings({});
    setMatches([]);
    setCheckErrors({ errors: [], total: 0 });
    setDecisions({});
    setResult(null);
    setError(null);
  };

  async function post<T>(op: "parse" | "check" | "import", f: File, config: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
    const qs = new URLSearchParams({ op, mode });
    if (databaseId) qs.set("databaseId", databaseId);
    else {
      if (teamspaceId) qs.set("teamspaceId", teamspaceId);
      if (parentId) qs.set("parentId", parentId);
    }
    const fd = new FormData();
    fd.set("file", f);
    fd.set("config", JSON.stringify(config));
    try {
      const res = await fetch(`/api/databases/import?${qs}`, { method: "POST", body: fd });
      const body = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: body?.error ?? "The import failed. Try again." };
      return { ok: true, data: body as T };
    } catch {
      return { ok: false, error: "Couldn’t reach the server. Check your connection and try again." };
    }
  }

  const initMapping = (sheet: SheetPreview) => {
    const next: Record<string, { targetPropId: string; newType: PropType }> = {};
    for (const col of sheet.columns) {
      next[col.header] = { targetPropId: defaultTarget(col.header, targets) ?? "new", newType: col.type === "title" ? "text" : col.type };
    }
    setMappings(next);
  };

  const parse = (f: File, order: DateOrder) => {
    setError(null);
    if (f.size > MAX_IMPORT_BYTES) return setError(`Files up to ${MAX_IMPORT_BYTES / 1024 / 1024} MB can be imported.`);
    start(async () => {
      const r = await post<{ sheets: SheetPreview[] }>("parse", f, { dateOrder: order });
      if (!r.ok) return setError(r.error);
      setFile(f);
      setSheets(r.data.sheets);
      setSelectedSheets(new Set(r.data.sheets.map((_, i) => i)));
      setActiveSheetIdx(0);
      if (r.data.sheets[0] && existingProps) initMapping(r.data.sheets[0]);
      setStep("configure");
    });
  };

  const activeSheet = sheets[activeSheetIdx];
  const mappingList = () =>
    activeSheet.headers.map((h) => ({ header: h, targetPropId: mappings[h]?.targetPropId ?? "new", newType: mappings[h]?.newType ?? "text" }));

  const finish = (r: ImportResult) => {
    if (r.cellErrorCount || r.textColumns.length || r.unmatched.length) {
      setResult(r);
      setStep("done");
      router.refresh();
      return;
    }
    onOpenChange(false);
    reset();
    if (mode === "new") router.push(`/p/${r.databaseId}`);
    else router.refresh();
  };

  const commitImport = async () => {
    if (!file || !activeSheet) return;
    setError(null);
    if (mode === "existing") {
      const r = await post<ImportResult>("import", file, {
        sheetIndex: activeSheetIdx,
        dateOrder,
        mappings: mappingList(),
        matchPropId,
        defaultResolution: defaultRes,
        decisions,
        mergeMode,
      });
      if (!r.ok) return setError(r.error);
      finish(r.data);
    } else {
      const chosen = sheets.map((s, index) => ({ s, index })).filter(({ index }) => selectedSheets.has(index));
      if (!chosen.length) return setError("Choose at least one sheet to import.");
      const r = await post<ImportResult>("import", file, {
        dateOrder,
        sheets: chosen.map(({ s, index }) => ({ index, name: s.name, columns: s.columns.map((c) => ({ header: c.header, type: c.type })) })),
      });
      if (!r.ok) return setError(r.error);
      finish(r.data);
    }
  };

  const proceedFromConfigure = () => {
    if (!activeSheet || !file) return;
    setError(null);
    if (mode !== "existing") return start(commitImport);
    start(async () => {
      const res = await post<{ matches: DuplicateMatch[]; cellErrors: CellError[]; cellErrorCount: number }>("check", file, {
        sheetIndex: activeSheetIdx,
        dateOrder,
        mappings: mappingList(),
        matchPropId,
      });
      if (!res.ok) return setError(res.error);
      setCheckErrors({ errors: res.data.cellErrors, total: res.data.cellErrorCount });
      if (res.data.matches.length) {
        setMatches(res.data.matches);
        setStep("duplicates");
      } else await commitImport();
    });
  };

  const setSheetColType = (idx: number, header: string, type: PropType) => {
    setSheets((prev) => prev.map((s, i) => (i === idx ? { ...s, columns: s.columns.map((c) => (c.header === header ? { ...c, type } : c)) } : s)));
  };

  const rowsToImport = mode === "new" ? sheets.reduce((n, s, i) => n + (selectedSheets.has(i) ? s.rowCount : 0), 0) : (activeSheet?.rowCount ?? 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title="Import CSV or Excel"
      description="Supports .csv and .xlsx files. Multi-sheet workbooks create one table per sheet."
      // Phones: a full-screen sheet; the body below scrolls and each step's buttons stay pinned at its foot.
      className="max-sm:h-dvh max-sm:max-h-none! max-sm:rounded-none max-sm:pt-[max(20px,env(safe-area-inset-top))]"
    >
      <div className="flex max-h-[70dvh] min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-1 max-sm:max-h-none">
        {step === "upload" ? (
          <div className="flex flex-col gap-3 py-2">
            {databaseId ? (
              <div role="group" aria-label="Import into" className="inline-flex w-fit gap-0.5 rounded-sm bg-hover p-0.5 text-sm">
                <button
                  type="button"
                  onClick={() => setMode("existing")}
                  className={cx("h-7 rounded-xs px-2.5 font-medium transition-colors", mode === "existing" ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}
                >
                  Into this table
                </button>
                <button
                  type="button"
                  onClick={() => setMode("new")}
                  className={cx("h-7 rounded-xs px-2.5 font-medium transition-colors", mode === "new" ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}
                >
                  Create new table(s)
                </button>
              </div>
            ) : null}
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-line-strong bg-surface px-4 py-8 text-center text-sm text-ink-2 transition-colors hover:border-accent hover:bg-accent-soft">
              <span>{pending ? "Reading file…" : "Choose a .csv or .xlsx file"}</span>
              <span className="mt-1 text-xs text-ink-3">Up to 10 MB, 5,000 rows per sheet. For .xls, save as .xlsx or CSV first.</span>
              <input
                type="file"
                accept=".csv,.tsv,.xlsx"
                hidden
                disabled={pending}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) parse(f, dateOrder);
                }}
              />
            </label>
          </div>
        ) : null}

        {step === "configure" && activeSheet ? (
          <div className="flex flex-col gap-3">
            {sheets.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2 text-xs">
                {sheets.map((s, i) => (
                  <div key={s.name + i} className="flex items-center gap-1">
                    {mode === "new" ? (
                      <input
                        type="checkbox"
                        aria-label={`Import ${s.name}`}
                        checked={selectedSheets.has(i)}
                        onChange={(e) => {
                          const next = new Set(selectedSheets);
                          if (e.target.checked) next.add(i);
                          else next.delete(i);
                          setSelectedSheets(next);
                        }}
                      />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSheetIdx(i);
                        if (existingProps) initMapping(s);
                      }}
                      className={cx("num h-6 rounded-sm px-2 transition-colors", i === activeSheetIdx ? "bg-active font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
                    >
                      {s.name} ({s.rowCount})
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <label className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-ink-3">Dates like 01/02/2026 mean</span>
              <select
                value={dateOrder}
                disabled={pending}
                onChange={(e) => {
                  const order = e.target.value as DateOrder;
                  setDateOrder(order);
                  if (file) parse(file, order); // re-infers the column types
                }}
                className={selectClass}
              >
                <option value="dmy">1 February (dd/mm/yyyy)</option>
                <option value="mdy">2 January (mm/dd/yyyy)</option>
              </select>
            </label>

            {mode === "existing" && existingProps ? (
              <div className="flex flex-col gap-1.5 text-xs">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-ink-3">Duplicate check column:</span>
                  <select value={matchPropId} onChange={(e) => setMatchPropId(e.target.value)} className={selectClass}>
                    <option value="auto">Auto (Email / Phone / Name)</option>
                    {matchTargets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                {activeSheet.columns.map((c) => {
                  const m = mappings[c.header] ?? { targetPropId: "new", newType: c.type };
                  // A field with this name exists: the import fills it, so no second column of that name is offered.
                  const sameName = defaultTarget(c.header, targets);
                  return (
                    <div key={c.header} className="grid grid-cols-2 items-center gap-2 rounded-sm bg-surface px-2 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:py-1">
                      <span className="col-span-2 truncate text-ink sm:col-span-1">{c.header}</span>
                      <select
                        value={m.targetPropId}
                        aria-label={`Where ${c.header} goes`}
                        onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, targetPropId: e.target.value } }))}
                        className={selectClass}
                      >
                        {sameName ? null : <option value="new">+ New column</option>}
                        <option value="skip">Skip column</option>
                        {targets.map((p) => (
                          <option key={p.id} value={p.id}>
                            → {p.name}
                            {p.type === "person" ? " (by name or email)" : p.type === "relation" ? " (by row title)" : ""}
                          </option>
                        ))}
                      </select>
                      {m.targetPropId === "new" ? (
                        <select
                          value={m.newType}
                          aria-label={`Type of the new ${c.header} column`}
                          onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, newType: e.target.value as PropType } }))}
                          className={selectClass}
                        >
                          {IMPORTABLE_TYPES.filter((t) => t !== "title").map((t) => (
                            <option key={t} value={t}>
                              {TYPE_LABEL[t] ?? t}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-ink-3" />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 text-xs">
                {activeSheet.columns.map((c) => (
                  <div key={c.header} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-sm bg-surface px-2 py-1">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{c.header}</p>
                      <p className="truncate text-ink-3">{c.samples.slice(0, 3).join(", ") || "Empty"}</p>
                    </div>
                    <select
                      value={c.type}
                      aria-label={`Type of ${c.header}`}
                      onChange={(e) => setSheetColType(activeSheetIdx, c.header, e.target.value as PropType)}
                      className={selectClass}
                    >
                      {IMPORTABLE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {TYPE_LABEL[t] ?? t}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <div className={actionsClass}>
              <Button variant="ghost" onClick={reset}>
                Back
              </Button>
              <Button variant="primary" disabled={pending} onClick={proceedFromConfigure}>
                {pending ? "Working…" : mode === "existing" ? "Next" : `Import ${rowsToImport} rows`}
              </Button>
            </div>
          </div>
        ) : null}

        {step === "duplicates" ? (
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-ink">{matches.length} potential duplicate(s) found</span>
              <div className="flex flex-wrap gap-2">
                <select value={defaultRes} aria-label="What to do with duplicates" onChange={(e) => setDefaultRes(e.target.value as DuplicateResolution)} className={selectClass}>
                  <option value="skip">Default: Skip duplicates</option>
                  <option value="merge">Default: Merge into the existing row</option>
                  <option value="keep">Default: Keep both</option>
                </select>
                <select value={mergeMode} aria-label="How a merge treats existing values" onChange={(e) => setMergeMode(e.target.value as MergeMode)} className={selectClass}>
                  <option value="fill">Merge fills empty fields only</option>
                  <option value="overwrite">Merge overwrites existing values</option>
                </select>
              </div>
            </div>
            <div className="flex flex-col gap-1 sm:max-h-64 sm:overflow-y-auto">
              {matches.map((m) => {
                const decision = decisions[String(m.incomingIndex)] ?? defaultRes;
                const changes = (m.changes ?? []).filter((c) => mergeMode === "overwrite" || c.existingEmpty);
                return (
                  <div key={m.incomingIndex} className="flex flex-col gap-1 rounded-sm bg-surface px-2 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-ink">
                          Row #{m.incomingIndex + 1} matches “{m.existingTitle}”
                        </p>
                        <p className="truncate text-ink-3">{m.matchedValue}</p>
                      </div>
                      <select
                        value={decision}
                        aria-label={`Row ${m.incomingIndex + 1}`}
                        onChange={(e) => setDecisions((prev) => ({ ...prev, [String(m.incomingIndex)]: e.target.value as DuplicateResolution }))}
                        className={selectClass}
                      >
                        <option value="skip">Skip</option>
                        <option value="merge">Merge</option>
                        <option value="keep">Keep both</option>
                      </select>
                    </div>
                    {decision === "merge" ? (
                      changes.length ? (
                        <ul className="text-ink-2">
                          {changes.map((c) => (
                            <li key={c.name} className="truncate">
                              {c.name}: <span className="text-ink-3">{c.before || "empty"}</span> → {c.after}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-ink-3">Merging changes nothing on this row.</p>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
            <CellErrorList errors={checkErrors.errors} total={checkErrors.total} />
            <div className={actionsClass}>
              <Button variant="ghost" onClick={() => setStep("configure")}>
                Back
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => start(commitImport)}>
                {pending ? "Importing…" : "Complete import"}
              </Button>
            </div>
          </div>
        ) : null}

        {step === "done" && result ? (
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-ink">
              Imported {result.inserted} {result.inserted === 1 ? "row" : "rows"}
              {result.merged ? `, merged ${result.merged}` : ""}
              {result.skipped ? `, skipped ${result.skipped}` : ""}.
            </p>
            {result.textColumns.length ? (
              <p className="text-xs text-ink-2">Too many different values for a select, so these became text columns: {result.textColumns.join(", ")}.</p>
            ) : null}
            {result.unmatched.length ? (
              <p className="text-xs text-ink-2">
                Left empty because no person or row matched:{" "}
                {result.unmatched.map((u) => `${u.column} (${u.count} ${u.count === 1 ? "value" : "values"})`).join(", ")}.
              </p>
            ) : null}
            <CellErrorList errors={result.cellErrors} total={result.cellErrorCount} />
            <div className={actionsClass}>
              <Button
                variant="primary"
                onClick={() => {
                  const id = result.databaseId;
                  onOpenChange(false);
                  reset();
                  if (mode === "new") router.push(`/p/${id}`);
                }}
              >
                {mode === "new" ? "Open table" : "Done"}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
