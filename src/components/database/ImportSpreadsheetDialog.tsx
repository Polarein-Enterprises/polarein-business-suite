"use client";

/*
 * 7.2.12 & 7.2.20 Import wizard for CSV and .xlsx files (POST /api/databases/import):
 * - Parses multiple sheets on the server, infers column types, lets the person pick types / column mapping
 * - Detects duplicates on email, phone or a chosen column with per-row or bulk merge/skip/keep, and shows
 *   which fields a merge changes before anything is written
 * The file is sent again for each step; the rows stay on the server. Cells it can't read are listed, not fatal.
 */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { fieldClass, selectAutoClass } from "@/components/ui/Input";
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
  type SkippedRow,
  type UnmatchedCells,
} from "@/lib/import-types";
import type { Prop, PropType } from "@/lib/props/types";

type ImportResult = {
  databaseId: string;
  inserted: number;
  merged: number;
  skipped: number;
  skippedRows: SkippedRow[];
  stopped?: string;
  textColumns: string[];
  unmatched: UnmatchedCells;
  cellErrors: CellError[];
  cellErrorCount: number;
};

// Fields: 44 px and 16 px text on phones (no iOS zoom), compact from 768 px, as Input.
const selectClass = selectAutoClass;
/** Each step's buttons: pinned to the bottom of the scrolling body so they stay reachable on a phone. */
const actionsClass = "sticky bottom-0 flex justify-end gap-2 bg-overlay pt-3";

/** The skipped lines as CSV: sheet, line, why, then the file's own columns. Formula-like cells get an apostrophe (TB-12 logic 11). */
function downloadSkipped(rows: SkippedRow[], head: string[]) {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r.values)))];
  const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
  const lines = [[...head, ...columns], ...rows.map((r) => [r.sheet, String(r.line), r.reason, ...columns.map((c) => r.values[c] ?? "")])];
  const url = URL.createObjectURL(new Blob([`\uFEFF${lines.map((l) => l.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: "skipped-rows.csv" }).click();
  URL.revokeObjectURL(url);
}

function CellErrorList({ errors, total }: { errors: CellError[]; total: number }) {
  const t = useTranslations("database.import");
  if (!total) return null;
  return (
    <div className="flex flex-col gap-1 rounded-sm bg-danger-soft px-2 py-1.5 text-xs">
      <p className="font-medium text-ink">
        {t("cellErrors", { count: total })}
      </p>
      <ul className="max-h-32 overflow-y-auto text-ink-3">
        {errors.map((e, i) => (
          <li key={i} className="truncate">
            {t("cellError", { sheet: e.sheet, row: String(e.row), column: e.column, value: e.value, error: e.error })}
          </li>
        ))}
        {total > errors.length ? <li>{t("andMore", { count: String(total - errors.length) })}</li> : null}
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
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Called just before a new table from the file is opened. */
  onCreated?: () => void;
  /** Set when opened from a table: "Into this table", or new tables next to it. */
  databaseId?: string;
  existingProps?: Prop[];
  teamspaceId?: string | null;
  parentId?: string | null;
}) {
  const router = useRouter();
  const t = useTranslations("database.import");
  const tt = useTranslations("database.propType");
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
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [header, setHeader] = useState(true);
  const [matchCount, setMatchCount] = useState(0);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const abort = useRef<AbortController | null>(null); // closing the dialog cancels a running import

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
    setResult(null);
    setError(null);
    setHeader(true);
    setProgress(null);
    abort.current?.abort();
    abort.current = null;
  };

  async function post<T>(op: "parse" | "check" | "import", f: File, config: object): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
    const qs = new URLSearchParams({ op, mode });
    if (databaseId) qs.set("databaseId", databaseId);
    else {
      if (teamspaceId) qs.set("teamspaceId", teamspaceId);
      if (parentId) qs.set("parentId", parentId);
    }
    const fd = new FormData();
    fd.set("file", f);
    fd.set("config", JSON.stringify({ header, ...config }));
    if (op === "import") qs.set("progress", "1");
    abort.current = new AbortController();
    try {
      const res = await fetch(`/api/databases/import?${qs}`, { method: "POST", body: fd, signal: abort.current.signal });
      if (res.ok && res.headers.get("content-type")?.includes("ndjson") && res.body) {
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let rest = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
          const lines = (rest + chunk.value).split("\n");
          rest = lines.pop()!;
          for (const line of lines) {
            const m = JSON.parse(line);
            if (m.result) return { ok: true, data: m.result as T };
            if (m.error) return { ok: false, error: m.error };
            setProgress(m);
          }
        }
        return { ok: false, error: t("failed") };
      }
      const body = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: body?.error ?? t("failed") };
      return { ok: true, data: body as T };
    } catch {
      return { ok: false, error: t("unreachable") };
    }
  }

  const initMapping = (sheet: SheetPreview) => {
    const next: Record<string, { targetPropId: string; newType: PropType }> = {};
    for (const col of sheet.columns) {
      next[col.header] = { targetPropId: defaultTarget(col.header, targets) ?? "new", newType: col.type === "title" ? "text" : col.type };
    }
    setMappings(next);
  };

  const parse = (f: File, order: DateOrder, withHeader = header) => {
    setError(null);
    if (f.size > MAX_IMPORT_BYTES) return setError(t("tooBig", { max: String(MAX_IMPORT_BYTES / 1024 / 1024) }));
    start(async () => {
      const r = await post<{ sheets: SheetPreview[] }>("parse", f, { dateOrder: order, header: withHeader });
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
    setProgress(null);
    if (r.skipped || r.stopped || r.textColumns.length || r.unmatched.length) {
      setResult(r);
      setStep("done");
      router.refresh();
      return;
    }
    onOpenChange(false);
    reset();
    if (mode === "new") (onCreated?.(), router.push(`/p/${r.databaseId}`));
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
        mergeMode,
      });
      if (!r.ok) return (setProgress(null), setError(r.error));
      finish(r.data);
    } else {
      const chosen = sheets.map((s, index) => ({ s, index })).filter(({ index }) => selectedSheets.has(index));
      if (!chosen.length) return setError(t("chooseSheet"));
      const r = await post<ImportResult>("import", file, {
        dateOrder,
        sheets: chosen.map(({ s, index }) => ({ index, name: s.name, columns: s.columns.map((c) => ({ header: c.header, type: c.type })) })),
      });
      if (!r.ok) return (setProgress(null), setError(r.error));
      finish(r.data);
    }
  };

  const proceedFromConfigure = () => {
    if (!activeSheet || !file) return;
    setError(null);
    if (mode !== "existing") return start(commitImport);
    start(async () => {
      const res = await post<{ matches: DuplicateMatch[]; matchCount: number; cellErrors: CellError[]; cellErrorCount: number }>("check", file, {
        sheetIndex: activeSheetIdx,
        dateOrder,
        mappings: mappingList(),
        matchPropId,
      });
      if (!res.ok) return setError(res.error);
      setCheckErrors({ errors: res.data.cellErrors, total: res.data.cellErrorCount });
      if (res.data.matches.length) {
        setMatches(res.data.matches);
        setMatchCount(res.data.matchCount);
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
      title={t("title")}
      description={t("description")}
      // Phones: a full-screen sheet; the body below scrolls and each step's buttons stay pinned at its foot.
      className="max-sm:h-dvh max-sm:max-h-none! max-sm:rounded-none max-sm:pt-[max(20px,env(safe-area-inset-top))]"
    >
      <div className="flex max-h-[70dvh] min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pr-1 max-sm:max-h-none">
        {step === "upload" ? (
          <div className="flex flex-col gap-3 py-2">
            {databaseId ? (
              <div role="group" aria-label={t("importInto")} className="inline-flex w-fit gap-0.5 rounded-sm bg-hover p-0.5 text-sm">
                <button
                  type="button"
                  onClick={() => setMode("existing")}
                  className={cx("h-7 rounded-xs px-2.5 font-medium transition-colors", mode === "existing" ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}
                >
                  {t("intoThis")}
                </button>
                <button
                  type="button"
                  onClick={() => setMode("new")}
                  className={cx("h-7 rounded-xs px-2.5 font-medium transition-colors", mode === "new" ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}
                >
                  {t("newTables")}
                </button>
              </div>
            ) : null}
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-line-strong bg-surface px-4 py-8 text-center text-sm text-ink-2 transition-colors hover:border-accent hover:bg-accent-soft">
              <span>{pending ? t("reading") : t("choose")}</span>
              <span className="mt-1 text-xs text-ink-3">{t("limits")}</span>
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
                        aria-label={t("importSheet", { name: s.name })}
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

            <label className="flex items-center justify-between gap-2 text-xs">
              <span className="text-ink-3">{t("firstLine")}</span>
              <input
                type="checkbox"
                checked={header}
                disabled={pending}
                onChange={(e) => {
                  setHeader(e.target.checked);
                  if (file) parse(file, dateOrder, e.target.checked);
                }}
              />
            </label>

            <label className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-ink-3">{t("datesMean")}</span>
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
                <option value="dmy">{t("dmy")}</option>
                <option value="mdy">{t("mdy")}</option>
              </select>
            </label>

            {mode === "existing" && existingProps ? (
              <div className="flex flex-col gap-1.5 text-xs">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-ink-3">{t("matchColumn")}</span>
                  <select value={matchPropId} onChange={(e) => setMatchPropId(e.target.value)} className={selectClass}>
                    <option value="auto">{t("auto")}</option>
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
                  const sameName = targets.some((p) => p.name.trim().toLowerCase() === c.header.trim().toLowerCase());
                  return (
                    <div key={c.header} className="grid grid-cols-2 items-center gap-2 rounded-sm bg-surface px-2 py-1.5 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:py-1">
                      <span className="col-span-2 truncate text-ink sm:col-span-1">{c.header}</span>
                      <select
                        value={m.targetPropId}
                        aria-label={t("whereGoes", { column: c.header })}
                        onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, targetPropId: e.target.value } }))}
                        className={selectClass}
                      >
                        {sameName ? null : <option value="new">{t("newColumn")}</option>}
                        <option value="skip">{t("skipColumn")}</option>
                        {targets.map((p) => (
                          <option key={p.id} value={p.id}>
                            → {p.name}
                            {p.type === "person" ? t("byPerson") : p.type === "relation" ? t("byRelation") : ""}
                          </option>
                        ))}
                      </select>
                      {m.targetPropId === "new" ? (
                        <select
                          value={m.newType}
                          aria-label={t("newType", { column: c.header })}
                          onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, newType: e.target.value as PropType } }))}
                          className={selectClass}
                        >
                          {IMPORTABLE_TYPES.filter((k) => k !== "title").map((k) => (
                            <option key={k} value={k}>
                              {tt(k)}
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
                      <p className="truncate text-ink-3">{c.samples.slice(0, 3).join(", ") || t("empty")}</p>
                    </div>
                    <select
                      value={c.type}
                      aria-label={t("typeOf", { column: c.header })}
                      onChange={(e) => setSheetColType(activeSheetIdx, c.header, e.target.value as PropType)}
                      className={selectClass}
                    >
                      {IMPORTABLE_TYPES.map((k) => (
                        <option key={k} value={k}>
                          {tt(k)}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <div className={actionsClass}>
              <Button variant="ghost" onClick={reset}>
                {t("back")}
              </Button>
              <Button variant="primary" disabled={pending} onClick={proceedFromConfigure}>
                {pending ? t("working") : mode === "existing" ? t("next") : t("importRows", { count: String(rowsToImport) })}
              </Button>
            </div>
          </div>
        ) : null}

        {step === "duplicates" ? (
          <div className="flex flex-col gap-3 text-sm">
            <p className="font-medium text-ink">
              {t("exists", { count: matchCount })}
            </p>
            <div role="radiogroup" aria-label={t("duplicates")} className="inline-flex w-fit gap-0.5 rounded-sm bg-hover p-0.5">
              {(
                [
                  ["merge", t("merge"), t("mergeTip")],
                  ["skip", t("skip"), t("skipTip")],
                  ["keep", t("keep"), t("keepTip")],
                ] as const
              ).map(([v, label, tip]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={defaultRes === v}
                  title={tip}
                  onClick={() => setDefaultRes(v)}
                  className={cx("h-7 rounded-xs px-2.5 font-medium transition-colors", defaultRes === v ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}
                >
                  {label}
                </button>
              ))}
            </div>
            {defaultRes === "merge" ? (
              <select value={mergeMode} aria-label={t("mergeMode")} onChange={(e) => setMergeMode(e.target.value as MergeMode)} className={cx(selectClass, "w-fit text-xs")}>
                <option value="fill">{t("fill")}</option>
                <option value="overwrite">{t("overwrite")}</option>
              </select>
            ) : null}
            <ul className="max-h-40 overflow-y-auto text-xs text-ink-3">
              {matches.slice(0, 50).map((m) => (
                <li key={m.incomingIndex} className="truncate">
                  {t("matchRow", { row: String(m.incomingIndex + 1), title: m.existingTitle })}
                </li>
              ))}
              {matchCount > 50 ? <li>{t("andMore", { count: String(matchCount - 50) })}</li> : null}
            </ul>
            <CellErrorList errors={checkErrors.errors} total={checkErrors.total} />
            <div className={actionsClass}>
              <Button variant="ghost" onClick={() => setStep("configure")}>
                {t("back")}
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => start(commitImport)}>
                {pending ? t("importing") : t("complete")}
              </Button>
            </div>
          </div>
        ) : null}

        {step === "done" && result ? (
          <div className="flex flex-col gap-3 text-sm">
            <p className="text-ink">
              {t("imported", { count: result.inserted, merged: result.merged, skipped: result.skipped })}
            </p>
            {result.textColumns.length ? (
              <p className="text-xs text-ink-2">{t("textColumns", { columns: result.textColumns.join(", ") })}</p>
            ) : null}
            {result.unmatched.length ? (
              <p className="text-xs text-ink-2">
                {t("unmatched", { list: result.unmatched.map((u) => t("unmatchedItem", { column: u.column, count: u.count })).join(", ") })}
              </p>
            ) : null}
            {result.stopped ? <p role="alert" className="text-xs text-danger-ink">{t("stopped", { reason: result.stopped })}</p> : null}
            <CellErrorList errors={result.cellErrors} total={result.cellErrorCount} />
            {result.skippedRows.length ? (
              <Button variant="secondary" size="sm" className="self-start" onClick={() => downloadSkipped(result.skippedRows, [t("sheet"), t("line"), t("reason")])}>
                {t("downloadSkipped")}
              </Button>
            ) : null}
            <div className={actionsClass}>
              <Button
                variant="primary"
                onClick={() => {
                  const id = result.databaseId;
                  onOpenChange(false);
                  reset();
                  if (mode === "new") (onCreated?.(), router.push(`/p/${id}`));
                }}
              >
                {mode === "new" ? t("openTable") : t("done")}
              </Button>
            </div>
          </div>
        ) : null}

        {progress ? (
          <label className="flex flex-col gap-1 text-xs text-ink-3">
            {t("progress", { done: String(progress.done), total: String(progress.total) })}
            <progress className="h-2 w-full accent-accent" max={progress.total} value={progress.done} />
          </label>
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
