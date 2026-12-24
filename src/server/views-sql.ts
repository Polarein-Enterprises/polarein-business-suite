/*
 * 7.2: a table or list view's filter, sort and first rows worked out in the database instead of in memory, for the column
 * types where the result is the same as src/lib/views/apply.ts: number, duration, select, status, checkbox, date, created and
 * edited time. views-sql.db.test.ts holds the two against each other over odd values; a type goes in here only with that
 * test. Text (the title too), lists, formulas, rollups and the types in props/more.ts stay in memory: their order and case
 * rules are JavaScript's (Intl.Collator, toLowerCase), which the database's collations do not promise to match.
 * No "server-only" here: the index job in the collab process builds the same expressions (server/view-indexes.ts).
 */
import { sql, type SQL } from "drizzle-orm";
import { manyIds, relativeRange, type ViewCtx } from "../lib/views/apply";
import { isGroup, MANY_OPS, NO_VALUE, type Condition, type FilterGroup, type RelativeDate, type ViewSpec } from "../lib/views/spec";
import type { Prop } from "../lib/props/types";

type P = Pick<Prop, "id" | "type" | "options"> & { config?: Prop["config"] };
export type FieldKind = "number" | "select" | "checkbox" | "date" | "created" | "edited";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ZONE = /^[A-Za-z0-9_+\-/]{1,64}$/;

export function fieldKind(p: Pick<Prop, "id" | "type">): FieldKind | null {
  if (p.type === "created_time") return "created";
  if (p.type === "edited_time") return "edited";
  if (!UUID.test(p.id)) return null;
  switch (p.type) {
    case "number": case "duration": return "number";
    case "select": case "status": return "select";
    case "checkbox": return "checkbox";
    case "date": return "date";
    default: return null;
  }
}

/** The text a date cell holds: the value itself or its `start`; nothing for a formula error. */
const dateText = (id: string) =>
  `(case jsonb_typeof(pages.props->'${id}') when 'string' then pages.props->>'${id}' when 'object' then (case when not (pages.props->'${id}' ? 'error') and jsonb_typeof(pages.props->'${id}'->'start') = 'string' then pages.props->'${id}'->>'start' end) end)`;

/**
 * The cell as apply.ts reads it, as SQL over the pages row. Only the property id and the time zone go into the text (both
 * checked), never a value a person filtered by: the same text is what the index job indexes.
 */
export function fieldExpr(kind: FieldKind, id: string, timeZone: string): string {
  if (!ZONE.test(timeZone)) throw new Error("bad time zone");
  if (kind === "created") return `pbs_day(pages.created_at, '${timeZone}')`;
  if (kind === "edited") return `pbs_day(pages.last_edited_at, '${timeZone}')`;
  if (!UUID.test(id)) throw new Error("bad property id");
  // The range test: a number no float8 holds would otherwise refuse the row's write once the column is indexed.
  if (kind === "number") return `(case when jsonb_typeof(pages.props->'${id}') = 'number' then (case when (pages.props->>'${id}')::numeric = 0 or abs((pages.props->>'${id}')::numeric) between 1e-307 and 1e308 then (pages.props->>'${id}')::float8 end) end)`;
  if (kind === "select") return `(case when jsonb_typeof(pages.props->'${id}') = 'string' then pages.props->>'${id}' end)`;
  if (kind === "checkbox") return `(coalesce(pages.props->'${id}' = 'true'::jsonb, false))`;
  return `(pbs_cell_day(${dateText(id)}, '${timeZone}') collate "C")`;
}

/**
 * A date cell the database could read differently from JavaScript (a time with an offset that is not plain ISO, or no
 * real date). A table holding one in a filtered or sorted column is worked out in memory.
 */
const oddDate = (id: string) => `pbs_odd_date(${dateText(id)})`;

export type ViewPlan = { where: SQL; order: SQL[]; odd: SQL[]; fields: { propId: string; kind: FieldKind }[] };

/** The plan for a view's filter and sorts, or null when any part of it has to stay in memory. */
export function viewPlan(spec: Pick<ViewSpec, "filter" | "sorts">, props: P[], ctx: Pick<ViewCtx, "me" | "timeZone" | "weekStart" | "now">): ViewPlan | null {
  if (!ZONE.test(ctx.timeZone)) return null;
  const byId = new Map(props.map((p) => [p.id, p]));
  const fields = new Map<string, FieldKind>();
  let possible = true;
  const no = () => ((possible = false), null);
  const use = (p: P, kind: FieldKind) => (fields.set(p.id, kind), sql.raw(fieldExpr(kind, p.id, ctx.timeZone)));
  const range = (v: unknown): [string, string] | null => {
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return [v.slice(0, 10), v.slice(0, 10)];
    const rel = (v as { relative?: RelativeDate; n?: number } | null)?.relative;
    return rel ? (relativeRange(rel, ctx as ViewCtx, (v as { n?: number }).n ?? 7) ?? null) : null;
  };

  // Mirrors compileCondition: null means the condition doesn't filter.
  const condition = (c: Condition): SQL | null => {
    const p = byId.get(c.propId);
    if (!p) return null;
    const kind = fieldKind(p);
    if (!kind) return no();
    const raw = c.value as { token?: string } | string | number | null | undefined;
    if (raw && typeof raw === "object" && "token" in raw && !MANY_OPS.includes(c.op)) return no(); // a list operator reads its own value below
    const empty = c.op === "empty", filled = c.op === "not_empty";
    if (kind === "checkbox") {
      if (empty || c.op === "unchecked") return sql`not ${use(p, kind)}`;
      if (filled || c.op === "checked") return use(p, kind);
    } else {
      if (empty) return kind === "select" ? sql`coalesce(${use(p, kind)}, '') = ''` : sql`${use(p, kind)} is null`;
      if (filled) return kind === "select" ? sql`coalesce(${use(p, kind)}, '') <> ''` : sql`${use(p, kind)} is not null`;
      if (c.op === "checked") return sql`false`;
      if (c.op === "unchecked") return sql`true`;
    }
    if (MANY_OPS.includes(c.op)) {
      const ids = manyIds(c.value, ctx.me);
      if (!ids || kind !== "select" || c.op === "all_of") return null;
      const within = sql`coalesce(${use(p, kind)} in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)), false)`;
      return c.op === "any_of" ? within : sql`not ${within}`;
    }
    const val = c.value;
    if (!NO_VALUE.includes(c.op) && (val === undefined || val === null || val === "")) return null;
    if (kind === "number") {
      const n = Number(val);
      if (!Number.isFinite(n)) return null;
      const op = ({ eq: "=", neq: "is distinct from", gt: ">", lt: "<", gte: ">=", lte: "<=" } as Record<string, string>)[c.op];
      if (!op) return null;
      const test = sql`${use(p, kind)} ${sql.raw(op)} ${n}::float8`;
      return test;
    }
    if (kind === "select") {
      if (c.op === "is" || c.op === "is_not") {
        // Null counts as not matching; said outright only under "not", so that "is" can use an index.
        const same = typeof val === "string" ? sql`${use(p, kind)} = ${val}` : sql`false`;
        return c.op === "is" ? same : sql`not coalesce(${same}, false)`;
      }
      if (c.op === "group_is" || c.op === "group_is_not") {
        const ids = p.options.filter((o) => o.group === val).map((o) => o.id);
        const within = sql`coalesce(${use(p, kind)} in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)), false)`;
        return c.op === "group_is" ? within : sql`not ${within}`;
      }
      return null;
    }
    if (kind === "checkbox") return null;
    const d = use(p, kind);
    let test: SQL;
    if (c.op === "between") {
      const [a, b] = Array.isArray(val) ? val.map(range) : [null, null];
      if (!a || !b) return null;
      test = sql`${d} >= ${a[0]} and ${d} <= ${b[1]}`;
    } else {
      const rg = range(val);
      if (!rg) return null;
      const [lo, hi] = rg;
      if (c.op === "is" || c.op === "relative") test = sql`${d} >= ${lo} and ${d} <= ${hi}`;
      else if (c.op === "before") test = sql`${d} < ${lo}`;
      else if (c.op === "after") test = sql`${d} > ${hi}`;
      else if (c.op === "on_or_before") test = sql`${d} <= ${hi}`;
      else if (c.op === "on_or_after") test = sql`${d} >= ${lo}`;
      else return null;
    }
    return test;
  };
  const group = (g: FilterGroup): SQL | null => {
    const parts = g.children.map((c) => (isGroup(c) ? group(c) : condition(c))).filter((x): x is SQL => x !== null);
    if (!parts.length) return null;
    return sql`(${sql.join(parts.map((x) => sql`(${x})`), g.op === "or" ? sql` or ` : sql` and `)})`;
  };
  const where = group(spec.filter) ?? sql`true`;

  // Mirrors sortKey and sortOrder: empties last either way, then the stored order.
  const order: SQL[] = [];
  for (const s of spec.sorts) {
    const p = byId.get(s.propId);
    if (!p) continue;
    const kind = fieldKind(p);
    if (!kind) return null;
    const e = use(p, kind);
    const dir = sql.raw(s.dir === "asc" ? "asc nulls last" : "desc nulls last");
    if (kind === "select") {
      const ids = JSON.stringify(p.options.map((o) => o.id));
      // The place of the option in the property's list; a value that is no option any more counts as before the first.
      order.push(sql`(case when coalesce(${e}, '') <> '' then coalesce((select o.n from jsonb_array_elements_text(${ids}::jsonb) with ordinality o(id, n) where o.id = ${e} limit 1), 0) end) ${dir}`);
    } else order.push(sql`${e} ${dir}`);
  }
  if (!possible) return null;
  const used = [...fields].map(([propId, kind]) => ({ propId, kind }));
  return { where, order, odd: used.filter((f) => f.kind === "date").map((f) => sql.raw(oddDate(f.propId))), fields: used };
}

/** Tables past this many rows have their filtered and sorted fields indexed (server/view-indexes.ts). */
export const INDEX_FROM_ROWS = 10_000;

/** Notes the fields a large table's view used, at most once a day per field. */
export async function noteViewFields(db: { execute: (q: SQL) => Promise<unknown> }, workspaceId: string, databaseId: string, timeZone: string, fields: ViewPlan["fields"]): Promise<void> {
  if (!fields.length) return;
  const rows = fields.map((f) => sql`(${databaseId}::uuid, ${`${f.kind}:${f.propId}`}, ${workspaceId}::uuid, ${timeZone})`);
  await db.execute(sql`
    insert into view_indexes (database_id, field, workspace_id, time_zone) values ${sql.join(rows, sql`, `)}
    on conflict (database_id, field) do update set used_at = now(), time_zone = excluded.time_zone
    where view_indexes.used_at < now() - interval '1 day' or view_indexes.time_zone <> excluded.time_zone`);
}
