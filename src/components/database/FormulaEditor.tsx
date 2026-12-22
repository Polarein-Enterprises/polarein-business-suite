"use client";

/*
 * Formula editor (workspace-plan §3.3, 1B): a code area with property and function suggestions, error spans
 * underlined in place, a live preview on a chosen row (compile + evaluate locally, no round trip) and the
 * number format for number results. The server compiles again on save.
 *
 * Controlled like the other config editors: every change calls onChange with the config to store.
 * config.formula.error is set while the formula has errors, so the host can keep Save disabled.
 */
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { NumberFormat, PropConfig } from "@/lib/props/types";
import { compile, evaluate, formulaConfig, FUNCS, isError, KEYWORDS, propType, render, toText, type FormulaProp, type FormulaRow, type FValue } from "@/lib/formula";
import { formulaPreview } from "@/server/database-actions";
import { IconCheck, IconSearch } from "@/components/ui/icons";
import { TYPE_ICON } from "./cells";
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

/** Section and example names stay English as state and search values; these keys draw them. */
const SECTION_KEY: Record<string, string> = { Fields: "fields", Math: "math", Statistics: "statistics", Date: "date", Text: "text", Logic: "logic", "Lists and relations": "lists", Status: "status", Finance: "finance", Examples: "examples" };
const EXAMPLE_KEY: Record<string, string> = { Math: "math", "Days left": "daysLeft", "Join text": "joinText", "If / else": "ifElse", Pulled: "pulled" };
type Entry = { key: string; section: string; group?: string; label: string; sub: string; type?: string; help?: string; insert: string; used?: boolean; replace?: boolean };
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
  { title: "Statistics", names: "sum average mean median mode count countIf sumIf averageIf product variance stdev percentile range correl" },
  { title: "Date", names: "now today formatDate parseDate dateAdd dateSubtract dateBetween dateRange dateStart dateEnd year month day weekday date hour minute week timestamp" },
  { title: "Text", names: "length substring contains test match replace replaceAll lower upper trim repeat padStart padEnd format join split toNumber toText left right link style" },
  { title: "Logic", names: "if ifs and or not empty equal unequal" },
  { title: "Lists and relations", names: "at first last slice concat sort reverse unique includes find findIndex filter some every map flat name email id" },
  { title: "Status", names: "group" },
  { title: "Finance", names: "compound fv pv pmt npv irr" },
];
const EXAMPLES: { label: string; text: string }[] = [
  { label: "Math", text: "round({Price} * {Qty} * 1.18, 2)" },
  { label: "Days left", text: 'dateBetween({Due}, today(), "days")' },
  { label: "Join text", text: '{Name} & " - " & toText({Hours})' },
  { label: "If / else", text: 'if({Done}, "Shipped", "Open")' },
  { label: "Pulled", text: "sum({Tasks}.{Hours})" },
];

/** What to suggest at the caret: inside prop("…") or {…} only properties; after a word, functions then properties. */
function suggest(text: string, caret: number, props: FormulaProp[], fieldHelp: (type: string) => string, related?: Record<string, FormulaProp[]>): { from: number; items: Item[] } | null {
  const before = text.slice(0, caret);
  const pulled = /\{([^{}]+)\}\.(\{?)([^{}]*)$/.exec(before); // {Relation}.{ opens that relation's columns
  if (pulled) {
    const rel = props.find((p) => p.type === "relation" && p.name === pulled[1]);
    const q = pulled[3].toLowerCase();
    const items = (rel ? (related?.[rel.id] ?? []) : []).filter((p) => p.name.toLowerCase().includes(q)).map((p): Item => ({ label: p.name, help: fieldHelp(p.type.replace("_", " ")), insert: `${pulled[2] ? "" : "{"}${p.name}}`, kind: "property" }));
    if (items.length) return { from: caret - pulled[3].length, items: items.slice(0, MAX_ITEMS) };
  }
  const propItem = (p: FormulaProp, insert: string): Item => ({ label: p.name, help: fieldHelp(p.type.replace("_", " ")), insert, kind: "property" });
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
  const ps = afterDot ? [] : props.filter((p) => p.name.toLowerCase().startsWith(w)).map((p) => propItem(p, `{${p.name}}`));
  const items = [...fns, ...ps].slice(0, MAX_ITEMS);
  return items.length ? { from: word.index, items } : null;
}

/** A formula result as text for the preview: numbers in the chosen format, styled text with its styles. */
function Result({ value, format }: { value: FValue; format?: NumberFormat }): ReactNode {
  const t = useTranslations("database.formulaEditor");
  if (value === null) return <span className="text-ink-3">{t("empty")}</span>;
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
  const tr = useTranslations("database.formulaEditor");
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => (value?.ast ? render(value.ast, props, related) : (value?.text ?? "")));
  const [format, setFormat] = useState<NumberFormat | undefined>(value?.format);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<string | null>(null);
  const [rowId, setRowId] = useState(rows[0]?.id ?? "");
  const [latex, setLatex] = useState(Boolean(value?.latex));
  const [group, setGroup] = useState<string>("Fields");
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(0);
  const [remote, setRemote] = useState<{ value?: FValue; error?: string } | null>(null);

  const compiled = useMemo(() => compile(text, props, { selfId: prop.id, related }), [text, props, prop.id, related]);
  const emit = (t: string, f: NumberFormat | undefined, l = latex) => onChange(formulaConfig(compile(t, props, { selfId: prop.id, related }), f, l));
  // Hand the host the compiled config once, so a new formula starts with its error (Save disabled).
  useEffect(() => emit(text, format), []); // eslint-disable-line react-hooks/exhaustive-deps

  const sugg = caret !== null && closedAt !== text ? suggest(text, caret, props, (type) => tr("fieldHelp", { type }), related) : null;
  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name, email: p.email }])), [people]);
  const row = rows.find((r) => r.id === rowId) ?? rows[0];
  const preview = useMemo(() => (compiled.ast && row ? evaluate(compiled.ast, { row, props, people: peopleMap }) : null), [compiled.ast, row, props, peopleMap]);

  // A formula that reads through a relation is worked out on the server, which can read the linked rows.
  const pulls = Boolean(compiled.ast) && (compiled.deps.some((d) => props.find((p) => p.id === d)?.type === "relation") || JSON.stringify(compiled.ast).includes('"rel"'));
  useEffect(() => {
    if (!pulls || !row) return setRemote(null);
    let live = true;
    const t = setTimeout(() => void formulaPreview(row.id, prop.id, text).then((res) => live && setRemote(res.ok ? (res.data as { value?: FValue; error?: string }) : { error: res.error })), 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [pulls, row?.id, text, prop.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown: FValue | { error: string } | null = pulls && remote ? (remote.error !== undefined ? { error: remote.error } : (remote.value ?? null)) : preview;

  // Every remaining data point the formula can use: this table's fields, each relation's fields, the functions, examples.
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const typeOf = (p: FormulaProp) => {
      const t = propType(p);
      return t.k === "list" || t.k === "page" ? "list" : t.k === "any" ? "value" : t.k;
    };
    for (const p of props) {
      if (p.id === prop.id) continue;
      out.push({ key: `f-${p.id}`, section: "Fields", label: p.name, sub: typeOf(p), type: p.type, insert: `{${p.name}}`, used: text.includes(`{${p.name}}`) });
      if (p.type === "relation")
        for (const c of related?.[p.id] ?? [])
          out.push({ key: `r-${p.id}-${c.id}`, section: "Fields", group: `{${p.name}}`, label: c.name, sub: typeOf(c), type: c.type, insert: `{${p.name}}.{${c.name}}`, used: text.includes(`{${p.name}}.{${c.name}}`) });
    }
    for (const g of GROUPS)
      for (const n of g.names.split(" ").filter((n) => FUNCS[n])) out.push({ key: `fn-${n}`, section: g.title, label: n, sub: "", help: FUNCS[n].help, insert: `${n}(`, used: new RegExp(`\\b${n}\\(`, "i").test(text) });
    for (const x of EXAMPLES) out.push({ key: `ex-${x.label}`, section: "Examples", label: x.label, sub: "", help: x.text, insert: x.text, replace: true });
    return out;
  }, [props, related, prop.id, text]);
  const needle = q.trim().toLowerCase();
  // A search finds names first (fields, functions, groups), then words in the one-line help.
  const drawn = (e: Entry) => `${tr(`section.${SECTION_KEY[e.section]}`)} ${e.section === "Examples" ? tr(`example.${EXAMPLE_KEY[e.label]}`) : ""}`;
  const byName = needle ? entries.filter((e) => [`${e.label} ${e.group ?? ""} ${e.section}`, drawn(e)].some((s) => s.toLowerCase().includes(needle))) : [];
  const listed = needle ? [...byName, ...entries.filter((e) => !byName.includes(e) && (e.help ?? "").toLowerCase().includes(needle))] : entries.filter((e) => e.section === group);
  const pickAt = Math.min(pick, Math.max(listed.length - 1, 0));
  const use = (e: Entry) => insertText(e.insert, e.replace);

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
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + ins.length, a + ins.length);
    });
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
            {tr("formula")}
          </label>
          {compiled.ast ? <span className="text-sm text-ink-3">{tr("returns", { list: compiled.type === "list" ? "yes" : "no", type: String(compiled.type) })}</span> : null}
        </div>
        <div className="relative">
          <div aria-hidden className={cx(box, "pointer-events-none rounded-sm border-transparent bg-field text-ink")}>
            {mirror}
          </div>
          <textarea
            ref={area}
            id={`${id}-code`}
            value={text}
            spellCheck={false}
            autoComplete="off"
            maxLength={2000}
            placeholder="{Hours} * 2"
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
            className={cx(fieldClass, box, "absolute inset-0 resize-none overflow-hidden border-line-input bg-transparent! text-transparent caret-ink selection:bg-accent-soft focus-visible:bg-transparent!")}
          />
          {sugg ? (
            <ul id={`${id}-list`} role="listbox" aria-label={tr("suggestions")} className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-md bg-overlay p-1 shadow-md">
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
          {tr("previewRow")}
        </label>
        {rows.length ? (
          <select id={`${id}-row`} value={row?.id} onChange={(e) => setRowId(e.target.value)} className={cx(fieldClass, "h-8 border-line-input px-2 text-base")}>
            {rows.slice(0, 200).map((r) => (
              <option key={r.id} value={r.id}>
                {r.title || tr("untitled")}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-ink-3">{tr("addRow")}</span>
        )}
      </div>
      {row && compiled.ast ? (
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-3">
          <span className="text-sm text-ink-2">{tr("result")}</span>
          <output aria-live="polite" className={cx("num min-w-0 break-words text-base", isError(shown) ? "text-danger-ink" : "text-ink")}>
            {isError(shown) ? shown.error : <Result value={shown as FValue} format={format} />}
          </output>
        </div>
      ) : null}

      {equation ? (
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
          <label htmlFor={`${id}-tex`} className="text-sm text-ink-2">
            {tr("equation")}
          </label>
          <div className="flex min-w-0 items-center justify-between gap-3">
            <span className="min-w-0 overflow-x-auto text-base" dangerouslySetInnerHTML={{ __html: equation }} />
            <label className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
              <input id={`${id}-tex`} type="checkbox" checked={latex} onChange={(e) => (setLatex(e.target.checked), emit(text, format, e.target.checked))} className="size-4 accent-(--accent)" />
              {tr("showInCells")}
            </label>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="relative">
          <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-4" />
          <input
            type="search"
            value={q}
            onChange={(e) => (setQ(e.target.value), setPick(0))}
            placeholder={tr("search")}
            aria-label={tr("search")}
            aria-controls={`${id}-fields`}
            aria-activedescendant={listed[pickAt] ? `${id}-${listed[pickAt].key}` : undefined}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setPick((a) => (listed.length ? (Math.min(a, listed.length - 1) + (e.key === "ArrowDown" ? 1 : listed.length - 1)) % listed.length : 0));
              } else if (e.key === "Enter" && listed[pickAt]) {
                e.preventDefault();
                use(listed[pickAt]);
              } else if (e.key === "Escape" && q) {
                e.preventDefault();
                e.stopPropagation();
                setQ("");
              }
            }}
            className={cx(fieldClass, "h-8 w-full border-line-input pl-8 pr-2 text-base")}
          />
        </div>
        {needle ? null : (
          <div role="tablist" aria-label={tr("tabs")} className="flex flex-wrap gap-1">
            {["Fields", ...GROUPS.map((g) => g.title), "Examples"].map((t) => (
              <button key={t} type="button" role="tab" aria-selected={group === t} onClick={() => (setGroup(t), setPick(0))} className={cx("h-7 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink", group === t && "bg-hover text-ink")}>
                {tr(`section.${SECTION_KEY[t]}`)}
              </button>
            ))}
          </div>
        )}
        <ul id={`${id}-fields`} role="listbox" aria-label={tr("tabs")} className="flex max-h-56 flex-col overflow-y-auto">
          {listed.map((e, i) => {
            const Icon = e.type ? (TYPE_ICON[e.type as keyof typeof TYPE_ICON] ?? TYPE_ICON.text) : null;
            const head = (needle ? e.group ?? e.section : e.group) && (i === 0 || (listed[i - 1].group ?? (needle ? listed[i - 1].section : undefined)) !== (e.group ?? (needle ? e.section : undefined)));
            return (
              <li key={e.key} role="presentation">
                {head ? <div className="px-2 pb-0.5 pt-2 text-xs text-ink-3">{needle ? (e.group ?? tr(`section.${SECTION_KEY[e.section]}`)) : e.group}</div> : null}
                <button
                  id={`${id}-${e.key}`}
                  type="button"
                  role="option"
                  aria-selected={i === pickAt}
                  title={e.help ?? (e.sub ? `${e.label}: ${e.sub}` : undefined)}
                  onMouseEnter={() => setPick(i)}
                  onClick={() => use(e)}
                  className={cx("flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left hover:bg-hover", i === pickAt && "bg-hover")}
                >
                  {Icon ? <Icon size={14} className="shrink-0 text-ink-4" /> : null}
                  <code className={cx("shrink-0 truncate text-sm text-ink", Icon ? "max-w-40" : "w-24")}>{e.section === "Examples" ? tr(`example.${EXAMPLE_KEY[e.label]}`) : e.label}</code>
                  <span className="min-w-0 flex-1 truncate text-sm text-ink-3">{e.help ?? ""}</span>
                  {e.sub ? <span className="shrink-0 text-xs text-ink-3">{e.sub}</span> : null}
                  {e.used ? <IconCheck size={13} aria-label={tr("used")} className="shrink-0 text-accent" /> : null}
                </button>
              </li>
            );
          })}
          {listed.length ? null : <li className="px-2 py-2 text-sm text-ink-3">{tr("nothing")}</li>}
        </ul>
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
