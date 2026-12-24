"use client";

/*
 * Formula editor (TB-7): a text box that inks columns, functions, text and numbers, suggestions while typing, messages
 * with a one-click fix, the result on a chosen row shown as the cell will show it (compile + evaluate locally, no round
 * trip), and beside it the list of columns, examples, symbols and functions. The server compiles again on save.
 *
 * Controlled like the other config editors: every change calls onChange with the config to store.
 * config.formula.error is set while the formula has errors, so the host can keep Save disabled.
 * What to suggest, the examples and the painting come from src/lib/formula/assist.ts.
 */
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { NumberFormat, PropConfig } from "@/lib/props/types";
import { callAt, compile, evaluate, examplesFor, formulaConfig, functionInsert, FUNCS, isError, paint, propType, render, splitHelp, suggest, type FormulaProp, type FormulaRow, type FValue, type Suggestion } from "@/lib/formula";
import { TAG_BG, TAG_INK, textOf, TIME_ZONE, type AnyProp } from "@/lib/props/registry";
import { useUserLocale } from "@/i18n/user-locale";
import { formulaPreview } from "@/server/database-actions";
import { IconCheck, IconSearch } from "@/components/ui/icons";
import { listItemText, TYPE_ICON, YesNo } from "./cells";
import { formatNumber } from "@/lib/number-format";
import { formulaToLatex } from "@/lib/formula/latex";
import katex from "katex";
import "katex/dist/katex.min.css";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { NumberFormatEditor } from "./cell-registry";
import { pieces, stepsOver, wrapCall } from "./formula-pieces";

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

/** Section names stay English as state and search values; these keys draw them. */
const SECTION_KEY: Record<string, string> = { Fields: "fields", Examples: "examples", Symbols: "symbols", Math: "math", Statistics: "statistics", Date: "date", Text: "text", Logic: "logic", "Lists and relations": "lists", Status: "status", Finance: "finance" };
type Entry = { key: string; section: string; group?: string; label: string; kind?: string; type?: string; help?: string; insert: string; caret?: number; fn?: boolean; used?: boolean; replace?: boolean };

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
const TABS = ["Fields", "Examples", "Symbols", ...GROUPS.map((g) => g.title)];
/** PRD logic 4. Each goes in with a space on both sides; the one-line help is in the language file under its key. */
const SYMBOLS: [string, string][] = [["+", "plus"], ["-", "minus"], ["*", "times"], ["/", "divide"], ["%", "mod"], ["^", "power"], ["&", "join"], ["=", "eq"], ["!=", "ne"], ["<", "lt"], ["<=", "le"], [">", "gt"], [">=", "ge"], ["and", "and"], ["or", "or"], ["not", "not"]];

/** Ink per kind of word, from the tag palette so it reads in every theme. A column is a pill drawn without padding, so the text keeps its place under the caret. */
const INK: Record<string, CSSProperties> = {
  column: { background: TAG_BG.blue, color: TAG_INK.blue, borderRadius: 4, boxShadow: `0 0 0 1.5px ${TAG_BG.blue}`, boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" },
  function: { color: TAG_INK.purple },
  text: { color: TAG_INK.green },
  number: { color: TAG_INK.orange },
};

/** Formula text in its inks, with error spans underlined. */
function Ink({ text, errors = [] }: { text: string; errors?: { start: number; end: number }[] }) {
  return pieces(text.length, paint(text), errors).map((p) => (
    <span key={p.start} style={INK[p.kind]} className={p.error ? "underline decoration-danger decoration-wavy underline-offset-4" : undefined}>
      {text.slice(p.start, p.end)}
    </span>
  ));
}

/** A formula result drawn as its cell draws it: numbers in the chosen format, dates the table's way, Yes or No, list chips, styled text. */
function Result({ value, format, self }: { value: FValue; format?: NumberFormat; self: AnyProp }): ReactNode {
  const t = useTranslations("database.formulaEditor");
  const { timeZone, firmTimeZone: relativeIn = TIME_ZONE } = useUserLocale();
  if (value === null || value === "" || (Array.isArray(value) && !value.length)) return <span className="font-normal text-ink-3">{t("empty")}</span>;
  if (typeof value === "number") return formatNumber(value, format);
  if (typeof value === "boolean") return <YesNo value={value} />;
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return (
      <span className="flex flex-wrap gap-1 py-0.5">
        {value.map((x, i) => (
          <span key={i} className="max-w-full truncate rounded-xs bg-hover px-1.5 text-sm font-normal text-ink-2">
            {listItemText(x)}
          </span>
        ))}
      </span>
    );
  if (value.type === "rich")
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
  return textOf(self, value, { timeZone, relativeIn });
}

export function FormulaEditor({ prop, props, rows = [], people = [], related, value, onChange }: FormulaEditorProps) {
  const tr = useTranslations("database.formulaEditor");
  const tType = useTranslations("database.propType");
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => (value?.ast ? render(value.ast, props, related) : (value?.text ?? "")));
  const [format, setFormat] = useState<NumberFormat | undefined>(value?.format);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  // Suggestions open from typing only: a click into the text, a pick from the list or Escape keeps them shut.
  const [typing, setTyping] = useState(false);
  const quiet = useRef(false);
  // Until the box has been used (on a phone it isn't focused by itself) the browser says caret 0; a pick belongs at the end.
  const used = useRef(false);
  // Messages wait until typing rests for half a second (or the box loses focus). Save is disabled at once all the same.
  const [rested, setRested] = useState(text);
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
  // With a mouse or trackpad the caret starts in the formula, at its end (after the dialog has placed its own focus). Phones keep the keyboard down.
  useEffect(() => {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const frame = requestAnimationFrame(() => {
      const el = area.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  // Typing ")" where one already stands steps over it. On beforeinput, which phone keyboards send too (their keydown names no key).
  useEffect(() => {
    const el = area.current;
    const h = (e: InputEvent) => {
      if (!el || e.inputType !== "insertText" || e.data !== ")" || el.selectionStart !== el.selectionEnd || !stepsOver(el.value, el.selectionStart)) return;
      e.preventDefault();
      el.setSelectionRange(el.selectionStart + 1, el.selectionStart + 1);
      setCaret(el.selectionStart);
    };
    el?.addEventListener("beforeinput", h);
    return () => el?.removeEventListener("beforeinput", h);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setRested(text), 500);
    return () => clearTimeout(timer);
  }, [text]);

  // Escape shuts the suggestions, or clears the search, and not the dialog. The dialog listens on the document while the
  // event is still on its way down, so this has to catch it one step earlier, on the window.
  const onEscape = useRef<(target: EventTarget | null) => boolean>(() => false);
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onEscape.current(e.target) && (e.stopPropagation(), e.preventDefault());
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  const sugg = typing && caret !== null ? suggest(text, caret, props, related, prop.id) : null;
  const call = !sugg && caret !== null ? callAt(text, caret) : null;
  const examples = useMemo(() => examplesFor(props, related, prop.id), [props, related, prop.id]);
  const self = (props.find((p) => p.id === prop.id) ?? { id: prop.id, name: "", type: "formula", options: [], config: {} }) as unknown as AnyProp;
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

  // Everything the formula can use: this table's fields, each relation's fields, examples, symbols, the functions.
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const kindOf = (p: FormulaProp) => {
      const t = propType(p);
      return t.k === "list" || t.k === "page" ? "list" : t.k === "any" ? "value" : t.k;
    };
    for (const p of props) {
      if (p.id === prop.id) continue;
      out.push({ key: `f-${p.id}`, section: "Fields", label: p.name, kind: kindOf(p), type: p.type, insert: `{${p.name}}`, used: text.includes(`{${p.name}}`) });
      if (p.type === "relation")
        for (const c of related?.[p.id] ?? [])
          out.push({ key: `r-${p.id}-${c.id}`, section: "Fields", group: `{${p.name}}`, label: c.name, kind: kindOf(c), type: c.type, insert: `{${p.name}}.{${c.name}}`, used: text.includes(`{${p.name}}.{${c.name}}`) });
    }
    for (const x of examples) out.push({ key: `ex-${x.key}`, section: "Examples", label: tr(`example.${x.key}`), help: x.text, insert: x.text, replace: true });
    for (const [sym, key] of SYMBOLS) out.push({ key: `sym-${key}`, section: "Symbols", label: sym, help: tr(`symbol.${key}`), insert: ` ${sym} ` });
    for (const g of GROUPS)
      for (const n of g.names.split(" ").filter((n) => FUNCS[n])) {
        const h = splitHelp(FUNCS[n].help);
        out.push({ key: `fn-${n}`, section: g.title, label: h.signature || n, help: h.help, fn: true, ...functionInsert(n), used: new RegExp(`\\b${n}\\(`, "i").test(text) });
      }
    return out;
  }, [props, related, prop.id, text, examples, tr]);
  const needle = q.trim().toLowerCase();
  // A search finds names first (fields, functions, groups), then words in the one-line help.
  const byName = needle ? entries.filter((e) => [`${e.label} ${e.group ?? ""} ${e.section}`, tr(`section.${SECTION_KEY[e.section]}`)].some((s) => s.toLowerCase().includes(needle))) : [];
  const listed = needle ? [...byName, ...entries.filter((e) => !byName.includes(e) && (e.help ?? "").toLowerCase().includes(needle))] : entries.filter((e) => e.section === group);
  onEscape.current = (target) => {
    if (target === area.current && sugg) return (setTyping(false), true);
    if (target instanceof HTMLInputElement && target.type === "search" && target.getAttribute("aria-controls") === `${id}-fields` && q) return (setQ(""), true);
    return false;
  };
  const pickAt = Math.min(pick, Math.max(listed.length - 1, 0));

  const change = (t: string, c: number | null) => {
    setText(t);
    setCaret(c);
    setActive(0);
    setTyping(!quiet.current);
    emit(t, format);
  };
  /** Replaces text[start, end) the way typing would, so ⌘Z takes it back; where the browser can't, the text is set directly. */
  const put = (start: number, end: number, ins: string, caretIn = ins.length) => {
    const el = area.current;
    if (!el) return;
    const next = text.slice(0, start) + ins + text.slice(end), at = start + caretIn;
    el.focus();
    el.setSelectionRange(start, end);
    quiet.current = true;
    try {
      if (next !== text) document.execCommand(ins ? "insertText" : "delete", false, ins); // fires the input event, which lands in change()
    } catch {
      /* the fallback below */
    }
    quiet.current = false;
    if (el.value !== next) {
      quiet.current = true;
      change(next.slice(0, 2000), at);
      quiet.current = false;
      requestAnimationFrame(() => el.setSelectionRange(at, at));
    } else el.setSelectionRange(at, at);
    setCaret(at);
    setTyping(false);
  };
  const accept = (it: Suggestion) => sugg && put(sugg.from, sugg.to, it.insert, it.caret);
  const use = (e: Entry) => {
    const el = area.current;
    const at = used.current ? el : null;
    const a = e.replace ? 0 : (at?.selectionStart ?? text.length), b = e.replace ? text.length : (at?.selectionEnd ?? text.length);
    const { insert, caret: c } = e.fn && e.caret !== undefined ? wrapCall({ insert: e.insert, caret: e.caret }, text.slice(a, b)) : { insert: e.insert, caret: e.insert.length };
    put(a, b, insert, c);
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

  // Shared by the text box and its mirror. On touch screens globals.css draws fields at 16 px or more: the mirror must match, or the caret drifts off the text.
  const box = "min-h-20 whitespace-pre-wrap break-words border px-2.5 py-1.5 text-base [@media(hover:none)_and_(pointer:coarse)]:text-[max(16px,1em)]";
  const hasErrors = text.trim() !== "" && compiled.errors.length > 0;
  const showErrors = hasErrors && rested === text;

  return (
    <div className="flex flex-col gap-4 md:grid md:min-h-[24rem] md:flex-1 md:grid-cols-[minmax(0,1fr)_300px] md:grid-rows-[auto_1fr] md:gap-x-6">
      <div className="flex min-w-0 flex-col gap-2 md:col-start-1">
        <label htmlFor={`${id}-code`} className="text-sm text-ink-2">
          {tr("formula")}
        </label>
        <div className="relative">
          {/* The mirror behind the transparent textarea draws the text in its inks and sets the height. */}
          <div aria-hidden className={cx(box, "pointer-events-none rounded-sm border-transparent bg-field text-ink")}>
            <Ink text={text} errors={showErrors ? compiled.errors : []} />
            {"\n"}
          </div>
          <textarea
            ref={area}
            id={`${id}-code`}
            value={text}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            maxLength={2000}
            placeholder={examples[0]?.text}
            aria-invalid={showErrors || undefined}
            aria-describedby={showErrors ? `${id}-errors` : undefined}
            aria-controls={sugg ? `${id}-list` : undefined}
            aria-expanded={Boolean(sugg)}
            onFocus={() => (used.current = true)}
            onChange={(e) => change(e.target.value, e.target.selectionStart)}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onMouseDown={() => setTyping(false)}
            onBlur={() => (setRested(text), setTimeout(() => document.activeElement !== area.current && (setCaret(null), setTyping(false)), 150))}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") return setTyping(false);
              if (!sugg) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = sugg.items.length;
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              } else if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                accept(sugg.items[Math.min(active, sugg.items.length - 1)]);
              }
            }}
            className={cx(fieldClass, box, "absolute inset-0 resize-none overflow-hidden border-line-input bg-transparent! text-transparent caret-ink selection:bg-accent-soft focus-visible:bg-transparent!")}
          />
          {sugg ? (
            <ul id={`${id}-list`} role="listbox" aria-label={tr("suggestions")} className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-md bg-overlay p-1 shadow-md">
              {sugg.items.map((it, i) => {
                const Icon = it.kind === "property" ? (TYPE_ICON[it.type as keyof typeof TYPE_ICON] ?? TYPE_ICON.text) : null;
                return (
                  <li
                    key={`${it.kind}-${it.label}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      accept(it);
                    }}
                    onMouseEnter={() => setActive(i)}
                    className={cx("flex min-h-11 cursor-default items-center gap-2 rounded-sm px-2 md:min-h-8", i === active && "bg-hover")}
                  >
                    {Icon ? <Icon size={14} className="shrink-0 text-ink-4" /> : null}
                    <span className={cx("truncate text-base text-ink", Icon ? "min-w-0 flex-1" : "max-w-[55%] shrink-0")}>{it.kind === "function" ? (it.signature ?? it.label) : it.label}</span>
                    <span className={cx("truncate text-sm text-ink-3", Icon ? "shrink-0" : "min-w-0 flex-1")}>{it.kind === "property" ? (it.type ? tType(it.type as never) : "") : it.help}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
        {call ? (
          <p className="truncate text-sm text-ink-3" title={call.help}>
            {call.name}(
            {call.params.map((p, i) => (
              <span key={i}>
                {i ? ", " : ""}
                <span className={i === Math.min(call.arg, call.params.length - 1) ? "font-medium text-ink" : undefined}>{p}</span>
              </span>
            ))}
            ) <span className="pl-1">{call.help}</span>
          </p>
        ) : null}
        {showErrors ? (
          <ul id={`${id}-errors`} role="alert" className="flex flex-col gap-1.5">
            {compiled.errors.map((e, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button type="button" onClick={() => select(e.start, e.end)} className="min-w-0 text-left text-sm text-danger-ink hover:underline">
                  {e.message}
                </button>
                {e.fix ? (
                  <button type="button" onClick={() => put(e.fix!.start, e.fix!.end, e.fix!.text)} className="flex h-9 max-w-full shrink-0 items-center gap-1 rounded-sm bg-hover px-2 text-sm text-ink hover:bg-active md:h-7">
                    {e.fix.text ? tr.rich("changeTo", { text: e.fix.text, code: (c) => <code className="max-w-48 truncate">{c}</code> }) : tr("removeIt")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {compiled.ast ? (
          <div className="flex flex-col gap-1 rounded-md bg-surface-sunken px-3 py-2.5">
            <div className="flex min-h-7 items-center justify-between gap-3">
              <span className="shrink-0 text-xs text-ink-3">
                {tr("result")} · {tr(`kind.${compiled.type}`)}
              </span>
              {rows.length ? (
                <label className="flex min-w-0 items-center gap-2 text-xs text-ink-3">
                  <span className="shrink-0">{tr("previewRow")}</span>
                  <select value={row?.id} onChange={(e) => setRowId(e.target.value)} className={cx(fieldClass, "h-9 min-w-0 max-w-40 border-line-input px-2 text-sm md:h-7")}>
                    {rows.slice(0, 200).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title || tr("untitled")}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
            {row ? (
              <output aria-live="polite" className={cx("num min-w-0 break-words", isError(shown) ? "text-sm text-danger-ink" : "text-lg font-medium text-ink")}>
                {isError(shown) ? shown.error : <Result value={shown as FValue} format={format} self={self} />}
              </output>
            ) : (
              <span className="text-sm text-ink-3">{tr("addRow")}</span>
            )}
          </div>
        ) : null}
      </div>

      <div className="relative min-w-0 md:col-start-2 md:row-span-2 md:row-start-1">
        <div className="flex flex-col gap-2 md:absolute md:inset-0">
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
                }
              }}
              className={cx(fieldClass, "h-9 w-full border-line-input pl-8 pr-2 text-base md:h-8")}
            />
          </div>
          {needle ? null : (
            <div role="tablist" aria-label={tr("tabs")} className="pbs-scroll-fade [scrollbar-width:none] flex shrink-0 gap-1 overflow-x-auto overscroll-x-contain md:flex-wrap md:overflow-visible">
              {TABS.map((t) => (
                <button key={t} type="button" role="tab" aria-selected={group === t} onClick={() => (setGroup(t), setPick(0))} className={cx("h-9 shrink-0 rounded-sm px-2.5 text-sm text-ink-2 hover:bg-hover hover:text-ink md:h-7 md:px-2", group === t && "bg-hover text-ink")}>
                  {tr(`section.${SECTION_KEY[t]}`)}
                </button>
              ))}
            </div>
          )}
          <ul id={`${id}-fields`} role="listbox" aria-label={tr("tabs")} className="flex max-h-64 min-h-0 flex-col overflow-y-auto overscroll-contain md:max-h-none md:flex-1">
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
                    onMouseDown={(ev) => ev.preventDefault() /* the formula keeps its caret and selection */}
                    onMouseEnter={() => setPick(i)}
                    onClick={() => use(e)}
                    className={cx("flex min-h-11 w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-hover md:min-h-8", i === pickAt && "bg-hover")}
                  >
                    {Icon ? <Icon size={14} className="shrink-0 text-ink-4" /> : null}
                    {Icon ? (
                      <span className="min-w-0 flex-1 truncate text-base text-ink">{e.label}</span>
                    ) : e.section === "Symbols" ? (
                      <>
                        <span className="w-8 shrink-0 text-base text-ink">{e.label}</span>
                        <span className="min-w-0 flex-1 text-sm text-ink-3">{e.help}</span>
                      </>
                    ) : (
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm text-ink">{e.label}</span>
                        <span className="text-sm text-ink-3 [overflow-wrap:anywhere]">{e.section === "Examples" ? <Ink text={e.help ?? ""} /> : e.help}</span>
                      </span>
                    )}
                    {e.kind ? <span className="shrink-0 text-xs text-ink-3">{tr(`kind.${e.kind}`)}</span> : null}
                    {e.used ? <IconCheck size={13} aria-label={tr("used")} className="shrink-0 text-accent" /> : null}
                  </button>
                </li>
              );
            })}
            {listed.length ? null : <li className="px-2 py-2 text-sm text-ink-3">{tr("nothing")}</li>}
          </ul>
        </div>
      </div>

      {compiled.type === "number" || equation ? (
        <div className="flex min-w-0 flex-col gap-3 md:col-start-1">
          {compiled.type === "number" ? (
            <NumberFormatEditor
              value={format}
              onChange={(f) => {
                setFormat(f);
                emit(text, f);
              }}
            />
          ) : null}
          {equation ? (
            <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
              <label htmlFor={`${id}-tex`} className="text-sm text-ink-3">
                {tr("equation")}
              </label>
              <div className="flex min-w-0 items-center justify-between gap-3">
                <span className="min-w-0 overflow-x-auto whitespace-nowrap text-base" dangerouslySetInnerHTML={{ __html: equation }} />
                <label className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
                  <input id={`${id}-tex`} type="checkbox" checked={latex} onChange={(e) => (setLatex(e.target.checked), emit(text, format, e.target.checked))} className="size-4 accent-(--accent)" />
                  {tr("showInCells")}
                </label>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
