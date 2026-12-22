import "server-only";
/*
 * 7.2.12 & 7.2.20 Spreadsheet import (.csv, .tsv, .xlsx) + duplicate detection (merge, skip, keep).
 * Called by POST /api/databases/import (the route checks access on the target before parsing anything).
 * Not Server Actions: every export takes an already-checked user and target.
 * Each import is one transaction: a multi-sheet workbook makes all its tables or none.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import { cleanValue } from "@/lib/db-props";
import { MAPPABLE_TYPES, matchCell, nameIndex, resolveNewColumn } from "@/lib/import-mapping";
import { IMPORTABLE_TYPES, MAX_IMPORT_SHEETS, MAX_NEW_OPTIONS, type CellError, type DateOrder, type DuplicateMatch, type SheetPreview, type UnmatchedCells } from "@/lib/import-types";
import type { Prop, PropType } from "@/lib/props/types";
import { defaultSpec, validateViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getVisibleProps } from "./databases";
import { AppError, lastSiblingPosition, requireUnlockedSchema } from "./pages";
import { setRowLinks, viewableRowIds } from "./relations";
import type { CurrentUser } from "./session";
import { coerceImportedCell, detectImportDuplicates, inferColumnType, mergePreview, newOptionNames, planMerge, type ParsedSheet } from "./spreadsheet";
import { nextRowNumbers, recompute } from "./table-engine";
import { loadRows } from "./views";

const { auditLog, databaseProps, databaseViews, pages, rowLinks, users } = schema;
type Table = typeof pages.$inferSelect;
type Home = { teamspaceId: string | null; ownerId: string | null };
const importable = z.enum(IMPORTABLE_TYPES as [PropType, ...PropType[]]);
const MAX_REPORTED_ERRORS = 100;

/** Inferred field types and samples for each sheet (the rows stay on the server). */
export function previewSheets(sheets: ParsedSheet[], order: DateOrder): SheetPreview[] {
  return sheets.slice(0, MAX_IMPORT_SHEETS).map((s) => {
    let hasTitle = false;
    const columns = s.headers.map((header) => {
      const samples = s.rows.slice(0, 100).map((r) => r[header] ?? "");
      const type = inferColumnType(samples, header, !hasTitle, order);
      if (type === "title") hasTitle = true;
      return { header, type, samples: samples.filter(Boolean).slice(0, 5) };
    });
    if (!hasTitle && columns.length) columns[0].type = "title";
    return { name: s.name, headers: s.headers, columns, rowCount: s.rows.length };
  });
}

const mappingSchema = z.array(z.object({ header: z.string().min(1).max(100), targetPropId: z.string().min(1).max(64), newType: importable.optional() })).max(200);
export const existingConfigSchema = z.object({
  sheetIndex: z.number().int().min(0).max(MAX_IMPORT_SHEETS - 1).default(0),
  dateOrder: z.enum(["dmy", "mdy"]).default("dmy"),
  mappings: mappingSchema,
  matchPropId: z.string().min(1).max(64).default("auto"),
  defaultResolution: z.enum(["skip", "merge", "keep"]).default("skip"),
  decisions: z.record(z.string(), z.enum(["skip", "merge", "keep"])).default({}),
  mergeMode: z.enum(["fill", "overwrite"]).default("fill"),
});
export const newConfigSchema = z.object({
  dateOrder: z.enum(["dmy", "mdy"]).default("dmy"),
  sheets: z
    .array(
      z.object({
        index: z.number().int().min(0).max(MAX_IMPORT_SHEETS - 1),
        name: z.string().trim().min(1).max(100),
        columns: z.array(z.object({ header: z.string().min(1).max(100), type: importable })).min(1).max(100),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_SHEETS),
});

/** Person and Relation columns: lowercased name / email / row title → id, per prop id. */
type Lookups = Map<string, Map<string, string>>;

/**
 * Coerces every mapped cell; unreadable cells are left empty and reported (a bad date never fails the import).
 * Person and Relation cells go through `lookups`; parts nothing matches are left out and counted in `unmatched`.
 * Relation ids go to `links` (they live in row_links, not props).
 */
function readRows(
  sheet: ParsedSheet,
  cols: [string, Prop][],
  titleProp: Prop | undefined,
  order: DateOrder,
  errors: CellError[],
  lookups: Lookups = new Map(),
  unmatched = new Map<string, number>(),
) {
  return sheet.rows.map((r, rowIndex) => {
    let title = "";
    const cells: Record<string, unknown> = {};
    const links: Record<string, string[]> = {};
    for (const [header, p] of cols) {
      const raw = r[header] ?? "";
      if (p.id === titleProp?.id) {
        title = raw.trim().slice(0, 500);
        continue;
      }
      try {
        const index = lookups.get(p.id);
        if (index) {
          const m = matchCell(raw, index);
          if (m.unmatched) unmatched.set(header, (unmatched.get(header) ?? 0) + m.unmatched);
          if (p.type === "relation") {
            if (m.ids.length) links[p.id] = p.config?.relation?.limit === 1 ? m.ids.slice(0, 1) : m.ids;
          } else {
            const v = cleanValue(p, m.ids.length ? m.ids : null);
            if (v !== null && v !== undefined) cells[p.id] = v;
          }
          continue;
        }
        const v = coerceImportedCell(p, raw, order);
        if (v !== null && v !== undefined) cells[p.id] = v;
      } catch (e) {
        errors.push({ sheet: sheet.name, row: rowIndex + 2, column: header, value: raw.slice(0, 100), error: (e as Error).message });
      }
    }
    return { rowIndex, title, cells, links };
  });
}

/** Lookups for the mapped Person (active people in the workspace) and Relation (rows `user` can view) columns. */
async function buildLookups(user: CurrentUser, props: Prop[]): Promise<Lookups> {
  const out: Lookups = new Map();
  if (props.some((p) => p.type === "person")) {
    const people = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true)))
      .orderBy(asc(users.name));
    const index = nameIndex(people.map((u) => ({ id: u.id, names: [u.email, u.name] })));
    for (const p of props) if (p.type === "person") out.set(p.id, index);
  }
  for (const p of props) {
    const dbId = p.type === "relation" ? p.config?.relation?.databaseId : null;
    if (!dbId) continue;
    // ponytail: loads every row of the related table; fine at import sizes, page it if tables grow past ~50k rows.
    const rows = await db
      .select({ id: pages.id, title: pages.title, parentId: pages.parentId, accessRestricted: pages.accessRestricted })
      .from(pages)
      .where(and(eq(pages.parentId, dbId), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)))
      .orderBy(sql`${pages.position} collate "C"`);
    const ok = await viewableRowIds(user, rows);
    out.set(p.id, nameIndex(rows.filter((r) => ok.has(r.id)).map((r) => ({ id: r.id, names: [r.title] }))));
  }
  return out;
}

const unmatchedReport = (m: Map<string, number>): UnmatchedCells => [...m].map(([column, count]) => ({ column, count }));

/**
 * L6: an import adds at most MAX_NEW_OPTIONS options to a column. A new column past that becomes text (returns
 * true); an existing one refuses the import.
 */
function capOptions(sheet: ParsedSheet, header: string, p: Prop, isNew: boolean): boolean {
  if (p.type !== "select" && p.type !== "multi_select" && p.type !== "status") return false;
  const n = newOptionNames(p, sheet.rows.map((r) => r[header] ?? "")).size;
  if (n <= MAX_NEW_OPTIONS) return false;
  if (!isNew) throw new AppError("VALIDATION", `“${header}” would add ${n} new options to ${p.name} (up to ${MAX_NEW_OPTIONS}). Map it to a text column instead.`);
  p.type = "text";
  return true;
}

const errorReport = (errors: CellError[]) => ({ cellErrors: errors.slice(0, MAX_REPORTED_ERRORS), cellErrorCount: errors.length });

/** Resolves the existing-table mapping: which column each header fills, new columns to add, the rows read. */
async function planExisting(user: CurrentUser, table: Table, sheets: ParsedSheet[], v: z.infer<typeof existingConfigSchema>) {
  const sheet = sheets[v.sheetIndex];
  if (!sheet) throw new AppError("VALIDATION", "That sheet isn't in the file any more. Choose the file again.");
  const existingProps = await getVisibleProps(user, table.id); // 7.6 AC-25: an import can only read and fill the columns this person sees
  const props = existingProps.map((p) => ({ ...p, options: [...p.options] }));
  const titleProp = props.find((p) => p.type === "title");
  const cols: [string, Prop][] = [];
  const created: Prop[] = [];
  const textColumns: string[] = [];
  for (const m of v.mappings) {
    if (m.targetPropId === "skip" || !sheet.headers.includes(m.header)) continue;
    let targetId = m.targetPropId;
    if (targetId === "new") {
      // A field with this name already (any case): fill it rather than add a second one, as Notion does.
      const r = resolveNewColumn(m.header, props);
      if ("existingId" in r) targetId = r.existingId;
      else {
        const p: Prop = { id: crypto.randomUUID(), name: r.name, type: m.newType && m.newType !== "title" ? m.newType : "text", options: [], config: {}, description: null };
        if (capOptions(sheet, m.header, p, true)) textColumns.push(m.header);
        created.push(p);
        props.push(p);
        cols.push([m.header, p]);
        continue;
      }
    }
    const p = props.find((x) => x.id === targetId);
    if (!p) continue;
    if (!MAPPABLE_TYPES.includes(p.type)) throw new AppError("VALIDATION", `${p.name} is filled in automatically, so an import can't fill it.`);
    capOptions(sheet, m.header, p, false);
    cols.push([m.header, p]);
  }
  if (created.length) requireUnlockedSchema(table); // a locked table takes rows, not new columns
  const errors: CellError[] = [];
  const unmatched = new Map<string, number>();
  const lookups = await buildLookups(user, cols.map(([, p]) => p));
  const incoming = readRows(sheet, cols, titleProp, v.dateOrder, errors, lookups, unmatched);
  const grown = props.filter((p) => existingProps.some((o) => o.id === p.id && o.options.length !== p.options.length));
  if (grown.length) requireUnlockedSchema(table); // nor new options
  return { sheet, props, titleProp, created, grown, incoming, errors, textColumns, unmatched: unmatchedReport(unmatched) };
}

const mergeKey = (props: Prop[], id: string | null) => ({ title: props.find((p) => p.id === id)?.type === "title", propId: id });

/** Duplicate check for the wizard: matches with the fields a merge would change, and the cells it can't read. */
export async function checkImportDuplicates(user: CurrentUser, table: Table, sheets: ParsedSheet[], config: unknown) {
  const v = existingConfigSchema.parse(config);
  const { props, incoming, errors, unmatched } = await planExisting(user, table, sheets, v);
  const existing = await loadRows(table.id, { covers: false });
  const res = detectImportDuplicates({ incoming, existing, props, matchPropId: v.matchPropId });
  const byId = new Map(existing.map((r) => [r.id, r]));
  const matches: DuplicateMatch[] = res.matches.map((m) => {
    const cur = byId.get(m.existingRowId);
    return { ...m, changes: cur ? mergePreview(cur, incoming[m.incomingIndex], props, mergeKey(props, res.matchedPropId)) : [] };
  });
  return { matchedPropId: res.matchedPropId, matches, unmatched, ...errorReport(errors) };
}

/** Imports one sheet into an existing table with duplicate handling, in one transaction. */
export async function importIntoTable(user: CurrentUser, table: Table, sheets: ParsedSheet[], config: unknown) {
  const v = existingConfigSchema.parse(config);
  const plan = await planExisting(user, table, sheets, v);
  const existing = await loadRows(table.id, { covers: false });
  const { matches, matchedPropId } = detectImportDuplicates({ incoming: plan.incoming, existing, props: plan.props, matchPropId: v.matchPropId });
  const matchByIdx = new Map(matches.map((m) => [m.incomingIndex, m]));

  return db.transaction(async (tx) => {
    // The table row lock orders concurrent imports, so row positions and numbers are read inside the lock.
    await tx.select({ id: pages.id }).from(pages).where(eq(pages.id, table.id)).for("update");

    if (plan.created.length) {
      const [last] = await tx
        .select({ p: databaseProps.position })
        .from(databaseProps)
        .where(eq(databaseProps.databasePageId, table.id))
        .orderBy(sql`${databaseProps.position} collate "C" desc`)
        .limit(1);
      const keys = generateNKeysBetween(last?.p ?? null, null, plan.created.length);
      await tx.insert(databaseProps).values(plan.created.map((p, i) => ({ id: p.id, databasePageId: table.id, name: p.name, type: p.type, options: p.options, config: {}, position: keys[i] })));
    }
    for (const p of plan.grown) await tx.update(databaseProps).set({ options: p.options }).where(eq(databaseProps.id, p.id));

    // M5: re-read the matched rows under lock; merges apply on top of each other when two rows match one.
    const decide = (i: number) => v.decisions[String(i)] ?? v.defaultResolution;
    const mergeIds = [...new Set(matches.filter((m) => decide(m.incomingIndex) === "merge").map((m) => m.existingRowId))];
    const current = new Map(
      (mergeIds.length
        ? await tx
            .select({ id: pages.id, title: pages.title, props: pages.props })
            .from(pages)
            .where(and(inArray(pages.id, mergeIds), eq(pages.parentId, table.id), isNull(pages.deletedAt)))
            .for("update")
        : []
      ).map((r) => [r.id, { title: r.title, props: (r.props ?? {}) as Record<string, unknown> }]),
    );
    const before = new Map<string, { title?: string; props: Record<string, unknown> }>();
    const toInsert: typeof plan.incoming = [];
    // Relation cells as [row id, prop id, row ids]. A "fill" merge links only where the row has no links on that prop.
    const linkWrites: [string, string, string[]][] = [];
    const linked = new Set(
      mergeIds.length
        ? (await tx.selectDistinct({ fromRowId: rowLinks.fromRowId, propId: rowLinks.propId }).from(rowLinks).where(inArray(rowLinks.fromRowId, mergeIds))).map(
            (l) => `${l.fromRowId}:${l.propId}`,
          )
        : [],
    );
    const mergedRows = new Set<string>();
    let skipped = 0;
    for (const inc of plan.incoming) {
      const hit = matchByIdx.get(inc.rowIndex);
      const decision = hit ? decide(inc.rowIndex) : "keep";
      const cur = hit && current.get(hit.existingRowId);
      if (decision === "skip") skipped++;
      else if (decision === "keep" || !cur) toInsert.push(inc); // a matched row deleted meanwhile is added instead
      else {
        for (const [propId, ids] of Object.entries(inc.links)) {
          const k = `${hit.existingRowId}:${propId}`;
          if (v.mergeMode === "fill" && linked.has(k)) continue;
          linked.add(k);
          linkWrites.push([hit.existingRowId, propId, ids]);
          mergedRows.add(hit.existingRowId);
        }
        const m = planMerge(cur, inc, v.mergeMode, mergeKey(plan.props, matchedPropId));
        if (!m.changed) continue;
        const prev = before.get(hit.existingRowId) ?? { props: {} };
        if (m.title !== undefined && prev.title === undefined) prev.title = cur.title;
        for (const [k, old] of Object.entries(m.before)) if (!(k in prev.props)) prev.props[k] = old;
        before.set(hit.existingRowId, prev);
        mergedRows.add(hit.existingRowId);
        current.set(hit.existingRowId, { title: m.title ?? cur.title, props: m.props });
      }
    }

    const now = new Date();
    const edited = { lastEditedBy: user.id, lastEditedAt: now, updatedAt: now };
    for (const id of before.keys()) {
      const row = current.get(id)!;
      await tx.update(pages).set({ title: row.title, props: row.props, ...edited }).where(eq(pages.id, id));
    }
    const touched = [...before.keys()];
    if (toInsert.length) {
      const posKeys = generateNKeysBetween(await lastSiblingPosition(table, table.id, tx), null, toInsert.length);
      const nums = await nextRowNumbers(tx, table.id, toInsert.length);
      for (let start = 0; start < toInsert.length; start += 500) {
        const inserted = await tx
          .insert(pages)
          .values(
            toInsert.slice(start, start + 500).map((row, k) => ({
              workspaceId: table.workspaceId,
              teamspaceId: table.teamspaceId,
              ownerId: table.ownerId,
              parentId: table.id,
              title: row.title || "Imported row",
              props: row.cells,
              position: posKeys[start + k],
              rowNumber: nums[start + k],
              createdBy: user.id,
              ...edited,
            })),
          )
          .returning({ id: pages.id });
        touched.push(...inserted.map((x) => x.id));
        inserted.forEach((x, k) => {
          for (const [propId, ids] of Object.entries(toInsert[start + k].links)) linkWrites.push([x.id, propId, ids]);
        });
      }
    }
    // The same rules as linking by hand: rows `user` can view; a two-way relation needs edit on the other table.
    // ponytail: one setRowLinks per row (a few queries each); batch it if imports with many links get slow.
    for (const [rowId, propId, ids] of linkWrites) {
      await setRowLinks(tx, user, { id: rowId, parentId: table.id }, plan.props.find((p) => p.id === propId)!, ids);
    }
    if (touched.length) await recompute(tx, table, touched);

    await tx.insert(auditLog).values({
      workspaceId: user.workspaceId,
      actorId: user.id,
      pageId: table.id,
      action: "table.import",
      detail: {
        mode: "existing",
        inserted: toInsert.length,
        merged: mergedRows.size,
        skipped,
        mergeMode: v.mergeMode,
        newColumns: plan.created.map((p) => p.name),
        cellErrors: plan.errors.length,
        unmatched: plan.unmatched,
        // Previous values of every field a merge replaced, so it can be undone by hand.
        merges: [...before].map(([rowId, b]) => ({ rowId, ...b })),
      },
    });

    return {
      databaseId: table.id,
      databaseIds: [table.id],
      inserted: toInsert.length,
      merged: mergedRows.size,
      skipped,
      textColumns: plan.textColumns,
      unmatched: plan.unmatched,
      ...errorReport(plan.errors),
    };
  });
}

/** One new table per chosen sheet, all in one transaction. `home` and `parentId` were checked by resolveHome. */
export async function importIntoNewTables(user: CurrentUser, home: Home, parentId: string | null, sheets: ParsedSheet[], config: unknown) {
  const v = newConfigSchema.parse(config);
  const errors: CellError[] = [];
  const textColumns: string[] = [];
  const plans = v.sheets.map((choice) => {
    const sheet = sheets[choice.index];
    if (!sheet) throw new AppError("VALIDATION", "That sheet isn't in the file any more. Choose the file again.");
    const defs = choice.columns.filter((c) => sheet.headers.includes(c.header));
    const withTitle = defs.some((c) => c.type === "title") ? defs : [{ header: "", type: "title" as PropType }, ...defs];
    let titled = false;
    const props: Prop[] = withTitle.map((c) => {
      // One title column: a second one chosen in the wizard imports as text.
      const type: PropType = c.type === "title" && titled ? "text" : c.type;
      if (type === "title") titled = true;
      return { id: crypto.randomUUID(), name: c.header || "Name", type, options: [], config: {}, description: null };
    });
    const cols = withTitle.map((c, i) => [c.header, props[i]] as [string, Prop]).filter(([h]) => h);
    for (const [h, p] of cols) if (capOptions(sheet, h, p, true)) textColumns.push(`${choice.name} ▸ ${h}`);
    const titleProp = props.find((p) => p.type === "title")!;
    const rows = readRows(sheet, cols, titleProp, v.dateOrder, errors);
    return { name: choice.name, props, rows };
  });

  return db.transaction(async (tx) => {
    const tableKeys = generateNKeysBetween(await lastSiblingPosition(home, parentId, tx), null, plans.length);
    const databaseIds: string[] = [];
    let inserted = 0;
    const now = new Date();
    for (const [i, plan] of plans.entries()) {
      const [table] = await tx
        .insert(pages)
        .values({
          workspaceId: user.workspaceId,
          teamspaceId: home.teamspaceId,
          ownerId: home.ownerId,
          parentId,
          kind: "database",
          title: plan.name,
          iconEmoji: "🗃️",
          position: tableKeys[i],
          createdBy: user.id,
          lastEditedBy: user.id,
          lastEditedAt: now,
          updatedAt: now,
        })
        .returning({ id: pages.id });
      const colKeys = generateNKeysBetween(null, null, plan.props.length);
      await tx.insert(databaseProps).values(plan.props.map((p, k) => ({ id: p.id, databasePageId: table.id, name: p.name, type: p.type, options: p.options, config: {}, position: colKeys[k] })));
      await tx.insert(databaseViews).values({ databasePageId: table.id, name: "Table", spec: validateViewSpec(defaultSpec("table"), plan.props), position: "a0", createdBy: user.id });

      const rowKeys = plan.rows.length ? generateNKeysBetween(null, null, plan.rows.length) : [];
      const nums = plan.rows.length ? await nextRowNumbers(tx, table.id, plan.rows.length) : [];
      for (let start = 0; start < plan.rows.length; start += 500) {
        await tx.insert(pages).values(
          plan.rows.slice(start, start + 500).map((row, k) => ({
            workspaceId: user.workspaceId,
            teamspaceId: home.teamspaceId,
            ownerId: home.ownerId,
            parentId: table.id,
            title: row.title || `Row ${start + k + 1}`,
            props: row.cells,
            position: rowKeys[start + k],
            rowNumber: nums[start + k],
            createdBy: user.id,
            lastEditedBy: user.id,
            lastEditedAt: now,
            updatedAt: now,
          })),
        );
      }
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: table.id, action: "table.import", detail: { mode: "new", rows: plan.rows.length, columns: plan.props.length } });
      databaseIds.push(table.id);
      inserted += plan.rows.length;
    }
    return { databaseId: databaseIds[0], databaseIds, inserted, merged: 0, skipped: 0, textColumns, unmatched: [] as UnmatchedCells, ...errorReport(errors) };
  });
}
