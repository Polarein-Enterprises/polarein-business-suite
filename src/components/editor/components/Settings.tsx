"use client";

/*
 * The gear on a page component: its settings, written straight into the block's config prop (so they sync
 * through Yjs as they change). Offers only tables and teamspaces the person can open.
 */
import { useState, type ReactNode } from "react";
import { listComponentSources } from "@/server/component-actions";
import { IconButton } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconClose, IconGear, IconPlus } from "@/components/ui/icons";
import { hasOptions, OP_LABEL, opsFor, type Filter, type Prop } from "@/lib/db-props";
import { isMeasurable, ME, TODAY, type Config, type Kind } from "@/lib/components";
import type { Person } from "@/components/database/cells";
import { fetchTable, useLoad, type TableData } from "./data";

const control = cx(fieldClass, "border-line-input h-8 px-2 text-base");
const small = "text-xs font-medium text-ink-3";
const linkBtn = "-ml-1.5 inline-flex h-7 items-center gap-1 self-start rounded-sm px-1.5 text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink";

const TABLE_KINDS: Kind[] = ["table", "chart", "kpi", "agenda", "button", "form"];

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className={small}>{label}</span>
      {children}
    </label>
  );
}

export function Select({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: [string, string][]; label?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={control} aria-label={label}>
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-0.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className="h-7 rounded-sm px-2 text-sm font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink aria-pressed:bg-active aria-pressed:text-ink">
          {l}
        </button>
      ))}
    </div>
  );
}

/**
 * A value for a column: a filter value (always a string) or a preset for a new row (the cell's own shape).
 * People and dates offer "me" and "today", filled in for whoever views or clicks.
 */
function ValueInput({ prop, value, onChange, people, mode }: { prop: Prop; value: unknown; onChange: (v: unknown) => void; people: Person[]; mode: "filter" | "preset" }) {
  const label = `Value for ${prop.name}`;
  if (hasOptions(prop.type)) {
    const cur = Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
    return <Select label={label} value={cur} onChange={(v) => onChange(v ? (mode === "preset" && prop.type === "multi_select" ? [v] : v) : "")} options={[["", "Choose…"], ...prop.options.map((o): [string, string] => [o.id, o.name])]} />;
  }
  if (prop.type === "person") {
    const cur = value === ME ? ME : Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
    return <Select label={label} value={cur} onChange={(v) => onChange(v === ME || mode === "filter" ? v : v ? [v] : "")} options={[["", "Choose…"], [ME, mode === "filter" ? "Me (whoever views)" : "Me (whoever adds it)"], ...people.map((p): [string, string] => [p.id, p.name])]} />;
  }
  if (prop.type === "date")
    return (
      <span className="flex gap-2">
        <Select label={`${label}: today or a date`} value={value === TODAY ? TODAY : "date"} onChange={(v) => onChange(v === TODAY ? TODAY : "")} options={[[TODAY, "Today"], ["date", "A date…"]]} />
        {value !== TODAY ? <input type="date" aria-label={label} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} className={control} /> : null}
      </span>
    );
  if (prop.type === "checkbox") return <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-(--color-accent)" />;
  if (prop.type === "number")
    return <input type="number" aria-label={label} value={value === null || value === undefined ? "" : String(value)} onChange={(e) => onChange(mode === "preset" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)} className={control} />;
  return <input aria-label={label} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} maxLength={500} className={control} />;
}

/** Also the row filter of a button's "Edit rows" step (src/components/database/ButtonConfig.tsx). */
export function Filters({ value, onChange, d }: { value: Filter[]; onChange: (f: Filter[]) => void; d: Pick<TableData, "props" | "people"> }) {
  const first = d.props[0];
  return (
    <div className="flex flex-col gap-2">
      <span className={small}>Filters (rows must match all)</span>
      {value.map((f, i) => {
        const prop = d.props.find((p) => p.id === f.propId);
        const set = (patch: Partial<Filter>) => onChange(value.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div key={i} className="flex flex-col gap-1.5 border-l-2 border-line pl-2">
            <div className="flex gap-2">
              <Select label="Column" value={f.propId} onChange={(propId) => set({ propId, op: opsFor(d.props.find((p) => p.id === propId)?.type ?? "text")[0], value: "" })} options={d.props.map((p): [string, string] => [p.id, p.name])} />
              {prop ? <Select label="Condition" value={f.op} onChange={(op) => set({ op: op as Filter["op"] })} options={opsFor(prop.type).map((o): [string, string] => [o, OP_LABEL[o]])} /> : null}
              <IconButton size="sm" label="Remove filter" icon={<IconClose size={14} />} onClick={() => onChange(value.filter((_, j) => j !== i))} />
            </div>
            {prop && (f.op === "equals" || f.op === "contains") ? <ValueInput prop={prop} value={f.value} onChange={(v) => set({ value: String(v ?? "") })} people={d.people} mode="filter" /> : null}
          </div>
        );
      })}
      {first ? (
        <button type="button" className={linkBtn} onClick={() => onChange([...value, { propId: first.id, op: opsFor(first.type)[0], value: "" }])}>
          <IconPlus size={14} /> Add filter
        </button>
      ) : null}
    </div>
  );
}

/** Preset cell values for a new row (button and form). "title" is the row's name. */
function Presets({ value, onChange, d, hint }: { value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; d: TableData; hint: string }) {
  const free = d.props.filter((p) => !(p.type === "title" ? "title" in value : p.id in value));
  const keyOf = (p: Prop) => (p.type === "title" ? "title" : p.id);
  return (
    <div className="flex flex-col gap-2">
      <span className={small}>{hint}</span>
      {Object.entries(value).map(([k, v]) => {
        const prop = k === "title" ? d.props.find((p) => p.type === "title") : d.props.find((p) => p.id === k);
        if (!prop) return null;
        return (
          <div key={k} className="flex items-center gap-2">
            <span className="w-28 shrink-0 truncate text-sm text-ink-2">{prop.name}</span>
            <span className="min-w-0 flex-1">
              <ValueInput prop={prop} value={v} onChange={(nv) => onChange({ ...value, [k]: nv })} people={d.people} mode="preset" />
            </span>
            <IconButton size="sm" label={`Remove ${prop.name}`} icon={<IconClose size={14} />} onClick={() => onChange(Object.fromEntries(Object.entries(value).filter(([x]) => x !== k)))} />
          </div>
        );
      })}
      {free.length ? (
        <Select label="Add a value" value="" onChange={(id) => id && onChange({ ...value, [id]: id === "title" ? "" : d.props.find((p) => p.id === id)?.type === "checkbox" ? true : "" })} options={[["", "+ Set a value…"], ...free.map((p): [string, string] => [keyOf(p), p.name])]} />
      ) : null}
    </div>
  );
}

function SettingsForm({ kind, c, set }: { kind: Kind; c: Config; set: (patch: Partial<Config>) => void }) {
  const sources = useLoad("sources", listComponentSources);
  const usesTable = TABLE_KINDS.includes(kind) || (kind === "progress" && c.source === "table");
  const table = useLoad(usesTable ? c.tableId : null, () => fetchTable(c.tableId!));
  const d = table.data;
  const props = d?.props ?? [];
  const numbers = props.filter(isMeasurable);
  const opts = (list: Prop[], none?: string): [string, string][] => [...(none ? ([["", none]] as [string, string][]) : []), ...list.map((p): [string, string] => [p.id, p.name])];

  return (
    <div className="flex max-h-[min(560px,70dvh)] flex-col gap-3 overflow-y-auto pr-1">
      <Row label="Heading">
        <input value={c.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} placeholder="Shown above the component" className={control} />
      </Row>

      {kind === "progress" ? (
        <Segmented label="Progress from" value={c.source} onChange={(source) => set({ source })} options={[["manual", "A value"], ["table", "A table"], ["reckon", "Reckon"]]} />
      ) : null}

      {usesTable ? (
        <Row label="Table">
          <Select
            value={c.tableId ?? ""}
            onChange={(id) => set({ tableId: id || null, filters: [], sort: null, fields: [], groupBy: null, valueProp: null, statusProp: null, dateProp: null, values: {}, required: [] })}
            options={[["", sources.data ? (sources.data.tables.length ? "Choose a table…" : "No tables you can open") : "Loading…"], ...(sources.data?.tables ?? []).map((t): [string, string] => [t.id, `${t.iconEmoji ? `${t.iconEmoji} ` : ""}${t.title}`])]}
          />
        </Row>
      ) : null}
      {usesTable && c.tableId && table.error ? <p className="text-sm text-danger-ink">{table.error}</p> : null}

      {kind === "table" && d ? (
        <>
          <div className="flex flex-col gap-1">
            <span className={small}>Columns</span>
            {props
              .filter((p) => p.type !== "title")
              .map((p) => {
                const shown = c.fields.length ? c.fields : props.filter((x) => x.type !== "title").slice(0, 4).map((x) => x.id);
                const on = shown.includes(p.id);
                return (
                  <label key={p.id} className="flex h-7 items-center gap-2 text-base text-ink-2">
                    <input type="checkbox" checked={on} onChange={() => set({ fields: on ? shown.filter((x) => x !== p.id) : [...shown, p.id] })} className="size-4 accent-(--color-accent)" />
                    {p.name}
                  </label>
                );
              })}
          </div>
          <div className="flex gap-2">
            <Row label="Sort by">
              <Select value={c.sort?.propId ?? ""} onChange={(propId) => set({ sort: propId ? { propId, dir: c.sort?.dir ?? "asc" } : null })} options={opts(props, "Table order")} />
            </Row>
            {c.sort ? (
              <Row label="Direction">
                <Select value={c.sort.dir} onChange={(dir) => set({ sort: { ...c.sort!, dir: dir as "asc" | "desc" } })} options={[["asc", "Ascending"], ["desc", "Descending"]]} />
              </Row>
            ) : null}
          </div>
        </>
      ) : null}

      {kind === "chart" && d ? (
        <>
          <Segmented label="Chart type" value={c.chart} onChange={(chart) => set({ chart })} options={[["bar", "Bar"], ["line", "Line"], ["pie", "Pie"], ["donut", "Donut"]]} />
          <Row label="Group by">
            <Select value={c.groupBy ?? ""} onChange={(v) => set({ groupBy: v || null })} options={opts(props, "Choose a column…")} />
          </Row>
        </>
      ) : null}

      {(kind === "chart" || kind === "kpi") && d ? (
        <div className="flex gap-2">
          <Row label="Measure">
            <Select value={c.measure} onChange={(m) => set({ measure: m as Config["measure"] })} options={[["count", "Count rows"], ["sum", "Sum"], ["avg", "Average"], ...(kind === "kpi" ? ([["min", "Min"], ["max", "Max"]] as [string, string][]) : [])]} />
          </Row>
          {c.measure !== "count" ? (
            <Row label="Of">
              <Select value={c.valueProp ?? ""} onChange={(v) => set({ valueProp: v || null })} options={opts(numbers, numbers.length ? "Choose a number column…" : "No number columns")} />
            </Row>
          ) : null}
        </div>
      ) : null}

      {kind === "agenda" && d ? (
        <div className="flex gap-2">
          <Row label="Date column">
            <Select value={c.dateProp ?? ""} onChange={(v) => set({ dateProp: v || null })} options={opts(props.filter((p) => p.type === "date"), "First date column")} />
          </Row>
          <Row label="Days ahead">
            <input type="number" min={1} max={365} value={c.days} onChange={(e) => set({ days: Number(e.target.value) || 1 })} className={control} />
          </Row>
        </div>
      ) : null}

      {kind === "progress" && c.source === "manual" ? (
        <Row label={`Value: ${c.value}%`}>
          <input type="range" min={0} max={100} value={c.value} onChange={(e) => set({ value: Number(e.target.value) })} className="accent-(--color-accent)" />
        </Row>
      ) : null}
      {kind === "progress" && c.source === "table" && d ? (
        <Row label="Done when">
          <Select value={c.statusProp ?? ""} onChange={(v) => set({ statusProp: v || null })} options={opts(props.filter((p) => hasOptions(p.type) || p.type === "checkbox"), "First status column is Done")} />
        </Row>
      ) : null}
      {kind === "progress" && c.source === "reckon" ? (
        <>
          <Row label="Teamspace">
            <Select value={c.teamspaceId ?? ""} onChange={(v) => set({ teamspaceId: v || null })} options={[["", "None: use a project link"], ...(sources.data?.teamspaces ?? []).map((t): [string, string] => [t.id, `${t.name}${t.reckon ? " (Reckon)" : ""}`])]} />
          </Row>
          {!c.teamspaceId ? (
            <Row label="Reckon project link">
              <input value={c.reckonProject} onChange={(e) => set({ reckonProject: e.target.value })} placeholder="Paste a Reckon project link" className={control} />
            </Row>
          ) : null}
        </>
      ) : null}
      {kind === "progress" || kind === "kpi" || kind === "button" || kind === "form" ? (
        <Row label={kind === "form" ? "Submit button label" : kind === "button" ? "Button label" : "Label"}>
          <input value={c.label} onChange={(e) => set({ label: e.target.value })} maxLength={80} placeholder={kind === "form" ? "Submit" : kind === "button" ? "New row" : "Shown under the figure"} className={control} />
        </Row>
      ) : null}

      {kind === "people" ? (
        <Row label="People from">
          <Select value={c.teamspaceId ?? ""} onChange={(v) => set({ teamspaceId: v || null })} options={[["", "Everyone in the workspace"], ...(sources.data?.teamspaces ?? []).map((t): [string, string] => [t.id, t.name])]} />
        </Row>
      ) : null}

      {kind === "table" || kind === "mytasks" ? (
        <Row label="Show at most">
          <input type="number" min={1} max={200} value={c.limit} onChange={(e) => set({ limit: Number(e.target.value) || 1 })} className={control} />
        </Row>
      ) : null}

      {kind === "form" && d ? (
        <div className="flex flex-col gap-1">
          <span className={small}>Fields to ask</span>
          {props.map((p) => {
            const asked = c.fields.length ? p.type === "title" || c.fields.includes(p.id) : true;
            const all = props.filter((x) => x.type !== "title").map((x) => x.id);
            const req = c.required.includes(p.id);
            return (
              <div key={p.id} className="flex h-7 items-center gap-2 text-base text-ink-2">
                <label className="flex flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={p.type === "title"}
                    checked={asked}
                    onChange={() => {
                      const cur = c.fields.length ? c.fields : all;
                      const next = asked ? cur.filter((x) => x !== p.id) : [...cur, p.id];
                      set({ fields: next.length ? next : [], required: c.required.filter((x) => x !== p.id || !asked) });
                    }}
                    className="size-4 accent-(--color-accent)"
                  />
                  {p.name}
                </label>
                {asked ? (
                  <label className="flex items-center gap-1.5 text-sm text-ink-3">
                    <input type="checkbox" checked={req} onChange={() => set({ required: req ? c.required.filter((x) => x !== p.id) : [...c.required, p.id] })} className="size-3.5 accent-(--color-accent)" />
                    Required
                  </label>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {(kind === "button" || kind === "form") && d ? (
        <Presets value={c.values} onChange={(values) => set({ values })} d={d} hint={kind === "form" ? "Hidden, pre-filled values" : "Values the new row starts with"} />
      ) : null}
      {kind === "button" ? (
        <label className="flex items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={c.open} onChange={(e) => set({ open: e.target.checked })} className="size-4 accent-(--color-accent)" />
          Open the new row after adding it
        </label>
      ) : null}
      {kind === "form" ? (
        <Row label="Thank-you message">
          <input value={c.thanks} onChange={(e) => set({ thanks: e.target.value })} maxLength={300} className={control} />
        </Row>
      ) : null}

      {d && (kind === "table" || kind === "chart" || kind === "kpi" || kind === "agenda" || (kind === "progress" && c.source === "table")) ? <Filters value={c.filters} onChange={(filters) => set({ filters })} d={d} /> : null}
    </div>
  );
}

export function Settings({ kind, config, onChange }: { kind: Kind; config: Config; onChange: (c: Config) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="max-h-(--radix-popover-content-available-height) w-96 overflow-y-auto overscroll-contain p-3"
      trigger={<IconButton size="sm" noTooltip label="Component settings" icon={<IconGear size={16} />} className={cx("text-ink-3", !open && "opacity-60 group-hover/component:opacity-100")} />}
    >
      <SettingsForm kind={kind} c={config} set={(patch) => onChange({ ...config, ...patch })} />
    </Popover>
  );
}
