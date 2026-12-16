"use client";

/*
 * Popover date picker (workspace-plan §4.7), Notion's calendar instead of the native <input type="date">.
 * `DatePicker` is the panel only (typed date, month grid, optional time and end date, Today, Clear), so it drops
 * into any popover; `DateField` is a trigger plus popover around it. Values use the date-cell format
 * (src/lib/props/registry.ts): "YYYY-MM-DD", "YYYY-MM-DDTHH:mm", or a range "start/end". Wall-clock, no zones.
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { parseDateText } from "@/lib/grid-clipboard";
import { joinDate, parseDate } from "@/lib/props/registry";
import { cx } from "./cx";
import { fieldClass } from "./Input";
import { IconChevronLeft, IconChevronRight, IconClose } from "./icons";

export type DatePickerProps = {
  /** Stored value or null. */
  value: string | null;
  onChange: (v: string | null) => void;
  /** Keep a time of day ("HH:mm"). */
  time?: boolean;
  /** Pick a start and an end. */
  range?: boolean;
  weekStart?: "monday" | "sunday";
  /** Shown when Clear or a day is picked, e.g. to close a popover. */
  onDone?: () => void;
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const addDays = (s: string, n: number) => ymd(new Date(utc(s).getTime() + n * 86_400_000));
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const MONTH = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const DOW = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/** "9:30", "09:30", "930", "9.30 pm" → "HH:mm", or null. */
export function parseTime(s: string): string | null {
  const m = /^(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?$/i.exec(s.trim());
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (m[3]) h = (h % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
}

export function DatePicker({ value, onChange, time = false, range = false, weekStart = "monday", onDone }: DatePickerProps) {
  const d = parseDate(value);
  const start = d?.start.slice(0, 10) ?? null;
  const end = d?.end?.slice(0, 10) ?? null;
  const startTime = d?.time ? d.start.slice(11, 16) : "09:00";
  const endTime = d?.time && d.end ? d.end.slice(11, 16) : startTime;
  const [month, setMonth] = useState(() => (start ?? today()).slice(0, 7));
  const [focus, setFocus] = useState(() => start ?? today());
  // Range picking: the first click sets the start, the second the end.
  const [picking, setPicking] = useState<"start" | "end">("start");
  const grid = useRef<HTMLDivElement>(null);

  const emit = (s: string | null, e: string | null, st = startTime, et = endTime) => {
    if (!s) return onChange(null);
    const at = (day: string, t: string) => (time ? `${day}T${t}` : day);
    onChange(joinDate(at(s, st), range && e && e >= s ? at(e, et) : null));
  };
  const pick = (day: string) => {
    if (range && picking === "end" && start && day >= start) {
      emit(start, day);
      setPicking("start");
      return onDone?.();
    }
    emit(day, null);
    if (range) setPicking("end");
    else onDone?.();
  };

  // Six weeks from the week holding the 1st.
  const first = `${month}-01`;
  const lead = (utc(first).getUTCDay() - (weekStart === "monday" ? 1 : 0) + 7) % 7;
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i - lead));
  const dow = weekStart === "monday" ? [...DOW.slice(1), DOW[0]] : DOW;
  const shift = (n: number) => {
    const [y, m] = month.split("-").map(Number);
    const next = ymd(new Date(Date.UTC(y, m - 1 + n, 1))).slice(0, 7);
    setMonth(next);
    setFocus(`${next}-01`);
  };
  const moveFocus = (n: number) => {
    const next = addDays(focus, n);
    setFocus(next);
    if (next.slice(0, 7) !== month) setMonth(next.slice(0, 7));
    requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus());
  };
  const t = today();
  const inRange = (day: string) => Boolean(start && end && day > start && day < end);

  return (
    <div className="flex w-full min-w-56 flex-col gap-2">
      <div className={cx("grid gap-1", range && "grid-cols-2")}>
        <TypedDate label={range ? "Start date" : "Date"} value={start} onCommit={(s) => (s && setMonth(s.slice(0, 7)), emit(s, s ? end : null))} />
        {range ? <TypedDate label="End date" value={end} onCommit={(e) => emit(start, e)} /> : null}
        {time ? <TypedTime label={range ? "Start time" : "Time"} value={startTime} onCommit={(st) => start && emit(start, end, st, range ? endTime : st)} /> : null}
        {time && range ? <TypedTime label="End time" value={endTime} onCommit={(et) => start && emit(start, end, startTime, et)} /> : null}
      </div>
      <div className="flex items-center gap-1">
        <span className="flex-1 px-1 text-sm font-medium text-ink">{MONTH.format(utc(first))}</span>
        <button type="button" onClick={() => (setMonth(t.slice(0, 7)), setFocus(t))} className="h-7 rounded-sm px-2 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          Today
        </button>
        <button type="button" aria-label="Previous month" onClick={() => shift(-1)} className="grid size-7 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <IconChevronLeft size={14} />
        </button>
        <button type="button" aria-label="Next month" onClick={() => shift(1)} className="grid size-7 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <IconChevronRight size={14} />
        </button>
      </div>
      <div role="grid" aria-label={MONTH.format(utc(first))} ref={grid} className="grid grid-cols-7 text-center">
        {dow.map((x) => (
          <span key={x} role="columnheader" className="pb-1 text-xs font-medium text-ink-3">
            {x}
          </span>
        ))}
        {days.map((day) => {
          const on = day === start || day === end;
          return (
            <button
              key={day}
              type="button"
              role="gridcell"
              data-day={day}
              tabIndex={day === focus ? 0 : -1}
              aria-selected={on}
              aria-current={day === t ? "date" : undefined}
              onClick={() => pick(day)}
              onKeyDown={(e) => {
                const n = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
                if (n) {
                  e.preventDefault();
                  moveFocus(n);
                }
              }}
              style={inRange(day) ? { background: "var(--accent-soft)" } : undefined}
              className={cx(
                "num grid h-8 place-items-center rounded-sm text-sm outline-none transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)",
                on
                  ? "bg-accent font-semibold text-accent-ink hover:bg-accent-hover"
                  : cx("hover:bg-hover hover:text-ink", day === t ? "font-semibold text-accent-text ring-1 ring-inset ring-(--accent-mark)" : day.slice(0, 7) === month ? "text-ink-2" : "text-ink-4"),
              )}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
      {value ? (
        <button type="button" onClick={() => (onChange(null), setPicking("start"), onDone?.())} className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink">
          <IconClose size={14} /> Clear
        </button>
      ) : null}
    </div>
  );
}

const typedClass = cx(fieldClass, "num h-8 min-w-0 border-line-input px-2 text-base");

/** Typed date: shows DD/MM/YYYY, commits on Enter or blur; a bad entry goes back to the saved value. */
function TypedDate({ label, value, onCommit }: { label: string; value: string | null; onCommit: (v: string | null) => void }) {
  const show = (v: string | null) => (v ? `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}` : "");
  const [draft, setDraft] = useState(show(value));
  useEffect(() => setDraft(show(value)), [value]);
  const commit = () => {
    if (!draft.trim()) return value && onCommit(null);
    const v = parseDateText(draft);
    if (v && v !== value) onCommit(v);
    else setDraft(show(value));
  };
  return (
    <input
      aria-label={label}
      placeholder="DD/MM/YYYY"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
      className={typedClass}
    />
  );
}

function TypedTime({ label, value, onCommit }: { label: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const v = parseTime(draft);
    if (v && v !== value) onCommit(v);
    else setDraft(value);
  };
  return (
    <input
      aria-label={label}
      placeholder="HH:mm"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
      className={typedClass}
    />
  );
}

/** A trigger that opens the picker in a popover. `children` is what the trigger shows. */
export function DateField({ label, children, className, ...picker }: DatePickerProps & { label: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger aria-label={label} className={cx("outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--accent-mark)", className)}>
        {children}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className="pop-in z-50 w-72 rounded-md bg-overlay p-2 shadow-md">
          <DatePicker {...picker} onDone={() => (picker.onDone?.(), setOpen(false))} />
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
