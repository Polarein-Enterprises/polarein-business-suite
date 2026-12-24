"use client";

/*
 * A one-line formula field for page blocks, on the pieces of the table formula editor: the text in its inks, suggestions
 * for the names on the page and for functions, the value a function wants next, and the engine's one-click fix.
 */
import { useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CallHint, FixButton, Ink } from "@/components/database/formula-ink";
import { stepOverBrackets, typeInto } from "@/components/database/formula-pieces";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { callAt, suggest, type FormulaIssue } from "@/lib/formula";

/** A name that isn't a column or a block, like the graph's x: it goes in as it is. */
type Extra = { label: string; help: string; insert: string };
export type ExprIssue = { message: string; fix?: FormulaIssue["fix"] };
type Props = {
  value: string;
  onCommit: (v: string) => void;
  /** What the formula can read: the page's calculation names, or a table's columns. */
  names?: string[];
  extra?: Extra[];
  /** Shown beside a suggested name; "on this page" when left out. */
  where?: string;
  /** Names only count inside {braces} here (a table's columns), so a name typed bare is still offered. */
  braced?: boolean;
  placeholder?: string;
  label: string;
  /** The error of the saved text. It waits until typing rests, and an empty field never shows one. */
  issue?: ExprIssue | null;
  maxLength?: number;
  className?: string;
};

// The field and the inked mirror behind it share this. On touch screens globals.css draws fields at 16 px or more: the mirror must match.
const box = "num h-8 rounded-sm border px-2.5 text-base leading-[30px] [@media(hover:none)_and_(pointer:coarse)]:text-[max(16px,1em)]";
const pop = "absolute left-0 top-full z-20 mt-1 w-max min-w-full max-w-[min(26rem,calc(100vw-2rem))] rounded-md bg-overlay shadow-md";

/** A draft that is saved 300 ms after typing stops, and on blur, so collaborators aren't sent every keystroke. */
export function ExprInput({ value, onCommit, names = [], extra = [], where, braced, placeholder, label, issue, maxLength = 2000, className }: Props) {
  const tr = useTranslations("editor.expr");
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  // Suggestions open from typing only: a pick, a click or Escape keeps them shut.
  const [typing, setTyping] = useState(false);
  const [rested, setRested] = useState(value);
  const quiet = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };
  useEffect(() => setDraft(value), [value]); // a collaborator's edit
  useEffect(() => () => (clearTimeout(timer.current), clearTimeout(rest.current)), []);
  useEffect(() => (ref.current ? stepOverBrackets(ref.current, setCaret) : undefined), []);
  // A long formula scrolls inside the field: the inks follow.
  const follow = () => mirror.current && ref.current && (mirror.current.scrollLeft = ref.current.scrollLeft);
  useLayoutEffect(() => void follow());

  const commit = () => {
    clearTimeout(timer.current);
    const l = latest.current;
    if (l.draft !== l.value) l.onCommit(l.draft);
  };
  const change = (v: string, c: number | null) => {
    setDraft(v);
    setCaret(c);
    setActive(0);
    setTyping(!quiet.current);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current.onCommit(v), 300);
    clearTimeout(rest.current);
    rest.current = setTimeout(() => setRested(v), 500);
  };
  /** Replaces draft[start, end) the way typing would, so ⌘Z takes it back. */
  const put = (start: number, end: number, ins: string, caretIn = ins.length) => {
    const el = ref.current;
    if (!el) return;
    const next = draft.slice(0, start) + ins + draft.slice(end), at = start + caretIn;
    quiet.current = true;
    if (!typeInto(el, start, end, ins)) change(next.slice(0, maxLength), at); // typeInto's input event lands in change()
    quiet.current = false;
    requestAnimationFrame(() => el.setSelectionRange(at, at));
    setCaret(at);
    setTyping(false);
  };

  // The names as the engine's columns, so its suggestions (several words, inside braces, after a dot) are the table editor's.
  const found = typing && caret !== null ? suggest(draft, caret, [...extra.map((x) => x.label), ...names].map((n) => ({ id: n, name: n, type: "number" as const, options: [] })), undefined, undefined, true) : null;
  const typed = found ? draft.slice(found.from, found.to).toLowerCase() : "";
  const items = (found?.items ?? []).flatMap((it) => {
    if (it.kind !== "property") return [{ ...it, label: it.signature ?? it.label, note: it.help ?? "" }];
    const x = extra.find((e) => e.label === it.label);
    if (x ? !it.insert.startsWith("{") : false) return []; // x has no place inside braces
    if (!braced && typed === it.label.toLowerCase()) return []; // already typed, and fine as it is
    return [{ ...it, ...(x ? { insert: x.insert, caret: x.insert.length } : {}), note: x?.help ?? where ?? tr("onPage") }];
  });
  const sugg = found && items.length ? { ...found, items } : null;
  const showIssue = Boolean(issue) && draft.trim() !== "" && (caret === null || rested === draft);
  const call = !sugg && !showIssue && caret !== null ? callAt(draft, caret) : null;

  return (
    <div className={cx("min-w-0", className)}>
      <div className="relative">
        {/* The mirror behind the transparent field draws the text in its inks. */}
        <div ref={mirror} aria-hidden className={cx(box, "pointer-events-none overflow-hidden whitespace-pre border-transparent bg-field text-ink")}>
          <Ink text={draft} />
        </div>
        <input
          ref={ref}
          value={draft}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          maxLength={maxLength}
          aria-label={label}
          aria-invalid={showIssue || undefined}
          aria-describedby={showIssue ? `${id}-issue` : undefined}
          role="combobox"
          aria-expanded={Boolean(sugg)}
          aria-controls={sugg ? `${id}-list` : undefined}
          aria-autocomplete="list"
          placeholder={placeholder}
          onChange={(e) => change(e.target.value, e.target.selectionStart)}
          onFocus={(e) => setCaret(e.currentTarget.selectionStart)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onScroll={follow}
          onMouseDown={() => setTyping(false)}
          onBlur={() => {
            commit();
            setRested(draft);
            setTimeout(() => document.activeElement !== ref.current && (setCaret(null), setTyping(false)), 150);
          }}
          onKeyDown={(e) => {
            e.stopPropagation(); // keep the editor's shortcuts out of a field
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") return setTyping(false);
            if (!sugg) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a + (e.key === "ArrowDown" ? 1 : sugg.items.length - 1)) % sugg.items.length);
            } else if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              const it = sugg.items[Math.min(active, sugg.items.length - 1)];
              put(sugg.from, sugg.to, it.insert, it.caret);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setTyping(false);
            }
          }}
          className={cx(fieldClass, box, "absolute inset-0 border-line-input bg-transparent! text-transparent caret-ink selection:bg-accent-soft focus-visible:bg-transparent!")}
        />
        {sugg ? (
          <ul id={`${id}-list`} role="listbox" aria-label={tr("suggestions")} className={cx(pop, "overflow-hidden p-1")}>
            {sugg.items.map((it, i) => (
              <li
                key={`${it.kind}-${it.label}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  put(sugg.from, sugg.to, it.insert, it.caret);
                }}
                onMouseEnter={() => setActive(i)}
                className={cx("flex min-h-11 cursor-default items-center gap-3 rounded-sm px-2 md:min-h-8", i === active && "bg-hover")}
              >
                <span className="max-w-[60%] shrink-0 truncate text-base text-ink">{it.label}</span>
                <span className="min-w-0 truncate text-sm text-ink-3">{it.note}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {call ? (
          <p className={cx(pop, "pointer-events-none truncate px-2 py-1 text-sm text-ink-3")}>
            <CallHint call={call} />
          </p>
        ) : null}
      </div>
      {showIssue && issue ? (
        <div id={`${id}-issue`} role="alert" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 text-sm text-danger-ink">{issue.message}</span>
          {issue.fix ? <FixButton fix={issue.fix} onClick={() => put(issue.fix!.start, issue.fix!.end, issue.fix!.text)} /> : null}
        </div>
      ) : null}
    </div>
  );
}
