"use client";

/* View settings popover: name, layout, load limit, row height, frozen columns, personal or shared. Duplicate and delete live in the view tab's ••• menu. */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useState } from "react";
import { IconButton } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconClose, IconGear, IconLock, IconPlus, IconUsers } from "@/components/ui/icons";
import { COLOR_VAR, OPTION_COLORS, TAG_BG } from "@/lib/props/registry";
import { cx } from "@/components/ui/cx";
import type { OptionColor, Prop } from "@/lib/props/types";
import { layoutPatch, LOAD_LIMITS, opsFor, VIEW_TYPES, type FilterOp, type ViewSpec } from "@/lib/views/spec";
import { checkClass, inputClass, popClass, selectClass, typeItem } from "./styles";

export function ViewSettings({
  name,
  spec,
  personal,
  saved,
  canShare,
  onRename,
  onSpec,
  onPersonal,
  props = [],
  hasSubItems = false,
  disabled,
  showDescription,
  onShowDescription,
  fullWidth,
  onFullWidth,
}: {
  name: string;
  spec: ViewSpec;
  personal: boolean;
  /** False for a table's unsaved default tab: duplicate, delete and personal need a saved view. */
  saved: boolean;
  /** Can edit the table: switching between personal and shared needs it. */
  canShare: boolean;
  onRename: (name: string) => void;
  onSpec: (patch: Partial<ViewSpec>) => void;
  onPersonal: (personal: boolean) => void;
  props?: Prop[];
  hasSubItems?: boolean;
  disabled?: boolean;
  /** The table's description under its title: a database-wide setting, shown here for convenience. */
  showDescription?: boolean;
  onShowDescription?: (on: boolean) => void;
  /** Page width: the table fills the window (a page option, like the description). */
  fullWidth?: boolean;
  onFullWidth?: (on: boolean) => void;
}) {
  const t = useTranslations("databaseViews");
  const [draft, setDraft] = useState(name);
  const commit = () => {
    const n = draft.trim();
    if (n && n !== name) onRename(n);
    else setDraft(name);
  };
  return (
    <RP.Root
      onOpenChange={(o) => {
        if (o) setDraft(name);
        else commit();
      }}
    >
      <RP.Trigger asChild>
        <IconButton label={t("settings.title")} icon={<IconGear size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("settings.title")}>
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && commit()} maxLength={100} aria-label={t("settings.name")} />
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            {/* Layout: switching keeps the view's columns, filters, sorts and groups, so Board → Table round-trips. */}
            <label htmlFor="view-layout">{t("settings.layout")}</label>
            <select id="view-layout" value={spec.type} onChange={(e) => onSpec(layoutPatch(spec, e.target.value as ViewSpec["type"]))} className={selectClass}>
              {VIEW_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`viewType.${type}`)}
                </option>
              ))}
            </select>
            <label htmlFor="view-load">{t("settings.loadLimit")}</label>
            <select id="view-load" value={spec.loadLimit} onChange={(e) => onSpec({ loadLimit: Number(e.target.value) as ViewSpec["loadLimit"] })} className={selectClass}>
              {LOAD_LIMITS.map((n) => (
                <option key={n} value={n}>
                  {t("settings.rowsOption", { count: n })}
                </option>
              ))}
            </select>
            <label htmlFor="view-height">{t("settings.rowHeight")}</label>
            <select id="view-height" value={spec.rowHeight} onChange={(e) => onSpec({ rowHeight: e.target.value as ViewSpec["rowHeight"] })} className={selectClass}>
              <option value="compact">{t("settings.compact")}</option>
              <option value="default">{t("settings.default")}</option>
              <option value="tall">{t("settings.tall")}</option>
            </select>
            <label htmlFor="view-frozen">{t("settings.freeze")}</label>
            <select id="view-frozen" value={spec.frozen} onChange={(e) => onSpec({ frozen: Number(e.target.value) })} className={selectClass}>
              <option value={0}>{t("none")}</option>
              <option value={1}>{t("settings.firstColumn")}</option>
              <option value={2}>{t("settings.first2")}</option>
              <option value={3}>{t("settings.first3")}</option>
            </select>
            <label htmlFor="view-open-in">{t("openRowsIn")}</label>
            <select id="view-open-in" value={spec.openIn} onChange={(e) => onSpec({ openIn: e.target.value as ViewSpec["openIn"] })} className={selectClass}>
              <option value="side">{t("openIn.side")}</option>
              <option value="center">{t("openIn.center")}</option>
              <option value="full">{t("openIn.full")}</option>
            </select>
            <label htmlFor="view-lines">{t("settings.gridLines")}</label>
            <select id="view-lines" value={spec.lines} onChange={(e) => onSpec({ lines: e.target.value as ViewSpec["lines"] })} className={selectClass}>
              <option value="rows">{t("settings.rows")}</option>
              <option value="grid">{t("settings.grid")}</option>
              <option value="none">{t("none")}</option>
            </select>
            <label htmlFor="view-wrap" className="col-span-2 flex items-center gap-2">
              <input id="view-wrap" type="checkbox" checked={spec.wrapAll} onChange={(e) => onSpec({ wrapAll: e.target.checked })} className={checkClass} />
              {t("settings.wrapAll")}
            </label>
            {onShowDescription ? (
              <label htmlFor="view-description" className="col-span-2 flex items-center gap-2">
                <input id="view-description" type="checkbox" checked={showDescription ?? true} onChange={(e) => onShowDescription(e.target.checked)} className={checkClass} />
                {t("settings.showDescription")}
              </label>
            ) : null}
            {onFullWidth ? (
              <label htmlFor="view-width" className="col-span-2 flex items-center gap-2">
                <input id="view-width" type="checkbox" checked={fullWidth ?? false} onChange={(e) => onFullWidth(e.target.checked)} className={checkClass} />
                {t("settings.fullWidth")}
              </label>
            ) : null}
            {hasSubItems ? (
              <>
                <label htmlFor="view-subitems">{t("settings.subItems")}</label>
                <select id="view-subitems" value={spec.subItems ?? "nested"} onChange={(e) => onSpec({ subItems: e.target.value as ViewSpec["subItems"] })} className={selectClass}>
                  <option value="nested">{t("settings.nested")}</option>
                  <option value="flat">{t("settings.flat")}</option>
                  <option value="top">{t("settings.topOnly")}</option>
                </select>
              </>
            ) : null}
          </div>
          {spec.type === "table" && !disabled ? (
            <button type="button" className={typeItem} onClick={() => window.dispatchEvent(new Event("pbs:title-settings"))}>
              <IconGear size={14} /> {t("settings.titleSettings")}
            </button>
          ) : null}
          {props.length ? <ColorRulesSection props={props} rules={spec.colorRules} onChange={(colorRules) => onSpec({ colorRules })} /> : null}
          {saved ? (
            <div className="flex flex-col border-t border-line pt-2">
              {canShare ? (
                <button type="button" className={typeItem} onClick={() => onPersonal(!personal)}>
                  {personal ? <IconUsers size={14} /> : <IconLock size={14} />}
                  {personal ? t("settings.share") : t("settings.makePersonal")}
                  <span className="ml-auto text-xs text-ink-3">{personal ? t("settings.onlyYou") : t("settings.everyone")}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function ColorRulesSection({ props, rules, onChange }: { props: Prop[]; rules: ViewSpec["colorRules"]; onChange: (r: ViewSpec["colorRules"]) => void }) {
  const t = useTranslations("databaseViews");
  const add = () => {
    const p = props.find((x) => x.type !== "title") ?? props[0];
    if (!p) return;
    const op = opsFor(p)[0] as FilterOp;
    onChange([...rules, { filter: { op: "and", children: [{ propId: p.id, op, value: "" }] }, color: "blue", target: "row" }]);
  };
  return (
    <div className="flex flex-col gap-1.5 border-t border-line pt-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-ink-3">{t("settings.colorRules")}</span>
        <button type="button" onClick={add} aria-label={t("settings.addColorRule")} className="grid size-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconPlus size={13} />
        </button>
      </div>
      {rules.map((r, i) => {
        const cond = r.filter.children[0] && "propId" in r.filter.children[0] ? r.filter.children[0] : null;
        const prop = props.find((x) => x.id === cond?.propId) ?? props[0];
        if (!cond || !prop) return null;
        const ops = opsFor(prop);
        const put = (patch: Partial<typeof cond>, nextColor?: OptionColor, nextTarget?: string) => {
          const next = [...rules];
          next[i] = {
            filter: { op: "and", children: [{ ...cond, ...patch }] },
            color: nextColor ?? r.color,
            target: nextTarget ?? r.target,
          };
          onChange(next);
        };
        return (
          <div key={i} className="flex flex-wrap items-center gap-1 text-xs">
            <span aria-hidden className="size-4 shrink-0 rounded-xs" style={{ background: TAG_BG[r.color] ?? TAG_BG.gray, boxShadow: `inset 0 0 0 1.5px ${COLOR_VAR[r.color]}` }} />
            <select value={prop.id} onChange={(e) => put({ propId: e.target.value, op: opsFor(props.find((x) => x.id === e.target.value)!)[0] })} className={selectClass}>
              {props.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select value={cond.op} onChange={(e) => put({ op: e.target.value as FilterOp })} className={selectClass}>
              {ops.map((o) => (
                <option key={o} value={o}>
                  {t(`op.${o}`)}
                </option>
              ))}
            </select>
            {cond.op !== "empty" && cond.op !== "not_empty" && cond.op !== "checked" && cond.op !== "unchecked" ? (
              <input
                value={String(cond.value ?? "")}
                onChange={(e) => put({ value: e.target.value })}
                placeholder={t("settings.ruleValue")}
                className={cx(inputClass, "w-20")}
              />
            ) : null}
            <select value={r.color} onChange={(e) => put({}, e.target.value as OptionColor)} aria-label={t("settings.ruleColor")} className={selectClass}>
              {OPTION_COLORS.map((c) => (
                <option key={c} value={c}>
                  {t(`color.${c}`)}
                </option>
              ))}
            </select>
            <button type="button" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label={t("settings.removeColorRule")} className="grid size-6 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
              <IconClose size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
