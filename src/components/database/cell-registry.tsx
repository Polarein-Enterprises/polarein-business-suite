"use client";

/*
 * Cell UI registry (workspace-plan §3.2): per type, how a value shows, how it's edited, and the type's options in
 * the property editor. A new type is one entry here and one in src/lib/props/registry.ts.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import type { CalcFn, NumberFormat, Prop, PropConfig, PropType } from "@/lib/props/types";
import { ALL_TYPES, DATE_DEFAULT, OPTION_COLORS, rollupFn, rollupFnsFor, type AnyProp } from "@/lib/props/registry";
import { CALC_LABEL, type FilterGroup } from "@/lib/views/spec";
import { CURRENCIES, currencyName, formatNumber } from "@/lib/number-format";
import { getTargetDatabaseProps, listLinkableDatabases } from "@/server/relation-actions";
import { KIND_LABEL, OBJECT_KINDS } from "@/lib/object-links";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { useRouter } from "next/navigation";
import { deleteProp } from "@/server/database-actions";
import { Cell, CellDisplay, type Person } from "./cells";
import { FilterEditor } from "./toolbar/FilterEditor";
import { ButtonActionListEditor } from "./ButtonConfig";
import { SUBTABLE_TEMPLATES, templateOf, type SubtableTemplate } from "@/lib/subtable";
import { buttonStepErrors, type ButtonAction } from "@/lib/buttons";
import { MORE_CONFIG } from "./more/config";

export type ConfigEditorProps = { prop: AnyProp; config: PropConfig; set: (c: PropConfig) => void; props?: AnyProp[]; people?: Person[] };
type CellUI = { Display: typeof CellDisplay; Editor: typeof Cell; ConfigEditor: ((p: ConfigEditorProps) => ReactNode) | null };

export const control = selectClass;

export function Row({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
      <label htmlFor={id} className="text-sm text-ink-3">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

export function Select<T extends string>({ id, value, onChange, options }: { id: string; value: T; onChange: (v: T) => void; options: [T, string][] }) {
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

export function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex w-fit items-center gap-2 text-base text-ink-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-(--accent)" />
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

function RelationEditor({ prop, config, set }: ConfigEditorProps) {
  const [dbs, setDbs] = useState<{ id: string; title: string; iconEmoji: string | null; teamspace: string | null; privateTeamspace: boolean }[]>([]);
  const [partner, setPartner] = useState<AnyProp | null>(null);
  useEffect(() => {
    let live = true;
    void listLinkableDatabases().then((list) => live && setDbs(list));
    return () => {
      live = false;
    };
  }, []);
  const rel = config.relation;
  const saved = prop.config?.relation;
  const exists = Boolean(saved?.databaseId); // TB-5 (9): the related table is fixed once saved
  const savedPair = saved?.pairedPropId && saved.pairedPropId !== "auto" ? saved.pairedPropId : null;
  useEffect(() => {
    if (!saved?.databaseId || !savedPair) return;
    let live = true;
    void getTargetDatabaseProps(saved.databaseId).then((list) => live && setPartner((list as AnyProp[]).find((p) => p.id === savedPair) ?? null));
    return () => {
      live = false;
    };
  }, [saved?.databaseId, savedPair]);
  const router = useRouter();
  const [delErr, setDelErr] = useState<string | null>(null);
  const [delSure, setDelSure] = useState(false);
  const removeBoth = async (confirmed: boolean) => {
    const r = await deleteProp(prop.id, confirmed);
    if (r.ok) return router.refresh();
    setDelErr(r.error);
    setDelSure(/Confirm to continue/.test(r.error));
  };
  const twoWay = Boolean(rel?.pairedPropId);
  // 7.2.5: "Link to": one table's rows (two-way) or any kind of object (one-way).
  const anyMode = Boolean(config.links);
  const modeLocked = exists || Boolean(prop.config?.links);
  const [find, setFind] = useState("");
  const shown = find.trim() ? dbs.filter((d) => `${d.title} ${d.teamspace ?? ""}`.toLowerCase().includes(find.trim().toLowerCase())) : dbs;
  const target = dbs.find((d) => d.id === rel?.databaseId);
  const otherSeveral = (rel?.pairedLimit !== undefined ? rel.pairedLimit : (partner?.config?.relation?.limit ?? null)) !== 1;
  return (
    <>
      <Row label="Link to">
        {() => (
          <div role="group" aria-label="Link to" className="flex gap-1">
            {([["Table rows", false], ["Anything", true]] as const).map(([label, any]) => (
              <button
                key={label}
                type="button"
                aria-pressed={anyMode === any}
                disabled={modeLocked && anyMode !== any}
                onClick={() => !modeLocked && set(any ? { ...config, relation: undefined, links: { kinds: [...OBJECT_KINDS] } } : { ...config, links: undefined })}
                className={cx("h-8 rounded-sm px-3 text-sm outline-none transition-colors disabled:opacity-40", anyMode === any ? "bg-active text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </Row>
      {anyMode ? (
        <div className="flex flex-col gap-2 pl-[132px]">
          {OBJECT_KINDS.map((k) => {
            const on = config.links!.kinds.includes(k);
            return (
              <Check
                key={k}
                label={KIND_LABEL[k]}
                checked={on}
                onChange={(want) => {
                  const kinds = want ? OBJECT_KINDS.filter((x) => x === k || config.links!.kinds.includes(x)) : config.links!.kinds.filter((x) => x !== k);
                  if (kinds.length) set({ ...config, links: { kinds } });
                }}
              />
            );
          })}
        </div>
      ) : null}
      {anyMode ? null : <Row label="Related to">
        {(id) => (
          <div className="flex flex-col gap-1.5" title={exists ? "The related table can't change. Delete this relation and make a new one." : undefined}>
          {!exists ? <input aria-label="Search tables" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search tables…" className={control} /> : null}
          <select
            id={id}
            value={rel?.databaseId ?? ""}
            disabled={exists}
            onChange={(e) => {
              const databaseId = e.target.value;
              set({ ...config, relation: databaseId ? { databaseId, pairedPropId: rel?.pairedPropId ?? "auto", limit: rel?.limit ?? null } : undefined });
            }}
            className={control}
          >
            <option value="">Choose a table…</option>
            {shown.map((d) => (
              <option key={d.id} value={d.id}>
                {d.iconEmoji ? `${d.iconEmoji} ` : ""}
                {d.title || "Untitled"}
                {d.teamspace ? ` · ${d.teamspace}` : ""}
              </option>
            ))}
          </select>
          </div>
        )}
      </Row>}
      {!anyMode && rel?.databaseId ? (
        <div className="flex flex-col gap-2 pl-[132px]">
          <Check label="Allow several rows" checked={rel.limit !== 1} onChange={(on) => set({ ...config, relation: { ...rel, limit: on ? null : 1 } })} />
          <Check
            label="Show on target table (two-way)"
            checked={twoWay}
            onChange={(on) => set({ ...config, relation: { ...rel, pairedPropId: on ? (savedPair || "auto") : null } })}
          />
          {twoWay ? <Check label="Allow several rows on the target table" checked={otherSeveral} onChange={(on) => set({ ...config, relation: { ...rel, pairedLimit: on ? null : 1 } })} /> : null}
        </div>
      ) : null}
      {!anyMode && twoWay && (rel?.pairedPropId === "auto" || partner) ? (
        <Row label="Name on target">
          {(id) => (
            <input
              id={id}
              value={rel?.pairedName ?? partner?.name ?? ""}
              maxLength={60}
              placeholder="This table's name"
              onChange={(e) => set({ ...config, relation: { ...rel!, pairedName: e.target.value } })}
              className={control}
            />
          )}
        </Row>
      ) : null}
      {exists || prop.config?.links ? (
        <div className="flex flex-col items-start gap-1 pl-[132px]">
          <button type="button" onClick={() => void removeBoth(delSure)} title="Deletes this field and the one on the other table, with their links" className="h-8 rounded-sm px-2 text-sm text-danger-ink outline-none transition-colors hover:bg-hover focus-visible:outline-1 focus-visible:outline-(--accent-mark)">
            {delSure ? "Delete anyway" : "Delete relation"}
          </button>
          {delErr ? <span role="alert" className="text-sm text-danger-ink">{delErr}</span> : null}
        </div>
      ) : null}
      {!exists && target?.privateTeamspace ? (
        <p role="note" className="pl-[132px] text-sm text-ink-3">Everyone who can open this table sees how many rows are linked, and rollups will show totals from it</p>
      ) : null}
    </>
  );
}

const NUMERIC_CALC = new Set<CalcFn>(["count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty", "sum", "average", "median", "min", "max", "range", "date_range", "checked", "unchecked", "percent_checked", "percent_unchecked"]);

function RollupEditor({ prop, config, set, props = [], people = [] }: ConfigEditorProps) {
  const relProps = props.filter((p) => p.type === "relation" && p.config?.relation?.databaseId);
  const r = config.rollup;
  const selectedRel = relProps.find((p) => p.id === r?.relationPropId) ?? relProps[0];
  const targetDbId = selectedRel?.config?.relation?.databaseId;
  // The related table's columns, tagged with the table they came from so a stale list never shows (L6).
  const [loaded, setLoaded] = useState<{ db: string; list: AnyProp[] } | null>(null);
  const targetProps = loaded && loaded.db === targetDbId ? loaded.list.filter((p) => p.id !== prop.id) : [];

  useEffect(() => {
    if (!targetDbId) return;
    let live = true;
    void getTargetDatabaseProps(targetDbId).then((list) => live && setLoaded({ db: targetDbId, list }));
    return () => {
      live = false;
    };
  }, [targetDbId]);

  const validTarget = targetProps.some((p) => p.id === r?.targetPropId);
  const curRelId = r?.relationPropId || selectedRel?.id || "";
  const curTargetId = validTarget ? r!.targetPropId : (targetProps[0]?.id ?? "");
  const target = targetProps.find((p) => p.id === curTargetId);
  const fns = target ? rollupFnsFor(target) : (["count_all", "count_values"] as CalcFn[]);
  // TB-6 (2): only calculations that suit the property; a saved one that no longer suits falls back to Count all.
  const curFn: CalcFn = r?.fn && fns.includes(rollupFn(r.fn)) ? rollupFn(r.fn) : "count_all";
  const put = (patch: Partial<NonNullable<PropConfig["rollup"]>>) =>
    set({ ...config, rollup: { relationPropId: curRelId, targetPropId: curTargetId, fn: curFn, ...(r?.filter ? { filter: r.filter } : {}), ...(r?.format ? { format: r.format } : {}), ...patch } });
  // A new relation (or a target that no longer exists) saves the first column the Property list shows.
  useEffect(() => {
    if (selectedRel && targetProps.length && !validTarget) put({ relationPropId: selectedRel.id, targetPropId: targetProps[0].id });
  }, [selectedRel?.id, targetProps.length, validTarget]); // eslint-disable-line react-hooks/exhaustive-deps
  // A rollup saved before targetType (or whose target was retyped) gets it on the next Save; the server sets it too.
  const targetType = targetProps.find((p) => p.id === curTargetId)?.type;
  useEffect(() => {
    if (validTarget && targetType && r?.targetType !== targetType) put({ targetType });
  }, [validTarget, targetType]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!relProps.length) return <p className="text-sm text-ink-3">Add a Relation column to this table first.</p>;

  return (
    <>
      <Row label="Relation">
        {(id) => (
          <Select id={id} value={curRelId} onChange={(relationPropId) => put({ relationPropId, targetPropId: "", filter: undefined })} options={relProps.map((p): [string, string] => [p.id, p.name])} />
        )}
      </Row>
      <Row label="Property">
        {(id) => (
          <Select
            id={id}
            value={curTargetId}
            onChange={(targetPropId) => put({ targetPropId, fn: rollupFnsFor(targetProps.find((x) => x.id === targetPropId)!).includes(curFn) ? curFn : "count_all" })}
            options={targetProps.length ? targetProps.map((p): [string, string] => [p.id, p.name]) : [["", "Loading…"]]}
          />
        )}
      </Row>
      <Row label="Calculate">
        {(id) => (
          <Select id={id} value={curFn} onChange={(fn) => put({ fn: fn as CalcFn })} options={fns.map((fn): [CalcFn, string] => [fn, CALC_LABEL[fn]])} />
        )}
      </Row>
      {targetProps.length ? (
        // Which related rows count: the view filter builder over the related table's columns (evaluated by compileFilter).
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
          <span className="text-sm text-ink-3">Filter</span>
          <span>
            <FilterEditor
              props={targetProps as Prop[]}
              people={people}
              filter={(r?.filter as FilterGroup | undefined) ?? { op: "and", children: [] }}
              onChange={(f) => put({ filter: f.children.length ? f : undefined })}
            />
          </span>
        </div>
      ) : null}
      {NUMERIC_CALC.has(curFn) ? <NumberFormatEditor value={r?.format} onChange={(format) => put({ format })} /> : null}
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
  relation: (p) => <RelationEditor {...p} />,
  rollup: (p) => <RollupEditor {...p} />,
  button: ({ config, set }) => {
    const b = config.button ?? { label: "Run", actions: [] };
    // H4: edit the stored steps as they are (a bad one shows its error), never a parsed-or-empty copy.
    const actions = (Array.isArray(b.actions) ? b.actions : []) as ButtonAction[];
    return (
      <>
        <Row label="Label">
          {(id) => (
            <input
              id={id}
              value={b.label}
              maxLength={100}
              placeholder="Run"
              onChange={(e) => set({ ...config, button: { ...b, label: e.target.value } })}
              className={control}
            />
          )}
        </Row>
        <div className="pl-[132px]">
          <ButtonActionListEditor
            actions={actions}
            errors={buttonStepErrors(actions, true)}
            rowContext
            onChange={(next) => set({ ...config, button: { ...b, actions: next } })}
          />
        </div>
      </>
    );
  },
  subtable: ({ config, set }) => (
    <>
      <Row label="Each row's table">
        {(id) => <Select id={id} value={templateOf({ config })} onChange={(template) => set({ ...config, subtable: { template } })} options={(Object.keys(SUBTABLE_TEMPLATES) as SubtableTemplate[]).map((k): [SubtableTemplate, string] => [k, `${SUBTABLE_TEMPLATES[k].label} (${SUBTABLE_TEMPLATES[k].hint})`])} />}
      </Row>
      <p className="text-sm text-ink-3">Every row gets its own table in its page, made from this template the first time it is opened. Tables that already exist keep their columns.</p>
    </>
  ),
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
  ...MORE_CONFIG,
  // formula: PropEditor renders 1B's FormulaEditor itself (it imports NumberFormatEditor from here, so no cycle).
};

export const CELL_REGISTRY = Object.fromEntries(ALL_TYPES.map((t) => [t, { Display: CellDisplay, Editor: Cell, ConfigEditor: CONFIG[t] ?? null }])) as Record<PropType, CellUI>;
