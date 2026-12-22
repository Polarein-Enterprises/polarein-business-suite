/*
 * The one way a database is born inside a page body (Notion's inline database): `/table`, a plain grid turned into a
 * database, a pasted or imported table, and scripts/convert-plain-tables.ts. No "use server" and no session, so
 * server actions and scripts share it; callers check access first.
 * The database is a hidden `database` page under the host page (`props.inline`, `props.block` = the block that
 * created it). Its views are the database's own (hostPageId null), the same tabs on its full page.
 */
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { BUILTIN_TEMPLATES, instantiate } from "@/lib/db-templates";
import { defaultOptions, parseConfig as parsePropConfig, statusDefaults } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";
import { seedTypes } from "@/lib/simple-table";
import { defaultSpec, readViewSpec } from "@/lib/views/spec";
import type { db as Db } from "./db";
import { schema } from "./db";
import { coerceImportedCell } from "./spreadsheet";
import { compileAll, lockRows } from "./table-engine";
import { homeUnder } from "./page-tree";

const { pages, databaseProps, databaseViews } = schema;
type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0];

export type InlineSeed = { columns: string[]; rows: string[][] };
export type InlineHost = { id: string; workspaceId: string; teamspaceId: string | null; ownerId: string | null };

/** A quick-start template for `/table`: any built-in except "blank" (Name, Status, Tags) and "salary" (needs its own paired table). */
export const startTemplate = (key?: string) => (key && key !== "blank" && key !== "salary" ? BUILTIN_TEMPLATES.find((t) => t.key === key) : undefined);

/** Creates the database (columns, a first view, seed rows) under `host`. Returns the database and its first view. */
export async function insertInlineDatabase(
  tx: Tx,
  o: { host: InlineHost; userId: string; blockId: string; title?: string; template?: string; seed?: InlineSeed; /** Exact columns (the first is the title), e.g. a Sub-table column's template. */ columns?: { name: string; type: Prop["type"]; options?: Prop["options"] }[] },
) {
  const { host, userId } = o;
  const tpl = o.seed ? undefined : startTemplate(o.template);
  const inst = tpl && instantiate(tpl.definition);
  const tplView = inst?.views.length ? inst.views : undefined;
  const title = o.title || tpl?.name || "Inline table";
  const stamp = { lastEditedBy: userId, lastEditedAt: new Date(), updatedAt: new Date() };
  await lockRows(tx, host.workspaceId);
  const home = await homeUnder(tx, host.id, host);
  const [table] = await tx
    .insert(pages)
    .values({
      workspaceId: host.workspaceId,
      ...home,
      parentId: host.id,
      kind: "database",
      title,
      iconEmoji: tpl?.definition.icon ?? "🗃️",
      position: generateKeyBetween(null, null),
      props: { inline: true, block: o.blockId } as unknown as Record<string, unknown>,
      createdBy: userId,
      ...stamp,
    })
    .returning({ id: pages.id });

  const status = { name: "Status", type: "status" as const, options: statusDefaults() };
  type Col = { id: string; name: string; type: Prop["type"]; options: Prop["options"]; position: string; config?: Prop["config"] };
  const keyed = (cols: Omit<Col, "position">[]): Col[] => {
    const keys = generateNKeysBetween(null, null, cols.length);
    return cols.map((c, i) => ({ ...c, position: keys[i] }));
  };
  const seeded = o.seed ? seedColumns(o.seed.columns) : [];
  const typed = o.seed ? typeSeed(o.seed, seeded) : { cols: [], cells: [] as Record<string, unknown>[] };
  const propRows: Col[] = o.seed
    ? keyed([
        ...typed.cols.map((c, i) => ({ id: c.id, name: seeded[i], type: i ? c.type : ("title" as const), options: c.options })),
        // A converted grid gets a Status column too, unless it already had one.
        ...(seeded.some((n) => n.toLowerCase() === "status") ? [] : [{ id: crypto.randomUUID(), ...status }]),
      ])
    : o.columns
      ? keyed(o.columns.map((c) => ({ id: crypto.randomUUID(), name: c.name, type: c.type, options: c.options ?? defaultOptions(c.type) })))
      : tpl
      ? keyed(compileAll(inst!.props).map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: parsePropConfig(p.type, p.config) })))
      : keyed([
          { id: crypto.randomUUID(), name: "Name", type: "title" as const, options: [] },
          { id: crypto.randomUUID(), ...status, options: [
            { id: "todo", name: "Not started", color: "gray" as const, group: "todo" as const },
            { id: "doing", name: "In progress", color: "blue" as const, group: "in_progress" as const },
            { id: "done", name: "Done", color: "green" as const, group: "complete" as const },
          ] },
          { id: crypto.randomUUID(), name: "Tags", type: "multi_select" as const, options: [] },
        ]);
  await tx.insert(databaseProps).values(
    propRows.map((p) => ({ id: p.id, databasePageId: table.id, name: p.name, type: p.type, options: p.options, ...(p.config ? { config: p.config } : {}), position: p.position })),
  );
  // A template brings its own views (Table, Board, Calendar, Timeline…); the first is the one the block opens on.
  const views = (tplView ?? [{ name: "Table", spec: defaultSpec("table") }]).map((v) => ({ name: v.name, spec: readViewSpec({ ...defaultSpec(v.spec.type), ...v.spec }, propRows) }));
  const viewKeys = generateNKeysBetween(null, null, views.length);
  const [view] = await tx
    .insert(databaseViews)
    .values(views.map((v, i) => ({ databasePageId: table.id, name: v.name, spec: v.spec, position: viewKeys[i], createdBy: userId })))
    .returning({ id: databaseViews.id });

  const seedRows = o.seed?.rows.filter((r) => r.some((c) => c.trim())) ?? [];
  if (seedRows.length) {
    const keys = generateNKeysBetween(null, null, seedRows.length);
    await tx.insert(pages).values(
      seedRows.map((r, i) => ({
        workspaceId: host.workspaceId,
        ...home,
        parentId: table.id,
        title: (r[0] ?? "").trim().slice(0, 2000),
        props: typed.cells[i] ?? {},
        position: keys[i],
        rowNumber: i + 1,
        createdBy: userId,
        ...stamp,
      })),
    );
  }
  return { databaseId: table.id, viewId: view.id };
}


/**
 * A converted grid's columns typed from their cells (seedTypes), and each kept row's values coerced to match
 * (`cells[i]` is the i-th non-blank row's props by column id). A column whose cells don't all read as its type stays Text.
 */
export function typeSeed(seed: InlineSeed, names: string[]) {
  const kept = seed.rows.filter((r) => r.some((c) => c.trim()));
  const types = seedTypes(seed);
  const cells: Record<string, unknown>[] = kept.map(() => ({}));
  const cols = names.map((name, i) => {
    const col: Prop = { id: crypto.randomUUID(), name, type: types[i] === "select" ? "select" : types[i], options: [], config: {}, description: null } as Prop;
    if (i === 0) return col;
    let out: unknown[] = [];
    try {
      out = kept.map((r) => coerceImportedCell(col, r[i] ?? ""));
    } catch {
      col.type = "text";
      col.options = [];
      out = kept.map((r) => coerceImportedCell(col, r[i] ?? ""));
    }
    out.forEach((val, k) => {
      if (val !== null && val !== undefined) cells[k][col.id] = val;
    });
    return col;
  });
  return { cols, cells };
}

/** Column names from a simple table's first row: trimmed, no braces (formulas use them), unique ignoring case, "Column N" when blank. */
export function seedColumns(cells: string[]): string[] {
  const seen = new Set<string>();
  return cells.map((c, i) => {
    const base = c.replace(/[{}]/g, "").trim().slice(0, 100) || (i ? `Column ${i + 1}` : "Name");
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    seen.add(name.toLowerCase());
    return name;
  });
}

