"use client";

/*
 * Title settings (src/lib/title.ts): which column names the rows, a template that combines columns and text, how the
 * derived title is formatted, how it behaves, and (per view) where the row Open button sits and whether the title
 * column is pinned. Opens from the title column's menu, the table action bar and the view gear.
 */
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import type { Prop, TitleConfig } from "@/lib/props/types";
import { canBeTemplatePart, canBeTitle, deriveTitle, idsToNames, isDerived, namesToIds, primaryOf } from "@/lib/title";
import type { ViewSpec } from "@/lib/views/spec";
import { updateTitleSettings } from "@/server/database-actions";
import type { TableRow } from "@/server/views";
import type { Person } from "./cells";
import { checkClass, inputClass, selectClass } from "./toolbar/styles";

const label = "text-xs font-medium text-ink-3";
const DATE_FORMATS = [["", "ownFormat"], ["full", "dateFull"], ["dmy", "dateDmy"], ["mdy", "dateMdy"], ["ymd", "dateYmd"], ["relative", "dateRelative"], ["month", "dateMonth"]] as const;
const NUMBER_KINDS = [["", "ownFormat"], ["number", "plain"], ["commas", "commas"], ["percent", "percent"], ["currency", "currency"]] as const;

/** Settings that only shape a computed title: while the title is typed (`off`) they stay in place, disabled, and say why on hover, focus or tap. */
function Typed({ off, reason, children }: { off: boolean; reason: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!off) return <>{children}</>;
  return (
    <Tooltip content={reason} open={open} onOpenChange={setOpen} className="pbs-tip-tap">
      <div tabIndex={0} aria-label={reason} onClick={(e) => (e.preventDefault(), setOpen(true))} className="min-h-11 cursor-not-allowed rounded-sm">
        <fieldset disabled className="pointer-events-none flex min-w-0 flex-col gap-2 opacity-50">
          {children}
        </fieldset>
      </div>
    </Tooltip>
  );
}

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
  const tr = useTranslations("database.titleSettings");
  const tt = useTranslations("database.propType");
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
  const preview = (r: TableRow) => (isDerived(draftProps.find((p) => p.id === primary.id)) ? (deriveTitle(r, draftProps, ctx) ?? r.title) : r.title) || tr("untitled");
  const derivedNow = isDerived(draftProps.find((p) => p.id === primary.id));
  const editable = !derivedNow;

  const insert = (name: string) => setTemplate((t) => `${t}${t && !/\s$/.test(t) ? " " : ""}{${name.replace(/[\\{}]/g, "\\$&")}}`);
  const save = async () => {
    setBusy(true);
    const { template: _t, ...settings } = draftCfg;
    const r = await updateTitleSettings(databaseId, { template: draftTemplate ?? null, settings });
    setBusy(false);
    if (!r.ok) return say(r.error);
    say(tr("saved"));
    onClose();
  };
  const tv = spec.titleView ?? {};
  const visible = props.filter((p) => spec.props.find((v) => v.id === p.id)?.visible !== false);
  const numberKind = d.number?.kind ?? "";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={tr("title")} description={tr("description")}>
      <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto pr-1 text-sm">
        <section className="flex flex-col gap-2" aria-label={tr("source")}>
          <p className={label}>{tr("source")}</p>
          <div className="flex gap-1" role="radiogroup" aria-label={tr("titleSource")}>
            {(["column", "template"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx("h-8 rounded-sm px-3", mode === m ? "bg-accent-soft font-medium text-accent-text" : "text-ink-2 hover:bg-hover")}>
                {m === "column" ? tr("oneColumn") : tr("template")}
              </button>
            ))}
          </div>
          {mode === "column" ? (
            <div className="flex items-center gap-2">
              <span className="text-ink-2">{tr("titleColumn")}</span>
              <select
                aria-label={tr("titleColumn")}
                value={primary.id}
                onChange={(e) => {
                  const p = props.find((x) => x.id === e.target.value);
                  if (p && p.id !== primary.id) (onSetTitle(p), onClose());
                }}
                className={cx(selectClass, "flex-1")}
              >
                <option value={primary.id}>
                  {primary.name} ({primary.type === "title" ? tr("text") : tt(primary.type)})
                </option>
                {candidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({tt(p.type)})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <textarea value={template} onChange={(e) => setTemplate(e.target.value)} rows={2} aria-label={tr("titleTemplate")} placeholder={tr("templatePlaceholder")} className={cx(inputClass, "h-auto min-h-16 py-1.5 font-mono text-sm")} />
              <div className="flex items-center gap-2">
                <select aria-label={tr("insertColumn")} value="" onChange={(e) => e.target.value && insert(e.target.value)} className={cx(selectClass, "flex-1")}>
                  <option value="">{tr("insertPlaceholder")}</option>
                  {parts.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name} ({tt(p.type)})
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-xs text-ink-3">{tr("help", { column: "{Column name}", open: "{", close: "}" })}</p>
            </div>
          )}
          <div className="flex flex-col gap-1 rounded-sm bg-surface-sunken p-2" aria-label={tr("preview")}>
            <p className={label}>{tr("preview")}</p>
            {sample.length ? (
              sample.map((r) => (
                <p key={r.id} className="truncate text-ink" data-title-preview>
                  {preview(r)}
                </p>
              ))
            ) : (
              <p className="text-ink-3">{tr("addRow")}</p>
            )}
          </div>
          <Typed off={editable} reason={tr("typedOff")}>
            <label className="flex items-center gap-2">
              <span className="text-ink-2">{tr("fallback")}</span>
              <Input value={d.fallback ?? ""} onChange={(e) => patch({ fallback: e.target.value })} placeholder={tr("untitled")} maxLength={200} aria-label={tr("fallbackLabel")} className="flex-1" />
            </label>
          </Typed>
        </section>

        <Typed off={editable} reason={tr("typedOff")}>
          <section className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2" aria-label={tr("formatting")}>
            <p className={cx(label, "col-span-2")}>{tr("formatting")}</p>
            <label htmlFor="ts-date">{tr("dates")}</label>
            <select id="ts-date" value={d.date ?? ""} onChange={(e) => patch({ date: (e.target.value || undefined) as TitleConfig["date"] })} className={selectClass}>
              {DATE_FORMATS.map(([v, l]) => (
                <option key={v} value={v}>
                  {tr(l)}
                </option>
              ))}
            </select>
            <label htmlFor="ts-num">{tr("numbers")}</label>
            <span className="flex gap-2">
              <select id="ts-num" value={numberKind} onChange={(e) => patch({ number: e.target.value ? { kind: e.target.value as NonNullable<TitleConfig["number"]>["kind"], currency: e.target.value === "currency" ? (d.number?.currency ?? "INR") : undefined, decimals: d.number?.decimals } : undefined })} className={cx(selectClass, "flex-1")}>
                {NUMBER_KINDS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {tr(l)}
                  </option>
                ))}
              </select>
              {numberKind ? (
                <input type="number" min={0} max={10} aria-label={tr("decimals")} placeholder={tr("auto")} value={d.number?.decimals ?? ""} onChange={(e) => patch({ number: { ...d.number!, decimals: e.target.value === "" ? null : Math.max(0, Math.min(10, Number(e.target.value))) } })} className={cx(inputClass, "w-20")} />
              ) : null}
              {numberKind === "currency" ? <input aria-label={tr("currencyCode")} maxLength={3} value={d.number?.currency ?? ""} onChange={(e) => patch({ number: { ...d.number!, currency: e.target.value.toUpperCase() } })} className={cx(inputClass, "w-20")} /> : null}
            </span>
            <label htmlFor="ts-person">{tr("people")}</label>
            <select id="ts-person" value={d.person ?? "name"} onChange={(e) => patch({ person: e.target.value as TitleConfig["person"] })} className={selectClass}>
              <option value="name">{tr("fullName")}</option>
              <option value="initials">{tr("initials")}</option>
            </select>
            <label htmlFor="ts-prefix">{tr("prefix")}</label>
            <Input id="ts-prefix" value={d.prefix ?? ""} onChange={(e) => patch({ prefix: e.target.value })} maxLength={100} placeholder={tr("prefixPlaceholder")} />
            <label htmlFor="ts-suffix">{tr("suffix")}</label>
            <Input id="ts-suffix" value={d.suffix ?? ""} onChange={(e) => patch({ suffix: e.target.value })} maxLength={100} />
          </section>
        </Typed>

        <section className="flex flex-col gap-2" aria-label={tr("behaviour")}>
          <p className={label}>{tr("behaviour")}</p>
          <p className="text-ink-2">{editable ? tr("editable") : tr("readOnly")}</p>
          <Typed off={editable} reason={tr("typedOff")}>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkClass} checked={d.autoFill !== false} onChange={(e) => patch({ autoFill: e.target.checked ? undefined : false })} />
              {tr("autoFill")}
            </label>
            <label className="flex items-center gap-2">
              <span>{tr("headingShows")}</span>
              <select aria-label={tr("heading")} value={d.heading ?? "title"} onChange={(e) => patch({ heading: e.target.value === "raw" ? "raw" : undefined })} className={cx(selectClass, "flex-1")}>
                <option value="title">{tr("formatted")}</option>
                <option value="raw">{tr("raw")}</option>
              </select>
            </label>
          </Typed>
        </section>

        {!specReadOnly ? (
          <section className="flex flex-col gap-2" aria-label={tr("thisView")}>
            <p className={label}>{tr("thisView")}</p>
            <label className="flex items-center gap-2">
              <span>{tr("openOn")}</span>
              <select aria-label={tr("openColumn")} value={tv.openPropId ?? ""} onChange={(e) => setSpec({ titleView: { ...tv, openPropId: e.target.value || null } })} className={cx(selectClass, "flex-1")}>
                <option value="">{tr("firstVisible")}</option>
                {visible.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className={checkClass} checked={Boolean(tv.pin)} onChange={(e) => setSpec({ titleView: { ...tv, pin: e.target.checked } })} />
              {tr("pin")}
            </label>
          </section>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {tr("close")}
          </Button>
          <Button variant="primary" onClick={save} disabled={busy}>
            {tr("save")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
