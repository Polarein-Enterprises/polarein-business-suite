/*
 * Title column: which column names a table's rows, how the name is derived, and how two columns swap roles.
 * Pure, shared by the server (which keeps pages.title in step), the client (preview, heading) and tests.
 *
 * Model: pages.title always holds the row's display name. The primary column is the one carrying config.title,
 * else the type "title" one (a table nobody touched). A type "title" column without a template is the page's own
 * name, editable. Any other primary column, or a template, makes the name derived (read-only, recomputed on write).
 */
import { z } from "zod";
import { convert, numberFormatSchema, textOf, valueOf, dateConfig, type AnyProp, type AnyRow, type PropCtx } from "./props/registry";
import type { PropConfig, PropType, TitleConfig } from "./props/types";

export type { TitleConfig };

/** Column types that can be the title (a Text column becomes the real title column). */
export const TITLE_TYPES = ["text", "number", "date", "select", "email", "url", "phone", "unique_id", "formula", "created_time", "person"] as const satisfies readonly PropType[];
export const canBeTitle = (t: PropType) => (TITLE_TYPES as readonly PropType[]).includes(t);
/** Types a template can read (the title column itself is the template's output, so not it). */
export const canBeTemplatePart = canBeTitle;

export const titleConfigSchema = z.object({
  template: z.string().max(500).optional(),
  fallback: z.string().max(200).optional(),
  prefix: z.string().max(100).optional(),
  suffix: z.string().max(100).optional(),
  date: z.enum(["full", "dmy", "mdy", "ymd", "relative", "month"]).optional(),
  number: numberFormatSchema.optional(),
  person: z.enum(["name", "initials"]).optional(),
  autoFill: z.boolean().optional(),
  heading: z.enum(["title", "raw"]).optional(),
});

type P = Pick<AnyProp, "id" | "type" | "name"> & { config?: PropConfig };

/** The primary column: the one carrying title settings, else the type "title" column. */
export const primaryOf = <T extends P>(props: T[]): T | undefined => props.find((p) => p.config?.title) ?? props.find((p) => p.type === "title");
/** Whether the primary column's name is computed (not typed into the row). */
export const isDerived = (primary: P | undefined): boolean => Boolean(primary && (primary.type !== "title" || primary.config?.title?.template));
/** Whether a title can be typed: a plain title column without a template. */
export const titleEditable = (props: P[]) => !isDerived(primaryOf(props));

/* ---------- templates ---------- */

export type Part = { text: string } | { ref: string };

/** Splits "a {Name} b" into text and column references. `\{`, `\}` and `\\` are literal; an unclosed `{` is text. */
export function parseTemplate(t: string): Part[] {
  const out: Part[] = [];
  let text = "";
  const flush = () => (text && out.push({ text }), (text = ""));
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === "\\" && (t[i + 1] === "{" || t[i + 1] === "}" || t[i + 1] === "\\")) text += t[++i];
    else if (c === "{") {
      let j = i + 1;
      let ref = "";
      while (j < t.length && t[j] !== "}" && t[j] !== "{") {
        if (t[j] === "\\" && j + 1 < t.length) j++;
        ref += t[j++];
      }
      if (t[j] === "}") (flush(), out.push({ ref }), (i = j));
      else text += c;
    } else text += c;
  }
  flush();
  return out;
}
const esc = (s: string) => s.replace(/[\\{}]/g, "\\$&");
/** Parts back to template text. */
export const formatTemplate = (parts: Part[]) => parts.map((p) => ("text" in p ? esc(p.text) : `{${esc(p.ref)}}`)).join("");

/** Column names in braces (what people type) to ids (what is stored). Unknown names stay as literal text. */
export function namesToIds(text: string, props: P[]): string {
  const byName = new Map<string, string>();
  for (const p of props) if (canBeTemplatePart(p.type) && !byName.has(p.name.toLowerCase())) byName.set(p.name.toLowerCase(), p.id);
  return formatTemplate(parseTemplate(text).map((x) => ("text" in x ? x : byName.has(x.ref.trim().toLowerCase()) ? { ref: byName.get(x.ref.trim().toLowerCase())! } : { text: `{${x.ref}}` })));
}
/** Ids to the current column names (a deleted column shows as {?}). */
export function idsToNames(template: string, props: P[]): string {
  const byId = new Map(props.map((p) => [p.id, p.name]));
  return formatTemplate(parseTemplate(template).map((x) => ("text" in x ? x : { ref: byId.get(x.ref) ?? "?" })));
}

/** Renders a template. `resolve` gives a column's text ("" when empty or unknown). Null when every part is empty. */
export function renderTemplate(template: string, resolve: (propId: string) => string): string | null {
  let any = false;
  const s = parseTemplate(template)
    .map((x) => {
      if ("text" in x) return x.text;
      const v = resolve(x.ref).trim();
      if (v) any = true;
      return v;
    })
    .join("");
  return any ? s.trim() : null;
}

/* ---------- deriving the title ---------- */

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** One column's value as the title shows it. `raw` skips the title formatting (the row heading's "raw values" option). */
export function partText(prop: P, row: AnyRow, ctx: PropCtx | undefined, cfg: TitleConfig, raw = false): string {
  if (prop.type === "title") return "";
  const v = valueOf(row, prop as AnyProp);
  if (v === null || v === undefined || v === "") return "";
  if (prop.type === "person" || prop.type === "created_by") {
    const ids = Array.isArray(v) ? (v as string[]) : [v as string];
    const names = ids.map((id) => ctx?.people?.get(id)?.name ?? "").filter(Boolean);
    return (!raw && cfg.person === "initials" ? names.map(initials) : names).join(", ");
  }
  if (raw) return prop.type === "number" || prop.type === "date" || prop.type === "created_time" ? String(v) : textOf(prop as AnyProp, v, ctx);
  let p: P = prop;
  if (cfg.number && (prop.type === "number" || prop.type === "formula")) p = { ...prop, config: { ...prop.config, number: cfg.number } };
  if (cfg.date && (prop.type === "date" || prop.type === "created_time" || prop.type === "formula")) p = { ...p, config: { ...p.config, date: { ...dateConfig(prop as AnyProp), ...(p.config?.date ?? {}), format: cfg.date } } };
  return textOf(p as AnyProp, v, ctx);
}

/**
 * The row's display name per the table's title settings, or null when the table's title is the page's own name
 * (the caller keeps whatever is stored). An empty result is the fallback text.
 */
export function deriveTitle(row: AnyRow, props: P[], ctx?: PropCtx, opts: { raw?: boolean } = {}): string | null {
  const primary = primaryOf(props);
  if (!primary || !isDerived(primary)) return null;
  const cfg = primary.config?.title ?? {};
  const byId = new Map(props.map((p) => [p.id, p]));
  const text = cfg.template ? renderTemplate(cfg.template, (id) => (byId.has(id) ? partText(byId.get(id)!, row, ctx, cfg, opts.raw) : "")) : partText(primary, row, ctx, cfg, opts.raw).trim() || null;
  if (text === null || text === "") return cfg.fallback ?? "Untitled";
  return opts.raw ? text : `${cfg.prefix ?? ""}${text}${cfg.suffix ?? ""}`;
}

/* ---------- the title someone who sees only some columns may be told ---------- */

/** The columns a derived title is made from; none for a title that is typed. */
export function titleParts(props: P[]): string[] {
  const primary = primaryOf(props);
  if (!primary || !isDerived(primary)) return [];
  const template = primary.config?.title?.template;
  return template ? parseTemplate(template).flatMap((x) => ("ref" in x ? [x.ref] : [])) : [primary.id];
}

/**
 * The row's title for someone who may be shown only the columns `shown` accepts: the stored one when every part of it is
 * one of those, else made again with the other parts empty. The one rule for client views and alerts.
 */
export function titleFor(row: AnyRow, props: P[], shown: (propId: string) => boolean, ctx?: PropCtx): string {
  const byId = new Map(props.map((p) => [p.id, p]));
  const visible = (id: string) => {
    const p = byId.get(id);
    // A progress column that reads another shows that column's value.
    return Boolean(p) && shown(id) && (p!.type !== "progress" || !p!.config?.progress?.source || shown(p!.config.progress.source));
  };
  const parts = titleParts(props);
  if (parts.every(visible)) return row.title;
  const primary = primaryOf(props)!;
  const cfg = primary.config?.title ?? {};
  const part = (id: string) => (visible(id) ? partText(byId.get(id)!, row, ctx, cfg) : "");
  const text = cfg.template ? renderTemplate(cfg.template, part) : part(primary.id).trim() || null;
  return text ? `${cfg.prefix ?? ""}${text}${cfg.suffix ?? ""}` : (cfg.fallback ?? "Untitled");
}

/* ---------- swapping the title column ---------- */

export type SwapPlan = {
  oldId: string;
  /** The old primary is a type "title" column: it turns into a Text column holding the old names. */
  oldIsTitleType: boolean;
  newId: string;
  /** The new primary is a Text column: it becomes the real title column, its values move into the page name. */
  newIsText: boolean;
};

/** What setting `targetId` as the title does, or an error message. */
export function planSwap(props: P[], targetId: string): SwapPlan | { error: string } {
  const old = primaryOf(props);
  const target = props.find((p) => p.id === targetId);
  if (!old || !target) return { error: "That column no longer exists." };
  if (old.id === target.id) return { error: "That column is already the title." };
  if (!canBeTitle(target.type)) return { error: "A column of this type can't be the title. Use Text, Number, Date, Select, Email, URL, Phone, ID, Formula, Created time or Person." };
  return { oldId: old.id, oldIsTitleType: old.type === "title", newId: target.id, newIsText: target.type === "text" };
}

/** A row after the swap: the old name moves into its column, a Text column's value becomes the name. */
export function swapRow(plan: SwapPlan, row: { title: string; props: Record<string, unknown> }): { title: string; props: Record<string, unknown> } {
  const props = { ...row.props };
  let title = row.title;
  if (plan.oldIsTitleType) {
    if (row.title) props[plan.oldId] = row.title;
    else delete props[plan.oldId];
  }
  if (plan.newIsText) {
    const v = props[plan.newId];
    title = typeof v === "string" ? v : "";
    delete props[plan.newId];
  } else if (plan.oldIsTitleType) title = ""; // derived from the new column next
  return { title, props };
}

/** Column types and config after the swap: [old, new]. The title settings move to the new primary column. */
export function swapColumns(plan: SwapPlan, old: { type: PropType; config: PropConfig }, target: { type: PropType; config: PropConfig }) {
  const { title: settings, ...oldRest } = old.config;
  const oldNext = { type: plan.oldIsTitleType ? ("text" as const) : old.type, config: oldRest as PropConfig };
  const targetNext = plan.newIsText ? { type: "title" as const, config: { ...target.config, ...(settings ? { title: settings } : {}) } } : { type: target.type, config: { ...target.config, title: settings ?? {} } };
  return { old: oldNext, target: targetNext };
}

/* ---------- changing the title column's type ---------- */

/**
 * How a title column's values convert to `to`, for the preview: the first rows before and after, how many
 * values would be lost, and whether the new type fills itself in (ID, Created time, Formula).
 */
export function convertPreview(prop: P & { options?: AnyProp["options"] }, to: PropType, rows: { title: string; value: unknown }[], sample = 5, ctx: Parameters<typeof convert>[3] = {}) {
  const from = { ...prop, options: prop.options ?? [], type: prop.type === "title" ? ("text" as const) : prop.type };
  const values = rows.map((r) => (prop.type === "title" ? r.title || null : (r.value ?? null)));
  const out = convert(from as AnyProp, to === "title" ? "text" : to, values, ctx);
  const after = { ...from, type: to === "title" ? ("text" as const) : to, options: out.options, config: {} } as AnyProp;
  const lost = values.filter((v, i) => v !== null && v !== "" && (out.values[i] === null || out.values[i] === undefined)).length;
  const shown = rows.flatMap((_, i) => (values[i] === null ? [] : [{ before: textOf(from as AnyProp, values[i]), after: out.values[i] == null ? "" : textOf(after, out.values[i]) }])).slice(0, sample);
  return { samples: shown, total: values.filter((v) => v !== null && v !== "").length, lost, auto: to === "unique_id" || to === "created_time" || to === "formula" };
}
