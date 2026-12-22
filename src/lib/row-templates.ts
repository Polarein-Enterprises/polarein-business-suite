/*
 * Row templates (TB-9, package 3D): a template's `defaults` map property ids to stored values or to tokens,
 * resolved when a row is made: {token:"me"} → the person adding it, {token:"today"} → today's date in the
 * workspace time zone (with the current time for date columns that keep one). Pure; the server and the test share it.
 */
import { dateIn } from "./views/apply";
import type { FilterGroup } from "./views/spec";
import { cleanValue, dateConfig, REGISTRY, type AnyProp } from "./props/registry";

export type Token = { token: "me" | "today" };
export const isToken = (v: unknown): v is Token => Boolean(v && typeof v === "object" && ((v as Token).token === "me" || (v as Token).token === "today"));

/** Wall-clock "HH:mm" of an instant in a time zone. */
const timeIn = (now: Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);

/**
 * Defaults to cell values for a new row: tokens resolved, every value cleaned for its column, values for
 * deleted, computed or mismatched columns dropped (a template outlives column changes).
 */
export function resolveDefaults(defaults: Record<string, unknown>, props: AnyProp[], ctx: { me: string; now: Date; timeZone: string }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of props) {
    if (!(p.id in defaults) || p.type === "title" || !REGISTRY[p.type]?.editable) continue;
    let v = defaults[p.id];
    if (isToken(v)) {
      if (v.token === "me" && p.type === "person") v = [ctx.me];
      else if (v.token === "today" && p.type === "date") v = dateConfig(p).time !== "none" ? `${dateIn(ctx.now, ctx.timeZone)}T${timeIn(ctx.now, ctx.timeZone)}` : dateIn(ctx.now, ctx.timeZone);
      else continue;
    }
    try {
      const c = cleanValue(p, v);
      if (c !== null) out[p.id] = c;
    } catch {
      // A value the column no longer takes (option removed, type changed): leave the cell empty.
    }
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");
/**
 * The value a new row needs to land in a group of a grouped view ("+ New" under a group): the option, person,
 * checkbox or text the group stands for, or the first day of a date bucket. Undefined when the group can't be
 * written (empty group, computed column, relative-date buckets like "Today").
 */
export function groupValue(p: AnyProp, key: string, bucket?: unknown): unknown {
  if (key === "" || !REGISTRY[p.type]?.editable || p.type === "title") return undefined;
  switch (p.type) {
    case "select": case "status": case "text": case "url": case "email": case "phone": return key;
    case "multi_select": case "person": return [key];
    case "checkbox": return key === "true" ? true : undefined;
    case "number": case "duration": return bucket && typeof bucket === "object" ? undefined : Number(key);
    case "date": {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return key;
      if (/^\d{4}-\d{2}$/.test(key)) return `${key}-01`;
      if (/^\d{4}$/.test(key)) return `${key}-01-01`;
      const q = /^(\d{4})-Q([1-4])$/.exec(key);
      return q ? `${q[1]}-${pad((Number(q[2]) - 1) * 3 + 1)}-01` : undefined;
    }
    default: return undefined;
  }
}

/**
 * TB-4: the values a new row copies from the view it is made in, so it doesn't vanish: the top-level "is" conditions
 * (a person or multi-select "contains", a ticked checkbox). Conditions under "or" say nothing certain and are left out.
 * The result goes through resolveDefaults like a template's defaults.
 */
export function filterDefaults(filter: FilterGroup | undefined, props: AnyProp[]): Record<string, unknown> {
  if (!filter || (filter.op !== "and" && filter.children.length > 1)) return {};
  const out: Record<string, unknown> = {};
  for (const c of filter.children) {
    if ("children" in c) continue;
    const p = props.find((x) => x.id === c.propId);
    const v = c.value;
    if (!p) continue;
    if (c.op === "checked") out[p.id] = true;
    else if (v === undefined || v === null || v === "") continue;
    else if ((c.op === "contains" && (p.type === "person" || p.type === "multi_select")) || (c.op === "is" && p.type === "person")) out[p.id] = isToken(v) ? v : [v];
    else if (c.op === "is" && p.type === "date") {
      if (typeof v === "string") out[p.id] = v;
      else if ((v as { relative?: string }).relative === "today") out[p.id] = { token: "today" };
    } else if (c.op === "is" || (c.op === "eq" && p.type === "number")) out[p.id] = v;
  }
  return out;
}
