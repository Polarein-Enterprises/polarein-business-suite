"use client";

/*
 * 7.2.12 & 7.2.20 Import wizard for CSV, .xlsx and .xls files:
 * - Parses multiple sheets, infers column types, lets user pick types / column mapping
 * - Detects duplicates on email, phone or chosen column with per-row or bulk merge/skip/keep
 */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { checkImportDuplicatesAction, executeSpreadsheetImport, parseImportFileAction, type InferredSheetPreview } from "@/server/import-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { TYPE_LABEL } from "@/lib/db-props";
import type { Prop, PropType } from "@/lib/props/types";
import { IMPORTABLE_TYPES, type DuplicateMatch, type DuplicateResolution } from "@/lib/spreadsheet";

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
  databaseId?: string;
  existingProps?: Prop[];
  teamspaceId?: string | null;
  parentId?: string | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"upload" | "configure" | "duplicates">("upload");
  const [sheets, setSheets] = useState<InferredSheetPreview[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<Set<number>>(new Set([0]));
  const [mode, setMode] = useState<"new" | "existing">(databaseId ? "existing" : "new");
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [mappings, setMappings] = useState<Record<string, { targetPropId: string; newType: PropType }>>({});
  const [matchPropId, setMatchPropId] = useState<string>("auto");
  const [matches, setMatches] = useState<DuplicateMatch[]>([]);
  const [defaultRes, setDefaultRes] = useState<DuplicateResolution>("skip");
  const [decisions, setDecisions] = useState<Record<string, DuplicateResolution>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const reset = () => {
    setStep("upload");
    setSheets([]);
    setSelectedSheets(new Set([0]));
    setMappings({});
    setMatches([]);
    setDecisions({});
    setError(null);
  };

  const initMapping = (sheet: InferredSheetPreview) => {
    const next: Record<string, { targetPropId: string; newType: PropType }> = {};
    for (const col of sheet.columns) {
      const hit = existingProps?.find((p) => p.name.toLowerCase() === col.header.toLowerCase());
      next[col.header] = {
        targetPropId: hit ? hit.id : "new",
        newType: col.type,
      };
    }
    setMappings(next);
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    start(async () => {
      const fd = new FormData();
      fd.set("file", file);
      const r = await parseImportFileAction(fd);
      if (!r.ok) return setError(r.error);
      setSheets(r.data);
      setSelectedSheets(new Set(r.data.map((_, i) => i)));
      setActiveSheetIdx(0);
      if (r.data[0] && existingProps) initMapping(r.data[0]);
      setStep("configure");
    });
  };

  const activeSheet = sheets[activeSheetIdx];

  const proceedFromConfigure = () => {
    if (!activeSheet) return;
    setError(null);
    if (mode === "existing" && databaseId) {
      start(async () => {
        const list = activeSheet.headers.map((h) => ({
          header: h,
          targetPropId: mappings[h]?.targetPropId ?? "new",
          newType: mappings[h]?.newType ?? "text",
        }));
        const res = await checkImportDuplicatesAction({
          databaseId,
          mappings: list,
          rows: activeSheet.rows,
          matchPropId,
        });
        if (!res.ok) return setError(res.error);
        if (res.data.matches.length) {
          setMatches(res.data.matches);
          setStep("duplicates");
        } else {
          await commitImport();
        }
      });
    } else {
      start(commitImport);
    }
  };

  const commitImport = async () => {
    if (!sheets.length) return;
    setError(null);
    if (mode === "existing" && databaseId && activeSheet) {
      const list = activeSheet.headers.map((h) => ({
        header: h,
        targetPropId: mappings[h]?.targetPropId ?? "new",
        newType: mappings[h]?.newType ?? "text",
      }));
      const r = await executeSpreadsheetImport({
        mode: "existing",
        databaseId,
        mappings: list,
        rows: activeSheet.rows,
        matchPropId,
        defaultResolution: defaultRes,
        decisions,
      });
      if (!r.ok) return setError(r.error);
      onOpenChange(false);
      reset();
      router.refresh();
    } else {
      const chosen = sheets.filter((_, i) => selectedSheets.has(i));
      if (!chosen.length) return setError("Choose at least one sheet to import.");
      const r = await executeSpreadsheetImport({
        mode: "new",
        teamspaceId,
        parentId,
        sheets: chosen.map((s) => ({
          name: s.name,
          columns: s.columns.map((c) => ({ header: c.header, type: c.type })),
          rows: s.rows,
        })),
      });
      if (!r.ok) return setError(r.error);
      onOpenChange(false);
      reset();
      if (r.data.databaseId) router.push(`/p/${r.data.databaseId}`);
    }
  };

  const setSheetColType = (idx: number, header: string, type: PropType) => {
    setSheets((prev) =>
      prev.map((s, i) =>
        i === idx ? { ...s, columns: s.columns.map((c) => (c.header === header ? { ...c, type } : c)) } : s,
      ),
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
      title="Import CSV or Excel"
      description="Supports .csv, .xlsx and .xls workbooks. Multi-sheet workbooks create one table per sheet."
    >
      <div className="flex max-h-[70dvh] flex-col gap-3 overflow-y-auto pr-1">
        {step === "upload" ? (
          <div className="flex flex-col gap-3 py-2">
            {databaseId ? (
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setMode("existing")}
                  className={cx("rounded-xs border px-2.5 py-1", mode === "existing" ? "border-ink text-ink" : "border-line text-ink-3")}
                >
                  Into this table
                </button>
                <button
                  type="button"
                  onClick={() => setMode("new")}
                  className={cx("rounded-xs border px-2.5 py-1", mode === "new" ? "border-ink text-ink" : "border-line text-ink-3")}
                >
                  Create new table(s)
                </button>
              </div>
            ) : null}
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-line-strong px-4 py-8 text-center text-sm text-ink-2 hover:border-ink">
              <span>{pending ? "Reading file…" : "Choose a .csv, .xlsx or .xls file"}</span>
              <span className="mt-1 text-xs text-ink-3">Up to 10 MB, 5,000 rows per sheet</span>
              <input type="file" accept=".csv,.tsv,.xlsx,.xls" hidden disabled={pending} onChange={(e) => onFile(e.target.files?.[0])} />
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
                      className={cx("rounded-xs border px-2 py-0.5", i === activeSheetIdx ? "border-ink text-ink" : "border-line text-ink-3")}
                    >
                      {s.name} ({s.rows.length})
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {mode === "existing" && existingProps ? (
              <div className="flex flex-col gap-1.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-ink-3">Duplicate check column:</span>
                  <select value={matchPropId} onChange={(e) => setMatchPropId(e.target.value)} className="h-7 rounded-xs border border-line bg-canvas px-2 text-ink">
                    <option value="auto">Auto (Email / Phone / Name)</option>
                    {existingProps.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                {activeSheet.columns.map((c) => {
                  const m = mappings[c.header] ?? { targetPropId: "new", newType: c.type };
                  return (
                    <div key={c.header} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 rounded-xs border border-line px-2 py-1">
                      <span className="truncate text-ink">{c.header}</span>
                      <select
                        value={m.targetPropId}
                        onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, targetPropId: e.target.value } }))}
                        className="h-7 rounded-xs border border-line bg-canvas px-1.5 text-ink"
                      >
                        <option value="new">+ New column</option>
                        <option value="skip">Skip column</option>
                        {existingProps.map((p) => (
                          <option key={p.id} value={p.id}>
                            → {p.name}
                          </option>
                        ))}
                      </select>
                      {m.targetPropId === "new" ? (
                        <select
                          value={m.newType}
                          onChange={(e) => setMappings((prev) => ({ ...prev, [c.header]: { ...m, newType: e.target.value as PropType } }))}
                          className="h-7 rounded-xs border border-line bg-canvas px-1.5 text-ink-2"
                        >
                          {IMPORTABLE_TYPES.filter((t) => t !== "title").map((t) => (
                            <option key={t} value={t}>
                              {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t}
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
                  <div key={c.header} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xs border border-line px-2 py-1">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{c.header}</p>
                      <p className="truncate text-ink-3">{c.samples.filter(Boolean).slice(0, 3).join(", ") || "Empty"}</p>
                    </div>
                    <select
                      value={c.type}
                      onChange={(e) => setSheetColType(activeSheetIdx, c.header, e.target.value as PropType)}
                      className="h-7 rounded-xs border border-line bg-canvas px-2 text-ink"
                    >
                      {IMPORTABLE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={reset}>
                Back
              </Button>
              <Button variant="primary" disabled={pending} onClick={proceedFromConfigure}>
                {pending ? "Working…" : mode === "existing" ? "Next" : `Import ${activeSheet.rows.length} rows`}
              </Button>
            </div>
          </div>
        ) : null}

        {step === "duplicates" ? (
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">{matches.length} potential duplicate(s) found</span>
              <select value={defaultRes} onChange={(e) => setDefaultRes(e.target.value as DuplicateResolution)} className="h-7 rounded-xs border border-line bg-canvas px-2 text-ink">
                <option value="skip">Default: Skip duplicates</option>
                <option value="merge">Default: Merge non-empty cells</option>
                <option value="keep">Default: Keep both</option>
              </select>
            </div>
            <div className="flex max-h-56 flex-col gap-1 overflow-y-auto">
              {matches.map((m) => (
                <div key={m.incomingIndex} className="flex items-center justify-between gap-2 rounded-xs border border-line px-2 py-1.5">
                  <div className="min-w-0">
                    <p className="truncate text-ink">
                      Row #{m.incomingIndex + 1} matches “{m.existingTitle}”
                    </p>
                    <p className="truncate text-ink-3">{m.matchedValue}</p>
                  </div>
                  <select
                    value={decisions[String(m.incomingIndex)] ?? defaultRes}
                    onChange={(e) => setDecisions((prev) => ({ ...prev, [String(m.incomingIndex)]: e.target.value as DuplicateResolution }))}
                    className="h-7 rounded-xs border border-line bg-canvas px-1.5 text-ink"
                  >
                    <option value="skip">Skip</option>
                    <option value="merge">Merge</option>
                    <option value="keep">Keep both</option>
                  </select>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setStep("configure")}>
                Back
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => start(commitImport)}>
                {pending ? "Importing…" : "Complete import"}
              </Button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-off-track-ink">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
