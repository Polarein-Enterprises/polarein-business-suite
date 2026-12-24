"use client";

/*
 * Calculation block (`/calc`, `/math`, `/formula`): a named value that is typed in (number, slider, toggle, text) or
 * worked out by a formula, and that other blocks on the page read by name. The config is one JSON string in the block's
 * props, so it travels through Yjs like any block. The engine and the chain logic are in src/lib/calc.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { NumberFormatEditor } from "@/components/database/cell-registry";
import { YesNo } from "@/components/database/cells";
import { cx } from "@/components/ui/cx";
import { IconSliders } from "@/components/ui/icons";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { parseCalc, showValue, stringifyCalc, type CalcConfig, type InputKind } from "@/lib/calc";
import type { FValue } from "@/lib/formula";
import { ExprInput } from "./ExprInput";
import { setLive, usePageCalc } from "./store";
import { Switch as SwitchControl } from "@/components/ui/Switch";

type Ed = Parameters<typeof usePageCalc>[0];
const field = selectClass;

/** What is kept as the "last result": lists cut to 20 items, so a 500-item list doesn't bloat the page. */
const trim = (v: FValue): FValue => (Array.isArray(v) ? v.slice(0, 20).map(trim) : v);

/** Writes a patch to this block's config, reading the block fresh so a quick second edit never undoes the first. */
export function saveCalc(editor: Ed, id: string, patch: Partial<CalcConfig>) {
  const b = editor.getBlock(id);
  if (!b) return;
  editor.updateBlock(id, { props: { config: stringifyCalc({ ...parseCalc(String(b.props.config ?? "")), ...patch }) } } as never);
}

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <SwitchControl aria-label={label} disabled={disabled} checked={on} onChange={(e) => onChange(e.target.checked)} />;
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-full bg-active p-0.5">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => onChange(v)} className={cx("h-7 rounded-full px-2 text-sm font-medium transition-colors", v === value ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Labeled({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-3">
      <label htmlFor={id} className="text-sm text-ink-2">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

/** A number the person types: kept as text while typing ("-", "1.") and only a finished number is sent on. */
function NumField({ value, onValue, id, className, min, max, step }: { value: number; onValue: (n: number) => void; id?: string; className?: string; min?: number; max?: number; step?: number }) {
  const t = useTranslations("editor.calc");
  const [text, setText] = useState(String(value));
  useEffect(() => setText((t) => (Number(t) === value ? t : String(value))), [value]);
  return (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      value={text}
      min={min}
      max={max}
      step={step ?? "any"}
      aria-label={id ? undefined : t("value")}
      onChange={(e) => {
        setText(e.target.value);
        const n = e.target.valueAsNumber;
        if (Number.isFinite(n)) onValue(n);
      }}
      className={cx(field, "num", className)}
    />
  );
}

/** A number field that also takes an expression: "12*4+3" turns the block into a formula, no input variables needed. */
function ValueOrExpr({ value, onValue, onExpr, className }: { value: number; onValue: (n: number) => void; onExpr: (formula: string) => void; className?: string }) {
  const tc = useTranslations("editor.calc");
  const [text, setText] = useState(String(value));
  useEffect(() => setText((t) => (Number(t) === value ? t : String(value))), [value]);
  const finish = () => {
    const t = text.trim();
    if (t && !Number.isFinite(Number(t))) onExpr(t);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      aria-label={tc("valueOrExpr")}
      placeholder="12*4+3"
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() && Number.isFinite(n)) onValue(n);
      }}
      onBlur={finish}
      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), finish())}
      className={cx(field, "num", className)}
    />
  );
}

function Settings({ cfg, save }: { cfg: CalcConfig; save: (p: Partial<CalcConfig>) => void }) {
  const t = useTranslations("editor.calc");
  return (
    <div className="flex flex-col gap-3">
      <Seg label={t("kind")} value={cfg.mode} onChange={(mode) => save({ mode })} options={[["input", t("input")], ["formula", t("formula")]]} />
      {cfg.mode === "input" ? (
        <>
          <Labeled label={t("input")}>
            {(id) => (
              <select id={id} value={cfg.input} onChange={(e) => save({ input: e.target.value as InputKind, value: e.target.value === "toggle" ? false : e.target.value === "text" ? "" : typeof cfg.value === "number" ? cfg.value : 0 })} className={field}>
                <option value="number">{t("numberField")}</option>
                <option value="slider">{t("slider")}</option>
                <option value="toggle">{t("toggleKind")}</option>
                <option value="text">{t("textKind")}</option>
              </select>
            )}
          </Labeled>
          {cfg.input === "slider" ? (
            <div className="grid grid-cols-3 gap-2">
              {(["min", "max", "step"] as const).map((k) => (
                <label key={k} className="flex flex-col gap-1 text-sm text-ink-2">
                  {t(k)}
                  <NumField value={cfg[k]} onValue={(n) => (k !== "step" || n > 0) && save({ [k]: n })} />
                </label>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      <Labeled label={t("label")}>{(id) => <input id={id} defaultValue={cfg.label} maxLength={120} placeholder={t("labelHint")} onBlur={(e) => e.target.value !== cfg.label && save({ label: e.target.value })} className={field} />}</Labeled>
      <Labeled label={t("unit")}>{(id) => <input id={id} defaultValue={cfg.unit} maxLength={20} placeholder={t("unitHint")} onBlur={(e) => e.target.value !== cfg.unit && save({ unit: e.target.value })} className={field} />}</Labeled>
      <NumberFormatEditor value={cfg.format} onChange={(format) => save({ format })} />
      <p className="text-xs text-ink-3">
        {t.rich("readAs", { name: cfg.name || t("name"), ref: `{${cfg.name || t("name")}}`, code: (c) => <code className="num">{c}</code> })}
      </p>
    </div>
  );
}

function CalcView({ editor, id, raw }: { editor: Ed; id: string; raw: string }) {
  const tc = useTranslations("editor.calc");
  const cfg = parseCalc(raw);
  const snap = usePageCalc(editor);
  const res = snap.solved.get(id);
  const shown = snap.blocks.find((b) => b.id === id)?.cfg ?? cfg; // with a slider's live value
  const editable = editor.isEditable;
  const names = snap.blocks.filter((b) => b.id !== id && b.cfg.name).map((b) => b.cfg.name);
  const save = (p: Partial<CalcConfig>) => saveCalc(editor, id, p);

  // A typed or dragged value shows everywhere at once; it is written to the block 250 ms after the last change.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const setValue = (v: number | string | boolean) => {
    setLive(editor, id, v);
    clearTimeout(timer.current);
    if (!editable) return; // a viewer can try values; nothing is saved
    timer.current = setTimeout(() => {
      save({ value: v });
      setLive(editor, id, null);
    }, 250);
  };

  // Keep the last result in the block so the server render and exports have something to show.
  const next = res ? (res.error ? { error: res.error } : trim(res.value)) : undefined;
  const nextJson = JSON.stringify(next ?? null);
  const volatile = /random/i.test(cfg.formula);
  useEffect(() => {
    if (!editable || cfg.mode !== "formula" || !res || volatile || res.error?.startsWith("Loading")) return;
    if (nextJson === JSON.stringify(cfg.last ?? null)) return;
    const t = setTimeout(() => save({ last: next }), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextJson, editable, cfg.mode, volatile]);

  const [nameDraft, setNameDraft] = useState(cfg.name);
  useEffect(() => setNameDraft(cfg.name), [cfg.name]);
  const commitName = () => {
    const n = nameDraft.replace(/[{}"]/g, "").trim();
    setNameDraft(n);
    if (n !== cfg.name) save({ name: n });
  };

  const result = res && !res.error ? typeof res.value === "boolean" ? <YesNo value={res.value} /> : showValue(res.value, shown) : "";
  // A formula nobody has typed yet is no mistake: its message is a quiet hint.
  const blank = cfg.mode === "formula" && !cfg.formula.trim();
  // On a phone a formula takes the whole row under its name: the settings move up beside the name, the result goes below.
  const phone = cfg.mode === "formula";
  const control =
    cfg.mode === "formula" ? (
      <div className="flex min-w-[180px] flex-1 items-start gap-2 max-sm:order-2 max-sm:basis-full">
        <span aria-hidden className="leading-8 text-ink-3">=</span>
        <ExprInput className="flex-1" value={cfg.formula} names={names} label={tc("formulaFor", { name: cfg.name || tc("thisBlock") })} placeholder="Price * Qty" issue={res?.error && !blank ? { message: res.error, fix: res.fix } : null} onCommit={(formula) => editable && save({ formula })} />
      </div>
    ) : cfg.input === "slider" ? (
      <div className="flex min-w-[180px] flex-1 items-center gap-3">
        <input type="range" aria-label={tc("sliderOf", { name: cfg.name || tc("value") })} min={cfg.min} max={cfg.max} step={cfg.step} value={typeof shown.value === "number" ? shown.value : 0} onChange={(e) => setValue(e.target.valueAsNumber)} className="h-8 min-w-0 flex-1 accent-accent" />
      </div>
    ) : cfg.input === "toggle" ? (
      <div className="flex-1">
        <Switch on={shown.value === true} onChange={setValue} label={cfg.name || tc("toggle")} />
      </div>
    ) : cfg.input === "text" ? (
      <input aria-label={tc("textOf", { name: cfg.name || tc("value") })} value={String(shown.value)} onChange={(e) => setValue(e.target.value)} className={cx(field, "min-w-[160px] flex-1")} />
    ) : (
      <div className="flex min-w-[140px] flex-1 items-center gap-2">
        <ValueOrExpr value={typeof shown.value === "number" ? shown.value : 0} onValue={setValue} onExpr={(formula) => editable && save({ mode: "formula", formula })} className="max-w-48 flex-1" />
        {cfg.unit ? <span className="text-sm text-ink-3">{cfg.unit}</span> : null}
      </div>
    );

  return (
    <div contentEditable={false} data-calc={cfg.name} className="my-1.5 w-full rounded-md border border-line bg-surface px-3 py-2.5">
      {cfg.label ? <p className="mb-1.5 text-xs text-ink-3">{cfg.label}</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <input
          value={nameDraft}
          readOnly={!editable}
          maxLength={60}
          aria-label={tc("name")}
          placeholder={tc("name")}
          aria-invalid={res?.error?.includes("already called") || undefined}
          onChange={(e) => setNameDraft(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className={cx(phone && "max-sm:flex-1", "h-8 w-28 min-w-0 shrink-0 rounded-sm border border-transparent bg-transparent px-1.5 text-base font-medium text-ink hover:border-line-input focus-visible:border-accent focus-visible:outline-3 focus-visible:outline-(--accent-ring) read-only:hover:border-transparent aria-invalid:border-danger")}
        />
        {control}
        <output aria-live="polite" className={cx(phone && "max-sm:order-3", "num ml-auto min-w-0 max-w-full break-words text-right text-md font-semibold", cfg.mode === "input" && cfg.input !== "slider" && "sr-only", cfg.mode === "input" && cfg.input === "slider" && "font-medium text-ink-2")}>
          {cfg.mode === "input" && cfg.input === "slider" ? `${shown.value}${cfg.unit ? ` ${cfg.unit}` : ""}` : result}
        </output>
        {editable ? (
          <RP.Root>
            <RP.Trigger asChild>
              <button type="button" aria-label={tc("settings")} className={cx(phone && "max-sm:order-1", "inline-flex size-7 items-center justify-center rounded-sm text-ink-4 transition-colors hover:bg-hover hover:text-ink-2 aria-expanded:bg-hover")}>
                <IconSliders size={14} />
              </button>
            </RP.Trigger>
            <RP.Portal>
              <RP.Content align="end" sideOffset={6} collisionPadding={12} className="pop-in z-50 max-h-[75dvh] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-md bg-overlay p-3 text-sm text-ink shadow-md">
                <Settings cfg={cfg} save={save} />
              </RP.Content>
            </RP.Portal>
          </RP.Root>
        ) : null}
      </div>
      {res?.error && (blank || cfg.mode === "input") ? (
        <p role={blank ? undefined : "alert"} className={cx("mt-1.5 text-sm", blank ? "text-ink-3" : "text-danger-ink")}>
          {res.error}
        </p>
      ) : null}
    </div>
  );
}

const plain = (cfg: CalcConfig) => {
  const v = cfg.mode === "input" ? cfg.value : cfg.last && typeof cfg.last === "object" && !Array.isArray(cfg.last) && "error" in cfg.last ? null : (cfg.last as FValue | undefined);
  const text = cfg.mode === "input" && cfg.input === "toggle" ? (cfg.value ? "Yes" : "No") : showValue(v as FValue, cfg);
  return `${cfg.label || cfg.name || "Calculation"}: ${text}`;
};

export const calcBlock = createReactBlockSpec(
  { type: "calc", propSchema: { config: { default: "{}" } }, content: "none" },
  {
    render: ({ block, editor }) => <CalcView editor={editor as unknown as Ed} id={block.id} raw={block.props.config} />,
    toExternalHTML: ({ block }) => <p data-pbs-calc>{plain(parseCalc(block.props.config))}</p>,
  },
);
