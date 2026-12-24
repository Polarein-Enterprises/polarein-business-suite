/*
 * Property type registry (workspace-plan §3.2): one entry per type with its label, config and value schemas,
 * the trust-boundary `clean`, how to read, show, compare, filter, total, export and hand a value to formulas.
 * Pure, so the server, the client, CSV export and tests share it.
 *
 * Stored cell values (pages.props[propId]):
 *   text, url, email, phone   string
 *   number                    number
 *   duration                  number of minutes
 *   select, status            option id
 *   multi_select              option id[]
 *   person                    user id[]
 *   date                      "YYYY-MM-DD", "YYYY-MM-DDTHH:mm", or a range "start/end" (ISO 8601 interval), wall-clock
 *   files                     { name, url }[]
 *   checkbox                  true (false is stored as nothing)
 *   title                     the row page's own title, never here
 *   created_*, edited_*, unique_id   row.meta (pages columns); formula, rollup: row.computed
 */
import { z } from "zod";
import { isIconEmojiValue } from "@/lib/teamspace-icon";
import { formatDuration, formatNumber, parseDuration, parseNumber } from "../number-format";
import { toText, type FValue as FValue1B } from "../formula";
import {
  actorClean, approvalState, barcodeConfig, cleanApproval, cleanBarcode, cleanCurrency, cleanHex, cleanIcon, cleanPlace, cleanProgress, cleanRating, cleanSignature, cleanVerification, cleanVotes,
  currencyConfig, currencyParts, currencyText, formatTime, historyMinutes, historyOfRow, historyText, isTime, moreFormula, parseCurrency, parseTime, placeCsv, placeFromCsv, placeText,
  progressConfig, progressOf, ratingConfig, ratingText, slaConfig, slaElapsed, slaText, spanText, STATE_OPTIONS, verificationConfig, verifyState, RATING_ICONS, BARCODE_FORMATS,
} from "./more";
import type { CalcFn, FType, NumberFormat, OptionColor, Prop, PropConfig, PropOption, PropType, Row, RowMeta } from "./types";

/* ---------- shared shapes ---------- */

/** A property before 1D's config column reached every caller: config and description may be missing. */
export type AnyProp = Omit<Prop, "config" | "description"> & { config?: PropConfig; description?: string | null };
export type AnyRow = Pick<Row, "id" | "title" | "props"> & { computed?: Record<string, unknown>; meta?: Partial<RowMeta> };
export type FDate = { start: string; end?: string; time: boolean };
export type FPerson = { id: string; name: string; email?: string };
/** What a formula sees for a cell (1B's FType): number, text, boolean, date, person, list, or null for empty. */
export type FValue = number | string | boolean | FDate | FPerson | FValue[] | null;
export type PropCtx = { people?: Map<string, { name: string; email?: string }>; now?: Date; /** Created and edited times show in this zone: the viewer's own, else the workspace's. */ timeZone?: string; /** On screen only: relative dates read "Today" and "Tomorrow" by this zone's day. Left out for anything sent or stored, which keeps the date. */ relativeIn?: string };
/** A file in a Files cell: one in the app (`url` is our file route or https) or one in Google Drive (`type: "drive"`, resolved per viewer through 7.5 resolveDriveLinks; no URL is stored). */
export type AppFileValue = { name: string; url: string };
export type DriveFileValue = { name: string; type: "drive"; linkId: string };
export type FileValue = AppFileValue | DriveFileValue;
export const isDriveFile = (f: FileValue): f is DriveFileValue => "type" in f && f.type === "drive";

export const OPTION_COLORS = ["gray", "blue", "pink", "olive", "teal", "green", "amber", "red", "purple", "orange"] as const satisfies readonly OptionColor[];
/** Option colours: the tag palette (globals.css --tag-*). COLOR_VAR is the vivid dot/bar colour; TAG_BG and TAG_INK the chip. */
export const COLOR_VAR = Object.fromEntries(OPTION_COLORS.map((c) => [c, `var(--tag-${c})`])) as Record<OptionColor, string>;
export const TAG_BG = Object.fromEntries(OPTION_COLORS.map((c) => [c, `var(--tag-${c}-bg)`])) as Record<OptionColor, string>;
export const TAG_INK = Object.fromEntries(OPTION_COLORS.map((c) => [c, `var(--tag-${c}-ink)`])) as Record<OptionColor, string>;
export const STATUS_GROUPS = ["todo", "in_progress", "complete"] as const;
export const STATUS_GROUP_LABEL = { todo: "To-do", in_progress: "In progress", complete: "Complete" } as const;
export const CALC_FNS = [
  "count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty",
  "sum", "average", "median", "min", "max", "range", "earliest", "latest", "date_range",
  "checked", "unchecked", "percent_checked", "percent_unchecked", "show_original", "show_unique",
] as const satisfies readonly CalcFn[];
const FTYPES = ["number", "text", "boolean", "date", "person", "page", "list", "empty"] as const satisfies readonly FType[];

/** Every type, in menu order. */
export const ALL_TYPES = [
  "title", "text", "number", "select", "multi_select", "status", "date", "person", "files", "checkbox", "url", "email", "phone",
  "duration", "formula", "relation", "rollup", "created_time", "created_by", "edited_time", "edited_by", "unique_id", "button", "subtable",
  "rating", "progress", "currency", "time", "place", "verification", "approval", "sla", "status_history", "color", "icon", "barcode", "signature", "vote",
] as const satisfies readonly PropType[];
/** Types a person can pick today: relation and rollup come with Phase 3, button with Phase 4. */
export const PROP_TYPES: readonly [PropType, ...PropType[]] = [
  "title", "text", "number", "select", "multi_select", "status", "date", "person", "files", "checkbox", "url", "email", "phone",
  "duration", "formula", "relation", "rollup", "button", "subtable", "created_time", "created_by", "edited_time", "edited_by", "unique_id",
  "rating", "progress", "currency", "time", "place", "verification", "approval", "sla", "status_history", "color", "icon", "barcode", "signature", "vote",
];

export const hasOptions = (t: PropType) => t === "select" || t === "multi_select" || t === "status";
/** Next colour for a new option: cycles through the palette, skipping gray. */
export const nextColor = (options: PropOption[]): OptionColor => OPTION_COLORS[1 + (options.length % (OPTION_COLORS.length - 1))];
/** A status option's group. Options saved before groups existed: first is To-do, last is Complete, the rest In progress. */
export function groupOf(prop: Pick<AnyProp, "options">, o: PropOption): PropOption["group"] & string {
  if (o.group) return o.group;
  const i = prop.options.findIndex((x) => x.id === o.id);
  return i <= 0 ? "todo" : i === prop.options.length - 1 ? "complete" : "in_progress";
}
/** A new status column's options. */
export const statusDefaults = (): PropOption[] => [
  { id: "not-started", name: "Not started", color: "gray", group: "todo" },
  { id: "in-progress", name: "In progress", color: "blue", group: "in_progress" },
  { id: "done", name: "Done", color: "green", group: "complete" },
];
/** Options a new column of this type starts with. */
export const defaultOptions = (t: PropType): PropOption[] => (t === "status" ? statusDefaults() : (STATE_OPTIONS[t as keyof typeof STATE_OPTIONS]?.map((o) => ({ ...o })) ?? []));

/* ---------- config ---------- */

export const DATE_DEFAULT: NonNullable<PropConfig["date"]> = { format: "full", time: "none", range: false };
export const dateConfig = (p: AnyProp) => ({ ...DATE_DEFAULT, ...p.config?.date });
/** Number format of a number column, or of a formula or rollup's number result. */
export const numberFormatOf = (p: Pick<AnyProp, "type" | "config">): NumberFormat | undefined =>
  p.type === "currency"
    ? { kind: "currency", currency: p.config?.currency?.code ?? "INR", decimals: p.config?.currency?.decimals, grouping: p.config?.currency?.grouping }
    : (p.config?.number ?? p.config?.formula?.format ?? p.config?.rollup?.format);
/** The number format a rollup takes over from the column it reads: only for results in that column's unit (a count of ₹ rows isn't ₹). */
export function rollupFormatFrom(target: Pick<AnyProp, "type" | "config"> | undefined, fn: CalcFn): NumberFormat | undefined {
  const f = target && UNIT_FNS.has(fn) ? numberFormatOf(target) : undefined;
  if (!f) return undefined;
  const { display: _d, color: _c, divideBy: _v, ...rest } = f; // a bar or ring is about one row's value, not a total
  return rest;
}
const UNIT_FNS = new Set<CalcFn>(["sum", "average", "median", "min", "max", "range"]);

const color = z.enum(OPTION_COLORS);
export const numberFormatSchema = z.object({
  kind: z.enum(["number", "commas", "percent", "currency"]),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  decimals: z.number().int().min(0).max(10).nullable().optional(),
  grouping: z.enum(["indian", "international", "none"]).optional(),
  display: z.enum(["number", "bar", "ring"]).optional(),
  divideBy: z.number().positive().max(1e12).optional(),
  color: color.optional(),
});
const dateSchema = z.object({ format: z.enum(["full", "dmy", "mdy", "ymd", "relative", "month"]), time: z.enum(["none", "12h", "24h"]), range: z.boolean() });
export const optionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1, "Give the option a name.").max(100),
  color,
  group: z.enum(STATUS_GROUPS).optional(),
});
export const optionsSchema = z.array(optionSchema).max(200);
export const descriptionSchema = z.string().trim().max(500).nullable();
const formulaSchema = z.object({
  text: z.string().max(2000),
  ast: z.unknown(),
  deps: z.array(z.string().max(64)).max(100),
  type: z.enum(FTYPES),
  volatile: z.boolean(),
  error: z.string().max(500).nullable(),
  format: numberFormatSchema.optional(),
  latex: z.boolean().optional(),
});

/* ---------- dates ---------- */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const validPoint = (s: string) => (DAY.test(s) || DAY_TIME.test(s)) && !Number.isNaN(Date.parse(s.length === 10 ? s : `${s}:00Z`)) && new Date(`${s.slice(0, 10)}T00:00:00Z`).toISOString().startsWith(s.slice(0, 10));
/** A stored date value split up, or null when it isn't one. */
export function parseDate(v: unknown): { start: string; end: string | null; time: boolean } | null {
  if (typeof v !== "string") return null;
  const [start, end, extra] = v.split("/");
  if (extra !== undefined || !validPoint(start) || (end !== undefined && (!validPoint(end) || end.length !== start.length || end < start))) return null;
  return { start, end: end ?? null, time: start.length > 10 };
}
export const joinDate = (start: string, end?: string | null) => (end ? `${start}/${end}` : start);

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const dtf = (o: Intl.DateTimeFormatOptions) => {
  const k = JSON.stringify(o);
  let f = fmtCache.get(k);
  if (!f) fmtCache.set(k, (f = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...o })));
  return f;
};
const asUtc = (s: string) => new Date(s.length === 10 ? `${s}T00:00:00Z` : `${s}:00Z`);
function formatPoint(s: string, cfg: NonNullable<PropConfig["date"]>, now: Date, relativeIn?: string): string {
  const d = asUtc(s);
  const [y, m, day] = s.slice(0, 10).split("-");
  let out: string;
  switch (cfg.format) {
    case "dmy":
      out = `${day}/${m}/${y}`;
      break;
    case "mdy":
      out = `${m}/${day}/${y}`;
      break;
    case "ymd":
      out = `${y}/${m}/${day}`;
      break;
    case "month":
      out = dtf({ month: "short", year: "numeric" }).format(d);
      break;
    case "relative": {
      if (!relativeIn) {
        out = dtf({ day: "numeric", month: "short", year: "numeric" }).format(d);
        break;
      }
      const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: relativeIn }).format(now)); // en-CA: YYYY-MM-DD
      const diff = Math.round((Date.UTC(+y, +m - 1, +day) - today) / 86_400_000);
      out = Math.abs(diff) <= 7 ? new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(diff, "day") : dtf({ day: "numeric", month: "short", year: "numeric" }).format(d);
      out = out[0].toUpperCase() + out.slice(1);
      break;
    }
    default:
      out = dtf({ day: "numeric", month: "short", year: "numeric" }).format(d);
  }
  if (s.length > 10 && cfg.time !== "none") out += " " + dtf({ hour: "numeric", minute: "2-digit", hour12: cfg.time === "12h" }).format(d).toUpperCase();
  return out;
}
/** A date value as text in the column's format. The relative words need `relativeIn` (PropCtx); "now" drives them. */
export function formatDate(v: unknown, cfg: Partial<NonNullable<PropConfig["date"]>> = {}, now = new Date(), relativeIn?: string): string {
  const p = parseDate(v);
  if (!p) return "";
  const c = { ...DATE_DEFAULT, ...cfg };
  return p.end ? `${formatPoint(p.start, c, now, relativeIn)} → ${formatPoint(p.end, c, now, relativeIn)}` : formatPoint(p.start, c, now, relativeIn);
}
/** created_time and edited_time: an ISO timestamp (a real instant) shown in `timeZone`. */
export function formatTimestamp(v: unknown, cfg: Partial<NonNullable<PropConfig["date"]>> = {}, timeZone = TIME_ZONE, relativeIn?: string): string {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) return "";
  const d = new Date(v);
  const c = { ...DATE_DEFAULT, ...cfg, time: cfg.time && cfg.time !== "none" ? cfg.time : "12h" };
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return formatPoint(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`, c, new Date(), relativeIn);
}
/** The default zone when a caller has none (the workspace default, 7.8). */
export const TIME_ZONE = "Asia/Kolkata";

/* ---------- registry ---------- */

const TEXT_OPS = ["is", "is_not", "contains", "not_contains", "starts_with", "ends_with", "empty", "not_empty"] as const;
const NUMBER_OPS = ["eq", "neq", "gt", "lt", "gte", "lte", "empty", "not_empty"] as const;
const SELECT_OPS = ["is", "is_not", "empty", "not_empty"] as const;
const LIST_OPS = ["contains", "not_contains", "empty", "not_empty"] as const;
const DATE_OPS = ["is", "before", "after", "on_or_before", "on_or_after", "between", "relative", "empty", "not_empty"] as const;
const CHECK_OPS = ["checked", "unchecked"] as const;
export type PropOp = (typeof TEXT_OPS | typeof NUMBER_OPS | typeof LIST_OPS | typeof DATE_OPS | typeof CHECK_OPS)[number] | "group_is" | "group_is_not";

const COUNTS: CalcFn[] = ["count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty"];
const NUM_CALCS: CalcFn[] = [...COUNTS, "sum", "average", "median", "min", "max", "range"];
const DATE_CALCS: CalcFn[] = [...COUNTS, "earliest", "latest", "date_range"];
const CHECK_CALCS: CalcFn[] = ["count_all", "checked", "unchecked", "percent_checked", "percent_unchecked"];

export type PropDef = {
  label: string;
  group: "basic" | "advanced" | "auto" | "more";
  /** False when the value is computed or comes from the row itself: clean refuses it. */
  editable: boolean;
  /** Validates the whole config for this type; unknown keys are dropped. */
  configSchema: z.ZodType<PropConfig>;
  valueSchema: z.ZodType;
  /** Trust boundary: the value to store, or null to clear it. Throws on a value that can't belong to the column. */
  clean(prop: AnyProp, v: unknown): unknown;
  read(row: AnyRow, prop: AnyProp): unknown;
  text(prop: AnyProp, v: unknown, ctx?: PropCtx): string;
  /** Both values non-empty; empties are sorted by the caller. */
  compare(prop: AnyProp, a: unknown, b: unknown): number;
  ops: readonly PropOp[];
  calcs: readonly CalcFn[];
  toFormula(prop: AnyProp, v: unknown, ctx?: PropCtx): FValue;
  csvOut(prop: AnyProp, v: unknown, ctx?: PropCtx): string;
  /** A CSV cell back to a value (still goes through clean). Null when it can't be read. */
  csvIn(prop: AnyProp, s: string): unknown;
  defaultWidth: number;
  convert: typeof convert;
  remapIds: typeof remapIds;
};

const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const optName = (p: AnyProp, id: unknown) => p.options.find((o) => o.id === id)?.name ?? "";
const optIdx = (p: AnyProp, v: unknown) => p.options.findIndex((o) => o.id === (Array.isArray(v) ? v[0] : v));
const names = (ids: string[], ctx?: PropCtx) => ids.map((id) => ctx?.people?.get(id)?.name ?? "").filter(Boolean).join(", ");
const textCompare = (a: unknown, b: unknown) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
const numCompare = (_: AnyProp, a: unknown, b: unknown) => (a as number) - (b as number);
const toDate = (v: unknown): FDate | null => {
  const d = parseDate(v);
  return d ? { start: d.start, ...(d.end ? { end: d.end } : {}), time: d.time } : null;
};
const tsDate = (v: unknown): FDate | null => (typeof v === "string" && v ? { start: v, time: true } : null);
const meta = (k: keyof RowMeta) => (row: AnyRow) => row.meta?.[k] ?? null;

function readOnlyClean(prop: AnyProp, v: unknown) {
  if (v === null || v === undefined || v === "") return null;
  throw new Error(`${prop.name || "That column"} is filled in automatically.`);
}

type Spec = Partial<PropDef> & Pick<PropDef, "label" | "group" | "valueSchema">;
function def(s: Spec): PropDef {
  const d: PropDef = {
    editable: true,
    configSchema: z.object({}) as z.ZodType<PropConfig>,
    clean(prop, v) {
      if (v === null || v === undefined || v === "") return null;
      if (!d.valueSchema.safeParse(v).success) throw new Error(`That isn't a valid ${d.label.toLowerCase()} value.`);
      return v;
    },
    read: (row, prop) => row.props[prop.id] ?? null,
    text: (_, v) => (v === null || v === undefined ? "" : String(v)),
    compare: (_, a, b) => textCompare(a, b),
    ops: TEXT_OPS,
    calcs: COUNTS,
    toFormula: (_, v) => (v ?? null) as FValue,
    csvOut: (p, v, ctx) => d.text(p, v, ctx),
    csvIn: (_, s) => s.trim() || null,
    defaultWidth: 200,
    convert,
    remapIds,
    ...s,
  };
  if (!d.editable && !s.clean) d.clean = readOnlyClean;
  return d;
}

const textLike = (label: string, valueSchema: z.ZodType, extra: Partial<Spec> = {}) =>
  def({ label, group: "basic", valueSchema, defaultWidth: 200, ...extra });

export const REGISTRY: Record<PropType, PropDef> = {
  title: def({
    label: "Title",
    group: "basic",
    valueSchema: z.string().max(500),
    clean: (_, v) => {
      if (v === null || v === undefined || v === "") return null;
      throw new Error("The title is the row's page name; rename the row instead.");
    },
    read: (row) => row.title || null,
    defaultWidth: 280,
  }),
  text: textLike("Text", z.string().max(10_000), {
    configSchema: z.object({ text: z.object({ multiline: z.boolean() }).optional() }) as z.ZodType<PropConfig>,
  }),
  url: textLike("URL", z.string().max(10_000).refine((s) => !/^(javascript|data|vbscript):/i.test(s.replace(/[\u0000-\u0020\u007f-\u009f]/g, "")), "That link type isn't allowed.")),
  email: textLike("Email", z.string().max(320).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/), { group: "advanced" }),
  phone: textLike("Phone", z.string().max(40).regex(/^\+?[\d\s().-]{3,40}$/).refine((s) => (s.match(/\d/g) ?? []).length >= 3), { group: "advanced" }),
  number: def({
    label: "Number",
    group: "basic",
    configSchema: z.object({ number: numberFormatSchema.optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.number().finite(),
    text: (p, v) => (typeof v === "number" ? formatNumber(v, p.config?.number) : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    csvOut: (_, v) => (typeof v === "number" ? String(v) : ""),
    csvIn: (_, s) => parseNumber(s),
    defaultWidth: 140,
  }),
  duration: def({
    label: "Duration",
    group: "advanced",
    valueSchema: z.number().finite().min(-1e7).max(1e7),
    text: (_, v) => (typeof v === "number" ? formatDuration(v) : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    csvIn: (_, s) => parseDuration(s),
    defaultWidth: 120,
  }),
  select: def({
    label: "Select",
    group: "basic",
    valueSchema: z.string(),
    clean: (p, v) => cleanOption(p, v),
    text: (p, v) => optName(p, v),
    compare: (p, a, b) => optIdx(p, a) - optIdx(p, b),
    ops: SELECT_OPS,
    csvIn: (p, s) => p.options.find((o) => o.name.toLowerCase() === s.trim().toLowerCase())?.id ?? null,
    defaultWidth: 160,
  }),
  status: def({
    label: "Status",
    group: "basic",
    valueSchema: z.string(),
    clean: (p, v) => cleanOption(p, v),
    text: (p, v) => optName(p, v),
    compare: (p, a, b) => optIdx(p, a) - optIdx(p, b),
    ops: [...SELECT_OPS, "group_is", "group_is_not"],
    calcs: [...COUNTS, "percent_checked"],
    csvIn: (p, s) => p.options.find((o) => o.name.toLowerCase() === s.trim().toLowerCase())?.id ?? null,
    defaultWidth: 160,
  }),
  multi_select: def({
    label: "Multi-select",
    group: "basic",
    valueSchema: z.array(z.string()).max(200),
    clean(p, v) {
      if (v === null || v === undefined || v === "") return null;
      const ids = new Set(p.options.map((o) => o.id));
      const a = strArr(v);
      if (!Array.isArray(v) || a.length !== v.length || a.some((x) => !ids.has(x))) throw new Error("That isn't a valid multi-select value.");
      return a.length ? [...new Set(a)] : null;
    },
    text: (p, v) => strArr(v).map((id) => optName(p, id)).filter(Boolean).join(", "),
    compare: (p, a, b) => optIdx(p, a) - optIdx(p, b),
    ops: LIST_OPS,
    toFormula: (p, v) => strArr(v).map((id) => optName(p, id)).filter(Boolean),
    csvIn: (p, s) => {
      const ids = s.split(",").map((n) => p.options.find((o) => o.name.toLowerCase() === n.trim().toLowerCase())?.id).filter((x): x is string => Boolean(x));
      return ids.length ? ids : null;
    },
  }),
  person: def({
    label: "Person",
    group: "basic",
    configSchema: z.object({ person: z.object({ limit: z.literal(1).nullable() }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.array(z.string().max(64)).max(100),
    clean(p, v) {
      if (v === null || v === undefined || v === "") return null;
      const a = strArr(v);
      if (!Array.isArray(v) || a.length !== v.length || a.length > 100) throw new Error("That isn't a valid person value.");
      const out = [...new Set(a)];
      if (p.config?.person?.limit === 1 && out.length > 1) throw new Error(`${p.name || "This column"} takes one person.`);
      return out.length ? out : null;
    },
    text: (_, v, ctx) => names(strArr(v), ctx),
    ops: LIST_OPS,
    toFormula: (_, v, ctx) => strArr(v).map((id) => ({ id, name: ctx?.people?.get(id)?.name ?? "", ...(ctx?.people?.get(id)?.email ? { email: ctx.people.get(id)!.email } : {}) })),
    csvIn: () => null, // ponytail: people by name on import comes with CSV import (later)
  }),
  date: def({
    label: "Date",
    group: "basic",
    configSchema: z.object({ date: dateSchema.optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.string().refine((s) => parseDate(s) !== null),
    text: (p, v, ctx) => formatDate(v, dateConfig(p), ctx?.now, ctx?.relativeIn),
    compare: (_, a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0),
    ops: DATE_OPS,
    calcs: DATE_CALCS,
    toFormula: (_, v) => toDate(v),
    csvOut: (_, v) => (typeof v === "string" ? v : ""),
    csvIn: (_, s) => (parseDate(s.trim()) ? s.trim() : null),
    defaultWidth: 160,
  }),
  files: def({
    label: "Files & media",
    group: "advanced",
    configSchema: z.object({ files: z.object({ max: z.number().int().min(1).max(100) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.array(z.union([z.object({ name: z.string().min(1).max(255), url: z.string().max(2000).regex(/^(\/api\/files\/[0-9a-f-]{36}|https:\/\/\S+)$/) }), z.object({ name: z.string().min(1).max(255), type: z.literal("drive"), linkId: z.string().uuid() })])).max(100),
    clean(p, v) {
      if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return null;
      const r = REGISTRY.files.valueSchema.safeParse(v);
      if (!r.success) throw new Error("That isn't a valid file.");
      const list = r.data as FileValue[];
      const max = p.config?.files?.max ?? 100;
      if (list.length > max) throw new Error(max === 1 ? `${p.name || "This column"} takes one file.` : `${p.name || "This column"} takes up to ${max} files.`);
      return list.map((f) => (isDriveFile(f) ? { name: f.name, type: "drive" as const, linkId: f.linkId } : { name: f.name, url: f.url }));
    },
    text: (_, v) => (Array.isArray(v) ? (v as FileValue[]).map((f) => f.name).join(", ") : ""),
    ops: LIST_OPS,
    toFormula: (_, v) => (Array.isArray(v) ? (v as FileValue[]).map((f) => f.name) : []),
    csvOut: (_, v) => (Array.isArray(v) ? (v as FileValue[]).map((f) => (isDriveFile(f) ? f.name : f.url)).join(", ") : ""), // a Drive file exports by name only: its link is not the reader's to open
    csvIn: () => null,
  }),
  checkbox: def({
    label: "Checkbox",
    group: "basic",
    valueSchema: z.boolean(),
    clean(_, v) {
      if (v === null || v === undefined || v === "") return null;
      if (typeof v !== "boolean") throw new Error("That isn't a valid checkbox value.");
      return v || null;
    },
    text: (_, v) => (v === true ? "Yes" : ""),
    compare: (_, a, b) => Number(a === true) - Number(b === true),
    ops: CHECK_OPS,
    calcs: CHECK_CALCS,
    toFormula: (_, v) => v === true,
    csvOut: (_, v) => (v === true ? "true" : "false"),
    csvIn: (_, s) => /^(true|yes|y|x|1|done|checked)$/i.test(s.trim()),
    defaultWidth: 100,
  }),
  formula: def({
    label: "Formula",
    group: "advanced",
    editable: false,
    configSchema: z.object({ formula: formulaSchema.optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, prop) => row.computed?.[prop.id] ?? null,
    text: (p, v, ctx) => computedText(p, v, ctx),
    compare: (_, a, b) => (typeof a === "number" && typeof b === "number" ? a - b : textCompare(a, b)),
    toFormula: (_, v) => (v ?? null) as FValue,
    defaultWidth: 160,
  }),
  relation: def({
    label: "Relation",
    group: "advanced",
    editable: false,
    configSchema: z.object({ relation: z.object({ databaseId: z.uuid(), pairedPropId: z.string().max(64).nullable(), limit: z.literal(1).nullable(), parentItem: z.boolean().optional(), blockedBy: z.boolean().optional(), pairedName: z.string().trim().max(60).optional(), pairedLimit: z.literal(1).nullable().optional() }).optional(), links: z.object({ kinds: z.array(z.enum(["page", "table", "row", "dashboard", "meeting", "teamspace", "person"])).min(1).max(7) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, prop) => (Array.isArray(row.props?.[prop.id]) ? row.props[prop.id] : []),
    text: (_, v) =>
      Array.isArray(v)
        ? v
            .map((x) => {
              if (typeof x === "string") return x;
              const r = x as { title?: string; restricted?: boolean } | null;
              return r?.restricted ? "Restricted row" : r?.title || "Untitled";
            })
            .filter(Boolean)
            .join(", ")
        : "",
    ops: LIST_OPS,
    toFormula: (_, v) => (Array.isArray(v) ? v : null) as FValue,
    defaultWidth: 200,
  }),
  rollup: def({
    label: "Rollup",
    group: "advanced",
    editable: false,
    configSchema: z.object({
      rollup: z.object({ relationPropId: z.string().max(64), targetPropId: z.string().max(64), fn: z.enum(CALC_FNS), filter: z.unknown().optional(), format: numberFormatSchema.optional(), targetType: z.enum(ALL_TYPES).optional(), paused: z.boolean().optional(), gone: z.record(z.string(), z.string()).optional() }).optional(),
    }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, prop) => row.computed?.[prop.id] ?? null,
    text: (p, v, ctx) => computedText(p, v, ctx),
    compare: (_, a, b) => (typeof a === "number" && typeof b === "number" ? a - b : textCompare(a, b)),
    toFormula: (_, v) => (v ?? null) as FValue,
    defaultWidth: 160,
  }),
  subtable: def({
    label: "Sub-table",
    group: "advanced",
    editable: false, // the cell opens the row's own table (server/subtable.ts); its value is the item count, read into row.computed
    configSchema: z.object({ subtable: z.object({ template: z.string().max(40) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, prop) => {
      const v = row.computed?.[prop.id] as { n?: unknown } | null | undefined;
      return typeof v?.n === "number" ? v.n : null;
    },
    text: (_, v) => (typeof v === "number" ? `${v} item${v === 1 ? "" : "s"}` : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (_, v) => (typeof v === "number" ? v : null),
    csvOut: (_, v) => (typeof v === "number" ? String(v) : ""),
    defaultWidth: 150,
  }),
  /* ---- the "more" types (src/lib/props/more.ts) ---- */
  rating: def({
    label: "Rating",
    group: "more",
    configSchema: z.object({ rating: z.object({ max: z.number().int().min(1).max(10), icon: z.enum(RATING_ICONS) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.number().int().min(1).max(10),
    clean: (p, v) => cleanRating(ratingConfig(p.config).max, v),
    text: (p, v) => ratingText(ratingConfig(p.config).max, v),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (_, v) => (typeof v === "number" ? v : null),
    csvOut: (_, v) => (typeof v === "number" ? String(v) : ""),
    csvIn: (p, s) => {
      const n = /^[★⭐]+$/u.test(s.trim()) ? [...s.trim()].length : Number(s.trim().split("/")[0]);
      try {
        return Number.isInteger(n) && n > 0 ? cleanRating(ratingConfig(p.config).max, n) : null;
      } catch {
        return null;
      }
    },
    defaultWidth: 140,
  }),
  progress: def({
    label: "Progress",
    group: "more",
    configSchema: z.object({ progress: z.object({ display: z.enum(["bar", "ring"]), source: z.string().max(64).optional() }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.number().min(0).max(100),
    clean(p, v) {
      if (progressConfig(p.config).source && v !== null && v !== undefined && v !== "") throw new Error(`${p.name || "This column"} is worked out from another column.`);
      return cleanProgress(v);
    },
    read: (row, p) => progressOf(row, p.id, progressConfig(p.config)),
    text: (_, v) => (typeof v === "number" ? `${v}%` : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (_, v) => (typeof v === "number" ? v : null),
    csvOut: (_, v) => (typeof v === "number" ? String(v) : ""),
    csvIn: (_, s) => {
      const n = parseNumber(s.replace("%", ""));
      return n !== null && n >= 0 && n <= 100 ? n : null;
    },
    defaultWidth: 160,
  }),
  currency: def({
    label: "Currency",
    group: "more",
    configSchema: z.object({ currency: z.object({ code: z.string().regex(/^[A-Z]{3}$/), perCell: z.boolean(), decimals: z.number().int().min(0).max(6).nullable().optional(), grouping: z.enum(["indian", "international", "none"]).optional() }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.union([z.number().finite(), z.object({ a: z.number().finite(), c: z.string().regex(/^[A-Z]{3}$/) })]),
    clean: (p, v) => cleanCurrency(currencyConfig(p.config), v),
    text: (p, v) => currencyText(currencyConfig(p.config), v),
    compare: (p, a, b) => (currencyParts(currencyConfig(p.config), a)?.amount ?? 0) - (currencyParts(currencyConfig(p.config), b)?.amount ?? 0),
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (p, v) => currencyParts(currencyConfig(p.config), v)?.amount ?? null,
    csvOut: (p, v) => {
      const x = currencyParts(currencyConfig(p.config), v);
      return x ? (currencyConfig(p.config).perCell ? `${x.amount} ${x.code}` : String(x.amount)) : "";
    },
    csvIn: (p, s) => {
      const x = parseCurrency(currencyConfig(p.config), s);
      return x ? (currencyConfig(p.config).perCell ? { a: x.amount, c: x.code } : x.amount) : null;
    },
    defaultWidth: 150,
  }),
  time: def({
    label: "Time",
    group: "more",
    configSchema: z.object({ time: z.object({ hour12: z.boolean() }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.string().refine(isTime),
    clean(p, v) {
      if (v === null || v === undefined || v === "") return null;
      const t = typeof v === "string" ? parseTime(v) : null;
      if (!t) throw new Error("That isn't a time of day, like 9:30 AM or 21:30.");
      return t;
    },
    text: (p, v) => formatTime(v, p.config?.time?.hour12 ?? true),
    compare: (_, a, b) => textCompare(a, b),
    csvOut: (_, v) => (isTime(v) ? v : ""),
    csvIn: (_, s) => parseTime(s),
    defaultWidth: 120,
  }),
  place: def({
    label: "Place",
    group: "more",
    valueSchema: z.object({ address: z.string().max(500), lat: z.number().optional(), lng: z.number().optional() }),
    clean: (_, v) => cleanPlace(v),
    text: (_, v) => placeText(v),
    compare: (_, a, b) => textCompare(placeText(a), placeText(b)),
    toFormula: (_, v) => placeText(v) || null,
    csvOut: (_, v) => placeCsv(v),
    csvIn: (_, s) => placeFromCsv(s),
    defaultWidth: 220,
  }),
  verification: def({
    label: "Verification",
    group: "more",
    configSchema: z.object({ verification: z.object({ expiryDays: z.number().int().min(1).max(3650).nullable() }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.object({ by: z.string(), at: z.string(), owner: z.string().optional() }),
    clean: (_, v) => actorClean(v, cleanVerification),
    text: (p, v, ctx) => {
      const s = verifyState(verificationConfig(p.config), v, ctx?.now);
      const who = ctx?.people?.get((v as { by?: string } | null)?.by ?? "")?.name;
      return s === "unverified" ? "Unverified" : `${s === "expired" ? "Expired" : "Verified"}${who ? ` by ${who}` : ""}`;
    },
    compare: (p, a, b) => ["unverified", "verified", "expired"].indexOf(verifyState(verificationConfig(p.config), a)) - ["unverified", "verified", "expired"].indexOf(verifyState(verificationConfig(p.config), b)),
    ops: SELECT_OPS,
    toFormula: (p, v) => ({ unverified: "Unverified", verified: "Verified", expired: "Expired" })[verifyState(verificationConfig(p.config), v)],
    csvOut: (p, v) => ({ unverified: "Unverified", verified: "Verified", expired: "Expired" })[verifyState(verificationConfig(p.config), v)],
    csvIn: () => null, // who verified, and when, can't come from a file
    defaultWidth: 180,
  }),
  approval: def({
    label: "Approval",
    group: "more",
    configSchema: z.object({ approval: z.object({ approvers: z.array(z.string().max(64)).max(50) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.object({ state: z.enum(["approved", "rejected", "changes"]), by: z.string(), at: z.string(), comment: z.string().optional() }),
    clean: (_, v) => actorClean(v, cleanApproval),
    text: (_, v, ctx) => {
      const s = approvalState(v);
      const who = ctx?.people?.get((v as { by?: string } | null)?.by ?? "")?.name;
      return `${STATE_OPTIONS.approval!.find((o) => o.id === s)!.name}${who && s !== "pending" ? ` by ${who}` : ""}`;
    },
    compare: (_, a, b) => ["pending", "approved", "rejected", "changes"].indexOf(approvalState(a)) - ["pending", "approved", "rejected", "changes"].indexOf(approvalState(b)),
    ops: SELECT_OPS,
    toFormula: (_, v) => STATE_OPTIONS.approval!.find((o) => o.id === approvalState(v))!.name,
    csvOut: (_, v) => STATE_OPTIONS.approval!.find((o) => o.id === approvalState(v))!.name,
    csvIn: () => null, // a decision needs its approver
    defaultWidth: 180,
  }),
  sla: def({
    label: "Age / SLA",
    group: "more",
    editable: false, // worked out from a date column (or the row's creation) and now
    configSchema: z.object({ sla: z.object({ from: z.string().max(64), targetMinutes: z.number().int().min(1).max(5_256_000), riskPct: z.number().int().min(1).max(99) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, p) => slaElapsed(row, slaConfig(p.config)),
    text: (p, v) => slaText(slaConfig(p.config), typeof v === "number" ? v : null),
    compare: numCompare,
    ops: SELECT_OPS,
    toFormula: (_, v) => (typeof v === "number" ? v : null),
    csvOut: (p, v) => slaText(slaConfig(p.config), typeof v === "number" ? v : null),
    defaultWidth: 200,
  }),
  status_history: def({
    label: "Status history",
    group: "more",
    editable: false, // the server fills it from status_transitions (server/more-types.ts)
    configSchema: z.object({ statusHistory: z.object({ statusPropId: z.string().max(64) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    read: (row, p) => historyMinutes(historyOfRow(row, p.id)),
    text: (_, v) => (typeof v === "number" ? spanText(v) : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (_, v) => (typeof v === "number" ? v : null),
    csvOut: (_, v) => (typeof v === "number" ? String(v) : ""),
    defaultWidth: 240,
  }),
  color: def({
    label: "Color",
    group: "more",
    valueSchema: z.string().regex(/^#[0-9a-f]{6}$/),
    clean: (_, v) => cleanHex(v),
    csvIn: (_, s) => {
      try {
        return cleanHex(s);
      } catch {
        return null;
      }
    },
    defaultWidth: 130,
  }),
  icon: def({
    label: "Icon",
    group: "more",
    valueSchema: z.string().max(16),
    clean: (_, v) => cleanIcon(v),
    csvIn: (_, s) => {
      try {
        return cleanIcon(s);
      } catch {
        return null;
      }
    },
    defaultWidth: 100,
  }),
  barcode: def({
    label: "Barcode / QR",
    group: "more",
    configSchema: z.object({ barcode: z.object({ format: z.enum(BARCODE_FORMATS) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.string().max(400),
    clean: (p, v) => cleanBarcode(barcodeConfig(p.config), v),
    csvIn: (p, s) => {
      try {
        return cleanBarcode(barcodeConfig(p.config), s);
      } catch {
        return null;
      }
    },
    defaultWidth: 180,
  }),
  signature: def({
    label: "Signature",
    group: "more",
    valueSchema: z.object({ url: z.string(), name: z.string(), by: z.string(), at: z.string() }),
    clean: (_, v) => actorClean(v, cleanSignature),
    text: (_, v, ctx) => (v ? `Signed${ctx?.people?.get((v as { by?: string }).by ?? "")?.name ? ` by ${ctx.people.get((v as { by: string }).by)!.name}` : ""}` : ""),
    compare: (_, a, b) => textCompare((a as { at: string }).at, (b as { at: string }).at),
    ops: ["empty", "not_empty"],
    toFormula: (_, v) => (v ? "Signed" : null),
    csvOut: (_, v) => ((v as { url?: string } | null)?.url ?? ""),
    csvIn: () => null,
    defaultWidth: 180,
  }),
  vote: def({
    label: "Vote",
    group: "more",
    valueSchema: z.array(z.string().max(64)).max(5000),
    clean: (_, v) => actorClean(v, cleanVotes),
    text: (_, v) => (Array.isArray(v) ? String(v.length) : ""),
    compare: (_, a, b) => (a as string[]).length - (b as string[]).length,
    ops: NUMBER_OPS,
    calcs: NUM_CALCS,
    toFormula: (_, v) => (Array.isArray(v) ? v.length : null),
    csvOut: (_, v) => (Array.isArray(v) ? String(v.length) : ""),
    csvIn: () => null, // votes are people's own
    defaultWidth: 110,
  }),
  button: def({
    label: "Button",
    group: "advanced",
    editable: false, // Phase 4
    configSchema: z.object({ button: z.object({ label: z.string().max(100), actions: z.array(z.unknown()).max(20) }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.unknown(),
    ops: [],
    calcs: [],
  }),
  created_time: def({
    label: "Created time",
    group: "auto",
    editable: false,
    configSchema: z.object({ date: dateSchema.optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.string(),
    read: meta("createdAt"),
    text: (p, v, ctx) => formatTimestamp(v, p.config?.date, ctx?.timeZone, ctx?.relativeIn),
    ops: DATE_OPS,
    calcs: DATE_CALCS,
    toFormula: (_, v) => tsDate(v),
    csvOut: (_, v) => (typeof v === "string" ? v : ""),
    defaultWidth: 200,
  }),
  edited_time: def({
    label: "Last edited time",
    group: "auto",
    editable: false,
    configSchema: z.object({ date: dateSchema.optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.string(),
    read: meta("editedAt"),
    text: (p, v, ctx) => formatTimestamp(v, p.config?.date, ctx?.timeZone, ctx?.relativeIn),
    ops: DATE_OPS,
    calcs: DATE_CALCS,
    toFormula: (_, v) => tsDate(v),
    csvOut: (_, v) => (typeof v === "string" ? v : ""),
    defaultWidth: 200,
  }),
  created_by: def({
    label: "Created by",
    group: "auto",
    editable: false,
    valueSchema: z.string(),
    read: (row) => row.meta?.createdVia ?? row.meta?.createdBy ?? null,
    text: (_, v, ctx) => (typeof v === "string" ? (v.startsWith("Form: ") ? v : names([v], ctx)) : ""),
    ops: LIST_OPS,
    toFormula: (_, v, ctx) => (typeof v === "string" ? { id: v, name: v.startsWith("Form: ") ? v : (ctx?.people?.get(v)?.name ?? "") } : null),
    defaultWidth: 160,
  }),
  edited_by: def({
    label: "Last edited by",
    group: "auto",
    editable: false,
    valueSchema: z.string(),
    read: meta("editedBy"),
    text: (_, v, ctx) => (typeof v === "string" ? names([v], ctx) : ""),
    ops: LIST_OPS,
    toFormula: (_, v, ctx) => (typeof v === "string" ? { id: v, name: ctx?.people?.get(v)?.name ?? "" } : null),
    defaultWidth: 160,
  }),
  unique_id: def({
    label: "ID",
    group: "auto",
    editable: false,
    configSchema: z.object({ uniqueId: z.object({ prefix: z.string().regex(/^[A-Z0-9]{0,8}$/, "Use up to 8 capital letters or digits.") }).optional() }) as z.ZodType<PropConfig>,
    valueSchema: z.number().int(),
    read: meta("number"),
    text: (p, v) => (typeof v === "number" ? uniqueIdText(p.config?.uniqueId?.prefix, v) : ""),
    compare: numCompare,
    ops: NUMBER_OPS,
    toFormula: (p, v) => (typeof v === "number" ? uniqueIdText(p.config?.uniqueId?.prefix, v) : null),
    defaultWidth: 100,
  }),
};

/** "PAY-7", or "7" with no prefix. */
export const uniqueIdText = (prefix: string | undefined, n: number) => (prefix ? `${prefix}-${n}` : String(n));

function cleanOption(p: AnyProp, v: unknown) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !p.options.some((o) => o.id === v)) throw new Error(`That isn't a valid ${REGISTRY[p.type].label.toLowerCase()} value.`);
  return v;
}

/** Rollup functions whose result is in the target's unit (counts and percentages aren't). */
const SAME_UNIT = new Set<CalcFn>(["sum", "average", "median", "min", "max", "range", "show_original", "show_unique"]);
/** Whether a column's numbers are minutes to show as hh:mm: a duration, or a rollup of one that keeps its unit. */
export const isDurationValued = (p: Pick<AnyProp, "type" | "config">): boolean =>
  p.type === "duration" || (p.type === "rollup" && p.config?.rollup?.targetType === "duration" && SAME_UNIT.has(p.config.rollup.fn));

/** A formula or rollup result as text: numbers in the column's format, dates in the date format, lists joined. */
function computedText(p: AnyProp, v: unknown, ctx?: PropCtx): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return isDurationValued(p) ? formatDuration(v) : formatNumber(v, numberFormatOf(p));
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => computedText(p, x, ctx)).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.error === "string") return "";
    if (typeof o.start === "string") return formatDate(joinDate(o.start, o.end as string | undefined), dateConfig(p), ctx?.now, ctx?.relativeIn);
    if (typeof o.name === "string") return o.name;
    if (o.type === "rich") return toText(v as FValue1B); // formula style() runs
  }
  return "";
}

/* ---------- helpers callers use most ---------- */

export const valueOf = (row: AnyRow, prop: AnyProp) => REGISTRY[prop.type].read(row, prop);
export const textOf = (prop: AnyProp, v: unknown, ctx?: PropCtx) => (v === null || v === undefined ? "" : REGISTRY[prop.type].text(prop, v, ctx));
export const cleanValue = (prop: AnyProp, v: unknown) => REGISTRY[prop.type].clean(prop, v);
/** Validates a config sent for a column of this type. Throws a ZodError on bad input. */
export const parseConfig = (type: PropType, raw: unknown): PropConfig => {
  const c = REGISTRY[type].configSchema.parse(raw ?? {});
  const icon = (raw as { icon?: unknown } | null)?.icon; // every type can carry a label icon
  return typeof icon === "string" && isIconEmojiValue(icon) ? { ...c, icon } : c;
};
const DATE_TYPES = new Set<string>(["date", "created_time", "edited_time"]);
/** Rollups say Min/Max for dates too; rollups saved as earliest/latest read as min/max. */
export const rollupFn = (fn: CalcFn): CalcFn => (fn === "earliest" ? "min" : fn === "latest" ? "max" : fn);
/** The calculation to run on a date column for a rollup's min/max (earliest/latest underneath). */
export function rollupCalcFn(fn: CalcFn, target: AnyProp): CalcFn {
  const f = rollupFn(fn);
  return (f === "min" || f === "max") && DATE_TYPES.has(asTypeOf(target)) ? (f === "min" ? "earliest" : "latest") : f;
}
/** The result type a formula or rollup's values are filtered and totalled as. */
function asType(p: AnyProp): PropType {
  if (p.type === "rollup") {
    const fn = p.config?.rollup?.fn;
    if (fn === "earliest" || fn === "latest" || ((fn === "min" || fn === "max") && DATE_TYPES.has(p.config?.rollup?.targetType ?? ""))) return "date";
    if (fn === "show_original" || fn === "show_unique") return "multi_select";
    return "number";
  }
  const t = p.config?.formula?.type;
  return t === "number" ? "number" : t === "boolean" ? "checkbox" : t === "date" ? "date" : t === "person" ? "person" : t === "list" ? "multi_select" : p.type === "formula" ? "text" : p.type;
}
export const opsOf = (p: AnyProp) => REGISTRY[p.type === "formula" || p.type === "rollup" ? asType(p) : p.type].ops;
export const calcsOf = (p: AnyProp) => REGISTRY[p.type === "formula" || p.type === "rollup" ? asType(p) : p.type].calcs;
/**
 * TB-6 (2): what a rollup may calculate on a property. Every type can count (all rows, or filled cells); a number
 * (or a formula or rollup giving one) adds sum, average, min, max; a date adds min and max (earliest and latest dates); a checkbox its
 * checked counts. Text and status can only count (a status rollup narrows with its filter). Lists of values are always allowed.
 */
export function rollupFnsFor(target: AnyProp): CalcFn[] {
  const own = calcsOf(target).filter((f) => !(f === "percent_checked" && asTypeOf(target) !== "checkbox")).map(rollupFn);
  return [...new Set<CalcFn>(["count_all", "count_values", ...own, "show_original", "show_unique"])];
}
const asTypeOf = (p: AnyProp) => (p.type === "formula" || p.type === "rollup" ? asType(p) : p.type);

/**
 * Gives a config's property ids their new values (duplicate, templates). Formula ASTs, rollups, relations and
 * filters all hold ids as plain strings, and ids are UUIDs, so every string equal to an old id is replaced.
 */
export function remapIds(config: PropConfig, idMap: Map<string, string> | Record<string, string>): PropConfig {
  const get = (s: string) => (idMap instanceof Map ? idMap.get(s) : Object.hasOwn(idMap, s) ? idMap[s] : undefined);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return get(v) ?? v.replace(/\{([0-9a-f-]{36})\}/g, (m, id: string) => (get(id) ? `{${get(id)}}` : m)); // title templates hold ids in braces
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "text" ? x : walk(x)]));
    return v;
  };
  return walk(config) as PropConfig;
}

export type PersonRef = { id: string; name: string; email: string };

/** The one person a piece of text names: their e-mail address, else their name when exactly one person has it. */
export function matchPerson(text: string, people: PersonRef[]): string | null {
  const t = text.trim().toLowerCase();
  const byMail = people.filter((p) => p.email.toLowerCase() === t);
  const hit = byMail.length ? byMail : people.filter((p) => p.name.trim().toLowerCase() === t);
  return t && hit.length === 1 ? hit[0].id : null;
}

/** TB-13 "Convert formula to value": a formula's or rollup's current results, kept as values of the new type. */
function freeze(prop: AnyProp, to: PropType, values: unknown[], ctx: { people?: PersonRef[] }): { options: PropOption[]; values: unknown[] } {
  const shown = values.map((v) => computedText(prop, v) || null);
  const out = convert({ ...prop, type: "text", options: [], config: {} } as AnyProp, to, shown, ctx);
  const typed = values.map((v, i) => {
    if (typeof v === "number" && (to === "number" || to === "duration")) return v;
    if (typeof v === "boolean" && to === "checkbox") return v || null;
    const o = v as { start?: unknown; end?: unknown } | null;
    if (to === "date" && typeof o?.start === "string") return joinDate(o.start, o.end as string | undefined);
    if (to === "person") {
      const ids = [v].flat().map((x) => (x as { id?: string } | null)?.id).filter((id): id is string => Boolean(id && ctx.people?.some((p) => p.id === id)));
      if (ids.length) return [...new Set(ids)];
    }
    return out.values[i];
  });
  return { options: out.options, values: typed };
}

/**
 * Converts a column to another type. Returns the new options and each row's new value (same order as `values`).
 * Text becomes numbers where it parses and is dropped where it doesn't; a select becomes a one-item multi-select;
 * text becomes select options by name. Computed and automatic types keep no values.
 */
export function convert(prop: AnyProp, to: PropType, values: unknown[], ctx: { people?: PersonRef[] } = {}): { options: PropOption[]; values: unknown[] } {
  const from = prop.type;
  if (from === to) return { options: prop.options, values };
  if (from === "formula" || from === "rollup") return freeze(prop, to, values, ctx);
  const fromOpts = hasOptions(from);
  let options: PropOption[] = hasOptions(to) && fromOpts ? prop.options : to in STATE_OPTIONS ? defaultOptions(to) : [];
  const optionFor = (name: string) => {
    const n = name.trim();
    if (!n) return null;
    let o = options.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (!o) {
      o = { id: `opt-${options.length + 1}-${Math.random().toString(36).slice(2, 7)}`, name: n.slice(0, 100), color: nextColor(options) };
      options = [...options, o];
    }
    return o.id;
  };
  // Plain text of the old value: numbers as typed, not in their display format.
  const raw = (v: unknown) => (from === "number" || from === "duration" ? (from === "duration" ? formatDuration(v as number) : String(v)) : textOf(prop, v));
  const textIs = (schema: z.ZodType, v: unknown) => {
    const s = raw(v).trim();
    return s && schema.safeParse(s).success ? s : null;
  };

  const out = values.map((v): unknown => {
    if (v === null || v === undefined) return null;
    switch (to) {
      case "text":
      case "url":
        return raw(v) || null;
      case "email":
      case "phone":
        return textIs(REGISTRY[to].valueSchema, v);
      case "number": {
        if (from === "number" || from === "duration") return v;
        if (from !== "text" && from !== "url") return null;
        const n = Number(String(v).trim().replace(/,/g, ""));
        return String(v).trim() && Number.isFinite(n) ? n : null;
      }
      case "duration":
        if (from === "number") return v;
        return from === "text" ? parseDuration(String(v)) : null;
      case "select":
      case "status":
        if (fromOpts) return from === "multi_select" ? (strArr(v)[0] ?? null) : v;
        return optionFor(raw(v));
      case "multi_select":
        if (fromOpts) return from === "multi_select" ? v : [v];
        {
          const ids = raw(v).split(",").map(optionFor).filter((x): x is string => Boolean(x));
          return ids.length ? [...new Set(ids)] : null;
        }
      case "person": {
        if (from === "person") return v;
        // TB-13: by e-mail, then by name. One part that matches nobody, or more than one, leaves the whole cell unmatched.
        const found = raw(v).split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => matchPerson(x, ctx.people ?? []));
        return found.length && found.every((x) => x !== null) ? [...new Set(found as string[])] : null;
      }
      case "date": {
        const s = raw(v).trim();
        return parseDate(s) ? s : null;
      }
      case "checkbox":
        if (from === "number") return v !== 0 || null;
        return /^(true|yes|y|x|1|done|checked)$/i.test(raw(v).trim()) || null;
      case "files":
        return from === "files" ? v : null;
      default:
        return null; // title, formula, relation, rollup, button, automatic types
    }
  });
  return { options, values: out };
}
