"use client";

/*
 * The gear on a page component: its settings, written straight into the block's config prop (so they sync
 * through Yjs as they change). Offers only tables and teamspaces the person can open.
 */
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { listComponentSources } from "@/server/component-actions";
import { IconButton } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconClose, IconGear, IconPlus } from "@/components/ui/icons";
import { hasOptions, opsFor, type Filter, type Prop } from "@/lib/db-props";
import { isMeasurable, ME, TODAY, type Config, type Kind } from "@/lib/components";
import type { Person } from "@/components/database/cells";
import { fetchTable, useLoad, type TableData } from "./data";

const control = selectClass;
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
  const t = useTranslations("editor.componentSettings");
  const label = t("valueFor", { name: prop.name });
  if (hasOptions(prop.type)) {
    const cur = Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
    return <Select label={label} value={cur} onChange={(v) => onChange(v ? (mode === "preset" && prop.type === "multi_select" ? [v] : v) : "")} options={[["", t("choose")], ...prop.options.map((o): [string, string] => [o.id, o.name])]} />;
  }
  if (prop.type === "person") {
    const cur = value === ME ? ME : Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
    return <Select label={label} value={cur} onChange={(v) => onChange(v === ME || mode === "filter" ? v : v ? [v] : "")} options={[["", t("choose")], [ME, mode === "filter" ? t("meViews") : t("meAdds")], ...people.map((p): [string, string] => [p.id, p.name])]} />;
  }
  if (prop.type === "date")
    return (
      <span className="flex gap-2">
        <Select label={t("todayOrDate", { label })} value={value === TODAY ? TODAY : "date"} onChange={(v) => onChange(v === TODAY ? TODAY : "")} options={[[TODAY, t("today")], ["date", t("aDate")]]} />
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
  const t = useTranslations("editor.componentSettings");
  const tOp = useTranslations("databaseViews.op");
  const first = d.props[0];
  return (
    <div className="flex flex-col gap-2">
      <span className={small}>{t("filters")}</span>
      {value.map((f, i) => {
        const prop = d.props.find((p) => p.id === f.propId);
        const set = (patch: Partial<Filter>) => onChange(value.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div key={i} className="flex flex-col gap-1.5 border-l-2 border-line pl-2">
            <div className="flex gap-2">
              <Select label={t("column")} value={f.propId} onChange={(propId) => set({ propId, op: opsFor(d.props.find((p) => p.id === propId)?.type ?? "text")[0], value: "" })} options={d.props.map((p): [string, string] => [p.id, p.name])} />
              {prop ? <Select label={t("condition")} value={f.op} onChange={(op) => set({ op: op as Filter["op"] })} options={opsFor(prop.type).map((o): [string, string] => [o, tOp(o === "equals" ? "is" : o)])} /> : null}
              <IconButton size="sm" label={t("removeFilter")} icon={<IconClose size={14} />} onClick={() => onChange(value.filter((_, j) => j !== i))} />
            </div>
            {prop && (f.op === "equals" || f.op === "contains") ? <ValueInput prop={prop} value={f.value} onChange={(v) => set({ value: String(v ?? "") })} people={d.people} mode="filter" /> : null}
          </div>
        );
      })}
      {first ? (
        <button type="button" className={linkBtn} onClick={() => onChange([...value, { propId: first.id, op: opsFor(first.type)[0], value: "" }])}>
          <IconPlus size={14} /> {t("addFilter")}
        </button>
      ) : null}
    </div>
  );
}

/** Preset cell values for a new row (button and form). "title" is the row's name. */
function Presets({ value, onChange, d, hint }: { value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; d: TableData; hint: string }) {
  const t = useTranslations("editor.componentSettings");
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
            <IconButton size="sm" label={t("remove", { name: prop.name })} icon={<IconClose size={14} />} onClick={() => onChange(Object.fromEntries(Object.entries(value).filter(([x]) => x !== k)))} />
          </div>
        );
      })}
      {free.length ? (
        <Select label={t("addValue")} value="" onChange={(id) => id && onChange({ ...value, [id]: id === "title" ? "" : d.props.find((p) => p.id === id)?.type === "checkbox" ? true : "" })} options={[["", t("setValue")], ...free.map((p): [string, string] => [keyOf(p), p.name])]} />
      ) : null}
    </div>
  );
}

function SettingsForm({ kind, c, set }: { kind: Kind; c: Config; set: (patch: Partial<Config>) => void }) {
  const t = useTranslations("editor.componentSettings");
  const sources = useLoad("sources", listComponentSources);
  const usesTable = TABLE_KINDS.includes(kind) || (kind === "progress" && c.source === "table");
  const table = useLoad(usesTable ? c.tableId : null, () => fetchTable(c.tableId!));
  const d = table.data;
  const props = d?.props ?? [];
  const numbers = props.filter(isMeasurable);
  const opts = (list: Prop[], none?: string): [string, string][] => [...(none ? ([["", none]] as [string, string][]) : []), ...list.map((p): [string, string] => [p.id, p.name])];

  return (
    <div className="flex max-h-[min(560px,70dvh)] flex-col gap-3 overflow-y-auto pr-1">
      <Row label={t("heading")}>
        <input value={c.title} onChange={(e) => set({ title: e.target.value })} maxLength={200} placeholder={t("headingHint")} className={control} />
      </Row>

      {kind === "progress" ? (
        <Segmented label={t("progressFrom")} value={c.source} onChange={(source) => set({ source })} options={[["manual", t("aValue")], ["table", t("aTable")], ["reckon", "Reckon"]]} />
      ) : null}

      {usesTable ? (
        <Row label={t("table")}>
          <Select
            value={c.tableId ?? ""}
            onChange={(id) => set({ tableId: id || null, filters: [], sort: null, fields: [], groupBy: null, valueProp: null, statusProp: null, dateProp: null, values: {}, required: [] })}
            options={[["", sources.data ? (sources.data.tables.length ? t("chooseTable") : t("noTables")) : t("loading")], ...(sources.data?.tables ?? []).map((x): [string, string] => [x.id, `${x.iconEmoji ? `${x.iconEmoji} ` : ""}${x.title}`])]}
          />
        </Row>
      ) : null}
      {usesTable && c.tableId && table.error ? <p className="text-sm text-danger-ink">{table.error}</p> : null}

      {kind === "table" && d ? (
        <>
          <div className="flex flex-col gap-1">
            <span className={small}>{t("columns")}</span>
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
            <Row label={t("sortBy")}>
              <Select value={c.sort?.propId ?? ""} onChange={(propId) => set({ sort: propId ? { propId, dir: c.sort?.dir ?? "asc" } : null })} options={opts(props, t("tableOrder"))} />
            </Row>
            {c.sort ? (
              <Row label={t("direction")}>
                <Select value={c.sort.dir} onChange={(dir) => set({ sort: { ...c.sort!, dir: dir as "asc" | "desc" } })} options={[["asc", t("ascending")], ["desc", t("descending")]]} />
              </Row>
            ) : null}
          </div>
        </>
      ) : null}

      {kind === "chart" && d ? (
        <>
          <Segmented label={t("chartType")} value={c.chart} onChange={(chart) => set({ chart })} options={[["bar", t("bar")], ["line", t("line")], ["pie", t("pie")], ["donut", t("donut")]]} />
          <Row label={t("groupBy")}>
            <Select value={c.groupBy ?? ""} onChange={(v) => set({ groupBy: v || null })} options={opts(props, t("chooseColumn"))} />
          </Row>
        </>
      ) : null}

      {(kind === "chart" || kind === "kpi") && d ? (
        <div className="flex gap-2">
          <Row label={t("measure")}>
            <Select value={c.measure} onChange={(m) => set({ measure: m as Config["measure"] })} options={[["count", t("countRows")], ["sum", t("sum")], ["avg", t("average")], ...(kind === "kpi" ? ([["min", t("min")], ["max", t("max")]] as [string, string][]) : [])]} />
          </Row>
          {c.measure !== "count" ? (
            <Row label={t("of")}>
              <Select value={c.valueProp ?? ""} onChange={(v) => set({ valueProp: v || null })} options={opts(numbers, numbers.length ? t("chooseNumber") : t("noNumbers"))} />
            </Row>
          ) : null}
        </div>
      ) : null}

      {kind === "agenda" && d ? (
        <div className="flex gap-2">
          <Row label={t("dateColumn")}>
            <Select value={c.dateProp ?? ""} onChange={(v) => set({ dateProp: v || null })} options={opts(props.filter((p) => p.type === "date"), t("firstDate"))} />
          </Row>
          <Row label={t("daysAhead")}>
            <input type="number" min={1} max={365} value={c.days} onChange={(e) => set({ days: Number(e.target.value) || 1 })} className={control} />
          </Row>
        </div>
      ) : null}

      {kind === "progress" && c.source === "manual" ? (
        <Row label={t("percent", { value: String(c.value) })}>
          <input type="range" min={0} max={100} value={c.value} onChange={(e) => set({ value: Number(e.target.value) })} className="accent-(--color-accent)" />
        </Row>
      ) : null}
      {kind === "progress" && c.source === "table" && d ? (
        <Row label={t("doneWhen")}>
          <Select value={c.statusProp ?? ""} onChange={(v) => set({ statusProp: v || null })} options={opts(props.filter((p) => hasOptions(p.type) || p.type === "checkbox"), t("firstStatus"))} />
        </Row>
      ) : null}
      {kind === "progress" && c.source === "reckon" ? (
        <>
          <Row label={t("teamspace")}>
            <Select value={c.teamspaceId ?? ""} onChange={(v) => set({ teamspaceId: v || null })} options={[["", t("noTeamspace")], ...(sources.data?.teamspaces ?? []).map((x): [string, string] => [x.id, `${x.name}${x.reckon ? " (Reckon)" : ""}`])]} />
          </Row>
          {!c.teamspaceId ? (
            <Row label={t("reckonLink")}>
              <input value={c.reckonProject} onChange={(e) => set({ reckonProject: e.target.value })} placeholder={t("pasteReckon")} className={control} />
            </Row>
          ) : null}
        </>
      ) : null}
      {kind === "progress" || kind === "kpi" || kind === "button" || kind === "form" ? (
        <Row label={kind === "form" ? t("submitLabel") : kind === "button" ? t("buttonLabel") : t("label")}>
          <input value={c.label} onChange={(e) => set({ label: e.target.value })} maxLength={80} placeholder={kind === "form" ? t("submit") : kind === "button" ? t("newRow") : t("underFigure")} className={control} />
        </Row>
      ) : null}

      {kind === "people" ? (
        <Row label={t("peopleFrom")}>
          <Select value={c.teamspaceId ?? ""} onChange={(v) => set({ teamspaceId: v || null })} options={[["", t("everyone")], ...(sources.data?.teamspaces ?? []).map((x): [string, string] => [x.id, x.name])]} />
        </Row>
      ) : null}

      {kind === "table" || kind === "mytasks" ? (
        <Row label={t("showAtMost")}>
          <input type="number" min={1} max={200} value={c.limit} onChange={(e) => set({ limit: Number(e.target.value) || 1 })} className={control} />
        </Row>
      ) : null}

      {kind === "form" && d ? (
        <div className="flex flex-col gap-1">
          <span className={small}>{t("fields")}</span>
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
                    {t("required")}
                  </label>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {(kind === "button" || kind === "form") && d ? (
        <Presets value={c.values} onChange={(values) => set({ values })} d={d} hint={kind === "form" ? t("hidden") : t("startsWith")} />
      ) : null}
      {kind === "button" ? (
        <label className="flex items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={c.open} onChange={(e) => set({ open: e.target.checked })} className="size-4 accent-(--color-accent)" />
          {t("openAfter")}
        </label>
      ) : null}
      {kind === "form" ? (
        <Row label={t("thankYou")}>
          <input value={c.thanks} onChange={(e) => set({ thanks: e.target.value })} maxLength={300} className={control} />
        </Row>
      ) : null}

      {d && (kind === "table" || kind === "chart" || kind === "kpi" || kind === "agenda" || (kind === "progress" && c.source === "table")) ? <Filters value={c.filters} onChange={(filters) => set({ filters })} d={d} /> : null}
    </div>
  );
}

export function Settings({ kind, config, onChange }: { kind: Kind; config: Config; onChange: (c: Config) => void }) {
  const t = useTranslations("editor.componentSettings");
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="max-h-(--radix-popover-content-available-height) w-96 overflow-y-auto overscroll-contain p-3"
      trigger={<IconButton size="sm" noTooltip label={t("settings")} icon={<IconGear size={16} />} className={cx("text-ink-3", !open && "opacity-60 group-hover/component:opacity-100")} />}
    >
      <SettingsForm kind={kind} c={config} set={(patch) => onChange({ ...config, ...patch })} />
    </Popover>
  );
}
