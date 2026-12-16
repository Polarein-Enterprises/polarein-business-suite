"use client";

/*
 * Title settings (src/lib/title.ts): which column names the rows, a template that combines columns and text, how the
 * derived title is formatted, how it behaves, and (per view) where the row Open button sits and whether the title
 * column is pinned. Opens from the title column's menu, the table action bar and the view gear.
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { TYPE_LABEL } from "@/lib/db-props";
import type { Prop, TitleConfig } from "@/lib/props/types";
import { canBeTemplatePart, canBeTitle, deriveTitle, idsToNames, isDerived, namesToIds, primaryOf } from "@/lib/title";
import type { ViewSpec } from "@/lib/views/spec";
import { updateTitleSettings } from "@/server/database-actions";
import type { TableRow } from "@/server/views";
import type { Person } from "./cells";
import { checkClass, inputClass, selectClass } from "./toolbar/styles";

const label = "text-xs font-medium text-ink-3";
const DATE_FORMATS = [["", "Column's own"], ["full", "5 December 2026"], ["dmy", "05/12/2026"], ["mdy", "12/05/2026"], ["ymd", "2026/12/05"], ["relative", "Relative (today, in 3 days)"], ["month", "December 2026"]] as const;
const NUMBER_KINDS = [["", "Column's own"], ["number", "Plain"], ["commas", "With commas"], ["percent", "Percent"], ["currency", "Currency"]] as const;

export function TitleSettings({
  databaseId,
  props,
  rows,
  people,
  spec,
  setSpec,
  specReadOnly,
  onSetTitle,
  onClose,
  say,
}: {
  databaseId: string;
  props: Prop[];
  rows: TableRow[];
  people: Person[];
  spec: ViewSpec;
  setSpec: (patch: Partial<ViewSpec>) => void;
  specReadOnly: boolean;
  onSetTitle: (p: Prop) => void;
  onClose: () => void;
  say: (text: string) => void;
}) {
  const primary = primaryOf(props)!;
  const cfg = primary.config?.title ?? {};
  const [mode, setMode] = useState<"column" | "template">(cfg.template ? "template" : "column");
  const [template, setTemplate] = useState(cfg.template ? idsToNames(cfg.template, props) : "");
  const [d, setD] = useState<Omit<TitleConfig, "template">>(() => {
    const { template: _, ...rest } = cfg;
    return rest;
  });
  const [busy, setBusy] = useState(false);
  const patch = (x: Partial<TitleConfig>) => setD((c) => ({ ...c, ...x }));
  const parts = props.filter((p) => canBeTemplatePart(p.type));
  const candidates = props.filter((p) => p.id !== primary.id && canBeTitle(p.type));

  const draftTemplate = mode === "template" && template.trim() ? namesToIds(template, props) : undefined;
  const draftCfg: TitleConfig = { ...d, ...(draftTemplate ? { template: draftTemplate } : {}) };
  const draftProps = useMemo(() => props.map((p) => (p.id === primary.id ? { ...p, config: { ...p.config, title: draftCfg } } : p)), [props, primary.id, JSON.stringify(draftCfg)]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctx = useMemo(() => ({ people: new Map(people.map((p) => [p.id, { name: p.name }])) }), [people]);
  const sample = rows.slice(0, 3);
  const preview = (r: TableRow) => (isDerived(draftProps.find((p) => p.id === primary.id)) ? (deriveTitle(r, draftProps, ctx) ?? r.title) : r.title) || "Untitled";
  const derivedNow = isDerived(draftProps.find((p) => p.id === primary.id));
  const editable = !derivedNow;

  const insert = (name: string) => setTemplate((t) => `${t}${t && !/\s$/.test(t) ? " " : ""}{${name.replace(/[\\{}]/g, "\\$&")}}`);
  const save = async () => {
    setBusy(true);
    const { template: _t, ...settings } = draftCfg;
    const r = await updateTitleSettings(databaseId, { template: draftTemplate ?? null, settings });
    setBusy(false);
    if (!r.ok) return say(r.error);
    say("Title settings saved");
    onClose();
  };
  const tv = spec.titleView ?? {};
  const visible = props.filter((p) => spec.props.find((v) => v.id === p.id)?.visible !== false);
  const numberKind = d.number?.kind ?? "";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Title settings" description="Every row's page title is built from this table's title column or a template.">
      <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
        <section className="flex flex-col gap-2" aria-label="Source">
          <p className={label}>Source</p>
          <div className="flex gap-1" role="radiogroup" aria-label="Title source">
            {(["column", "template"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx("h-8 rounded-sm px-3", mode === m ? "bg-accent-soft font-medium text-accent-text" : "text-ink-2 hover:bg-hover")}>
                {m === "column" ? "One column" : "Template"}
              </button>
            ))}
          </div>
          {mode === "column" ? (
            <div className="flex items-center gap-2">
              <span className="text-ink-2">Title column</span>
              <select
                aria-label="Title column"
                value={primary.id}
                onChange={(e) => {
                  const p = props.find((x) => x.id === e.target.value);
                  if (p && p.id !== primary.id) (onSetTitle(p), onClose());
                }}
                className={cx(selectClass, "flex-1")}
              >
                <option value={primary.id}>
                  {primary.name} ({primary.type === "title" ? "Text" : TYPE_LABEL[primary.type]})
                </option>
                {candidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({TYPE_LABEL[p.type]})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <textarea value={template} onChange={(e) => setTemplate(e.target.value)} rows={2} aria-label="Title template" placeholder="{Client} – {Invoice no.}" className={cx(inputClass, "h-auto min-h-16 py-1.5 font-mono text-sm")} />
              <div className="flex items-center gap-2">
                <select aria-label="Insert column" value="" onChange={(e) => e.target.value && insert(e.target.value)} className={cx(selectClass, "flex-1")}>
                  <option value="">Insert a column…</option>
                  {parts.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name} ({TYPE_LABEL[p.type]})
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-ink-3">Write {"{Column name}"} for a value and anything else as plain text. Use \{"{"} and \{"}"} for literal braces. Empty values render as nothing.</p>
            </div>
          )}
          <div className="flex flex-col gap-1 rounded-sm bg-surface-sunken p-2" aria-label="Preview">
            <p className={label}>Preview</p>
            {sample.length ? (
              sample.map((r) => (
                <p key={r.id} className="truncate text-ink" data-title-preview>
                  {preview(r)}
                </p>
              ))
            ) : (
              <p className="text-ink-3">Add a row to preview.</p>
            )}
          </div>
          <label className="flex items-center gap-2">
            <span className="text-ink-2">If everything is empty, show</span>
            <Input value={d.fallback ?? ""} onChange={(e) => patch({ fallback: e.target.value })} placeholder="Untitled" maxLength={200} aria-label="Fallback title" className="flex-1" />
          </label>
        </section>

        <section className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2" aria-label="Formatting">
          <p className={cx(label, "col-span-2")}>Formatting</p>
          <label htmlFor="ts-date">Dates</label>
          <select id="ts-date" value={d.date ?? ""} onChange={(e) => patch({ date: (e.target.value || undefined) as TitleConfig["date"] })} className={selectClass}>
            {DATE_FORMATS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <label htmlFor="ts-num">Numbers</label>
          <span className="flex gap-2">
            <select id="ts-num" value={numberKind} onChange={(e) => patch({ number: e.target.value ? { kind: e.target.value as NonNullable<TitleConfig["number"]>["kind"], currency: e.target.value === "currency" ? (d.number?.currency ?? "INR") : undefined, decimals: d.number?.decimals } : undefined })} className={cx(selectClass, "flex-1")}>
              {NUMBER_KINDS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            {numberKind ? (
              <input type="number" min={0} max={10} aria-label="Decimals" placeholder="Auto" value={d.number?.decimals ?? ""} onChange={(e) => patch({ number: { ...d.number!, decimals: e.target.value === "" ? null : Math.max(0, Math.min(10, Number(e.target.value))) } })} className={cx(inputClass, "w-20")} />
            ) : null}
            {numberKind === "currency" ? <input aria-label="Currency code" maxLength={3} value={d.number?.currency ?? ""} onChange={(e) => patch({ number: { ...d.number!, currency: e.target.value.toUpperCase() } })} className={cx(inputClass, "w-20")} /> : null}
          </span>
          <label htmlFor="ts-person">People</label>
          <select id="ts-person" value={d.person ?? "name"} onChange={(e) => patch({ person: e.target.value as TitleConfig["person"] })} className={selectClass}>
            <option value="name">Full name</option>
            <option value="initials">Initials</option>
          </select>
          <label htmlFor="ts-prefix">Prefix</label>
          <Input id="ts-prefix" value={d.prefix ?? ""} onChange={(e) => patch({ prefix: e.target.value })} maxLength={100} placeholder="e.g. INV-" />
          <label htmlFor="ts-suffix">Suffix</label>
          <Input id="ts-suffix" value={d.suffix ?? ""} onChange={(e) => patch({ suffix: e.target.value })} maxLength={100} />
        </section>

        <section className="flex flex-col gap-2" aria-label="Behaviour">
          <p className={label}>Behaviour</p>
          <p className="text-ink-2">{editable ? "The title is editable: it is the row's own name." : "The title is read-only: it is computed from the source. Only a single Text column keeps it editable."}</p>
          <label className={cx("flex items-center gap-2", editable && "opacity-50")}>
            <input type="checkbox" className={checkClass} disabled={editable} checked={d.autoFill !== false} onChange={(e) => patch({ autoFill: e.target.checked ? undefined : false })} />
            Fill the title in for new rows
          </label>
          <label className="flex items-center gap-2">
            <span>Row page heading shows</span>
            <select aria-label="Row page heading" disabled={editable} value={d.heading ?? "title"} onChange={(e) => patch({ heading: e.target.value === "raw" ? "raw" : undefined })} className={cx(selectClass, "flex-1")}>
              <option value="title">The formatted title</option>
              <option value="raw">The raw values</option>
            </select>
          </label>
        </section>

        {!specReadOnly ? (
          <section className="flex flex-col gap-2" aria-label="This view">
            <p className={label}>This view</p>
            <label className="flex items-center gap-2">
              <span>Open button on</span>
              <select aria-label="Open button column" value={tv.openPropId ?? ""} onChange={(e) => setSpec({ titleView: { ...tv, openPropId: e.target.value || null } })} className={cx(selectClass, "flex-1")}>
                <option value="">First visible column</option>
                {visible.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkClass} checked={Boolean(tv.pin)} onChange={(e) => setSpec({ titleView: { ...tv, pin: e.target.checked } })} />
              Pin the title column first and freeze it
            </label>
          </section>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" onClick={save} disabled={busy}>
            Save title settings
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
