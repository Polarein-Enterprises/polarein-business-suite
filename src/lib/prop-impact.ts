/*
 * 7.2.13 Field dependency impact analysis (TB-13): pure detector of what depends on a column
 * (formulas, rollups, views/linked views, templates, buttons, forms) before deleting, renaming or retyping it.
 */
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
  fields: { propId: string }[];
  defaults?: Record<string, unknown>;
};

export type PropImpact = {
  propId: string;
  formulas: string[];
  rollups: string[];
  views: string[];
  linkedViews: string[];
  templates: string[];
  buttons: string[];
  forms: string[];
  total: number;
};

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
}): PropImpact {
  const { propId, databaseId, props, remoteProps = [], views, templates, forms = [] } = input;
  const formulas: string[] = [];
  const rollups: string[] = [];
  const viewNames: string[] = [];
  const linkedViews: string[] = [];
  const templateNames: string[] = [];
  const buttons: string[] = [];
  const formNames: string[] = [];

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
    } else if (p.type === "button" && Array.isArray(cfg.button?.actions)) {
      const hits = cfg.button.actions.some((a) => {
        if (!a || typeof a !== "object") return false;
        const vals = (a as { values?: Record<string, unknown> }).values;
        return Boolean(vals && Object.prototype.hasOwnProperty.call(vals, propId));
      });
      if (hits) buttons.push(p.name);
    }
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
    const parsed = readViewSpec(v.spec, fakeProps);
    const ids = new Set(propIdsOf(parsed));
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
  }

  const total = formulas.length + rollups.length + viewNames.length + linkedViews.length + templateNames.length + buttons.length + formNames.length;
  return { propId, formulas, rollups, views: viewNames, linkedViews, templates: templateNames, buttons, forms: formNames, total };
}

/** Human summary lines of impacted dependents for confirmation dialogs. */
export function impactSummaryLines(impact: PropImpact): string[] {
  const lines: string[] = [];
  if (impact.formulas.length) lines.push(`Formulas: ${impact.formulas.join(", ")}`);
  if (impact.rollups.length) lines.push(`Rollups: ${impact.rollups.join(", ")}`);
  if (impact.views.length) lines.push(`Views: ${impact.views.join(", ")}`);
  if (impact.linkedViews.length) lines.push(`Linked views: ${impact.linkedViews.join(", ")}`);
  if (impact.templates.length) lines.push(`Row templates: ${impact.templates.join(", ")}`);
  if (impact.buttons.length) lines.push(`Buttons: ${impact.buttons.join(", ")}`);
  if (impact.forms.length) lines.push(`Forms: ${impact.forms.join(", ")}`);
  return lines;
}
