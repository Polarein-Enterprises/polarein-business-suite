"use client";

/*
 * "Start with" panel inside a new inline table block (after Notion): the two options most people want on top (an empty
 * table, and Tasks), then every other template in a scrolling list with search and category chips, then Import and
 * Linked view. The list is the one registry (BUILTIN_TEMPLATES) the "Table ▸" menu also uses. Sizes follow the block's
 * own width (container queries), so it stacks on a phone. Esc or × keeps an empty table.
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BUILTIN_TEMPLATES, CATEGORIES, type BuiltinTemplate, type TemplateCategory } from "@/lib/db-templates";
import { cx } from "@/components/ui/cx";
import { IconClose, IconLink, IconSearch, IconTable, IconUpload } from "@/components/ui/icons";

const FEATURED = ["blank", "tasks"];
const LIST = BUILTIN_TEMPLATES.filter((t) => t.key !== "salary" && t.key !== "blank");
const featured = (key: string) => BUILTIN_TEMPLATES.find((t) => t.key === key)!;

const matches = (t: BuiltinTemplate, q: string) => {
  const hay = `${t.name} ${t.description} ${t.category ?? ""} ${t.definition.props.map((p) => p.name).join(" ")}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
};

const focusRing = "outline-none focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

function Columns({ t, max = 4 }: { t: BuiltinTemplate; max?: number }) {
  const cols = t.definition.props.map((p) => p.name);
  return (
    <span aria-hidden className="flex h-5 flex-wrap gap-1 overflow-hidden">
      {cols.slice(0, max).map((n) => (
        <span key={n} className="max-w-28 truncate rounded-xs border border-line bg-surface-sunken px-1.5 text-xs leading-[18px] text-ink-3">
          {n}
        </span>
      ))}
      {cols.length > max ? <span className="px-0.5 text-xs leading-5 text-ink-4">+{cols.length - max}</span> : null}
    </span>
  );
}

export function TemplatePicker({
  onPick,
  onDismiss,
  onImport,
  onLink,
}: {
  /** A template key; undefined makes the empty table (Name, Status and Tags). */
  onPick: (key?: string) => void;
  onDismiss: () => void;
  onImport: (file: File) => void;
  onLink: () => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TemplateCategory | "All">("All");
  const list = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const shown = useMemo(
    () => LIST.filter((t) => (query || category !== "All" ? true : !FEATURED.includes(t.key)) && (category === "All" || t.category === category) && matches(t, query)),
    [query, category],
  );

  const items = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button[data-tpl]") ?? []);
  const move = (e: KeyboardEvent<HTMLElement>) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: i + 1, ArrowRight: i + 1, ArrowUp: i - 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, to))]?.focus();
  };

  const blank = featured("blank");
  const tasks = featured("tasks");
  return (
    <div
      role="group"
      aria-label="Start a new table"
      contentEditable={false}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onDismiss();
        }
      }}
      className="@container my-2 w-full min-w-0 rounded-md border border-line bg-surface p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">Start with</p>
        <button type="button" aria-label="Close and keep an empty table" title="Close (keeps an empty table)" onClick={onDismiss} className={cx("grid size-8 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink", focusRing)}>
          <IconClose size={14} />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2">
        <button type="button" onClick={() => onPick()} className={cx("flex min-h-16 items-center gap-3 rounded-md border border-line-strong bg-surface-raised px-3 py-2.5 text-left shadow-xs transition-colors hover:bg-hover", focusRing)}>
          <IconTable size={22} className="shrink-0 text-ink-2" />
          <span className="flex min-w-0 flex-col">
            <span className="text-base font-medium text-ink">Empty table</span>
            <span className="text-sm text-ink-3">Name, Status and Tags. Add any column.</span>
          </span>
        </button>
        <button type="button" onClick={() => onPick(tasks.key)} className={cx("flex min-h-16 items-center gap-3 rounded-md border border-accent bg-accent-soft px-3 py-2.5 text-left transition-colors hover:bg-hover", focusRing)}>
          <span aria-hidden className="shrink-0 text-2xl leading-none">{tasks.definition.icon}</span>
          <span className="flex min-w-0 flex-col">
            <span className="text-base font-medium text-ink">Tasks</span>
            <span className="text-sm text-ink-2">Status, assignee, due date and priority. Board view included.</span>
          </span>
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3 @lg:flex-row @lg:items-center">
        <label className="relative block @lg:w-56 @lg:shrink-0">
          <span className="sr-only">Search templates</span>
          <IconSearch size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                items()[0]?.focus();
              }
            }}
            placeholder="Search templates"
            className="h-9 w-full rounded-sm border border-line-input bg-field pl-8 pr-2 text-base text-ink shadow-xs outline-none placeholder:text-ink-3 focus-visible:border-accent focus-visible:outline-3 focus-visible:outline-(--accent-ring) @lg:h-8"
          />
        </label>
        <div role="group" aria-label="Category" className="flex min-w-0 gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none]">
          {(["All", ...CATEGORIES] as const).map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={cx("h-7 shrink-0 rounded-full px-3 text-sm transition-colors", focusRing, category === c ? "bg-ink font-medium text-surface" : "text-ink-2 hover:bg-hover")}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      <div ref={list} onKeyDown={move} className="mt-2 max-h-64 overflow-y-auto overscroll-contain" tabIndex={-1}>
        {shown.length ? (
          <div className="grid grid-cols-1 @2xl:grid-cols-2 @2xl:gap-x-4">
            {shown.map((t) => (
              <button key={t.key} type="button" data-tpl onClick={() => onPick(t.key)} className={cx("flex min-w-0 items-start gap-2.5 border-b border-line-faint px-2 py-2.5 text-left transition-colors hover:bg-hover", focusRing)}>
                <span aria-hidden className="w-6 shrink-0 pt-px text-center text-lg leading-6">{t.definition.icon}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-base font-medium text-ink">{t.name}</span>
                    {t.category ? <span className="shrink-0 text-xs text-ink-4">{t.category}</span> : null}
                  </span>
                  <span className="truncate text-sm text-ink-3">{t.description}</span>
                  <Columns t={t} />
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="px-2 py-6 text-center text-sm text-ink-3">No templates match “{query}”. Try another word or pick Empty table.</p>
        )}
      </div>

      <div className="mt-2 flex flex-col gap-1 border-t border-line pt-2 @lg:flex-row @lg:gap-4">
        <button type="button" onClick={() => file.current?.click()} className={cx("flex h-9 items-center gap-2 rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink", focusRing)}>
          <IconUpload size={15} /> Import CSV / Excel
        </button>
        <input
          ref={file}
          type="file"
          accept=".csv,.tsv,.xlsx"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onImport(f);
          }}
        />
        <button type="button" onClick={onLink} className={cx("flex h-9 items-center gap-2 rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink", focusRing)}>
          <IconLink size={15} /> Linked view of existing table
        </button>
      </div>
    </div>
  );
}
