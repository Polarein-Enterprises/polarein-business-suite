"use client";

/*
 * Cell UI registry (workspace-plan §3.2): per type, how a value shows, how it's edited, and the type's options in
 * the property editor. A new type is one entry here and one in src/lib/props/registry.ts.
 */
import { useId, type ReactNode } from "react";
import type { NumberFormat, PropConfig, PropType } from "@/lib/props/types";
import { ALL_TYPES, DATE_DEFAULT, OPTION_COLORS, type AnyProp } from "@/lib/props/registry";
import { CURRENCIES, currencyName, formatNumber } from "@/lib/number-format";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { Cell, CellDisplay } from "./cells";

export type ConfigEditorProps = { prop: AnyProp; config: PropConfig; set: (c: PropConfig) => void };
type CellUI = { Display: typeof CellDisplay; Editor: typeof Cell; ConfigEditor: ((p: ConfigEditorProps) => ReactNode) | null };

export const control = cx(fieldClass, "border-line-input h-8 px-2 text-base [color-scheme:dark]");

export function Row({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
      <label htmlFor={id} className="text-sm text-ink-2">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function Select<T extends string>({ id, value, onChange, options }: { id: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={control}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex w-fit items-center gap-2 text-base text-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--color-ink)]" />
      {label}
    </label>
  );
}

const COLOR_LABEL = Object.fromEntries(OPTION_COLORS.map((c) => [c, c[0].toUpperCase() + c.slice(1)])) as Record<(typeof OPTION_COLORS)[number], string>;
export const colorOptions = OPTION_COLORS.map((c): [typeof c, string] => [c, COLOR_LABEL[c]]);

/** Number format: kind, currency, grouping, decimals, and bar/ring display. Shared by number, formula and rollup. */
export function NumberFormatEditor({ value, onChange }: { value: NumberFormat | undefined; onChange: (f: NumberFormat) => void }) {
  const f: NumberFormat = value ?? { kind: "number" };
  const set = (patch: Partial<NumberFormat>) => onChange({ ...f, ...patch });
  return (
    <>
      <Row label="Number format">
        {(id) => (
          <Select
            id={id}
            value={f.kind}
            onChange={(kind) => set({ kind, grouping: f.grouping ?? "indian", ...(kind === "currency" && !f.currency ? { currency: "INR" } : {}) })}
            options={[
              ["number", "Number"],
              ["commas", "Number with commas"],
              ["percent", "Percent"],
              ["currency", "Currency"],
            ]}
          />
        )}
      </Row>
      {f.kind === "currency" ? (
        <Row label="Currency">{(id) => <Select id={id} value={f.currency ?? "INR"} onChange={(currency) => set({ currency })} options={CURRENCIES.map((c): [string, string] => [c, `${c} · ${currencyName(c)}`])} />}</Row>
      ) : null}
      {f.kind !== "number" ? (
        <Row label="Grouping">
          {(id) => (
            <Select
              id={id}
              value={f.grouping ?? "indian"}
              onChange={(grouping) => set({ grouping })}
              options={[
                ["indian", "Indian (12,34,567)"],
                ["international", "International (1,234,567)"],
                ["none", "None (1234567)"],
              ]}
            />
          )}
        </Row>
      ) : null}
      <Row label="Decimals">
        {(id) => (
          <Select
            id={id}
            value={f.decimals === null || f.decimals === undefined ? "auto" : String(f.decimals)}
            onChange={(d) => set({ decimals: d === "auto" ? null : Number(d) })}
            options={[["auto", "Auto"], ...[0, 1, 2, 3, 4, 5, 6].map((n): [string, string] => [String(n), String(n)])]}
          />
        )}
      </Row>
      <Row label="Show as">
        {(id) => (
          <Select
            id={id}
            value={f.display ?? "number"}
            onChange={(display) => set({ display })}
            options={[
              ["number", "Number"],
              ["bar", "Bar"],
              ["ring", "Ring"],
            ]}
          />
        )}
      </Row>
      {f.display === "bar" || f.display === "ring" ? (
        <>
          <Row label="Colour">{(id) => <Select id={id} value={f.color ?? "blue"} onChange={(color) => set({ color })} options={colorOptions} />}</Row>
          <Row label="Divide by">
            {(id) => <input id={id} type="number" min={1} value={f.divideBy ?? 100} onChange={(e) => set({ divideBy: Math.max(1, Number(e.target.value) || 100) })} className={cx(control, "num")} />}
          </Row>
        </>
      ) : null}
      <p className="text-sm text-ink-3">
        Example: <span className="num text-ink-2">{formatNumber(f.kind === "percent" ? 0.1234 : 1234567.5, f)}</span>
      </p>
    </>
  );
}

function DateEditor({ config, set, range = true }: ConfigEditorProps & { range?: boolean }) {
  const d = { ...DATE_DEFAULT, ...config.date };
  const put = (patch: Partial<typeof d>) => set({ ...config, date: { ...d, ...patch } });
  return (
    <>
      <Row label="Date format">
        {(id) => (
          <Select
            id={id}
            value={d.format}
            onChange={(format) => put({ format })}
            options={[
              ["full", "Full date (14 Dec 2026)"],
              ["dmy", "Day/Month/Year"],
              ["mdy", "Month/Day/Year"],
              ["ymd", "Year/Month/Day"],
              ["relative", "Relative (Tomorrow)"],
              ["month", "Month (Dec 2026)"],
            ]}
          />
        )}
      </Row>
      <Row label="Time format">
        {(id) => (
          <Select
            id={id}
            value={d.time}
            onChange={(time) => put({ time })}
            options={[
              ["none", range ? "No time" : "Hidden"],
              ["12h", "12 hour (9:30 PM)"],
              ["24h", "24 hour (21:30)"],
            ]}
          />
        )}
      </Row>
      {range ? (
        <div className="flex flex-col gap-2 pl-[132px]">
          <Check label="End date" checked={d.range} onChange={(r) => put({ range: r })} />
          <Check label="Include time" checked={d.time !== "none"} onChange={(on) => put({ time: on ? "12h" : "none" })} />
        </div>
      ) : null}
    </>
  );
}

const CONFIG: Partial<Record<PropType, (p: ConfigEditorProps) => ReactNode>> = {
  number: ({ config, set }) => <NumberFormatEditor value={config.number} onChange={(number) => set({ ...config, number })} />,
  date: (p) => <DateEditor {...p} />,
  created_time: (p) => <DateEditor {...p} range={false} />,
  edited_time: (p) => <DateEditor {...p} range={false} />,
  person: ({ config, set }) => <Check label="Limit to one person" checked={config.person?.limit === 1} onChange={(on) => set({ ...config, person: { limit: on ? 1 : null } })} />,
  files: ({ config, set }) => <Check label="Limit to one file" checked={config.files?.max === 1} onChange={(on) => set({ ...config, files: { max: on ? 1 : 100 } })} />,
  unique_id: ({ config, set }) => (
    <Row label="Prefix">
      {(id) => (
        <span className="flex items-center gap-3">
          <input
            id={id}
            value={config.uniqueId?.prefix ?? ""}
            maxLength={8}
            placeholder="TASK"
            onChange={(e) => set({ ...config, uniqueId: { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") } })}
            className={cx(control, "max-w-32")}
          />
          <span className="num whitespace-nowrap text-sm text-ink-3">{config.uniqueId?.prefix ? `${config.uniqueId.prefix}-1` : "1"}</span>
        </span>
      )}
    </Row>
  ),
  // formula: PropEditor renders 1B's FormulaEditor itself (it imports NumberFormatEditor from here, so no cycle).
};

export const CELL_REGISTRY = Object.fromEntries(ALL_TYPES.map((t) => [t, { Display: CellDisplay, Editor: Cell, ConfigEditor: CONFIG[t] ?? null }])) as Record<PropType, CellUI>;
