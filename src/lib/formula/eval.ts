/*
 * Evaluates a checked AST for one row. Runtime problems (dividing by zero, a bad toNumber, a formula
 * cell that reads another cell's error) become { error } for that cell only.
 */
import { isMore, moreFormula } from "../props/more";
import type { Row as FullRow, RowMeta } from "../props/types";
import type { Prop } from "./check";
import { FUNCS } from "./funcs";
import { cmp, eq, FRuntime, fail, isText, joinText, mkDate, ms, num, tzOffset, LIST_CAP, type Cx, type FPage, type FPerson, type FResult, type FValue } from "./functions";
import type { Node } from "./parser";

/** Any row shape with these fields works; computed and meta are read when present. */
export type Row = Pick<FullRow, "id" | "title" | "props"> & { computed?: Record<string, unknown>; meta?: Partial<RowMeta> };

export type EvalCtx = {
  row: Row;
  props: Prop[];
  people?: Map<string, { name: string; email?: string }>;
  /** Rows a relation property links to (Phase 3). */
  related?: (relationPropId: string) => Row[];
  /** Properties of the table a relation points at, for current.prop("X") (Phase 3). */
  relatedProps?: (relationPropId: string) => Prop[];
  /** Epoch ms or a Date; defaults to Date.now(). */
  now?: number | Date;
  /** Bare names the formula can read (the graph's x). */
  vars?: Record<string, FValue>;
  /** Page calculations: table columns the viewer may read. */
  tables?: Cx["tables"];
  /** IANA zone that dates are shown in; defaults to Asia/Kolkata. */
  tz?: string;
};

export const DEFAULT_TZ = "Asia/Kolkata";
export const isError = (v: unknown): v is { error: string } => typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as { error?: unknown }).error === "string";

const propMaps = new WeakMap<Prop[], Map<string, Prop>>();
const pageRows = new WeakMap<object, Row>();
const mapOf = (props: Prop[]) => {
  let m = propMaps.get(props);
  if (!m) propMaps.set(props, (m = new Map(props.map((p) => [p.id, p]))));
  return m;
};

const person = (ctx: EvalCtx, id: unknown): FPerson | null => {
  if (typeof id !== "string") return null;
  const u = ctx.people?.get(id);
  return { type: "person", id, name: u?.name ?? "Unknown", email: u?.email ?? "" };
};
const instant = (ctx: EvalCtx, s: string | null | undefined) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : mkDate(t + tzOffset(ctx.tz ?? DEFAULT_TZ, t), true);
};
const dateOf = (s: unknown) => (typeof s === "string" && s ? mkDate(ms(s), /[T ]\d/.test(s)) : null);

/** The value a formula sees for a property of a row. */
export function propValue(p: Prop, row: Row, ctx: EvalCtx): FValue {
  if (isMore(p.type)) return moreFormula(row as never, p as never, new Date(ctx.now === undefined ? Date.now() : typeof ctx.now === "number" ? ctx.now : ctx.now.getTime()));
  const raw = row.props?.[p.id];
  const optName = (id: unknown) => p.options?.find((o) => o.id === id)?.name ?? null;
  switch (p.type) {
    case "title":
      return row.title ?? "";
    case "formula":
    case "rollup": {
      const v = row.computed?.[p.id];
      if (isError(v)) return fail(`${p.name} has an error.`);
      return (v ?? null) as FValue;
    }
    case "created_time":
      return instant(ctx, row.meta?.createdAt);
    case "edited_time":
      return instant(ctx, row.meta?.editedAt);
    case "created_by":
      return person(ctx, row.meta?.createdBy);
    case "edited_by":
      return person(ctx, row.meta?.editedBy);
    case "unique_id":
      return row.meta?.number ?? null;
    case "relation":
      return (ctx.related?.(p.id) ?? []).slice(0, LIST_CAP).map((r) => {
        const pg: FPage = { type: "page", id: r.id, title: r.title };
        pageRows.set(pg, r);
        return pg;
      });
    case "button":
      return null;
    case "subtable": {
      const v = row.computed?.[p.id] as { n?: unknown } | null | undefined;
      return typeof v?.n === "number" ? v.n : null; // the item count (server/subtable.ts fills it in on read)
    }
  }
  if (raw === null || raw === undefined) return p.type === "checkbox" ? false : null;
  switch (p.type) {
    case "number":
    case "duration":
      return typeof raw === "number" ? raw : null;
    case "checkbox":
      return raw === true;
    case "select":
    case "status":
      return optName(raw);
    case "multi_select":
      return Array.isArray(raw) ? raw.map(optName).filter((x): x is string => x !== null) : null;
    case "person": {
      const ps = (Array.isArray(raw) ? raw : [raw]).map((id) => person(ctx, id)).filter((x): x is FPerson => x !== null);
      return p.config?.person?.limit === 1 ? (ps[0] ?? null) : ps;
    }
    case "date": {
      if (typeof raw === "string") return dateOf(raw);
      const r = raw as { start?: unknown; end?: unknown };
      const d = dateOf(r.start);
      if (!d) return null;
      const end = dateOf(r.end);
      return end ? { ...d, end: end.start } : d;
    }
    case "files":
      return Array.isArray(raw) ? raw.map((f) => (typeof f === "string" ? f : String((f as { name?: string; url?: string })?.name ?? (f as { url?: string })?.url ?? ""))) : null;
    default:
      return typeof raw === "string" ? raw : String(raw);
  }
}

type Scope = Record<string, FValue>;

export function evaluate(ast: unknown, ctx: EvalCtx): FResult {
  const props = mapOf(ctx.props);
  const now = ctx.now === undefined ? Date.now() : typeof ctx.now === "number" ? ctx.now : ctx.now.getTime();
  // A run may spend 300,000 lambda calls or 1.5 s: integrate inside integrate inside map can't hang a page.
  const cx: Cx = { now, tz: ctx.tz ?? DEFAULT_TZ, rowId: ctx.row.id, budget: { left: 300_000, until: Date.now() + 1500 }, tables: ctx.tables };

  const run = (n: Node, scope: Scope): FValue => {
    switch (n.k) {
      case "num":
      case "str":
      case "bool":
        return n.v;
      case "list":
        return n.items.slice(0, LIST_CAP).map((x) => run(x, scope));
      case "prop": {
        if (n.on) {
          const page = run(n.on, scope);
          if (page === null) return null;
          const p = n.rel ? ctx.relatedProps?.(n.rel).find((x) => x.id === n.id) : undefined;
          const read = (pg: FValue): FValue => {
            const r = typeof pg === "object" && pg !== null ? pageRows.get(pg as object) : undefined;
            if (!r || !p) return fail(`Can't read ${n.name} of this page.`);
            return propValue(p, r, ctx);
          };
          if (!Array.isArray(page)) return read(page);
          return page.flatMap((pg) => {
            const v = read(pg);
            return Array.isArray(v) ? v : [v];
          }); // {Rel}.{Col}: one value per linked row
        }
        const p = n.id ? props.get(n.id) : undefined;
        return p ? propValue(p, ctx.row, ctx) : fail(`The property ${n.name} no longer exists.`);
      }
      case "id": {
        const v = scope[n.name];
        return v === undefined ? fail(`${n.name} isn't defined here.`) : v;
      }
      case "call": {
        if (n.name === "let" || n.name === "lets") {
          const inner: Scope = Object.create(scope);
          for (let i = 0; i + 1 < n.args.length; i += 2) inner[(n.args[i] as { name: string }).name] = run(n.args[i + 1], inner);
          return run(n.args[n.args.length - 1], inner);
        }
        if (n.name === "group") {
          const a = n.args[0];
          const p = a?.k === "prop" && a.id ? props.get(a.id) : undefined;
          const raw = p ? ctx.row.props?.[p.id] : undefined;
          const g = p?.options?.find((o) => o.id === raw)?.group;
          return g === "complete" ? "Complete" : g === "in_progress" ? "In progress" : raw ? "To do" : null;
        }
        const fn = FUNCS[n.name] ?? fail(`There is no function called ${n.name}.`);
        const args = n.args.map((a, i) => {
          const p = fn.params[Math.min(i, fn.params.length - 1)];
          if (p?.lambda)
            return (current: FValue, index: number) => {
              const b = cx.budget!;
              if (--b.left < 0 || (b.left % 512 === 0 && Date.now() > b.until)) fail("This calculation is too heavy: it took too many steps. Use fewer steps or a smaller range.");
              const inner: Scope = Object.create(scope);
              inner.current = current;
              inner.index = index;
              return run(a, inner);
            };
          return fn.lazy ? () => run(a, scope) : run(a, scope);
        });
        return fn.impl(args, cx);
      }
      case "bin": {
        const op = n.op;
        if (op === "and") return run(n.a, scope) === true && run(n.b, scope) === true;
        if (op === "or") return run(n.a, scope) === true || run(n.b, scope) === true;
        const a = run(n.a, scope), b = run(n.b, scope);
        switch (op) {
          case "==": return eq(a, b);
          case "!=": return !eq(a, b);
          case "<": return cmp(a, b) < 0;
          case "<=": return cmp(a, b) <= 0;
          case ">": return cmp(a, b) > 0;
          case ">=": return cmp(a, b) >= 0;
          case "+": return n.t === "text" || isText(a) || isText(b) ? joinText(a, b) : num(a, "+") + num(b, "+");
          case "-": return num(a, "-") - num(b, "-");
          case "*": return num(a, "*") * num(b, "*");
          case "/": {
            const d = num(b, "/");
            return d === 0 ? fail("Divided by zero") : num(a, "/") / d;
          }
          case "%": {
            const d = num(b, "%");
            return d === 0 ? fail("Divided by zero") : num(a, "%") % d;
          }
          case "^": return num(a, "^") ** num(b, "^");
        }
        return null;
      }
      case "un":
        return n.op === "-" ? -num(run(n.a, scope), "-") : run(n.a, scope) !== true;
      case "cond":
        return run(n.c, scope) === true ? run(n.a, scope) : run(n.b, scope);
    }
  };

  try {
    const v = run(ast as Node, Object.assign(Object.create(null), ctx.vars));
    if (typeof v === "number" && !Number.isFinite(v)) return { error: Number.isNaN(v) ? "The result isn't a number." : "The result is too large." };
    return v;
  } catch (e) {
    if (e instanceof FRuntime) return { error: e.message };
    return { error: e instanceof Error ? e.message : "This formula couldn't be worked out." };
  }
}
