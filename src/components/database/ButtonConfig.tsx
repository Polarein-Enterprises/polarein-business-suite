"use client";

/*
 * 4B Shared button execution + action list editor, used by both the `button` property column and the `/button` page block.
 */
import { useEffect, useState, useTransition } from "react";
import { ACTOR_TYPES } from "@/lib/props/more";
import { useRouter } from "next/navigation";
import { runButtonActions } from "@/server/button-actions";
import { getTargetDatabaseProps, listLinkableDatabases } from "@/server/relation-actions";
import { Button } from "@/components/ui/Button";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { Filters } from "@/components/editor/components/Settings";
import { tableChanged } from "@/components/editor/components/data";
import { IconClose, IconPlay, IconPlus } from "@/components/ui/icons";
import { localToday } from "@/lib/components";
import { buttonActionsListSchema, type ButtonAction } from "@/lib/buttons";
import type { Prop } from "@/lib/props/types";

type SimpleDb = { id: string; title: string; iconEmoji: string | null };

/** Executes button actions sequentially: prompt confirm steps, call server for add_row/edit_rows, open URLs, insert blocks. */
export async function executeButtonSteps(
  actions: ButtonAction[],
  opts: {
    rowId?: string;
    databaseId?: string;
    onInsertBlocks?: (blocks: Extract<ButtonAction, { type: "insert_blocks" }>["blocks"]) => void;
    onOpenUrl?: (url: string) => void;
    onConfirm?: (message: string, okLabel?: string) => Promise<boolean>;
  },
): Promise<{ ok: true; added: number; updated: number; cancelled?: boolean } | { ok: false; error: string }> {
  const valid = buttonActionsListSchema.safeParse(actions);
  if (!valid.success) return { ok: false, error: valid.error.issues[0]?.message ?? "Invalid button action." };
  const serverBatch: ButtonAction[] = [];
  let added = 0;
  let updated = 0;

  const flushServer = async () => {
    if (!serverBatch.length) return;
    const batch = serverBatch.splice(0, serverBatch.length);
    const res = await runButtonActions({ actions: batch, rowId: opts.rowId, databaseId: opts.databaseId, today: localToday() });
    if (!res.ok) throw new Error(res.error);
    added += res.data.addedRowIds.length;
    updated += res.data.updatedRowIds.length;
    for (const a of batch) {
      const id = ("databaseId" in a && a.databaseId) || opts.databaseId;
      if (id) tableChanged(id); // tables shown on the page reload
    }
  };

  try {
    for (const step of valid.data) {
      if (step.type === "confirm") {
        await flushServer();
        const confirmed = opts.onConfirm ? await opts.onConfirm(step.message, step.okLabel) : true;
        if (!confirmed) return { ok: true, added, updated, cancelled: true };
      } else if (step.type === "add_row" || step.type === "edit_rows") {
        serverBatch.push(step);
      } else if (step.type === "insert_blocks") {
        await flushServer();
        opts.onInsertBlocks?.(step.blocks);
      } else if (step.type === "open_url") {
        await flushServer();
        opts.onOpenUrl?.(step.url);
      }
    }
    await flushServer();
    return { ok: true, added, updated };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Button trigger with built-in confirmation dialog when actions include a confirm step. Errors and success show as a toast. */
export function RunActionButton({
  label,
  actions,
  rowId,
  databaseId,
  onInsertBlocks,
  disabled = false,
  className,
}: {
  label: string;
  actions: ButtonAction[];
  rowId?: string;
  databaseId?: string;
  onInsertBlocks?: (blocks: Extract<ButtonAction, { type: "insert_blocks" }>["blocks"]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirmState, setConfirmState] = useState<{ message: string; okLabel?: string; resolve: (ok: boolean) => void } | null>(null);
  const toast = useUndo(4000);

  const click = () => {
    start(async () => {
      const res = await executeButtonSteps(actions, {
        rowId,
        databaseId,
        onInsertBlocks,
        onConfirm: (message, okLabel) =>
          new Promise<boolean>((resolve) => {
            setConfirmState({ message, okLabel, resolve });
          }),
        onOpenUrl: (url) => {
          if (url.startsWith("/")) router.push(url);
          else window.open(url, "_blank", "noopener,noreferrer");
        },
      });
      if (!res.ok) return toast.show(`${label || "Button"}: ${res.error}`);
      if (res.cancelled) return;
      const done = [res.added ? `added ${plural(res.added, "row")}` : "", res.updated ? `updated ${plural(res.updated, "row")}` : ""].filter(Boolean).join(", ");
      toast.show(`${label || "Button"}: ${done || "done"}`);
    });
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled || pending || !actions.length}
        onClick={click}
        className={className ?? "press inline-flex h-7 items-center gap-1.5 rounded-sm border border-line-strong bg-surface-raised px-2.5 text-sm font-medium text-ink shadow-xs transition-colors hover:bg-hover disabled:opacity-45"}
      >
        <IconPlay size={12} />
        <span className="truncate">{pending ? "Running…" : label || "Run"}</span>
      </button>
      <UndoStatus status={toast.status} toast />
      <Dialog
        open={Boolean(confirmState)}
        onOpenChange={(o) => {
          if (!o && confirmState) {
            confirmState.resolve(false);
            setConfirmState(null);
          }
        }}
        title="Confirm action"
        description={confirmState?.message}
      >
        {confirmState ? (
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="ghost"
              onClick={() => {
                confirmState.resolve(false);
                setConfirmState(null);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                confirmState.resolve(true);
                setConfirmState(null);
              }}
            >
              {confirmState.okLabel || "Continue"}
            </Button>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}

const field = cx(fieldClass, "h-8 border-line-input px-2 text-sm");
const small = cx(fieldClass.replace("w-full ", ""), "h-7 border-line-input px-1.5 text-sm");

/**
 * Action-steps editor shared between the button property settings and button block settings. It edits whatever it is
 * given, valid or not, and shows `errors` (buttonStepErrors) under each step; the caller decides when to save.
 */
export function ButtonActionListEditor({
  actions,
  onChange,
  defaultDatabaseId,
  allowInsertBlocks = false,
  rowContext = false,
  errors = {},
}: {
  actions: ButtonAction[];
  onChange: (next: ButtonAction[]) => void;
  defaultDatabaseId?: string;
  allowInsertBlocks?: boolean;
  rowContext?: boolean;
  errors?: Record<number, string>;
}) {
  const [dbs, setDbs] = useState<SimpleDb[]>([]);
  const [propsByDb, setPropsByDb] = useState<Record<string, Prop[]>>({});

  useEffect(() => {
    let live = true;
    void listLinkableDatabases().then((list) => live && setDbs(list));
    return () => {
      live = false;
    };
  }, []);

  const ensureProps = (dbId: string) => {
    if (!dbId || propsByDb[dbId]) return;
    void getTargetDatabaseProps(dbId).then((list) => setPropsByDb((prev) => ({ ...prev, [dbId]: list as Prop[] })));
  };

  useEffect(() => {
    for (const a of actions) {
      if ((a.type === "add_row" || a.type === "edit_rows") && a.databaseId) ensureProps(a.databaseId);
    }
    if (defaultDatabaseId) ensureProps(defaultDatabaseId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, defaultDatabaseId]);

  const setStep = (idx: number, next: ButtonAction) => {
    onChange(actions.map((a, i) => (i === idx ? next : a)));
  };

  // L7: "Add row" starts with no table (the person picks one); the first table is never assumed.
  const addStep = (type: ButtonAction["type"]) => {
    if (type === "add_row") onChange([...actions, { type: "add_row", databaseId: defaultDatabaseId ?? "", title: "", values: {} }]);
    else if (type === "edit_rows") onChange([...actions, { type: "edit_rows", onlyCurrentRow: rowContext, databaseId: defaultDatabaseId, values: {} }]);
    else if (type === "open_url") onChange([...actions, { type: "open_url", url: "" }]);
    else if (type === "insert_blocks") onChange([...actions, { type: "insert_blocks", blocks: [{ type: "paragraph", text: "" }] }]);
    else if (type === "confirm") onChange([...actions, { type: "confirm", message: "Are you sure you want to continue?" }]);
  };

  return (
    <div className="flex flex-col gap-2">
      {actions.map((step, idx) => (
        <div key={idx} className="rounded-md bg-surface p-2.5 text-sm">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-2">
              {idx + 1}.{" "}
              {step.type === "add_row" ? "Add row to table" : step.type === "edit_rows" ? "Edit rows" : step.type === "open_url" ? "Open page or URL" : step.type === "insert_blocks" ? "Insert blocks" : "Ask confirmation"}
            </span>
            <button type="button" aria-label="Remove step" onClick={() => onChange(actions.filter((_, i) => i !== idx))} className="grid size-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
              <IconClose size={12} />
            </button>
          </div>

          {step.type === "confirm" ? (
            <input value={step.message} onChange={(e) => setStep(idx, { ...step, message: e.target.value })} placeholder="Confirmation message" aria-label="Confirmation message" className={field} />
          ) : null}

          {step.type === "open_url" ? (
            <input value={step.url} onChange={(e) => setStep(idx, { ...step, url: e.target.value })} placeholder="https://… or /p/<id>" aria-label="URL or workspace path" className={field} />
          ) : null}

          {step.type === "insert_blocks" ? (
            <textarea
              value={step.blocks.map((b) => b.text).join("\n")}
              onChange={(e) => {
                const lines = e.target.value.split("\n");
                setStep(idx, { type: "insert_blocks", blocks: (lines.length ? lines : [""]).slice(0, 20).map((text) => ({ type: "paragraph", text })) });
              }}
              rows={2}
              placeholder="One paragraph per line to insert below"
              aria-label="Blocks to insert"
              className={cx(fieldClass, "border-line-input p-2 text-sm")}
            />
          ) : null}

          {step.type === "add_row" || step.type === "edit_rows" ? (
            <div className="flex flex-col gap-1.5">
              {step.type === "edit_rows" && rowContext ? (
                <label className="flex items-center gap-2 text-xs text-ink-2">
                  <input type="checkbox" checked={Boolean(step.onlyCurrentRow)} onChange={(e) => setStep(idx, { ...step, onlyCurrentRow: e.target.checked })} className="size-3.5 accent-(--accent)" />
                  Edit the clicked row
                </label>
              ) : null}
              {step.type === "add_row" || !step.onlyCurrentRow ? (
                <select value={step.databaseId ?? ""} aria-label="Table" onChange={(e) => setStep(idx, { ...step, databaseId: e.target.value })} className={field}>
                  {!step.databaseId ? <option value="">Choose table…</option> : null}
                  {dbs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.iconEmoji ? `${d.iconEmoji} ` : ""}
                      {d.title || "Untitled"}
                    </option>
                  ))}
                </select>
              ) : null}
              {step.type === "edit_rows" && !step.onlyCurrentRow && step.databaseId ? (
                <Filters value={step.filters ?? []} onChange={(filters) => setStep(idx, { ...step, filters })} d={{ props: propsByDb[step.databaseId] ?? [], people: [] }} />
              ) : null}
              {step.type === "add_row" ? (
                <input value={step.title ?? ""} onChange={(e) => setStep(idx, { ...step, title: e.target.value })} placeholder="New row title (optional)" aria-label="New row title" className={field} />
              ) : null}
              <PresetValuesEditor props={propsByDb[step.databaseId ?? defaultDatabaseId ?? ""] ?? []} values={step.values ?? {}} onChange={(values) => setStep(idx, { ...step, values })} />
            </div>
          ) : null}
          {errors[idx] ? (
            <p role="alert" className="pt-1.5 text-xs text-danger-ink">
              {errors[idx]}
            </p>
          ) : null}
        </div>
      ))}

      <div className="flex flex-wrap gap-1.5 pt-1">
        <Button size="sm" icon={<IconPlus size={12} />} onClick={() => addStep("add_row")}>
          Add row
        </Button>
        <Button size="sm" icon={<IconPlus size={12} />} onClick={() => addStep("edit_rows")}>
          Edit rows
        </Button>
        {allowInsertBlocks ? (
          <Button size="sm" icon={<IconPlus size={12} />} onClick={() => addStep("insert_blocks")}>
            Insert blocks
          </Button>
        ) : null}
        <Button size="sm" icon={<IconPlus size={12} />} onClick={() => addStep("open_url")}>
          Open URL
        </Button>
        <Button size="sm" icon={<IconPlus size={12} />} onClick={() => addStep("confirm")}>
          Confirm
        </Button>
      </div>
    </div>
  );
}

function PresetValuesEditor({
  props,
  values,
  onChange,
}: {
  props: Prop[];
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const editable = props.filter((p) => p.type !== "title" && p.type !== "formula" && p.type !== "rollup" && p.type !== "button" && p.type !== "subtable" && !ACTOR_TYPES.has(p.type) && p.type !== "sla" && p.type !== "status_history" && !p.type.startsWith("created_") && !p.type.startsWith("edited_") && p.type !== "unique_id");
  const entries = Object.entries(values);
  const addField = () => {
    const unused = editable.find((p) => !(p.id in values));
    if (!unused) return;
    const defVal = unused.type === "date" ? "@today" : unused.type === "person" ? "@me" : unused.type === "checkbox" ? true : unused.options[0]?.id ?? "";
    onChange({ ...values, [unused.id]: defVal });
  };
  return (
    <div className="flex flex-col gap-1">
      {entries.map(([propId, val]) => {
        const p = editable.find((x) => x.id === propId);
        return (
          <div key={propId} className="flex items-center gap-1.5">
            <select
              value={propId}
              onChange={(e) => {
                const copy = { ...values };
                delete copy[propId];
                copy[e.target.value] = val;
                onChange(copy);
              }}
              className={cx(small, "w-28 shrink-0")}
            >
              {editable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            {p?.options.length ? (
              <select
                value={String(val ?? "")}
                onChange={(e) => onChange({ ...values, [propId]: e.target.value })}
                className={cx(small, "min-w-0 flex-1")}
              >
                <option value="">(clear)</option>
                {p.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={typeof val === "string" ? val : typeof val === "boolean" ? String(val) : JSON.stringify(val ?? "")}
                onChange={(e) => {
                  const raw = e.target.value;
                  const next = p?.type === "checkbox" ? raw === "true" : p?.type === "number" && raw && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
                  onChange({ ...values, [propId]: next });
                }}
                placeholder="@today, @month, @me, or value"
                className={cx(small, "min-w-0 flex-1")}
              />
            )}
            <button
              type="button"
              onClick={() => {
                const copy = { ...values };
                delete copy[propId];
                onChange(copy);
              }}
              aria-label="Remove field value"
              className="grid size-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
            >
              <IconClose size={11} />
            </button>
          </div>
        );
      })}
      {editable.length > entries.length ? (
        <button type="button" onClick={addField} className="h-7 w-fit rounded-sm px-1.5 text-xs text-ink-3 hover:bg-hover hover:text-ink">
          + Set field value
        </button>
      ) : null}
    </div>
  );
}
