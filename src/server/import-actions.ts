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
import { IMPORTABLE_TYPES, MAX_IMPORT_SHEETS, MAX_NEW_OPTIONS, type CellError, type DateOrder, type DuplicateMatch, type SheetPreview, type SkippedRow, type UnmatchedCells } from "@/lib/import-types";
import type { Prop, PropType } from "@/lib/props/types";
import { defaultSpec, validateViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getVisibleProps, getProps } from "./databases";
import { hiddenPropIds } from "./hidden-props";
import { atLeast } from "@/lib/access";
import { AppError, lastSiblingPosition, pageAccess, requireTeamspace, requireUnlockedSchema } from "./pages";
import { setRowLinks, viewableRowIds } from "./relations";
import type { CurrentUser } from "./session";
import { coerceImportedCell, detectImportDuplicates, inferColumnType, mergePreview, newOptionNames, planMerge, type ParsedSheet } from "./spreadsheet";
import { lockRows, MAX_ROWS, nextRowNumbers, recompute } from "./table-engine";
import { requireColumnRoom } from "./table-limits";
import { settleTable } from "./table-work";
import { loadRows } from "./views";
import { homeUnder } from "./page-tree";

const { auditLog, databaseProps, databaseViews, pages, rowLinks, users } = schema;
type Table = typeof pages.$inferSelect;
type Home = { teamspaceId: string | null; ownerId: string | null };
const importable = z.enum(IMPORTABLE_TYPES as [PropType, ...PropType[]]);
const MAX_REPORTED_ERRORS = 100;
/** TB-12 logic 5: rows go in 500 at a time, each batch its own transaction, so others can write in between. */
const BATCH = 500;
export type ImportOptions = { onProgress?: (done: number, total: number) => unknown; cancelled?: () => boolean };
const skippedRow = (sheet: ParsedSheet, i: number, reason: string): SkippedRow => ({ sheet: sheet.name, line: sheet.lines?.[i] ?? i + 2, reason, values: sheet.rows[i] });
/** Why a batch stopped the import, in words for the person. */
function stopReason(e: unknown): string {
  if (e instanceof AppError) return e.message;
  console.error(e);
  return "The import stopped early because of a server error.";
}

/*
 * An import runs for a long time, so what it was allowed at the start is asked again before every batch, under the row lock.
 * Each of these throws the reason in words for the person.
 */
async function stillHere(user: CurrentUser): Promise<CurrentUser> {
  const [me] = await db.select({ active: users.active, removedAt: users.removedAt, role: users.role }).from(users).where(eq(users.id, user.id));
  if (!me?.active || me.removedAt) throw new AppError("FORBIDDEN", "You can no longer use this organisation, so the import stopped.");
  return { ...user, role: me.role };
}

/** The person may still edit the table, and every column being filled is there, of the same type and not hidden from them. */
async function stillAllowed(user: CurrentUser, tableId: string, columns: Prop[]) {
  const now = await stillHere(user);
  const access = await pageAccess(now, tableId);
  if (access?.page.deletedAt) throw new AppError("CONFLICT", "The table was moved to Trash.");
  if (!access?.level || !atLeast(access.level, "edit")) throw new AppError("FORBIDDEN", "You can no longer edit this table.");
  const live = new Map((await getProps(tableId)).map((p) => [p.id, p]));
  const hidden = await hiddenPropIds(now, tableId);
  for (const c of columns) {
    const p = live.get(c.id);
    if (!p) throw new AppError("CONFLICT", `The column ${c.name} was deleted.`);
    if (p.type !== c.type || p.config?.relation?.databaseId !== c.config?.relation?.databaseId) throw new AppError("CONFLICT", `The column ${c.name} changed type.`);
    if (hidden.has(c.id)) throw new AppError("FORBIDDEN", `The column ${c.name} is now hidden from you.`);
  }
  return live;
}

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
    let failed: string | undefined; // TB-12 logic 6: a line that fails is skipped; the rest still import
    for (const [header, p] of cols) {
      const raw = r[header] ?? "";
      if (p.id === titleProp?.id) {
        title = raw.trim().slice(0, 500);
        if (!title) failed ??= `No ${header}`;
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
        errors.push({ sheet: sheet.name, row: sheet.lines?.[rowIndex] ?? rowIndex + 2, column: header, value: raw.slice(0, 100), error: (e as Error).message });
        failed ??= `${header}: ${(e as Error).message}`;
      }
    }
    return { rowIndex, title, cells, links, failed };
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
  // Options this import adds, per column: only these are appended to what the column holds when the rows are written.
  const added = new Map(grown.map((p) => [p.id, p.options.filter((o) => !existingProps.find((x) => x.id === p.id)!.options.some((y) => y.id === o.id))]));
  return { sheet, props, titleProp, created, grown, added, columns: cols.map(([, p]) => p), incoming, errors, textColumns, unmatched: unmatchedReport(unmatched) };
}

const mergeKey = (props: Prop[], id: string | null) => ({ title: props.find((p) => p.id === id)?.type === "title", propId: id });

/** Duplicate check for the wizard: matches with the fields a merge would change, and the cells it can't read. */
export async function checkImportDuplicates(user: CurrentUser, table: Table, sheets: ParsedSheet[], config: unknown) {
  const v = existingConfigSchema.parse(config);
  const { props, incoming, errors, unmatched } = await planExisting(user, table, sheets, v);
  const existing = await loadRows(table.id, { covers: false });
  const res = detectImportDuplicates({ incoming: incoming.filter((r) => !r.failed), existing, props, matchPropId: v.matchPropId });
  const byId = new Map(existing.map((r) => [r.id, r]));
  // The wizard lists 50 of them; a 50,000-line file must not send every change back.
  const matches: DuplicateMatch[] = res.matches.slice(0, 500).map((m) => {
    const cur = byId.get(m.existingRowId);
    return { ...m, changes: cur ? mergePreview(cur, incoming[m.incomingIndex], props, mergeKey(props, res.matchedPropId)) : [] };
  });
  return { matchedPropId: res.matchedPropId, matches, matchCount: res.matches.length, unmatched, ...errorReport(errors) };
}

/** Imports one sheet into an existing table with duplicate handling, 500 lines to a transaction. */
/*
 * One import into a table at a time: duplicates are matched against the rows as they were when the import started.
 * ponytail: per web process (there is one); a row in the database would cover several.
 */
const importing: Set<string> = ((globalThis as { __pbsImporting?: Set<string> }).__pbsImporting ??= new Set());

export async function importIntoTable(user: CurrentUser, table: Table, sheets: ParsedSheet[], config: unknown, o: ImportOptions = {}) {
  if (importing.has(table.id)) throw new AppError("CONFLICT", "Someone is already importing into this table. Try again when that has finished.");
  importing.add(table.id);
  try {
    return await intoTable(user, table, sheets, config, o);
  } finally {
    importing.delete(table.id);
  }
}

async function intoTable(user: CurrentUser, table: Table, sheets: ParsedSheet[], config: unknown, o: ImportOptions) {
  const v = existingConfigSchema.parse(config);
  await settleTable(table.id); // matching and new options read finished values only
  const plan = await planExisting(user, table, sheets, v);
  const existing = await loadRows(table.id, { covers: false });
  const good = plan.incoming.filter((r) => !r.failed);
  const { matches, matchedPropId } = detectImportDuplicates({ incoming: good, existing, props: plan.props, matchPropId: v.matchPropId });
  const matchByIdx = new Map(matches.map((m) => [m.incomingIndex, m]));
  const decide = (i: number) => v.decisions[String(i)] ?? v.defaultResolution;

  const skipped: SkippedRow[] = plan.incoming.filter((r) => r.failed).map((r) => skippedRow(plan.sheet, r.rowIndex, r.failed!));
  const before = new Map<string, { title?: string; props: Record<string, unknown> }>();
  const linked = new Set<string>();
  const mergedRows = new Set<string>();
  let inserted = 0;
  let stopped: string | undefined;
  let done = 0;

  for (let from = 0; from < Math.max(good.length, 1); from += BATCH) {
    const batch = good.slice(from, from + BATCH);
    if (from && o.cancelled?.()) stopped = "The import was cancelled.";
    if (stopped) break;
    try {
      await db.transaction(async (tx) => {
        await lockRows(tx, user.workspaceId);
        const live = await stillAllowed(user, table.id, from ? plan.columns : plan.columns.filter((c) => !plan.created.includes(c)));
        // The table row lock orders concurrent imports, so row positions and numbers are read inside the lock.
        await tx.select({ id: pages.id }).from(pages).where(eq(pages.id, table.id)).for("update");

        // New columns and options go in with the first rows: a first batch that fails leaves the table as it was.
        if (!from) {
          if (plan.created.length) {
            await requireColumnRoom(tx, table.id, plan.created.length);
            const [last] = await tx
              .select({ p: databaseProps.position })
              .from(databaseProps)
              .where(eq(databaseProps.databasePageId, table.id))
              .orderBy(sql`${databaseProps.position} collate "C" desc`)
              .limit(1);
            const keys = generateNKeysBetween(last?.p ?? null, null, plan.created.length);
            await tx.insert(databaseProps).values(plan.created.map((p, i) => ({ id: p.id, databasePageId: table.id, name: p.name, type: p.type, options: p.options, config: {}, position: keys[i] })));
          }
          // The column's options as they are now, plus the new ones. A name someone added meanwhile is used instead of a twin.
          for (const [propId, mine] of plan.added) {
            const options = [...live.get(propId)!.options];
            const instead = new Map<string, string>();
            for (const o of mine) {
              const same = options.find((x) => x.name.toLowerCase() === o.name.toLowerCase());
              if (same) instead.set(o.id, same.id);
              else options.push(o);
            }
            await tx.update(databaseProps).set({ options }).where(eq(databaseProps.id, propId));
            if (instead.size)
              for (const r of good) {
                const v = r.cells[propId];
                if (typeof v === "string") r.cells[propId] = instead.get(v) ?? v;
                else if (Array.isArray(v)) r.cells[propId] = v.map((x) => instead.get(x as string) ?? x);
              }
          }
        }

        // M5: re-read the matched rows under lock; merges apply on top of each other when two rows match one.
        const mergeIds = [...new Set(batch.flatMap((r) => (matchByIdx.has(r.rowIndex) && decide(r.rowIndex) === "merge" ? [matchByIdx.get(r.rowIndex)!.existingRowId] : [])))];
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
        const changed = new Set<string>();
        let toInsert: typeof batch = [];
        // Relation cells as [row id, prop id, row ids]. A "fill" merge links only where the row has no links on that prop.
        const linkWrites: [string, string, string[]][] = [];
        if (mergeIds.length)
          for (const l of await tx.selectDistinct({ fromRowId: rowLinks.fromRowId, propId: rowLinks.propId }).from(rowLinks).where(inArray(rowLinks.fromRowId, mergeIds))) linked.add(`${l.fromRowId}:${l.propId}`);
        for (const inc of batch) {
          const hit = matchByIdx.get(inc.rowIndex);
          const decision = hit ? decide(inc.rowIndex) : "keep";
          const cur = hit && current.get(hit.existingRowId);
          if (decision === "skip") skipped.push(skippedRow(plan.sheet, inc.rowIndex, "Already in the table"));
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
            changed.add(hit.existingRowId);
            current.set(hit.existingRowId, { title: m.title ?? cur.title, props: m.props });
          }
        }

        const now = new Date();
        const edited = { lastEditedBy: user.id, lastEditedAt: now, updatedAt: now };
        for (const id of changed) {
          const row = current.get(id)!;
          await tx.update(pages).set({ title: row.title, props: row.props, ...edited }).where(eq(pages.id, id));
        }
        const touched = [...changed];
        if (toInsert.length) {
          const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt)));
          const room = Math.max(0, MAX_ROWS - n);
          for (const r of toInsert.slice(room)) skipped.push(skippedRow(plan.sheet, r.rowIndex, "Table is full"));
          toInsert = toInsert.slice(0, room);
        }
        if (toInsert.length) {
          const tableHome = await homeUnder(tx, table.id, table);
          const posKeys = generateNKeysBetween(await lastSiblingPosition(table, table.id, tx), null, toInsert.length);
          const nums = await nextRowNumbers(tx, table.id, toInsert.length);
          const rows = await tx
            .insert(pages)
            .values(
              toInsert.map((row, k) => ({
                workspaceId: table.workspaceId,
                ...tableHome,
                parentId: table.id,
                title: row.title || "Imported row",
                props: row.cells,
                position: posKeys[k],
                rowNumber: nums[k],
                createdBy: user.id,
                ...edited,
              })),
            )
            .returning({ id: pages.id });
          touched.push(...rows.map((x) => x.id));
          rows.forEach((x, k) => {
            for (const [propId, ids] of Object.entries(toInsert[k].links)) linkWrites.push([x.id, propId, ids]);
          });
        }
        // The same rules as linking by hand: rows `user` can view; a two-way relation needs edit on the other table.
        // ponytail: one setRowLinks per row (a few queries each); batch it if imports with many links get slow.
        for (const [rowId, propId, ids] of linkWrites) {
          await setRowLinks(tx, user, { id: rowId, parentId: table.id }, plan.props.find((p) => p.id === propId)!, ids);
        }
        if (touched.length) await recompute(tx, table, touched);
        inserted += toInsert.length;
      });
    } catch (e) {
      if (!from) throw e; // nothing was written
      stopped = stopReason(e);
      break;
    }
    done = from + batch.length;
    await o.onProgress?.(done, good.length);
  }
  if (stopped) for (const r of good.slice(done)) skipped.push(skippedRow(plan.sheet, r.rowIndex, stopped));
  skipped.sort((a, b) => a.line - b.line);

  await db.insert(auditLog).values({
    workspaceId: user.workspaceId,
    actorId: user.id,
    pageId: table.id,
    action: "table.import",
    detail: {
      mode: "existing",
      inserted,
      merged: mergedRows.size,
      skipped: skipped.length,
      mergeMode: v.mergeMode,
      newColumns: plan.created.map((p) => p.name),
      cellErrors: plan.errors.length,
      unmatched: plan.unmatched,
      ...(stopped ? { stopped } : {}),
      // Previous values of every field a merge replaced, so it can be undone by hand.
      merges: [...before].map(([rowId, b]) => ({ rowId, ...b })),
    },
  });

  return {
    databaseId: table.id,
    databaseIds: [table.id],
    inserted,
    merged: mergedRows.size,
    skipped: skipped.length,
    skippedRows: skipped,
    stopped,
    textColumns: plan.textColumns,
    unmatched: plan.unmatched,
    ...errorReport(plan.errors),
  };
}

/** One new table per chosen sheet, 500 lines to a transaction. `home` and `parentId` were checked by resolveHome. */
export async function importIntoNewTables(user: CurrentUser, home: Home, parentId: string | null, sheets: ParsedSheet[], config: unknown, o: ImportOptions = {}) {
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
    return { sheet, name: choice.name, props, rows };
  });

  const skipped: SkippedRow[] = plans.flatMap((p) => p.rows.filter((r) => r.failed).map((r) => skippedRow(p.sheet, r.rowIndex, r.failed!)));
  const total = plans.reduce((n, p) => n + p.rows.filter((r) => !r.failed).length, 0);
  const databaseIds: string[] = [];
  let inserted = 0;
  let done = 0;
  let stopped: string | undefined;
  for (const plan of plans) {
    const good = plan.rows.filter((r) => !r.failed);
    let tableId = "";
    let at = 0;
    for (; at < Math.max(good.length, 1); at += BATCH) {
      if (databaseIds.length && o.cancelled?.()) stopped = "The import was cancelled.";
      if (stopped) break;
      const batch = good.slice(at, at + BATCH);
      try {
        const id = await db.transaction(async (tx) => {
          await lockRows(tx, user.workspaceId);
          const now = new Date();
          let id = tableId;
          if (id) await stillAllowed(user, id, plan.props);
          else {
            const who = await stillHere(user);
            // The destination, asked again for each table.
            if (parentId) {
              const a = await pageAccess(who, parentId);
              if (!a?.level || a.page.deletedAt || !atLeast(a.level, "edit")) throw new AppError("FORBIDDEN", "You can no longer add pages there.");
              home = await homeUnder(tx, parentId, home);
            } else if (home.teamspaceId) await requireTeamspace(who, home.teamspaceId);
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
                position: generateNKeysBetween(await lastSiblingPosition(home, parentId, tx), null, 1)[0],
                createdBy: user.id,
                lastEditedBy: user.id,
                lastEditedAt: now,
                updatedAt: now,
              })
              .returning({ id: pages.id });
            id = table.id;
            const colKeys = generateNKeysBetween(null, null, plan.props.length);
            await tx.insert(databaseProps).values(plan.props.map((p, k) => ({ id: p.id, databasePageId: id, name: p.name, type: p.type, options: p.options, config: {}, position: colKeys[k] })));
            await tx.insert(databaseViews).values({ databasePageId: id, name: "Table", spec: validateViewSpec(defaultSpec("table"), plan.props), position: "a0", createdBy: user.id });
            await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: id, action: "table.import", detail: { mode: "new", rows: good.length, columns: plan.props.length } });
          }
          if (batch.length) {
            const rowHome = await homeUnder(tx, id);
            const rowKeys = generateNKeysBetween(await lastSiblingPosition(home, id, tx), null, batch.length);
            const nums = await nextRowNumbers(tx, id, batch.length);
            await tx.insert(pages).values(
              batch.map((row, k) => ({
                workspaceId: user.workspaceId,
                ...rowHome,
                parentId: id,
                title: row.title || `Row ${at + k + 1}`,
                props: row.cells,
                position: rowKeys[k],
                rowNumber: nums[k],
                createdBy: user.id,
                lastEditedBy: user.id,
                lastEditedAt: now,
                updatedAt: now,
              })),
            );
          }
          return id;
        });
        if (!tableId) databaseIds.push((tableId = id));
      } catch (e) {
        if (!databaseIds.length) throw e; // nothing was written
        stopped = stopReason(e);
        break;
      }
      inserted += batch.length;
      done += batch.length;
      await o.onProgress?.(done, total);
    }
    if (stopped) for (const r of good.slice(at)) skipped.push(skippedRow(plan.sheet, r.rowIndex, stopped));
  }
  return { databaseId: databaseIds[0], databaseIds, inserted, merged: 0, skipped: skipped.length, skippedRows: skipped, stopped, textColumns, unmatched: [] as UnmatchedCells, ...errorReport(errors) };
}
