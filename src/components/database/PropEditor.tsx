"use client";

/* Edit property: name, description, the type's options (format, date, limits, prefix, formula) and, for select-like types, the option list with status groups. */
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState, useTransition } from "react";
import { inspectPropImpact, loadPropTable, rollupExposure, updateProp } from "@/server/database-actions";
import { getTargetDatabaseProps, relationShrinkImpact } from "@/server/relation-actions";
import { renameNoticeLines, type PropImpact } from "@/lib/prop-impact";
import { uuid } from "@/lib/uuid";
import type { PropConfig, PropOption } from "@/lib/props/types";
import { groupOf, TAG_BG, TAG_INK, hasOptions, nextColor, STATUS_GROUPS, type AnyProp, type AnyRow } from "@/lib/props/registry";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { IconClose, IconPencil, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { CELL_REGISTRY, control, Row, useColorOptions } from "./cell-registry";
import { FormulaEditor } from "./FormulaEditor";
import { ApiTokenNotice } from "./ApiTokenNotice";
import { HideFromRow } from "./HideFromRow";
import { useCreatedText, useLibrary } from "./option-library";
import { ReplaceWith } from "./OptionMenu";

/** The table around the column being edited, for the formula editor's suggestions and row preview. Views provide it. */
export type PropTable = { props: AnyProp[]; rows: AnyRow[]; people: { id: string; name: string; email?: string }[] };
export const PropTableContext = createContext<PropTable | null>(null);

/**
 * Edit property dialog. Controlled (`open`, `onOpenChange`) when a menu opens it, so the menu can close first;
 * otherwise it renders its own "Edit property" item styled by `className`.
 */
export function PropEditor({ prop, className, open: openProp, onOpenChange }: { prop: AnyProp; className?: string; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const t = useTranslations("database.propEditor");
  const tt = useTranslations("database.propType");
  const tc = useTranslations("database.cells");
  const formula = prop.type === "formula";
  const title = formula ? tc("editFormula") : t("editProperty");
  const trigger =
    openProp === undefined ? (
      <button type="button" className={className}>
        <IconPencil size={14} /> {title}
      </button>
    ) : undefined;
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} className={cx("max-[767px]:[&_[data-close]]:size-11", formula && "overflow-hidden md:h-[min(85dvh,46rem)] md:max-w-[860px]") /* a formula: wider, one steady height, and only the middle scrolls so Cancel and Save stay in sight */} title={title} description={t("typeProperty", { type: tt(prop.type) })}>
      {open ? <Body prop={prop} close={() => setOpen(false)} /> : null}
    </Dialog>
  );
}

/**
 * The table around the column: from the view's context when there is one, else loaded here (row page, peeks, add-property),
 * so the formula editor never sees an empty table. undefined while loading.
 */
function useTable(propId: string): PropTable | undefined {
  const ctx = useContext(PropTableContext);
  const [loaded, setLoaded] = useState<PropTable | undefined>();
  useEffect(() => {
    if (ctx) return;
    let live = true;
    void loadPropTable(propId).then((r) => live && r.ok && setLoaded(r.data as unknown as PropTable));
    return () => {
      live = false;
    };
  }, [ctx, propId]);
  return ctx ?? loaded;
}

function Body({ prop, close }: { prop: AnyProp; close: () => void }) {
  const [name, setName] = useState(prop.name);
  // A rollup being set up for the first time, still called "Rollup": it takes the name of what it shows until the person types one.
  const autoName = useRef(prop.type === "rollup" && !prop.config?.rollup && /^Rollup( \d+)?$/.test(prop.name) ? prop.name : null);
  const suggestName = (base: string) => {
    if (autoName.current === null || name !== autoName.current) return;
    const taken = new Set((table?.props ?? []).filter((p) => p.id !== prop.id).map((p) => p.name.toLowerCase()));
    let nm = base.slice(0, 90);
    for (let i = 2; taken.has(nm.toLowerCase()); i++) nm = `${base.slice(0, 90)} ${i}`;
    setName((autoName.current = nm));
  };
  const [description, setDescription] = useState(prop.description ?? "");
  const [options, setOptions] = useState<PropOption[]>(prop.type === "status" ? prop.options.map((o) => ({ ...o, group: groupOf(prop, o) })) : prop.options);
  const lib = useLibrary(true);
  const [config, setConfig] = useState<PropConfig>(prop.config ?? {});
  const [error, setError] = useState<string | null>(null);
  const [saving, start] = useTransition();
  // Saved options removed here, with what their cells get instead ("" leaves them empty).
  const [replaced, setReplaced] = useState<Record<string, string>>({});
  const removed = prop.options.filter((o) => !options.some((x) => x.id === o.id));
  const [shrink, setShrink] = useState<{ n: number; patch: Parameters<typeof updateProp>[1] } | null>(null);
  const [impactWarn, setImpactWarn] = useState<{ impact: PropImpact; patch: Parameters<typeof updateProp>[1] } | null>(null);
  const table = useTable(prop.id);
  const t = useTranslations("database.propEditor");
  const tg = useTranslations("database.statusGroup");
  const ConfigEditor = CELL_REGISTRY[prop.type].ConfigEditor;
  const wide = prop.type === "formula";
  const formulaError = wide && Boolean(config.formula?.error);
  // TB-6 (8): a changed rollup that reads a table some of this table's viewers can't open needs an "I understand" first.
  const relId = prop.type === "rollup" ? config.rollup?.relationPropId : undefined;
  const rollupChanged = JSON.stringify(config.rollup) !== JSON.stringify(prop.config?.rollup);
  const [exposed, setExposed] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  useEffect(() => {
    if (!relId) return setExposed(null);
    let live = true;
    void rollupExposure(prop.id, relId).then((r) => live && setExposed(r.ok && r.data.narrower ? r.data.target : null));
    return () => {
      live = false;
    };
  }, [relId, prop.id]);
  const needsAck = rollupChanged && exposed !== null && !ack;
  // A rollup with nothing to read (no relation yet, or its columns still loading) would save as a blank column.
  const rollupUnset = prop.type === "rollup" && !(config.rollup?.relationPropId && config.rollup.targetPropId);
  const related = useRelatedProps(prop.type === "formula" ? table?.props : undefined);
  const commitSave = (patch: Parameters<typeof updateProp>[1]) =>
    start(async () => {
      const r = await updateProp(prop.id, patch);
      if (r.ok) close();
      else setError(r.error);
    });
  const save = () =>
    start(async () => {
      setError(null);
      const patch: Parameters<typeof updateProp>[1] = {};
      if (name.trim() !== prop.name) patch.name = name.trim();
      if (description.trim() !== (prop.description ?? "")) patch.description = description.trim() || null;
      if (hasOptions(prop.type) && JSON.stringify(options) !== JSON.stringify(prop.options)) patch.options = [...options, ...removed.filter((o) => replaced[o.id] && options.some((x) => x.id === replaced[o.id])).map((o) => ({ ...o, replaceWith: replaced[o.id] }))];
      if (JSON.stringify(config) !== JSON.stringify(prop.config ?? {})) patch.config = config;
      if (!Object.keys(patch).length) return close();
      // TB-5 (10): "Allow several" switched off: count the rows that lose links, then ask inline.
      if (prop.type === "relation" && patch.config && !shrink) {
        const was = prop.config?.relation;
        const now = patch.config.relation;
        const here = now?.limit === 1 && was?.limit !== 1 && was?.databaseId ? await relationShrinkImpact(prop.id, "this") : 0;
        const there = now?.pairedLimit === 1 && was?.pairedPropId ? await relationShrinkImpact(prop.id, "other") : 0;
        if (here + there > 0) return setShrink({ n: here + there, patch });
      }
      if (patch.name !== undefined) {
        const res = await inspectPropImpact(prop.id, "rename");
        if (res.ok && res.data.total > 0) {
          setImpactWarn({ impact: res.data, patch });
          return;
        }
      }
      await commitSave(patch);
    });
  return (
    <form
      className={cx("flex flex-col gap-4", wide && "min-h-0 flex-1")}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {/* A formula scrolls here, above the buttons; every other type lays out as before. */}
      <div className={wide ? "-m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1" : "contents"}>
      <div className={cx("flex flex-col gap-3", wide && "md:grid md:grid-cols-2 md:gap-x-6")}>
        <Row label={t("name")}>{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required className={control} />}</Row>
        <Row label={t("description")}>
          {(id) => <input id={id} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder={t("descriptionHint")} className={control} />}
        </Row>
        <HideFromRow propId={prop.id} />
      </div>
      {ConfigEditor ? <div className="flex flex-col gap-3 border-t border-line pt-4"><ConfigEditor prop={prop} config={config} set={setConfig} props={table?.props} people={table?.people} close={close} suggestName={suggestName} /></div> : null}
      {rollupChanged && exposed !== null ? (
        <label className="flex items-start gap-2 text-sm text-ink-2">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 size-4 accent-(--accent)" />
          <span>{t.rich("exposure", { table: exposed || t("thatTable"), b: (c) => <span className="font-medium text-ink">{c}</span> })}</span>
        </label>
      ) : null}
      {prop.type === "formula" ? (
        <div className="flex flex-1 flex-col gap-3">
          {/* Mounted once the related tables' columns are in, so the first compile already sees them. */}
          {related && table ? (
            <FormulaEditor
              prop={prop}
              props={(table?.props ?? [prop]) as Parameters<typeof FormulaEditor>[0]["props"]}
              rows={(table?.rows ?? []) as Parameters<typeof FormulaEditor>[0]["rows"]}
              people={table?.people}
              related={related as Parameters<typeof FormulaEditor>[0]["related"]}
              value={config.formula}
              onChange={(formula) => setConfig((c) => ({ ...c, formula }))}
            />
          ) : (
            <p className="text-sm text-ink-3">{t("loading")}</p>
          )}
        </div>
      ) : null}
      {hasOptions(prop.type) ? (
        <div className="flex flex-col gap-3 border-t border-line pt-4">
          {prop.type === "status" ? (
            STATUS_GROUPS.map((g) => <Options key={g} title={tg(g)} group={g} all={options} onChange={setOptions} names={lib.names} />)
          ) : (
            <Options title={t("options")} all={options} onChange={setOptions} names={lib.names} />
          )}
          {removed.map((o) => (
            <div key={o.id} className="flex items-center gap-2">
              <span className="max-w-32 truncate text-sm text-ink-3 line-through">{o.name}</span>
              <div className="min-w-0 flex-1">
                <ReplaceWith name={o.name} others={options} value={replaced[o.id] ?? ""} onChange={(id) => setReplaced((r) => ({ ...r, [o.id]: id }))} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {shrink ? (
        <div className="rounded-md border border-line bg-warning-soft p-3 text-sm">
          <p className="mb-2 font-medium text-ink">
            {t("severalLinks", { count: shrink.n })}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setShrink(null)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="primary" disabled={saving} onClick={() => void commitSave(shrink.patch)}>
              {t("keepOne")}
            </Button>
          </div>
        </div>
      ) : null}
      {impactWarn ? (
        <div className="rounded-md border border-line bg-warning-soft p-3 text-sm">
          <p className="mb-1 font-medium text-ink">{t("renameShows")}</p>
          <ul className="mb-2 list-disc pl-5 text-ink-2">
            {renameNoticeLines(impactWarn.impact).map((l) => (
              <li key={l}>{l}</li>
            ))}
            <ApiTokenNotice impact={impactWarn.impact} />
          </ul>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setImpactWarn(null)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="primary" disabled={saving} onClick={() => void commitSave(impactWarn.patch)}>
              {t("renameAnyway")}
            </Button>
          </div>
        </div>
      ) : null}
      </div>
      <div className="flex shrink-0 justify-end gap-2">
        <Button type="button" variant="ghost" className="max-[767px]:h-11" onClick={close}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant="primary" className="max-[767px]:h-11" disabled={saving || !name.trim() || formulaError || needsAck || rollupUnset}>
          {saving ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}

/**
 * Relation id → the columns of the table it points at, like the server's relatedOf(loadProps), so the formula editor
 * accepts current.prop("X") through a relation. Tables the viewer can't open are left out. null while loading.
 */
function useRelatedProps(props: AnyProp[] | undefined): Record<string, AnyProp[]> | null {
  const [related, setRelated] = useState<Record<string, AnyProp[]> | null>(null);
  const rels = (props ?? []).flatMap((p) => (p.type === "relation" && p.config?.relation?.databaseId ? [[p.id, p.config.relation.databaseId] as const] : []));
  const key = JSON.stringify(rels);
  useEffect(() => {
    let live = true;
    void Promise.all(rels.map(([id, db]) => getTargetDatabaseProps(db).then((list) => [id, list] as const, () => null))).then(
      (pairs) => live && setRelated(Object.fromEntries(pairs.filter((x) => x !== null)) as Record<string, AnyProp[]>),
    );
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return related;
}

/** One list of options: all of them, or one status group's. Removing an option clears it from every row on save. */
function Options({ title, group, all, onChange, names }: { title: string; group?: PropOption["group"]; all: PropOption[]; onChange: (o: PropOption[]) => void; names: Record<string, string> }) {
  const list = all.filter((o) => !group || o.group === group);
  const t = useTranslations("database.propEditor");
  const tg = useTranslations("database.statusGroup");
  const colorOptions = useColorOptions();
  const createdText = useCreatedText();
  const put = (id: string, patch: Partial<PropOption>) => onChange(all.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  const add = () => onChange([...all, { id: uuid().slice(0, 8), name: `Option ${all.length + 1}`, color: nextColor(all), ...(group ? { group } : {}) }]);
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-medium text-ink-3">{title}</h3>
        <button type="button" onClick={add} aria-label={t("addOption", { title })} className="grid size-7 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconPlus size={14} />
        </button>
      </div>
      {list.map((o) => (
        <div key={o.id} className="flex flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-xs text-xs font-medium" style={{ background: TAG_BG[o.color] ?? TAG_BG.gray, color: TAG_INK[o.color] ?? TAG_INK.gray }}>
            {(o.name.trim()[0] ?? "A").toUpperCase()}
          </span>
          <input value={o.name} onChange={(e) => put(o.id, { name: e.target.value })} maxLength={100} aria-label={t("optionName")} className={cx(control, "flex-1")} />
          <select value={o.color} onChange={(e) => put(o.id, { color: e.target.value as PropOption["color"] })} aria-label={t("colourOf", { name: o.name })} className={cx(control, "max-w-24")}>
            {colorOptions.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          {group ? (
            <select value={o.group} onChange={(e) => put(o.id, { group: e.target.value as PropOption["group"] })} aria-label={t("groupOf", { name: o.name })} className={cx(control, "max-w-32")}>
              {STATUS_GROUPS.map((g) => (
                <option key={g} value={g}>
                  {tg(g)}
                </option>
              ))}
            </select>
          ) : null}
          <button type="button" onClick={() => onChange(all.filter((x) => x.id !== o.id))} aria-label={t("deleteNamed", { name: o.name })} className="grid size-7 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
            <IconClose size={14} />
          </button>
        </div>
        {o.createdAt || o.createdBy ? <p className="pl-8 text-xs text-ink-3">{createdText(o, names)}</p> : null}
        </div>
      ))}
      {!list.length ? <p className="text-sm text-ink-3">{t("noOptions")}</p> : null}
    </section>
  );
}
