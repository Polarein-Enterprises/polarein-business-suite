"use client";

/*
 * Formula editor (workspace-plan §3.3, 1B): a code area with property and function suggestions, error spans
 * underlined in place, a live preview on a chosen row (compile + evaluate locally, no round trip) and the
 * number format for number results. The server compiles again on save.
 *
 * Controlled like the other config editors: every change calls onChange with the config to store.
 * config.formula.error is set while the formula has errors, so the host can keep Save disabled.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { NumberFormat, PropConfig } from "@/lib/props/types";
import { compile, evaluate, formulaConfig, FUNCS, isError, KEYWORDS, render, toText, type FormulaProp, type FormulaRow, type FValue } from "@/lib/formula";
import { formatNumber } from "@/lib/number-format";
import { formulaToLatex } from "@/lib/formula/latex";
import katex from "katex";
import "katex/dist/katex.min.css";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { NumberFormatEditor } from "./cell-registry";

type Formula = NonNullable<PropConfig["formula"]>;
export type FormulaEditorProps = {
  /** The formula property being edited: reading itself (directly or through others) is an error. */
  prop: { id: string };
  /** Every property of the table, this one included. */
  props: FormulaProp[];
  /** Rows to preview on. */
  rows?: FormulaRow[];
  people?: { id: string; name: string; email?: string }[];
  /** Relation id → the related table's properties (those the viewer can open), for current.prop("X") through a relation. */
  related?: Record<string, FormulaProp[]>;
  value: PropConfig["formula"];
  onChange: (formula: Formula) => void;
};

type Item = { label: string; help: string; insert: string; kind: "property" | "function" };
const MAX_ITEMS = 8;
const FN_ITEMS: Item[] = [
  ...Object.entries(FUNCS).filter(([, f]) => !f.pageOnly).map(([name, f]): Item => ({ label: name, help: f.help, insert: `${name}(`, kind: "function" })),
  ...["let", "lets"].map((name): Item => ({ label: name, help: KEYWORDS[name], insert: `${name}(`, kind: "function" })),
  ...["current", "index"].map((name): Item => ({ label: name, help: KEYWORDS[name], insert: name, kind: "function" })),
];

/** The function reference, by group; every name is looked up in FUNCS, so help text is never written twice. */
const GROUPS: { title: string; names: string }[] = [
  { title: "Math", names: "add subtract multiply divide mod pow abs round ceil floor trunc sqrt cbrt exp ln log10 log2 min max sign pi e clamp percent percentOf percentChange" },
  { title: "Statistics", names: "sum mean median mode count countIf sumIf averageIf product variance stdev percentile range correl" },
  { title: "Date", names: "now today formatDate parseDate dateAdd dateSubtract dateBetween dateRange dateStart dateEnd year month day date hour minute week timestamp" },
  { title: "Text", names: "length substring contains test match replace replaceAll lower upper trim repeat padStart padEnd format join split toNumber link style" },
  { title: "Logic", names: "if ifs and or not empty equal unequal" },
  { title: "Lists and relations", names: "at first last slice concat sort reverse unique includes find findIndex filter some every map flat name email id" },
  { title: "Finance", names: "compound fv pv pmt npv irr" },
];
const EXAMPLES: { label: string; text: string }[] = [
  { label: "Math", text: 'round(prop("Price") * prop("Qty") * 1.18, 2)' },
  { label: "Date", text: 'dateBetween(prop("Due"), now(), "days")' },
  { label: "Text", text: 'upper(prop("Name")) + " – " + format(prop("Hours"))' },
  { label: "If / else", text: 'if(prop("Done"), "Shipped", "Open")' },
  { label: "Rollup", text: 'prop("Lines").map(current.prop("Amount")).sum()' },
];

/** What to suggest at the caret: inside prop("…") or {…} only properties; after a word, functions then properties. */
function suggest(text: string, caret: number, props: FormulaProp[]): { from: number; items: Item[] } | null {
  const before = text.slice(0, caret);
  const propItem = (p: FormulaProp, insert: string): Item => ({ label: p.name, help: `${p.type.replace("_", " ")} property`, insert, kind: "property" });
  const quoted = /prop\(\s*["“]([^"”]*)$/.exec(before);
  if (quoted) {
    const q = quoted[1].toLowerCase();
    const items = props.filter((p) => p.name.toLowerCase().includes(q)).map((p) => propItem(p, `${JSON.stringify(p.name).slice(1)})`));
    return items.length ? { from: caret - quoted[1].length, items: items.slice(0, MAX_ITEMS) } : null;
  }
  const brace = /\{([^}]*)$/.exec(before);
  if (brace) {
    const q = brace[1].toLowerCase();
    const items = props.filter((p) => p.name.toLowerCase().includes(q)).map((p) => propItem(p, `${p.name}}`));
    return items.length ? { from: caret - brace[1].length, items: items.slice(0, MAX_ITEMS) } : null;
  }
  if ((before.match(/"/g)?.length ?? 0) % 2) return null; // inside a string
  const word = /[\p{L}_][\p{L}\p{N}_]*$/u.exec(before);
  if (!word) return null;
  const w = word[0].toLowerCase();
  const fns = FN_ITEMS.filter((f) => f.label.toLowerCase().startsWith(w) && f.label.toLowerCase() !== w);
  const afterDot = before[word.index - 1] === ".";
  const ps = afterDot ? [] : props.filter((p) => p.name.toLowerCase().startsWith(w)).map((p) => propItem(p, `prop(${JSON.stringify(p.name)})`));
  const items = [...fns, ...ps].slice(0, MAX_ITEMS);
  return items.length ? { from: word.index, items } : null;
}

/** A formula result as text for the preview: numbers in the chosen format, styled text with its styles. */
function Result({ value, format }: { value: FValue; format?: NumberFormat }): ReactNode {
  if (value === null) return <span className="text-ink-3">Empty</span>;
  if (typeof value === "number") return formatNumber(value, format);
  if (typeof value === "object" && !Array.isArray(value) && value.type === "rich")
    return value.runs.map((r, i) => {
      const s = new Set(r.style);
      const cls = cx(s.has("b") && "font-semibold", s.has("i") && "italic", s.has("u") && "underline", s.has("s") && "line-through", s.has("c") && "rounded-xs bg-hover px-1");
      return r.link ? (
        <a key={i} href={r.link} target="_blank" rel="noreferrer noopener" className={cx(cls, "underline decoration-ink-3 underline-offset-4")}>
          {r.text}
        </a>
      ) : (
        <span key={i} className={cls}>
          {r.text}
        </span>
      );
    });
  return toText(value);
}

export function FormulaEditor({ prop, props, rows = [], people = [], related, value, onChange }: FormulaEditorProps) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => (value?.ast ? render(value.ast, props, related) : (value?.text ?? "")));
  const [format, setFormat] = useState<NumberFormat | undefined>(value?.format);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [rowId, setRowId] = useState(rows[0]?.id ?? "");
  const [latex, setLatex] = useState(Boolean(value?.latex));
  const [group, setGroup] = useState<string | null>(null);

  const compiled = useMemo(() => compile(text, props, { selfId: prop.id, related }), [text, props, prop.id, related]);
  const emit = (t: string, f: NumberFormat | undefined, l = latex) => onChange(formulaConfig(compile(t, props, { selfId: prop.id, related }), f, l));
  // Hand the host the compiled config once, so a new formula starts with its error (Save disabled).
  useEffect(() => emit(text, format), []); // eslint-disable-line react-hooks/exhaustive-deps

  const sugg = caret !== null && closedAt !== text ? suggest(text, caret, props) : null;
  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name, email: p.email }])), [people]);
  const row = rows.find((r) => r.id === rowId) ?? rows[0];
  const preview = useMemo(() => (compiled.ast && row ? evaluate(compiled.ast, { row, props, people: peopleMap }) : null), [compiled.ast, row, props, peopleMap]);

  const change = (t: string, c: number | null) => {
    setText(t);
    setCaret(c);
    setActive(0);
    emit(t, format);
  };
  const accept = (it: Item) => {
    if (!sugg || caret === null) return;
    const t = text.slice(0, sugg.from) + it.insert + text.slice(caret);
    const at = sugg.from + it.insert.length;
    change(t, at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  };
  const insertText = (ins: string, replace = false) => {
    const el = area.current;
    const a = replace ? 0 : (el?.selectionStart ?? text.length), b = replace ? text.length : (el?.selectionEnd ?? text.length);
    change(text.slice(0, a) + ins + text.slice(b), a + ins.length);
    requestAnimationFrame(() => el?.focus());
  };
  const equation = useMemo(() => {
    if (!compiled.ast) return null;
    try {
      return katex.renderToString(formulaToLatex(compiled.ast, (pid) => props.find((p) => p.id === pid)?.name), { throwOnError: true });
    } catch {
      return null;
    }
  }, [compiled.ast, props]);
  const select = (start: number, end: number) => {
    area.current?.focus();
    area.current?.setSelectionRange(start, Math.max(end, start + 1));
  };

  // The mirror behind the transparent textarea draws the text with error spans underlined and sets the height.
  const marks = [...compiled.errors].sort((a, b) => a.start - b.start);
  const mirror: ReactNode[] = [];
  let at = 0;
  for (const e of marks) {
    const s = Math.max(e.start, at), end = Math.max(Math.min(e.end, text.length), s);
    if (s > at) mirror.push(text.slice(at, s));
    mirror.push(
      <span key={s} className="underline decoration-danger decoration-wavy underline-offset-4">
        {text.slice(s, end) || " "}
      </span>,
    );
    at = end;
  }
  mirror.push(text.slice(at) + "\n");
  const box = "min-h-20 whitespace-pre-wrap break-words border px-2.5 py-1.5 text-base";
  const showErrors = text.trim() !== "" && compiled.errors.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between">
          <label htmlFor={`${id}-code`} className="text-sm text-ink-2">
            Formula
          </label>
          {compiled.ast ? <span className="text-sm text-ink-3">Returns {compiled.type === "list" ? "a list" : compiled.type}</span> : null}
        </div>
        <div className="relative">
          <div aria-hidden className={cx(box, "pointer-events-none rounded-sm border-transparent text-ink")}>
            {mirror}
          </div>
          <textarea
            ref={area}
            id={`${id}-code`}
            value={text}
            spellCheck={false}
            autoComplete="off"
            maxLength={2000}
            placeholder='prop("Hours") * 2'
            aria-invalid={showErrors || undefined}
            aria-describedby={showErrors ? `${id}-errors` : undefined}
            aria-controls={sugg ? `${id}-list` : undefined}
            aria-expanded={Boolean(sugg)}
            onChange={(e) => change(e.target.value, e.target.selectionStart)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onBlur={() => setTimeout(() => setCaret(null), 150)}
            onKeyDown={(e) => {
              if (!sugg) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = sugg.items.length;
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              } else if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                accept(sugg.items[Math.min(active, sugg.items.length - 1)]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation(); // close the list, not the dialog
                setClosedAt(text);
              }
            }}
            className={cx(fieldClass, box, "absolute inset-0 resize-none overflow-hidden border-line-input text-transparent caret-ink selection:bg-accent-soft")}
          />
          {sugg ? (
            <ul id={`${id}-list`} role="listbox" aria-label="Suggestions" className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-md bg-overlay p-1 shadow-md">
              {sugg.items.map((it, i) => (
                <li
                  key={`${it.kind}-${it.label}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    accept(it);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={cx("flex h-8 cursor-default items-center gap-3 rounded-sm px-2", i === active && "bg-hover")}
                >
                  <span className="shrink-0 text-base text-ink">{it.label}</span>
                  <span className="min-w-0 truncate text-sm text-ink-3">{it.help}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        {showErrors ? (
          <ul id={`${id}-errors`} role="alert" className="flex flex-col gap-1">
            {compiled.errors.map((e, i) => (
              <li key={i}>
                <button type="button" onClick={() => select(e.start, e.end)} className="text-left text-sm text-danger-ink hover:underline">
                  {e.message}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
        <label htmlFor={`${id}-row`} className="text-sm text-ink-2">
          Preview on row
        </label>
        {rows.length ? (
          <select id={`${id}-row`} value={row?.id} onChange={(e) => setRowId(e.target.value)} className={cx(fieldClass, "h-8 border-line-input px-2 text-base")}>
            {rows.slice(0, 200).map((r) => (
              <option key={r.id} value={r.id}>
                {r.title || "Untitled"}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-ink-3">Add a row to see a preview.</span>
        )}
      </div>
      {row && compiled.ast ? (
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-3">
          <span className="text-sm text-ink-2">Result</span>
          <output aria-live="polite" className={cx("num min-w-0 break-words text-base", isError(preview) ? "text-danger-ink" : "text-ink")}>
            {isError(preview) ? preview.error : <Result value={preview as FValue} format={format} />}
          </output>
        </div>
      ) : null}

      {equation ? (
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
          <label htmlFor={`${id}-tex`} className="text-sm text-ink-2">
            Equation
          </label>
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="min-w-0 overflow-x-auto text-base" dangerouslySetInnerHTML={{ __html: equation }} />
            <label className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
              <input id={`${id}-tex`} type="checkbox" checked={latex} onChange={(e) => (setLatex(e.target.checked), emit(text, format, e.target.checked))} className="size-4 accent-(--accent)" />
              Show in cells
            </label>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div role="tablist" aria-label="Function groups" className="flex flex-wrap gap-1">
          {GROUPS.map((g) => (
            <button key={g.title} type="button" role="tab" aria-selected={group === g.title} onClick={() => setGroup(group === g.title ? null : g.title)} className={cx("h-7 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink", group === g.title && "bg-hover text-ink")}>
              {g.title}
            </button>
          ))}
          <button type="button" role="tab" aria-selected={group === "Examples"} onClick={() => setGroup(group === "Examples" ? null : "Examples")} className={cx("h-7 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink", group === "Examples" && "bg-hover text-ink")}>
            Examples
          </button>
        </div>
        {group === "Examples" ? (
          <ul className="flex max-h-40 flex-col overflow-y-auto">
            {EXAMPLES.map((x) => (
              <li key={x.label}>
                <button type="button" onClick={() => insertText(x.text, true)} className="flex min-h-8 w-full items-baseline gap-3 rounded-sm px-2 text-left hover:bg-hover">
                  <span className="w-16 shrink-0 text-sm text-ink-3">{x.label}</span>
                  <code className="min-w-0 truncate text-sm text-ink">{x.text}</code>
                </button>
              </li>
            ))}
          </ul>
        ) : group ? (
          <ul className="flex max-h-40 flex-col overflow-y-auto">
            {GROUPS.find((g) => g.title === group)!
              .names.split(" ")
              .filter((n) => FUNCS[n])
              .map((n) => (
                <li key={n}>
                  <button type="button" onClick={() => insertText(`${n}(`)} className="flex min-h-8 w-full items-baseline gap-3 rounded-sm px-2 text-left hover:bg-hover">
                    <code className="w-24 shrink-0 truncate text-sm text-ink">{n}</code>
                    <span className="min-w-0 truncate text-sm text-ink-3">{FUNCS[n].help}</span>
                  </button>
                </li>
              ))}
          </ul>
        ) : null}
      </div>

      {compiled.type === "number" ? (
        <NumberFormatEditor
          value={format}
          onChange={(f) => {
            setFormat(f);
            emit(text, f);
          }}
        />
      ) : null}
    </div>
  );
}
