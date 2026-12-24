/*
 * Formula values, static types and the function table (name → params, return type, impl, one-line help).
 *
 * Values are plain JSON so a result can be stored in pages.computed as-is:
 *   number | string | boolean | null (empty) | FValue[] | date | rich text | person | page.
 * Dates are wall-clock ISO strings in the workspace time zone ("2026-12-01" or "2026-12-01T09:30:00");
 * internally they become Date.UTC milliseconds, so every date part reads with getUTC*.
 */

export type FDate = { type: "date"; start: string; end?: string; time: boolean };
export type Run = { text: string; style?: string[]; link?: string };
export type FRich = { type: "rich"; runs: Run[] };
export type FPerson = { type: "person"; id: string; name: string; email: string };
export type FPage = { type: "page"; id: string; title: string };
export type FValue = null | number | string | boolean | FDate | FRich | FPerson | FPage | FValue[];
export type FResult = FValue | { error: string };

/* ---------- static types ---------- */

export type Kind = "number" | "text" | "boolean" | "date" | "person" | "page" | "empty" | "any";
export type T = { k: Kind; rel?: string } | { k: "list"; of: T };
export const N: T = { k: "number" }, S: T = { k: "text" }, B: T = { k: "boolean" }, D: T = { k: "date" };
export const ANY: T = { k: "any" }, EMPTY: T = { k: "empty" };
export const P: T = { k: "person" }, PG: T = { k: "page" };
export const list = (of: T): T => ({ k: "list", of });
const TYPE_NAME: Record<string, string> = { number: "a number", text: "text", boolean: "yes/no", date: "a date", person: "a person", page: "a page", list: "a list", any: "a value", empty: "empty" };
/** A type as messages say it: "{Due} is a date". */
export const typeName = (t: T): string => TYPE_NAME[t.k];

/** The type both of two branches have; null when they can't meet (number vs text). */
export function unify(a: T, b: T): T | null {
  if (a.k === "empty") return b;
  if (b.k === "empty") return a;
  if (a.k === "any" || b.k === "any") return ANY;
  if (a.k === "list" && b.k === "list") return list(unify(a.of, b.of) ?? ANY);
  return a.k === b.k ? a : null;
}

/* ---------- runtime errors and helpers ---------- */

export class FRuntime extends Error {}
export const fail = (msg: string): never => {
  throw new FRuntime(msg);
};

export const LIST_CAP = 500;
export const TEXT_CAP = 10_000;
const cap = <V>(a: V[]): V[] => (a.length > LIST_CAP ? a.slice(0, LIST_CAP) : a);

type Obj = FDate | FRich | FPerson | FPage;
const isObj = (v: FValue): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
export const isDate = (v: FValue): v is FDate => isObj(v) && v.type === "date";
export const isRich = (v: FValue): v is FRich => isObj(v) && v.type === "rich";
export const isText = (v: FValue): v is string | FRich => typeof v === "string" || isRich(v);

export function kindOf(v: FValue): string {
  if (v === null) return "empty";
  if (Array.isArray(v)) return "list";
  if (typeof v === "object") return v.type === "rich" ? "text" : v.type;
  return typeof v === "string" ? "text" : typeof v;
}

/* dates */
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;
export function ms(iso: string): number {
  const m = ISO.exec(iso);
  if (!m) return fail(`"${iso}" isn't a date.`);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
}
export function iso(t: number, time: boolean): string {
  const d = new Date(t);
  if (!Number.isFinite(t) || d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999) return fail("That date is out of range.");
  return d.toISOString().slice(0, time ? 19 : 10);
}
export const mkDate = (start: number, time: boolean, end?: number): FDate =>
  end === undefined ? { type: "date", start: iso(start, time), time } : { type: "date", start: iso(start, time), end: iso(end, time), time };
const DAY = 864e5;

const fmtCache = new Map<string, Intl.DateTimeFormat>();
const offCache = new Map<string, number>();
/** Milliseconds to add to an epoch instant to get wall-clock time in `tz`. */
export function tzOffset(tz: string, epoch: number): number {
  const key = `${tz}|${Math.floor(epoch / 36e5)}`;
  const hit = offCache.get(key);
  if (hit !== undefined) return hit;
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    fmtCache.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(epoch)).map((x) => [x.type, x.value]));
  const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - (epoch - (((epoch % 1000) + 1000) % 1000));
  if (offCache.size > 2000) offCache.clear();
  offCache.set(key, off);
  return off;
}

const UNITS: Record<string, string> = {};
for (const u of ["year", "quarter", "month", "week", "day", "hour", "minute", "second", "millisecond"]) UNITS[u] = UNITS[`${u}s`] = u;
const unitOf = (u: FValue) => UNITS[String(u ?? "").toLowerCase()] ?? fail(`"${String(u)}" isn't a date unit. Use years, quarters, months, weeks, days, hours, minutes, seconds or milliseconds.`);

function addMonths(t: number, n: number): number {
  const d = new Date(t);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}
const FIXED: Record<string, number> = { week: 7 * DAY, day: DAY, hour: 36e5, minute: 6e4, second: 1e3, millisecond: 1 };
function addUnit(t: number, n: number, unit: string): number {
  if (unit === "year") return addMonths(t, n * 12);
  if (unit === "quarter") return addMonths(t, n * 3);
  if (unit === "month") return addMonths(t, n);
  return t + n * FIXED[unit];
}
function monthsBetween(a: number, b: number): number {
  const da = new Date(a), db = new Date(b);
  let m = (da.getUTCFullYear() - db.getUTCFullYear()) * 12 + (da.getUTCMonth() - db.getUTCMonth());
  if (m > 0 && addMonths(b, m) > a) m--;
  if (m < 0 && addMonths(b, m) < a) m++;
  return m;
}
function isoWeek(t: number): number {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); // Thursday of this week
  const jan4 = Date.UTC(d.getUTCFullYear(), 0, 4);
  return 1 + Math.round((d.getTime() - jan4) / DAY / 7 - 3 / 7 + ((new Date(jan4).getUTCDay() + 6) % 7) / 7);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad2 = (n: number) => String(n).padStart(2, "0");
export function formatDate(t: number, f: string): string {
  const d = new Date(t);
  const Y = d.getUTCFullYear(), M = d.getUTCMonth(), Dd = d.getUTCDate(), H = d.getUTCHours(), mi = d.getUTCMinutes(), wd = d.getUTCDay();
  const h12 = H % 12 || 12;
  const ord = (n: number) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
  return f.replace(/\[([^\]]*)]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A|a/g, (tok, lit) => {
    if (lit !== undefined) return lit;
    switch (tok) {
      case "YYYY": return String(Y);
      case "YY": return pad2(Y % 100);
      case "MMMM": return MONTHS[M];
      case "MMM": return MONTHS[M].slice(0, 3);
      case "MM": return pad2(M + 1);
      case "M": return String(M + 1);
      case "Do": return ord(Dd);
      case "DD": return pad2(Dd);
      case "D": return String(Dd);
      case "dddd": return DAYS[wd];
      case "ddd": return DAYS[wd].slice(0, 3);
      case "HH": return pad2(H);
      case "H": return String(H);
      case "hh": return pad2(h12);
      case "h": return String(h12);
      case "mm": return pad2(mi);
      case "ss": return pad2(d.getUTCSeconds());
      case "A": return H < 12 ? "AM" : "PM";
      default: return H < 12 ? "am" : "pm";
    }
  });
}
const dateText = (v: FDate): string => {
  const one = (s: string) => formatDate(ms(s), v.time ? "MMMM D, YYYY h:mm A" : "MMMM D, YYYY");
  return v.end ? `${one(v.start)} → ${one(v.end)}` : one(v.start);
};

/* text */
export function toText(v: FValue): string {
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(15)));
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return v.map(toText).join(", ");
  switch (v.type) {
    case "rich": return v.runs.map((r) => r.text).join("");
    case "date": return dateText(v);
    case "person": return v.name;
    case "page": return v.title;
  }
}
const runsOf = (v: FValue): Run[] => (isRich(v) ? v.runs : [{ text: toText(v) }]);
/** Joins text for + and &; keeps style runs when either side has them. */
export function joinText(a: FValue, b: FValue): string | FRich {
  if (!isRich(a) && !isRich(b)) return toText(a) + toText(b);
  return { type: "rich", runs: [...runsOf(a), ...runsOf(b)].filter((r) => r.text) };
}

/* numbers */
export function num(v: FValue, fn: string): number {
  if (v === null) return 0;
  if (typeof v === "number") return v;
  return fail(`${fn} needs a number, but got ${kindOf(v)}.${isText(v) ? " Use toNumber() to turn text into a number." : ""}`);
}
const txt = (v: FValue, fn: string): string => (v === null ? "" : isText(v) ? toText(v) : fail(`${fn} needs text, but got ${kindOf(v)}. Use format() to turn it into text.`));
export const arr = (v: FValue, fn: string): FValue[] => (v === null ? [] : Array.isArray(v) ? v : fail(`${fn} needs a list, but got ${kindOf(v)}.`));
const date = (v: FValue, fn: string): FDate | null => (v === null ? null : isDate(v) ? v : fail(`${fn} needs a date, but got ${kindOf(v)}.`));
export const checkNum = (n: number): number => (Number.isFinite(n) ? n : fail(Number.isNaN(n) ? "The result isn't a number." : "The result is too large."));
export const nums = (args: FValue[], fn: string): number[] => args.flatMap((a): number[] => (Array.isArray(a) ? nums(a, fn) : a === null ? [] : [num(a, fn)]));

/* comparison and equality */
export function eq(a: FValue, b: FValue): boolean {
  if (a === b) return true;
  if (a === null) return b === 0 || b === "" || b === false || (Array.isArray(b) && !b.length) || (isRich(b) && !toText(b));
  if (b === null) return eq(b, a);
  if (isText(a) && isText(b)) return toText(a) === toText(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (isObj(a) && isObj(b) && a.type === b.type) {
    if (a.type === "date") return a.start === (b as FDate).start && a.end === (b as FDate).end;
    if (a.type === "person" || a.type === "page") return a.id === (b as FPerson | FPage).id;
  }
  return false;
}
/** Order for < > and sort. Empty sorts as the other side's zero. */
export function cmp(a: FValue, b: FValue): number {
  if (a === null && b === null) return 0;
  if (a === null) a = typeof b === "number" ? 0 : isText(b) ? "" : typeof b === "boolean" ? false : a;
  if (b === null) b = typeof a === "number" ? 0 : isText(a) ? "" : typeof a === "boolean" ? false : b;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (isText(a) && isText(b)) {
    const x = toText(a), y = toText(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  if (isDate(a) && isDate(b)) return ms(a.start) - ms(b.start);
  if (isObj(a) && isObj(b) && a.type === b.type) return toText(a).localeCompare(toText(b));
  return fail(`Can't compare ${kindOf(a)} with ${kindOf(b)}.`);
}

/*
 * regex: user patterns run on the server, so refuse the shapes that backtrack badly and cap the sizes.
 * Checked (no regex engine change, no native dependency): length, backreferences, lookbehind, a quantified group
 * that holds a quantifier, an alternation or an optional (`(a|a)+`, `(a+)+`, `(a?)*`), stacked quantifiers (`a**`),
 * and more than 2 unbounded repeats in total (keeps overlapping repeats like `\d+\d+\d+x` polynomial and small).
 * ponytail: heuristic. Swap for re2 if users hit the limits.
 */
const RE_MAX_PATTERN = 200;
const RE_MAX_TEXT = 200;
const RE_MAX_UNBOUNDED = 2;
/** The reason a pattern is refused, or null if it is allowed. Linear in the pattern's length. */
export function badPattern(p: string): string | null {
  if (p.length > RE_MAX_PATTERN) return `that pattern is too long (limit ${RE_MAX_PATTERN} characters).`;
  if (/\\[1-9]|\\k</.test(p.replace(/\\\\/g, ""))) return "that pattern refers back to an earlier part (like \\1), which can run forever. Simplify it.";
  if (/\(\?<[=!]/.test(p)) return "that pattern looks behind (like (?<=a)), which isn't supported. Simplify it.";
  const stack: { rep: boolean; alt: boolean }[] = [];
  let unbounded = 0;
  let afterQuant = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    let quant = false;
    if (c === "\\") i++;
    else if (c === "[") {
      for (i++; i < p.length && p[i] !== "]"; i++) if (p[i] === "\\") i++;
    } else if (c === "(") {
      stack.push({ rep: false, alt: false });
      if (p[i + 1] === "?") i += p[i + 2] === "<" && p[i + 3] !== "=" && p[i + 3] !== "!" ? p.indexOf(">", i) - i : 2; // (?: (?= (?! (?<name>
    }
    else if (c === "|") {
      if (stack.length) stack[stack.length - 1].alt = true;
    } else if (c === ")") {
      const g = stack.pop();
      const q = /^(?:[*+?]|\{\d+(?:,\d*)?\})/.exec(p.slice(i + 1))?.[0];
      if (g && q && (g.rep || g.alt)) return "that pattern repeats a repeat, a choice or an option, like (a+)+ or (a|b)*, which can run forever. Simplify it.";
      if (g && stack.length && (g.rep || g.alt)) stack[stack.length - 1].rep = true; // an inner repeat still counts for the groups around it
    } else if (c === "*" || c === "+" || c === "?" || (c === "{" && /^\{\d+(?:,\d*)?\}/.test(p.slice(i)))) {
      const lazy = c === "?" && afterQuant; // a+? is a lazy repeat, not a second one
      if (!lazy) {
        if (afterQuant) return "that pattern stacks repeats, like a**. Simplify it.";
        quant = true;
        if (stack.length) stack[stack.length - 1].rep = true;
        const m = c === "{" ? /^\{\d+(,\d*)?\}/.exec(p.slice(i))! : null;
        if (c === "*" || c === "+" || (m && m[1] !== undefined && m[1].length === 1)) unbounded++;
        if (m) i += m[0].length - 1;
      }
    }
    afterQuant = quant;
  }
  return unbounded > RE_MAX_UNBOUNDED ? `that pattern has too many open-ended repeats (limit ${RE_MAX_UNBOUNDED}).` : null;
}
const reCache = new Map<string, RegExp>();
function re(pattern: FValue, flags: string, fn: string): RegExp {
  const p = txt(pattern, fn);
  const key = `${flags}/${p}`;
  let r = reCache.get(key);
  if (r) {
    r.lastIndex = 0;
    return r;
  }
  const bad = badPattern(p);
  if (bad) fail(`${fn}: ${bad}`);
  try {
    r = new RegExp(p, flags);
  } catch {
    return fail(`${fn}: "${p}" isn't a valid pattern.`);
  }
  if (reCache.size > 500) reCache.clear();
  reCache.set(key, r);
  return r;
}
/** The text a pattern runs on: long text is refused, because a pattern's worst case grows with it. */
const reText = (t: FValue, fn: string) => {
  const s = txt(t, fn);
  return s.length > RE_MAX_TEXT ? fail(`${fn}: Text too long for a pattern (limit ${RE_MAX_TEXT} characters).`) : s;
};

/* styles */
export const COLORS = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
export const STYLES = new Set(["b", "i", "u", "s", "c", ...COLORS, ...COLORS.map((c) => `${c}_background`)]);
const styleArgs = (a: FValue[], fn: string) =>
  a.map((s) => {
    const v = txt(s, fn);
    return STYLES.has(v) ? v : fail(`${fn}: "${v}" isn't a style. Use b, i, u, s, c, a colour like "red", or "red_background".`);
  });

/* ---------- the function table ---------- */

/** Runtime context the impls can read. */
export type Cx = {
  now: number;
  tz: string;
  rowId: string;
  /** Work left for this run (every lambda call spends one) and the time it must finish by; see eval.ts. */
  budget?: { left: number; until: number };
  /** Page calculations only: a table's column by table and property name, and its row count. */
  tables?: { column: (table: string, prop: string) => FValue; rows: (table: string) => number };
};
type Lambda = (current: FValue, index: number) => FValue;
type Thunk = () => FValue;
export type ParamKind = Exclude<Kind, "empty" | "any"> | "list" | "any";
export type Param = { name: string; t: ParamKind[]; lambda?: true; optional?: true };
export type Fn = {
  params: Param[];
  /** The last param repeats. */
  variadic?: true;
  /** Every arg arrives as a thunk (if, ifs, and, or). */
  lazy?: true;
  volatile?: true;
  /** Only page calculations can use it (column, rowCount); hidden from table formulas. */
  pageOnly?: true;
  help: string;
  returns: (args: T[]) => T;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  impl: (args: any[], cx: Cx) => FValue;
};

export const p = (name: string, ...t: ParamKind[]): Param => ({ name, t: t.length ? t : ["any"] });
export const opt = (name: string, ...t: ParamKind[]): Param => ({ ...p(name, ...t), optional: true });
export const lam = (name: string): Param => ({ name, t: ["any"], lambda: true });
export const ret = (t: T) => () => t;
const elem = (args: T[]): T => (args[0]?.k === "list" ? args[0].of : ANY);
const same = (args: T[]): T => args[0] ?? ANY;
const firstNonEmpty = (args: T[], from = 0): T => args.slice(from).reduce<T>((acc, t) => unify(acc, t) ?? ANY, EMPTY);

export const numFn = (help: string, f: (n: number) => number): Fn => ({
  params: [p("number", "number")],
  help,
  returns: ret(N),
  impl: ([a]) => (a === null ? null : checkNum(f(num(a, "")))),
});
const datePart = (help: string, f: (d: Date) => number): Fn => ({
  params: [p("date", "date")],
  help,
  returns: ret(N),
  impl: ([a]) => {
    const d = date(a, "");
    return d ? f(new Date(ms(d.start))) : null;
  },
});
export const aggregate = (help: string, f: (xs: number[]) => number | null): Fn => ({
  params: [p("numbers", "number", "list")],
  variadic: true,
  help,
  returns: ret(N),
  impl: (args) => f(nums(args, help.split("(")[0])),
});
export const listFn = (help: string, returns: (args: T[]) => T, f: (xs: FValue[], fn: Lambda) => FValue): Fn => ({
  params: [p("list", "list"), lam("condition")],
  help,
  returns,
  impl: ([xs, fn]) => f(arr(xs, ""), fn),
});
const dateShift = (sign: 1 | -1, help: string): Fn => ({
  params: [p("date", "date"), p("amount", "number"), p("unit", "text")],
  help,
  returns: ret(D),
  impl: ([d0, n, u]) => {
    const d = date(d0, "");
    if (!d) return null;
    const unit = unitOf(u);
    const by = sign * num(n, "dateAdd");
    const shift = (s: string) => addUnit(ms(s), by, unit);
    const time = d.time || (unit !== "year" && unit !== "quarter" && unit !== "month" && unit !== "week" && unit !== "day");
    return mkDate(shift(d.start), time, d.end ? shift(d.end) : undefined);
  },
});

/** The base table; the maths functions are added in funcs.ts (import FUNCS from there). */
export const BASE_FUNCS: Record<string, Fn> = {
  /* logic */
  if: {
    params: [p("condition", "boolean"), p("then"), opt("else")],
    lazy: true,
    help: 'if(condition, then, else): one value when the condition is true and another when it is not, as in if({Paid}, "Paid", "Due").',
    returns: (a) => unify(a[1], a[2] ?? EMPTY) ?? ANY,
    impl: ([c, a, b]: Thunk[]) => (c() === true ? a() : b ? b() : null),
  },
  ifs: {
    params: [p("condition"), p("value")],
    variadic: true,
    lazy: true,
    help: "ifs(cond1, value1, cond2, value2, …, else): the value of the first true condition.",
    returns: (a) => a.filter((_, i) => i % 2 === 1 || i === a.length - 1).reduce<T>((acc, t) => unify(acc, t) ?? ANY, EMPTY),
    impl: (a: Thunk[]) => {
      for (let i = 0; i + 1 < a.length; i += 2) if (a[i]() === true) return a[i + 1]();
      return a.length % 2 ? a[a.length - 1]() : null;
    },
  },
  empty: {
    params: [p("value")],
    help: "empty(value): true when the value is empty, 0, false, \"\" or [].",
    returns: ret(B),
    impl: ([v]) => v === null || v === 0 || v === false || v === "" || (Array.isArray(v) && !v.length) || (isRich(v) && !toText(v)),
  },
  equal: { params: [p("a"), p("b")], help: "equal(a, b): true when the two values are the same.", returns: ret(B), impl: ([a, b]) => eq(a, b) },
  unequal: { params: [p("a"), p("b")], help: "unequal(a, b): true when the two values differ.", returns: ret(B), impl: ([a, b]) => !eq(a, b) },
  and: {
    params: [p("conditions", "boolean")],
    variadic: true,
    lazy: true,
    help: "and(a, b, …): true when every condition is true. Same as a and b.",
    returns: ret(B),
    impl: (a: Thunk[]) => a.every((f) => f() === true),
  },
  or: {
    params: [p("conditions", "boolean")],
    variadic: true,
    lazy: true,
    help: "or(a, b, …): true when any condition is true. Same as a or b.",
    returns: ret(B),
    impl: (a: Thunk[]) => a.some((f) => f() === true),
  },
  not: { params: [p("condition", "boolean")], help: "not(condition): the opposite of a true/false value.", returns: ret(B), impl: ([a]) => a !== true },

  /* text */
  length: {
    params: [p("text or list", "text", "list")],
    help: "length(value): the number of characters in text, or items in a list.",
    returns: ret(N),
    impl: ([v]) => (Array.isArray(v) ? v.length : toText(v).length),
  },
  substring: {
    params: [p("text", "text"), p("start", "number"), opt("end", "number")],
    help: "substring(text, start, end): part of the text, counting from 0.",
    returns: ret(S),
    impl: ([t, s, e]) => txt(t, "substring").substring(num(s, "substring"), e === undefined || e === null ? undefined : num(e, "substring")),
  },
  contains: {
    params: [p("text", "text", "list"), p("search")],
    help: "contains(text, search): true when the text includes the search text.",
    returns: ret(B),
    impl: ([t, s]) => (Array.isArray(t) ? t.some((x) => eq(x, s)) : txt(t, "contains").includes(toText(s))),
  },
  test: {
    params: [p("text", "text"), p("pattern", "text")],
    help: "test(text, pattern): true when the text matches the pattern (a regular expression).",
    returns: ret(B),
    impl: ([t, r]) => re(r, "", "test").test(reText(t, "test")),
  },
  match: {
    params: [p("text", "text"), p("pattern", "text")],
    help: "match(text, pattern): a list of every match of the pattern.",
    returns: ret(list(S)),
    impl: ([t, r]) => cap(reText(t, "match").match(re(r, "g", "match")) ?? []),
  },
  replace: {
    params: [p("text", "text"), p("pattern", "text"), p("replacement", "text")],
    help: "replace(text, pattern, replacement): replaces the first match.",
    returns: ret(S),
    impl: ([t, r, w]) => reText(t, "replace").replace(re(r, "", "replace"), txt(w, "replace")),
  },
  replaceAll: {
    params: [p("text", "text"), p("pattern", "text"), p("replacement", "text")],
    help: "replaceAll(text, pattern, replacement): replaces every match.",
    returns: ret(S),
    impl: ([t, r, w]) => reText(t, "replaceAll").replace(re(r, "g", "replaceAll"), txt(w, "replaceAll")),
  },
  lower: { params: [p("text", "text")], help: "lower(text): the text in lowercase.", returns: ret(S), impl: ([t]) => txt(t, "lower").toLowerCase() },
  upper: { params: [p("text", "text")], help: "upper(text): the text in uppercase.", returns: ret(S), impl: ([t]) => txt(t, "upper").toUpperCase() },
  trim: { params: [p("text", "text")], help: "trim(text): removes spaces at both ends.", returns: ret(S), impl: ([t]) => txt(t, "trim").trim() },
  repeat: {
    params: [p("text", "text"), p("times", "number")],
    help: "repeat(text, times): the text repeated.",
    returns: ret(S),
    impl: ([t, n]) => {
      const s = txt(t, "repeat"), k = Math.max(0, Math.floor(num(n, "repeat")));
      return s.length * k > TEXT_CAP ? fail(`repeat would make text longer than ${TEXT_CAP} characters.`) : s.repeat(k);
    },
  },
  padStart: {
    params: [p("text", "text"), p("length", "number"), p("pad", "text")],
    help: 'padStart(text, length, pad): pads the start, as in padStart("7", 3, "0") = "007".',
    returns: ret(S),
    impl: ([t, n, c]) => txt(t, "padStart").padStart(Math.min(num(n, "padStart"), TEXT_CAP), txt(c, "padStart")),
  },
  padEnd: {
    params: [p("text", "text"), p("length", "number"), p("pad", "text")],
    help: "padEnd(text, length, pad): pads the end to the length.",
    returns: ret(S),
    impl: ([t, n, c]) => txt(t, "padEnd").padEnd(Math.min(num(n, "padEnd"), TEXT_CAP), txt(c, "padEnd")),
  },
  left: {
    params: [p("text", "text"), p("count", "number")],
    help: "left(text, n): the first n characters.",
    returns: ret(S),
    impl: ([t, n]) => txt(t, "left").slice(0, Math.max(0, num(n, "left"))),
  },
  right: {
    params: [p("text", "text"), p("count", "number")],
    help: "right(text, n): the last n characters.",
    returns: ret(S),
    impl: ([t, n]) => (num(n, "right") <= 0 ? "" : txt(t, "right").slice(-num(n, "right"))),
  },
  toText: { params: [p("value")], help: "toText(value): a number or any value as text.", returns: ret(S), impl: ([v]) => toText(v) },
  format: { params: [p("value")], help: "format(value): any value as text.", returns: ret(S), impl: ([v]) => toText(v) },
  join: {
    params: [p("list", "list"), p("separator", "text")],
    help: 'join(list, separator): the items as one text, as in join(["a", "b"], ", ").',
    returns: ret(S),
    impl: ([xs, sep]) => arr(xs, "join").map(toText).join(txt(sep, "join")),
  },
  split: {
    params: [p("text", "text"), p("separator", "text")],
    help: "split(text, separator): a list of the parts of the text.",
    returns: ret(list(S)),
    impl: ([t, sep]) => cap(txt(t, "split").split(txt(sep, "split"))),
  },
  toNumber: {
    params: [p("value")],
    help: "toNumber(value): text, a date or true/false as a number.",
    returns: ret(N),
    impl: ([v]) => {
      if (v === null || typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      if (isDate(v)) return ms(v.start);
      const s = toText(v).trim().replace(/,/g, "");
      if (!s) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : fail(`toNumber can't read "${toText(v)}" as a number.`);
    },
  },

  /* style */
  style: {
    params: [p("text", "text"), p("styles", "text")],
    variadic: true,
    help: 'style(text, "b", "red", …): bold (b), italic (i), underline (u), strikethrough (s), code (c), colours and "_background" colours.',
    returns: ret(S),
    impl: ([t, ...st]) => {
      const add = styleArgs(st, "style");
      return { type: "rich", runs: runsOf(t).map((r) => ({ ...r, style: [...new Set([...(r.style ?? []), ...add])] })) };
    },
  },
  unstyle: {
    params: [p("text", "text"), opt("styles", "text")],
    variadic: true,
    help: "unstyle(text, styles…): removes the given styles, or all of them.",
    returns: ret(S),
    impl: ([t, ...st]) => {
      const drop = st.length ? new Set(styleArgs(st, "unstyle")) : null;
      const runs = runsOf(t).map((r) => {
        const style = drop ? (r.style ?? []).filter((s) => !drop.has(s)) : [];
        const out: Run = { text: r.text };
        if (style.length) out.style = style;
        if (r.link) out.link = r.link;
        return out;
      });
      return runs.some((r) => r.style || r.link) ? { type: "rich", runs } : runs.map((r) => r.text).join("");
    },
  },
  link: {
    params: [p("label", "text"), p("url", "text")],
    help: 'link(label, url): a clickable link, as in link("Site", "https://example.com").',
    returns: ret(S),
    impl: ([l, u]) => {
      const url = txt(u, "link").trim();
      if (!/^(https?:\/\/|mailto:)/i.test(url)) fail("link() needs an address that starts with http://, https:// or mailto:.");
      return { type: "rich", runs: [{ text: txt(l, "link") || url, link: url }] };
    },
  },

  /* math */
  add: {
    params: [p("a", "number", "text"), p("b", "number", "text")],
    help: "add(a, b): a + b. Joins text when either is text.",
    returns: (a) => (a.some((t) => t.k === "text") ? S : N),
    impl: ([a, b]) => (isText(a) || isText(b) ? joinText(a, b) : checkNum(num(a, "add") + num(b, "add"))),
  },
  subtract: { params: [p("a", "number"), p("b", "number")], help: "subtract(a, b): a − b.", returns: ret(N), impl: ([a, b]) => checkNum(num(a, "subtract") - num(b, "subtract")) },
  multiply: { params: [p("a", "number"), p("b", "number")], help: "multiply(a, b): a × b.", returns: ret(N), impl: ([a, b]) => checkNum(num(a, "multiply") * num(b, "multiply")) },
  divide: {
    params: [p("a", "number"), p("b", "number")],
    help: "divide(a, b): a ÷ b.",
    returns: ret(N),
    impl: ([a, b]) => (num(b, "divide") === 0 ? fail("Divided by zero") : checkNum(num(a, "divide") / num(b, "divide"))),
  },
  mod: {
    params: [p("a", "number"), p("b", "number")],
    help: "mod(a, b): the remainder of a ÷ b.",
    returns: ret(N),
    impl: ([a, b]) => (num(b, "mod") === 0 ? fail("Divided by zero") : num(a, "mod") % num(b, "mod")),
  },
  pow: { params: [p("base", "number"), p("exponent", "number")], help: "pow(base, exponent): base to the power of exponent.", returns: ret(N), impl: ([a, b]) => checkNum(num(a, "pow") ** num(b, "pow")) },
  min: aggregate("min(a, b, …): the smallest number. Takes numbers or lists.", (xs) => (xs.length ? Math.min(...xs) : null)),
  max: aggregate("max(a, b, …): the largest number. Takes numbers or lists.", (xs) => (xs.length ? Math.max(...xs) : null)),
  sum: aggregate("sum(a, b, …): the total. Takes numbers or lists.", (xs) => checkNum(xs.reduce((s, x) => s + x, 0))),
  average: aggregate("average(a, b, …): the average. Takes numbers or lists.", (xs) => (xs.length ? checkNum(xs.reduce((s, x) => s + x, 0) / xs.length) : null)),
  group: { params: [p("status", "text")], help: 'group({Status}): "To do", "In progress" or "Complete".', returns: ret(S), impl: () => null },
  mean: aggregate("mean(a, b, …): the average.", (xs) => (xs.length ? checkNum(xs.reduce((s, x) => s + x, 0) / xs.length) : null)),
  median: aggregate("median(a, b, …): the middle value.", (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }),
  abs: numFn("abs(number): the number without its sign.", Math.abs),
  round: {
    params: [p("number", "number"), opt("places", "number")],
    help: "round(number, places): rounds to the nearest whole number, or to some decimal places.",
    returns: ret(N),
    impl: ([a, d]) => {
      if (a === null) return null;
      const k = 10 ** (d == null ? 0 : num(d, "round"));
      return checkNum(Math.round(num(a, "round") * k) / k);
    },
  },
  ceil: numFn("ceil(number): rounds up.", Math.ceil),
  floor: numFn("floor(number): rounds down.", Math.floor),
  sqrt: numFn("sqrt(number): the square root.", Math.sqrt),
  cbrt: numFn("cbrt(number): the cube root.", Math.cbrt),
  exp: numFn("exp(number): e to the power of the number.", Math.exp),
  ln: numFn("ln(number): the natural logarithm.", Math.log),
  log10: numFn("log10(number): the base-10 logarithm.", Math.log10),
  log2: numFn("log2(number): the base-2 logarithm.", Math.log2),
  sign: numFn("sign(number): 1, -1 or 0.", Math.sign),
  pi: { params: [], help: "pi(): 3.14159…", returns: ret(N), impl: () => Math.PI },
  e: { params: [], help: "e(): 2.71828…", returns: ret(N), impl: () => Math.E },
  formatNumber: {
    params: [p("number", "number"), opt("format", "text"), opt("decimals", "number")],
    help: 'formatNumber(number, format, decimals): format is "number", "commas", "indian", "percent" or a currency code like "INR".',
    returns: ret(S),
    impl: ([n0, f0, d0]) => {
      if (n0 === null) return "";
      const n = num(n0, "formatNumber"), f = f0 == null ? "commas" : txt(f0, "formatNumber");
      const d = d0 == null ? undefined : Math.max(0, Math.min(10, num(d0, "formatNumber")));
      const o: Intl.NumberFormatOptions = { minimumFractionDigits: d, maximumFractionDigits: d ?? (f === "percent" ? 2 : 10) };
      if (f === "number") return new Intl.NumberFormat("en-US", { ...o, useGrouping: false }).format(n);
      if (f === "commas") return new Intl.NumberFormat("en-US", o).format(n);
      if (f === "indian") return new Intl.NumberFormat("en-IN", o).format(n);
      if (f === "percent") return new Intl.NumberFormat("en-US", { ...o, style: "percent" }).format(n);
      if (!/^[A-Z]{3}$/i.test(f)) return fail(`formatNumber: "${f}" isn't a format. Use number, commas, indian, percent or a currency code.`);
      const cur = f.toUpperCase();
      return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur, minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
    },
  },

  /* dates */
  now: {
    params: [],
    volatile: true,
    help: "now(): the current date and time.",
    returns: ret(D),
    impl: (_, cx) => mkDate(cx.now + tzOffset(cx.tz, cx.now), true),
  },
  today: {
    params: [],
    volatile: true,
    help: "today(): today's date.",
    returns: ret(D),
    impl: (_, cx) => mkDate(cx.now + tzOffset(cx.tz, cx.now), false),
  },
  timestamp: {
    params: [p("date", "date")],
    help: "timestamp(date): milliseconds since 1 Jan 1970 (UTC).",
    returns: ret(N),
    impl: ([a], cx) => {
      const d = date(a, "timestamp");
      if (!d) return null;
      const wall = ms(d.start);
      return wall - tzOffset(cx.tz, wall - tzOffset(cx.tz, wall));
    },
  },
  fromTimestamp: {
    params: [p("milliseconds", "number")],
    help: "fromTimestamp(ms): the date and time for a timestamp.",
    returns: ret(D),
    impl: ([n], cx) => (n === null ? null : mkDate(num(n, "fromTimestamp") + tzOffset(cx.tz, num(n, "fromTimestamp")), true)),
  },
  parseDate: {
    params: [p("text", "text")],
    help: 'parseDate(text): a date from ISO text, as in parseDate("2026-12-01").',
    returns: ret(D),
    impl: ([t]) => {
      const s = txt(t, "parseDate").trim();
      if (!s) return null;
      if (!ISO.test(s)) fail(`parseDate needs a date like 2026-12-01 or 2026-12-01T09:30, not "${s}".`);
      return mkDate(ms(s), /[T ]\d/.test(s));
    },
  },
  formatDate: {
    params: [p("date", "date"), p("format", "text")],
    help: 'formatDate(date, format): the date as text, as in formatDate(now(), "D MMM YYYY").',
    returns: ret(S),
    impl: ([a, f]) => {
      const d = date(a, "formatDate");
      return d ? formatDate(ms(d.start), txt(f, "formatDate")) : "";
    },
  },
  minute: datePart("minute(date): the minute, 0–59.", (d) => d.getUTCMinutes()),
  hour: datePart("hour(date): the hour, 0–23.", (d) => d.getUTCHours()),
  day: datePart("day(date): the day of the month, 1–31.", (d) => d.getUTCDate()),
  weekday: datePart("weekday(date): the day of the week, 1 (Monday) to 7 (Sunday).", (d) => d.getUTCDay() || 7),
  date: {
    params: [p("date or text", "date", "text")],
    help: 'date("2026-03-14"): a date from text; date(d) is the day of the month.',
    returns: (a: T[]) => (a[0]?.k === "text" ? D : N),
    impl: ([v]) => {
      if (typeof v === "string") {
        const s = v.trim();
        const t = ms(s);
        return mkDate(t, /[T ]\d/.test(s));
      }
      const d = date(v, "");
      return d ? new Date(ms(d.start)).getUTCDate() : null;
    },
  },
  week: datePart("week(date): the ISO week of the year, 1–53.", (d) => isoWeek(d.getTime())),
  month: datePart("month(date): the month, 1–12.", (d) => d.getUTCMonth() + 1),
  year: datePart("year(date): the year.", (d) => d.getUTCFullYear()),
  dateAdd: dateShift(1, 'dateAdd(date, amount, unit): the date that many days, weeks, months or years later, as in dateAdd({Due}, 7, "days").'),
  dateSubtract: dateShift(-1, 'dateSubtract(date, amount, unit): the date that many days, weeks, months or years earlier, as in dateSubtract({Due}, 3, "days").'),
  dateBetween: {
    params: [p("date", "date"), p("date", "date"), p("unit", "text")],
    help: 'dateBetween(later, earlier, unit): how many whole days, weeks, months or years lie between two dates, as in dateBetween({Due}, today(), "days").',
    returns: ret(N),
    impl: ([a0, b0, u]) => {
      const a = date(a0, "dateBetween"), b = date(b0, "dateBetween");
      const unit = unitOf(u);
      if (!a || !b) return null;
      const x = ms(a.start), y = ms(b.start);
      if (unit === "year") return Math.trunc(monthsBetween(x, y) / 12);
      if (unit === "quarter") return Math.trunc(monthsBetween(x, y) / 3);
      if (unit === "month") return monthsBetween(x, y);
      return Math.trunc((x - y) / FIXED[unit]);
    },
  },
  dateRange: {
    params: [p("start", "date"), p("end", "date")],
    help: "dateRange(start, end): a date range.",
    returns: ret(D),
    impl: ([a0, b0]) => {
      const a = date(a0, "dateRange"), b = date(b0, "dateRange");
      if (!a || !b) return a ?? b;
      const time = a.time || b.time;
      return mkDate(ms(a.start), time, ms(b.end ?? b.start));
    },
  },
  dateStart: {
    params: [p("date", "date")],
    help: "dateStart(date): the start of a date range.",
    returns: ret(D),
    impl: ([a]) => {
      const d = date(a, "dateStart");
      return d && { type: "date", start: d.start, time: d.time };
    },
  },
  dateEnd: {
    params: [p("date", "date")],
    help: "dateEnd(date): the end of a date range (the date itself when it has no end).",
    returns: ret(D),
    impl: ([a]) => {
      const d = date(a, "dateEnd");
      return d && { type: "date", start: d.end ?? d.start, time: d.time };
    },
  },

  /* lists */
  at: {
    params: [p("list", "list"), p("index", "number")],
    help: "at(list, index): the item at a position, counting from 0 (negative counts from the end).",
    returns: elem,
    impl: ([xs, i]) => arr(xs, "at").at(Math.trunc(num(i, "at"))) ?? null,
  },
  first: { params: [p("list", "list")], help: "first(list): the first item.", returns: elem, impl: ([xs]) => arr(xs, "first")[0] ?? null },
  last: { params: [p("list", "list")], help: "last(list): the last item.", returns: elem, impl: ([xs]) => arr(xs, "last").at(-1) ?? null },
  slice: {
    params: [p("list", "list"), p("start", "number"), opt("end", "number")],
    help: "slice(list, start, end): part of the list.",
    returns: same,
    impl: ([xs, s, e]) => arr(xs, "slice").slice(num(s, "slice"), e == null ? undefined : num(e, "slice")),
  },
  concat: {
    params: [p("lists", "list")],
    variadic: true,
    help: "concat(list1, list2, …): the lists joined into one.",
    returns: (a) => firstNonEmpty(a),
    impl: (ls) => cap(ls.flatMap((l: FValue) => arr(l, "concat"))),
  },
  sort: {
    params: [p("list", "list"), { ...lam("by"), optional: true }],
    help: "sort(list, by): the list in ascending order, optionally by an expression of current.",
    returns: same,
    impl: ([xs, by]) => {
      const items = arr(xs, "sort");
      const keyed = items.map((v, i) => ({ v, k: by ? by(v, i) : v }));
      return keyed.sort((a, b) => cmp(a.k, b.k)).map((x) => x.v);
    },
  },
  reverse: { params: [p("list", "list")], help: "reverse(list): the list backwards.", returns: same, impl: ([xs]) => [...arr(xs, "reverse")].reverse() },
  unique: {
    params: [p("list", "list")],
    help: "unique(list): the list without repeats.",
    returns: same,
    impl: ([xs]) => {
      const out: FValue[] = [];
      for (const x of arr(xs, "unique")) if (!out.some((y) => eq(x, y) && kindOf(x) === kindOf(y))) out.push(x);
      return out;
    },
  },
  includes: {
    params: [p("list", "list"), p("value")],
    help: "includes(list, value): true when the list has the value.",
    returns: ret(B),
    impl: ([xs, v]) => arr(xs, "includes").some((x) => eq(x, v)),
  },
  find: listFn("find(list, condition): the first item where the condition is true.", elem, (xs, f) => xs.find((x, i) => f(x, i) === true) ?? null),
  findIndex: listFn("findIndex(list, condition): the position of the first match, or -1.", ret(N), (xs, f) => xs.findIndex((x, i) => f(x, i) === true)),
  filter: listFn("filter(list, condition): the items where the condition is true, as in filter([1, 2, 3], current > 1).", same, (xs, f) => xs.filter((x, i) => f(x, i) === true)),
  some: listFn("some(list, condition): true when any item matches.", ret(B), (xs, f) => xs.some((x, i) => f(x, i) === true)),
  every: listFn("every(list, condition): true when every item matches.", ret(B), (xs, f) => xs.every((x, i) => f(x, i) === true)),
  map: {
    params: [p("list", "list"), lam("expression")],
    help: "map(list, expression): each item changed by an expression of current and index, as in map([1, 2], current * 2).",
    returns: (a) => list(a[1] ?? ANY),
    impl: ([xs, f]) => arr(xs, "map").map((x, i) => f(x, i)),
  },
  flat: {
    params: [p("list", "list")],
    help: "flat(list): a list of lists as one list.",
    returns: (a) => (a[0]?.k === "list" && a[0].of.k === "list" ? a[0].of : same(a)),
    impl: ([xs]) => cap(arr(xs, "flat").flat() as FValue[]),
  },

  /* people and pages */
  name: {
    params: [p("person", "person", "page")],
    help: "name(person): the person's name.",
    returns: ret(S),
    impl: ([v]) => (v === null ? "" : isObj(v) && (v.type === "person" || v.type === "page") ? (v.type === "person" ? v.name : v.title) : fail(`name needs a person, but got ${kindOf(v)}.`)),
  },
  email: {
    params: [p("person", "person")],
    help: "email(person): the person's email address.",
    returns: ret(S),
    impl: ([v]) => (v === null ? "" : isObj(v) && v.type === "person" ? v.email : fail(`email needs a person, but got ${kindOf(v)}.`)),
  },
  id: {
    params: [opt("page or person", "person", "page")],
    help: "id(): this row's id, or id(page) / id(person).",
    returns: ret(S),
    impl: ([v], cx) => (v === undefined ? cx.rowId : v === null ? "" : isObj(v) && (v.type === "person" || v.type === "page") ? v.id : fail(`id needs a page or a person, but got ${kindOf(v)}.`)),
  },
};

/** Words that aren't functions but can be typed: shown in suggestions. */
export const KEYWORDS: Record<string, string> = {
  prop: 'prop("Name"): the value of a property. {Name} is shorthand.',
  let: "let(name, value, expression): names a value to reuse.",
  lets: "lets(name1, value1, name2, value2, …, expression): names several values.",
  current: "current: the item being looked at inside map, filter and the other list functions.",
  index: "index: the position of current, counting from 0.",
  true: "true", false: "false", and: "a and b", or: "a or b", not: "not a",
};
