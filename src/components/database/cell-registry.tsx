"use client";

/*
 * Cell UI registry (workspace-plan §3.2): per type, how a value shows, how it's edited, and the type's options in
 * the property editor. A new type is one entry here and one in src/lib/props/registry.ts.
 */
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { CalcFn, NumberFormat, Prop, PropConfig, PropType } from "@/lib/props/types";
import { ALL_TYPES, DATE_DEFAULT, OPTION_COLORS, rollupFn, rollupFnsFor, rollupFormatFrom, type AnyProp } from "@/lib/props/registry";
import { calcGroups, calcKey, type FilterGroup } from "@/lib/views/spec";
import { CURRENCIES, currencyName, formatNumber } from "@/lib/number-format";
import { getTargetDatabaseProps, listLinkableDatabases } from "@/server/relation-actions";
import { OBJECT_KINDS } from "@/lib/object-links";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { useRouter } from "next/navigation";
import { addPropBeside, deleteProp, inspectPropImpact } from "@/server/database-actions";
import { askColumn, Cell, CellDisplay, type Person } from "./cells";
import { Button } from "@/components/ui/Button";
import { FilterEditor } from "./toolbar/FilterEditor";
import { ButtonActionListEditor } from "./ButtonConfig";
import { SUBTABLE_TEMPLATES, templateOf, type SubtableTemplate } from "@/lib/subtable";
import { buttonStepErrors, type ButtonAction } from "@/lib/buttons";
import { MORE_CONFIG } from "./more/config";

export type ConfigEditorProps = { prop: AnyProp; config: PropConfig; set: (c: PropConfig) => void; props?: AnyProp[]; people?: Person[]; /** Closes the editor without saving. */ close?: () => void; /** A name for a column still called by its type's default name ("Sum of Total"). */ suggestName?: (name: string) => void };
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

/** A number box that can be emptied and retyped: it keeps the typed text and passes on only numbers `ok` accepts; on leaving it shows the saved value again. */
export function NumInput({ value, onValue, ok, ...rest }: { value: number; onValue: (n: number) => void; ok: (n: number) => boolean } & Omit<React.ComponentProps<"input">, "value" | "onChange" | "type">) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number"
      {...rest}
      value={text ?? String(value)}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() && Number.isFinite(n) && ok(n)) onValue(n);
      }}
      onBlur={() => setText(null)}
    />
  );
}

export function useColorOptions() {
  const t = useTranslations("database.color");
  return OPTION_COLORS.map((c): [typeof c, string] => [c, t(c)]);
}

/** Number format: kind, currency, grouping, decimals, and bar/ring display. Shared by number, formula and rollup. */
export function NumberFormatEditor({ value, onChange }: { value: NumberFormat | undefined; onChange: (f: NumberFormat) => void }) {
  const f: NumberFormat = value ?? { kind: "number" };
  const set = (patch: Partial<NumberFormat>) => onChange({ ...f, ...patch });
  const t = useTranslations("database.registry");
  const language = useLocale();
  const tf = useTranslations("database.format");
  const colorOptions = useColorOptions();
  return (
    <>
      <Row label={t("numberFormat")}>
        {(id) => (
          <Select
            id={id}
            value={f.kind}
            onChange={(kind) => set({ kind, grouping: f.grouping ?? "indian", ...(kind === "currency" && !f.currency ? { currency: "INR" } : {}) })}
            options={[
              ["number", tf("number")],
              ["commas", t("commas")],
              ["percent", t("percent")],
              ["currency", t("currencyKind")],
            ]}
          />
        )}
      </Row>
      {f.kind === "currency" ? (
        <Row label={t("currency")}>{(id) => <Select id={id} value={f.currency ?? "INR"} onChange={(currency) => set({ currency })} options={CURRENCIES.map((c): [string, string] => [c, `${c} · ${currencyName(c, language)}`])} />}</Row>
      ) : null}
      {f.kind !== "number" ? (
        <Row label={t("grouping")}>
          {(id) => (
            <Select
              id={id}
              value={f.grouping ?? "indian"}
              onChange={(grouping) => set({ grouping })}
              options={[
                ["indian", tf("indian")],
                ["international", tf("international")],
                ["none", tf("noneExample")],
              ]}
            />
          )}
        </Row>
      ) : null}
      <Row label={t("decimals")}>
        {(id) => (
          <Select
            id={id}
            value={f.decimals === null || f.decimals === undefined ? "auto" : String(f.decimals)}
            onChange={(d) => set({ decimals: d === "auto" ? null : Number(d) })}
            options={[["auto", tf("auto")], ...[0, 1, 2, 3, 4, 5, 6].map((n): [string, string] => [String(n), String(n)])]}
          />
        )}
      </Row>
      <Row label={t("showAs")}>
        {(id) => (
          <Select
            id={id}
            value={f.display ?? "number"}
            onChange={(display) => set({ display })}
            options={[
              ["number", tf("number")],
              ["bar", tf("bar")],
              ["ring", tf("ring")],
            ]}
          />
        )}
      </Row>
      {f.display === "bar" || f.display === "ring" ? (
        <>
          <Row label={t("colour")}>{(id) => <Select id={id} value={f.color ?? "blue"} onChange={(color) => set({ color })} options={colorOptions} />}</Row>
          <Row label={t("divideBy")}>
            {(id) => <NumInput id={id} min={1} value={f.divideBy ?? 100} onValue={(divideBy) => set({ divideBy })} ok={(n) => n >= 1 && n <= 1e12} className={cx(control, "num")} />}
          </Row>
        </>
      ) : null}
      <p className="text-sm text-ink-3">
        {t.rich("example", { value: formatNumber(f.kind === "percent" ? 0.1234 : 1234567.5, f), b: (c) => <span className="num text-ink-2">{c}</span> })}
      </p>
    </>
  );
}

function DateEditor({ config, set, range = true }: ConfigEditorProps & { range?: boolean }) {
  const d = { ...DATE_DEFAULT, ...config.date };
  const put = (patch: Partial<typeof d>) => set({ ...config, date: { ...d, ...patch } });
  const t = useTranslations("database.registry");
  const tf = useTranslations("database.format");
  return (
    <>
      <Row label={t("dateFormat")}>
        {(id) => (
          <Select
            id={id}
            value={d.format}
            onChange={(format) => put({ format })}
            options={[
              ["full", t("dateFull")],
              ["dmy", t("dmy")],
              ["mdy", t("mdy")],
              ["ymd", t("ymd")],
              ["relative", t("relative")],
              ["month", t("month")],
            ]}
          />
        )}
      </Row>
      <Row label={t("timeFormat")}>
        {(id) => (
          <Select
            id={id}
            value={d.time}
            onChange={(time) => put({ time })}
            options={[
              ["none", range ? t("noTime") : t("hidden")],
              ["12h", tf("time12")],
              ["24h", tf("time24")],
            ]}
          />
        )}
      </Row>
      {range ? (
        <div className="flex flex-col gap-2 pl-[132px]">
          <Check label={t("endDate")} checked={d.range} onChange={(r) => put({ range: r })} />
          <Check label={t("includeTime")} checked={d.time !== "none"} onChange={(on) => put({ time: on ? "12h" : "none" })} />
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
  // What the warning showed (TB-13): sent with "Delete anyway", and read again when the server says things changed.
  const [delSure, setDelSure] = useState<string | null>(null);
  const t = useTranslations("database.registry");
    const tKind = useTranslations("labels.objectKind");
  const removeBoth = async (confirmed: string | null) => {
    const r = await deleteProp(prop.id, confirmed ?? false);
    if (r.ok) return router.refresh();
    setDelErr(r.error);
    if (!/Confirm to continue|changed while you were looking/.test(r.error)) return setDelSure(null);
    const now = await inspectPropImpact(prop.id);
    setDelSure(now.ok ? (now.data.token ?? null) : null);
  };
  const twoWay = Boolean(rel?.pairedPropId);
  // 7.2.5: "Link to": one table's rows (two-way) or any kind of object (one-way).
  const anyMode = Boolean(config.links);
  const modeLocked = exists || Boolean(prop.config?.links);
  const [find, setFind] = useState("");
  const shown = find.trim() ? dbs.filter((d) => `${d.title} ${d.teamspace ?? ""}`.toLowerCase().includes(find.trim().toLowerCase())) : dbs;
  const target = dbs.find((d) => d.id === rel?.databaseId);
  const table = target?.title || t("otherTable");
  const otherSeveral = (rel?.pairedLimit !== undefined ? rel.pairedLimit : (partner?.config?.relation?.limit ?? null)) !== 1;
  return (
    <>
      <Row label={t("linkTo")}>
        {() => (
          <div role="group" aria-label={t("linkTo")} className="flex gap-1">
            {([[t("tableRows"), false], [t("anything"), true]] as const).map(([label, any]) => (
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
                label={tKind(k)}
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
      {anyMode ? null : <Row label={t("relatedTo")}>
        {(id) => (
          <div className="flex flex-col gap-1.5" title={exists ? t("fixed") : undefined}>
          {!exists ? <input aria-label={t("searchTables")} value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("searchTablesMore")} className={control} /> : null}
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
            <option value="">{t("chooseTable")}</option>
            {shown.map((d) => (
              <option key={d.id} value={d.id}>
                {d.iconEmoji ? `${d.iconEmoji} ` : ""}
                {d.title || t("untitled")}
                {d.teamspace ? ` · ${d.teamspace}` : ""}
              </option>
            ))}
          </select>
          </div>
        )}
      </Row>}
      {!anyMode && rel?.databaseId ? (
        <div className="flex flex-col gap-2 pl-[132px]">
          <Check label={t("several")} checked={rel.limit !== 1} onChange={(on) => set({ ...config, relation: { ...rel, limit: on ? null : 1 } })} />
          <Check
            label={t("twoWay", { table })}
            checked={twoWay}
            onChange={(on) => set({ ...config, relation: { ...rel, pairedPropId: on ? (savedPair || "auto") : null } })}
          />
          {twoWay ? <Check label={t("severalTarget", { table })} checked={otherSeveral} onChange={(on) => set({ ...config, relation: { ...rel, pairedLimit: on ? null : 1 } })} /> : null}
        </div>
      ) : null}
      {!anyMode && twoWay && (rel?.pairedPropId === "auto" || partner) ? (
        <Row label={t("nameOnTarget", { table })}>
          {(id) => (
            <input
              id={id}
              value={rel?.pairedName ?? partner?.name ?? ""}
              maxLength={60}
              placeholder={t("thisTableName")}
              onChange={(e) => set({ ...config, relation: { ...rel!, pairedName: e.target.value } })}
              className={control}
            />
          )}
        </Row>
      ) : null}
      {exists || prop.config?.links ? (
        <div className="flex flex-col items-start gap-1 pl-[132px]">
          <button type="button" onClick={() => void removeBoth(delSure)} title={t("deleteHint")} className="h-8 rounded-sm px-2 text-sm text-danger-ink outline-none transition-colors hover:bg-hover focus-visible:outline-1 focus-visible:outline-(--accent-mark)">
            {delSure ? t("deleteAnyway") : t("deleteRelation")}
          </button>
          {delErr ? <span role="alert" className="text-sm text-danger-ink">{delErr}</span> : null}
        </div>
      ) : null}
      {!exists && target?.privateTeamspace ? (
        <p role="note" className="pl-[132px] text-sm text-ink-3">{t("exposed")}</p>
      ) : null}
    </>
  );
}

const NUMERIC_CALC = new Set<CalcFn>(["count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty", "sum", "average", "median", "min", "max", "range", "date_range", "checked", "unchecked", "percent_checked", "percent_unchecked"]);

function RollupEditor({ prop, config, set, props = [], people = [], close, suggestName }: ConfigEditorProps) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const relProps = props.filter((p) => p.type === "relation" && p.config?.relation?.databaseId);
  const t = useTranslations("database.registry");
  const tc = useTranslations("database.calc");
  const tg = useTranslations("database.calcGroup");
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
  // A pick of the property or calculation: the result takes the column's number format (₹ stays ₹; a count never does),
  // unless the person set a format of their own. Saved rollups are left as they are until someone picks here.
  const pick = (next: AnyProp | undefined, fn: CalcFn) => {
    const own = r?.format && JSON.stringify(r.format) !== JSON.stringify(rollupFormatFrom(target, curFn));
    put({ targetPropId: next?.id ?? "", fn, ...(own ? {} : { format: rollupFormatFrom(next, fn) }) });
  };
  // What the column shows, as its name while it still has the default one ("Sum of Total").
  const tcKey = (fn: CalcFn) => tc(calcKey(fn, target));
  const suggested = target && r?.targetPropId ? t("rollupName", { calc: tcKey(curFn), name: target.name }) : "";
  useEffect(() => {
    if (suggested) suggestName?.(suggested);
  }, [suggested]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new relation (or a target that no longer exists) saves the first column the Property list shows.
  useEffect(() => {
    if (selectedRel && targetProps.length && !validTarget) put({ relationPropId: selectedRel.id, targetPropId: targetProps[0].id });
  }, [selectedRel?.id, targetProps.length, validTarget]); // eslint-disable-line react-hooks/exhaustive-deps
  // A rollup saved before targetType (or whose target was retyped) gets it on the next Save; the server sets it too.
  const targetType = targetProps.find((p) => p.id === curTargetId)?.type;
  useEffect(() => {
    if (validTarget && targetType && r?.targetType !== targetType) put({ targetType });
  }, [validTarget, targetType]); // eslint-disable-line react-hooks/exhaustive-deps

  // No relation yet: add one here. Its editor opens (to pick the table) once the new column is on screen.
  const addRelation = async () => {
    setAdding(true);
    const taken = new Set(props.map((p) => p.name.toLowerCase()));
    let name = t("relation");
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${t("relation")} ${i}`;
    const res = await addPropBeside(prop.id, { name, type: "relation" });
    if (!res.ok) return (setAdding(false), setAddErr(res.error));
    close?.();
    router.refresh();
    let tries = 0;
    const open = () => void (askColumn(res.data, "edit") || ++tries > 50 || setTimeout(open, 100));
    open();
  };
  if (!relProps.length)
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-ink-3">{t("addRelation")}</p>
        <Button type="button" variant="secondary" disabled={adding} onClick={() => void addRelation()}>
          {t("addRelationButton")}
        </Button>
        {addErr ? <span role="alert" className="text-sm text-danger-ink">{addErr}</span> : null}
      </div>
    );

  return (
    <>
      <Row label={t("relation")}>
        {(id) => (
          <Select id={id} value={curRelId} onChange={(relationPropId) => put({ relationPropId, targetPropId: "", filter: undefined })} options={relProps.map((p): [string, string] => [p.id, p.name])} />
        )}
      </Row>
      <Row label={t("property")}>
        {(id) => (
          <Select
            id={id}
            value={curTargetId}
            onChange={(targetPropId) => {
              const next = targetProps.find((x) => x.id === targetPropId)!;
              pick(next, rollupFnsFor(next).includes(curFn) ? curFn : "count_all");
            }}
            options={targetProps.length ? targetProps.map((p): [string, string] => [p.id, p.name]) : [["", t("loading")]]}
          />
        )}
      </Row>
      <Row label={t("calculate")}>
        {(id) => (
          <select id={id} value={curFn} onChange={(e) => pick(target, e.target.value as CalcFn)} className={control}>
            {calcGroups(fns).map((g) => (
              <optgroup key={g.key} label={tg(g.key === "checks" && target?.type === "formula" ? "checks_yn" : g.key)}>
                {g.fns.map((fn) => (
                  <option key={fn} value={fn}>
                    {tcKey(fn)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </Row>
      {targetProps.length ? (
        // Which related rows count: the view filter builder over the related table's columns (evaluated by compileFilter).
        <div className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-3">
          <span className="text-sm text-ink-3">{t("onlyCount")}</span>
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
  person: function PersonConfig({ config, set }) {
    const t = useTranslations("database.registry");
    return <Check label={t("onePerson")} checked={config.person?.limit === 1} onChange={(on) => set({ ...config, person: { limit: on ? 1 : null } })} />;
  },
  files: function FilesConfig({ config, set }) {
    const t = useTranslations("database.registry");
    return <Check label={t("oneFile")} checked={config.files?.max === 1} onChange={(on) => set({ ...config, files: { max: on ? 1 : 100 } })} />;
  },
  relation: (p) => <RelationEditor {...p} />,
  rollup: (p) => <RollupEditor {...p} />,
  button: function ButtonPropConfig({ config, set }) {
    const t = useTranslations("database.registry");
    const b = config.button ?? { label: "Run", actions: [] };
    // H4: edit the stored steps as they are (a bad one shows its error), never a parsed-or-empty copy.
    const actions = (Array.isArray(b.actions) ? b.actions : []) as ButtonAction[];
    return (
      <>
        <Row label={t("label")}>
          {(id) => (
            <input
              id={id}
              value={b.label}
              maxLength={100}
              placeholder={t("run")}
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
  subtable: function SubtableConfig({ config, set }) {
    const t = useTranslations("database.registry");
    const tl = useTranslations("labels.subtable");
    return (
    <>
      <Row label={t("rowTable")}>
        {(id) => <Select id={id} value={templateOf({ config })} onChange={(template) => set({ ...config, subtable: { template } })} options={(Object.keys(SUBTABLE_TEMPLATES) as SubtableTemplate[]).map((k): [SubtableTemplate, string] => [k, tl("option", { label: tl(`${k}.label`), hint: tl(`${k}.hint`) })])} />}
      </Row>
      <p className="text-sm text-ink-3">{t("rowTableHelp")}</p>
    </>
    );
  },
  unique_id: function UniqueIdConfig({ config, set }) {
    const t = useTranslations("database.registry");
    return (
    <Row label={t("prefix")}>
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
    );
  },
  ...MORE_CONFIG,
  // formula: PropEditor renders 1B's FormulaEditor itself (it imports NumberFormatEditor from here, so no cycle).
};

export const CELL_REGISTRY = Object.fromEntries(ALL_TYPES.map((t) => [t, { Display: CellDisplay, Editor: Cell, ConfigEditor: CONFIG[t] ?? null }])) as Record<PropType, CellUI>;
