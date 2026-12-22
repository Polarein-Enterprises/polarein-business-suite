"use client";

/* A one-line formula field for page blocks: suggests functions and the page's calculation names as you type. */
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { FUNCS } from "@/lib/formula";

type Item = { label: string; help: string; insert: string };
const FN: Item[] = Object.entries(FUNCS).map(([name, f]) => ({ label: name, help: f.help, insert: `${name}(` }));

/** A draft that is saved 300 ms after typing stops, and on blur, so collaborators aren't sent every keystroke. */
export function ExprInput({ value, onCommit, names = [], extra = [], placeholder, label, error, className }: { value: string; onCommit: (v: string) => void; names?: string[]; extra?: Item[]; placeholder?: string; label: string; error?: string | null; className?: string }) {
  const tr = useTranslations("editor.expr");
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };
  useEffect(() => setDraft(value), [value]); // a collaborator's edit
  useEffect(() => () => clearTimeout(timer.current), []);

  const commit = () => {
    clearTimeout(timer.current);
    const l = latest.current;
    if (l.draft !== l.value) l.onCommit(l.draft);
  };
  const change = (v: string, c: number | null) => {
    setDraft(v);
    setCaret(c);
    setActive(0);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current.onCommit(v), 300);
  };

  let sugg: { from: number; items: Item[] } | null = null;
  if (caret !== null && closed !== draft) {
    const before = draft.slice(0, caret);
    const word = /[\p{L}_][\p{L}\p{N}_]*$/u.exec(before);
    const inString = (before.match(/"/g)?.length ?? 0) % 2 === 1;
    if (word && !inString) {
      const w = word[0].toLowerCase();
      const pool: Item[] = [...names.map((n) => ({ label: n, help: tr("onPage"), insert: /^[\p{L}_][\p{L}\p{N}_]*$/u.test(n) ? n : `{${n}}` })), ...extra, ...FN];
      const items = pool.filter((i) => i.label.toLowerCase().startsWith(w) && i.label.toLowerCase() !== w).slice(0, 8);
      if (items.length) sugg = { from: word.index, items };
    }
  }
  const accept = (it: Item) => {
    if (!sugg || caret === null) return;
    const t = draft.slice(0, sugg.from) + it.insert + draft.slice(caret);
    const at = sugg.from + it.insert.length;
    change(t, at);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at, at);
    });
  };

  return (
    <div className={cx("relative min-w-0", className)}>
      <input
        ref={ref}
        value={draft}
        spellCheck={false}
        autoComplete="off"
        maxLength={2000}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        role="combobox"
        aria-expanded={Boolean(sugg)}
        aria-controls={sugg ? `${id}-list` : undefined}
        aria-autocomplete="list"
        placeholder={placeholder}
        onChange={(e) => change(e.target.value, e.target.selectionStart)}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => {
          commit();
          setTimeout(() => setCaret(null), 150);
        }}
        onKeyDown={(e) => {
          e.stopPropagation(); // keep the editor's shortcuts out of a field
          if (!sugg) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a + (e.key === "ArrowDown" ? 1 : sugg.items.length - 1)) % sugg.items.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            accept(sugg.items[Math.min(active, sugg.items.length - 1)]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setClosed(draft);
          }
        }}
        className={cx(fieldClass, "num h-8 border-line-input px-2.5 text-base", error && "border-danger")}
      />
      {sugg ? (
        <ul id={`${id}-list`} role="listbox" aria-label={tr("suggestions")} className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md bg-overlay p-1 shadow-md">
          {sugg.items.map((it, i) => (
            <li
              key={it.label}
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
  );
}
