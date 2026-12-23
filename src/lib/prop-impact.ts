/*
 * 7.2.13 Field dependency impact analysis (TB-13): pure detector of what depends on a column
 * (formulas, rollups, views/linked views, templates, buttons, forms) before deleting, renaming or retyping it.
 */
import { parseButtonBlockConfig } from "./buttons";
import { parseConfig, type Config } from "./components";
import type { PropConfig, PropType } from "./props/types";
import { propIdsOf, readViewSpec } from "./views/spec";

export type ImpactProp = {
  id: string;
  name: string;
  type: PropType;
  databasePageId: string;
  config?: PropConfig | null;
};

export type ImpactView = {
  id: string;
  name: string;
  databasePageId: string;
  hostPageId: string | null;
  hostPageTitle?: string | null;
  /** Set on a personal view (TB-4). */
  ownerId?: string | null;
  spec: unknown;
};

export type ImpactTemplate = {
  id: string;
  name: string;
  defaults: Record<string, unknown>;
};

export type ImpactForm = {
  id: string;
  title: string;
  /** label: the form's own label for the field; without one the form shows the column's name. */
  fields: { propId: string; label?: string }[];
  defaults?: Record<string, unknown>;
};

/** A dashboard page's chart and number widgets (their config holds tableId and column ids). */
export type ImpactDashboard = { id: string; title: string; widgets: { kind: string; config?: unknown }[] };

/** A component or button block inside a page body (props as stored: config is a JSON string). */
export type ImpactBlock = { pageId?: string; pageTitle: string; type: "component" | "button"; kind?: string; config: string; ownDatabaseId?: string | null };

export type PropImpact = {
  propId: string;
  formulas: string[];
  rollups: string[];
  views: string[];
  linkedViews: string[];
  templates: string[];
  buttons: string[];
  forms: string[];
  dashboards: string[];
  blocks: string[];
  relations: string[];
  /** Dependents that show the column's name (forms without their own label), the only ones a rename touches. */
  renames: string[];
  total: number;
  /** 7.7: live API tokens that reach the table (tools that use field names break on a rename). Added for the field-change dialog only. */
  apiTokens?: string[];
  /** TB-13: of a change of type, how many values can't be converted and will be left empty. */
  lost?: number;
  /** What the preview showed; sent back with the confirm, which is refused when it no longer matches. */
  token?: string;
  /** 7.7: connector grants that may write. Shown beside the tokens. */
  mcpWriters?: number;
};

/** Column ids a page component's settings read, when it reads this table. */
function componentRefs(c: Config): string[] {
  return [c.groupBy, c.valueProp, c.statusProp, c.dateProp, c.sort?.propId, ...c.filters.map((f) => f.propId), ...c.fields, ...c.required, ...Object.keys(c.values)].filter((x): x is string => Boolean(x));
}

/** Whether button actions write this column of this table (add_row targets its table; edit_rows its own table unless set). */
function buttonWrites(actions: unknown, ownDb: string | null | undefined, databaseId: string, propId: string): boolean {
  if (!Array.isArray(actions)) return false;
  return actions.some((a) => {
    if (!a || typeof a !== "object") return false;
    const x = a as { type?: string; databaseId?: string; values?: Record<string, unknown> };
    const target = x.type === "add_row" ? x.databaseId : x.type === "edit_rows" ? (x.databaseId ?? ownDb) : null;
    return target === databaseId && Boolean(x.values && Object.prototype.hasOwnProperty.call(x.values, propId));
  });
}

function astCrossRefs(ast: unknown): [string, string][] {
  const out: [string, string][] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    const o = n as { k?: string; rel?: string; id?: string };
    if (o.k === "prop" && o.rel && o.id) out.push([o.rel, o.id]);
    for (const v of Object.values(n)) if (v && typeof v === "object") walk(v);
  };
  walk(ast);
  return out;
}

export function analyzePropImpact(input: {
  propId: string;
  databaseId: string;
  props: ImpactProp[];
  remoteProps?: ImpactProp[];
  views: ImpactView[];
  templates: ImpactTemplate[];
  forms?: ImpactForm[];
  /** Button columns on other tables (any of their actions may target this one). */
  remoteButtons?: ImpactProp[];
  dashboards?: ImpactDashboard[];
  blocks?: ImpactBlock[];
}): PropImpact {
  const { propId, databaseId, props, remoteProps = [], views, templates, forms = [], remoteButtons = [], dashboards = [], blocks = [] } = input;
  const formulas: string[] = [];
  const rollups: string[] = [];
  const viewNames: string[] = [];
  const linkedViews: string[] = [];
  const templateNames: string[] = [];
  const buttons: string[] = [];
  const formNames: string[] = [];
  const dashboardNames: string[] = [];
  const blockNames: string[] = [];
  const relations: string[] = [];
  const renames: string[] = [];

  // Same-table relations pointing to this database (or relations on remote tables pointing to this database).
  const remoteRelIdsPointingHere = new Set(
    remoteProps
      .filter((p) => p.type === "relation" && p.config?.relation?.databaseId === databaseId)
      .map((p) => p.id),
  );
  const localSelfRelIds = new Set(
    props
      .filter((p) => p.type === "relation" && p.config?.relation?.databaseId === databaseId)
      .map((p) => p.id),
  );

  for (const p of props) {
    if (p.id === propId) continue;
    const cfg = p.config ?? {};
    if (p.type === "formula") {
      const deps = cfg.formula?.deps ?? [];
      const selfCross = astCrossRefs(cfg.formula?.ast).some(([r, c]) => localSelfRelIds.has(r) && c === propId);
      if (deps.includes(propId) || selfCross) formulas.push(p.name);
    } else if (p.type === "rollup" && cfg.rollup) {
      if (cfg.rollup.relationPropId === propId || (localSelfRelIds.has(cfg.rollup.relationPropId) && cfg.rollup.targetPropId === propId)) {
        rollups.push(p.name);
      }
    } else if (p.type === "button" && buttonWrites(cfg.button?.actions, databaseId, databaseId, propId)) {
      buttons.push(p.name);
    }
  }

  const seenButtons = new Set<string>();
  for (const p of [...remoteProps, ...remoteButtons]) {
    if (p.type !== "button" || p.databasePageId === databaseId || seenButtons.has(p.id)) continue;
    seenButtons.add(p.id);
    if (buttonWrites(p.config?.button?.actions, p.databasePageId, databaseId, propId)) buttons.push(`${p.name} (other table)`);
  }

  const target = props.find((p) => p.id === propId);
  const pairedId = target?.type === "relation" ? target.config?.relation?.pairedPropId : null;
  if (pairedId) {
    const partner = [...props, ...remoteProps].find((p) => p.id === pairedId);
    relations.push(partner ? `${partner.name} (paired relation)` : "The paired relation column");
  }

  for (const p of remoteProps) {
    const cfg = p.config ?? {};
    if (p.type === "formula") {
      if (astCrossRefs(cfg.formula?.ast).some(([r, c]) => remoteRelIdsPointingHere.has(r) && c === propId)) {
        formulas.push(`${p.name} (cross-table)`);
      }
    } else if (p.type === "rollup" && cfg.rollup) {
      if (remoteRelIdsPointingHere.has(cfg.rollup.relationPropId) && cfg.rollup.targetPropId === propId) {
        rollups.push(`${p.name} (cross-table)`);
      }
    }
  }

  const fakeProps = props.map((p) => ({ id: p.id }));
  for (const v of views) {
    // Only real uses: readViewSpec lists every column in `props` (order and widths), which isn't a dependency.
    const ids = new Set(propIdsOf({ ...readViewSpec(v.spec, fakeProps), props: [] }));
    if (ids.has(propId)) {
      if (v.hostPageId) linkedViews.push(v.hostPageTitle ? `${v.name} (on ${v.hostPageTitle})` : v.name);
      else viewNames.push(v.name);
    }
  }

  for (const t of templates) {
    if (t.defaults && Object.prototype.hasOwnProperty.call(t.defaults, propId)) {
      templateNames.push(t.name);
    }
  }

  for (const f of forms) {
    const inFields = f.fields.some((x) => x.propId === propId);
    const inDefaults = Boolean(f.defaults && Object.prototype.hasOwnProperty.call(f.defaults, propId));
    if (inFields || inDefaults) formNames.push(f.title);
    if (f.fields.some((x) => x.propId === propId && !x.label?.trim())) renames.push(f.title);
  }

  for (const d of dashboards) {
    const hit = d.widgets.some((w) => {
      if (w.kind !== "chart" && w.kind !== "kpi") return false;
      const c = parseConfig(typeof w.config === "string" ? w.config : JSON.stringify(w.config ?? {}));
      return c.tableId === databaseId && componentRefs(c).includes(propId);
    });
    if (hit) dashboardNames.push(d.title || "Untitled dashboard");
  }

  for (const b of blocks) {
    if (b.type === "button") {
      if (buttonWrites(parseButtonBlockConfig(b.config).actions, b.ownDatabaseId, databaseId, propId)) blockNames.push(`Button on ${b.pageTitle}`);
      continue;
    }
    const c = parseConfig(b.config);
    if (c.tableId !== databaseId) continue;
    const refs = componentRefs(c);
    // A form with no field list asks every column, and shows each column's name.
    if (refs.includes(propId) || (b.kind === "form" && !c.fields.length)) {
      const name = `${b.kind ? b.kind[0].toUpperCase() + b.kind.slice(1) : "Component"} on ${b.pageTitle}`;
      blockNames.push(name);
      if (b.kind === "form" && (!c.fields.length || c.fields.includes(propId))) renames.push(name);
    }
  }

  const uniq = (xs: string[]) => [...new Set(xs)];
  const out = {
    propId,
    formulas: uniq(formulas),
    rollups: uniq(rollups),
    views: uniq(viewNames),
    linkedViews: uniq(linkedViews),
    templates: uniq(templateNames),
    buttons: uniq(buttons),
    forms: uniq(formNames),
    dashboards: uniq(dashboardNames),
    blocks: uniq(blockNames),
    relations,
    renames: uniq(renames),
  };
  const total = out.formulas.length + out.rollups.length + out.views.length + out.linkedViews.length + out.templates.length + out.buttons.length + out.forms.length + out.dashboards.length + out.blocks.length + out.relations.length;
  return { ...out, total };
}

/**
 * What a rename touches. Formulas, rollups, views, buttons and templates store column ids, so they keep
 * working; listed are dependents that show the name (forms without their own label) and, for information,
 * formulas (their text shows the new name, see renameNoticeLines).
 * ponytail: CSV exports read the current name when they run, so there is nothing stored to warn about.
 */
export function renameImpact(impact: PropImpact): PropImpact {
  const empty = { rollups: [], views: [], linkedViews: [], templates: [], buttons: [], dashboards: [], blocks: [], relations: [] };
  return { ...empty, propId: impact.propId, formulas: impact.formulas, forms: impact.renames, renames: impact.renames, total: impact.renames.length + impact.formulas.length };
}

/** The rename notice: forms that will show the new name, then formulas that keep working. */
export function renameNoticeLines(impact: PropImpact): string[] {
  const lines: string[] = [];
  if (impact.renames.length) lines.push(`Forms show the new name: ${impact.renames.join(", ")}`);
  if (impact.formulas.length) lines.push(`Formulas keep working and show the new name: ${impact.formulas.join(", ")}`);
  return lines;
}

/** Human summary lines of impacted dependents for confirmation dialogs. */
export function impactSummaryLines(impact: PropImpact): string[] {
  const lines: string[] = [];
  if (impact.lost) lines.push(impact.lost === 1 ? "1 value can't be converted and will be left empty" : `${impact.lost} values can't be converted and will be left empty`);
  if (impact.formulas.length) lines.push(`Formulas: ${impact.formulas.join(", ")}`);
  if (impact.rollups.length) lines.push(`Rollups: ${impact.rollups.join(", ")}`);
  if (impact.views.length) lines.push(`Views: ${impact.views.join(", ")}`);
  if (impact.linkedViews.length) lines.push(`Linked views: ${impact.linkedViews.join(", ")}`);
  if (impact.templates.length) lines.push(`Row templates: ${impact.templates.join(", ")}`);
  if (impact.buttons.length) lines.push(`Buttons: ${impact.buttons.join(", ")}`);
  if (impact.forms.length) lines.push(`Forms: ${impact.forms.join(", ")}`);
  if (impact.dashboards.length) lines.push(`Dashboards: ${impact.dashboards.join(", ")}`);
  if (impact.blocks.length) lines.push(`Page blocks: ${impact.blocks.join(", ")}`);
  if (impact.relations.length) lines.push(`Relations: ${impact.relations.join(", ")}`);
  return lines;
}

export const HIDDEN_PAGE = "a page you can't open";
type ImpactInput = Parameters<typeof analyzePropImpact>[0];

/**
 * M1: the input as one viewer may see it. Pages, dashboards and tables they can't open, and other people's
 * personal views, still count (the column is still used) but under a neutral name.
 */
export function redactImpactInput(input: ImpactInput, me: string, canOpen: (pageId: string) => boolean): ImpactInput {
  const hideProp = (p: ImpactProp) => (canOpen(p.databasePageId) ? p : { ...p, name: "A column in a table you can't open" });
  return {
    ...input,
    remoteProps: input.remoteProps?.map(hideProp),
    remoteButtons: input.remoteButtons?.map(hideProp),
    views: input.views.map((v) => ({
      ...v,
      name: v.ownerId && v.ownerId !== me ? "Someone's personal view" : v.name,
      hostPageTitle: v.hostPageId && !canOpen(v.hostPageId) ? HIDDEN_PAGE : v.hostPageTitle,
    })),
    dashboards: input.dashboards?.map((d) => (canOpen(d.id) ? d : { ...d, title: HIDDEN_PAGE })),
    blocks: input.blocks?.map((b) => (b.pageId && !canOpen(b.pageId) ? { ...b, pageTitle: HIDDEN_PAGE } : b)),
  };
}
