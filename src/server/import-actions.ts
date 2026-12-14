"use server";

/*
 * 7.2.12 & 7.2.20 Spreadsheet import (.csv, .xlsx, .xls) + duplicate detection (merge, skip, keep).
 */
import { eq, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  coerceImportedCell,
  detectImportDuplicates,
  IMPORTABLE_TYPES,
  inferColumnType,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  MAX_IMPORT_SHEETS,
  parseSpreadsheetBuffer,
  type DuplicateMatch,
  type DuplicateResolution,
} from "@/lib/spreadsheet";
import { PROP_TYPES } from "@/lib/props/registry";
import type { Prop, PropType } from "@/lib/props/types";
import { defaultSpec, validateViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { AppError, lastSiblingPosition, requirePage, requireTeamspace } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";
import { nextRowNumbers, recompute } from "./table-engine";
import { loadRows } from "./views";

const { auditLog, databaseProps, databaseViews, pages } = schema;
const uuid = z.uuid();

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the import settings and try again." };
    throw e;
  }
}

export type InferredSheetPreview = {
  name: string;
  headers: string[];
  columns: { header: string; type: PropType; samples: string[] }[];
  rows: Record<string, string>[];
};

/** Parses an uploaded spreadsheet FormData (`file`) and infers field types for each sheet. */
export async function parseImportFileAction(formData: FormData) {
  return run(async () => {
    await getCurrentUser();
    const file = formData.get("file");
    if (!(file instanceof File)) throw new AppError("VALIDATION", "Choose a .csv, .xlsx or .xls file.");
    if (file.size === 0) throw new AppError("VALIDATION", "This file is empty.");
    if (file.size > MAX_IMPORT_BYTES) throw new AppError("VALIDATION", "Files up to 10 MB can be imported.");

    const buf = new Uint8Array(await file.arrayBuffer());
    const sheets = parseSpreadsheetBuffer(file.name, buf);
    if (!sheets.length) throw new AppError("VALIDATION", "No sheets or rows found in that file.");

    return sheets.slice(0, MAX_IMPORT_SHEETS).map((s): InferredSheetPreview => {
      let hasTitle = false;
      const columns = s.headers.map((header) => {
        const samples = s.rows.slice(0, 100).map((r) => r[header] ?? "");
        const inferred = inferColumnType(samples, header, !hasTitle);
        if (inferred === "title") hasTitle = true;
        return { header, type: inferred, samples: samples.slice(0, 5) };
      });
      if (!hasTitle && columns.length) columns[0].type = "title";
      return { name: s.name, headers: s.headers, columns, rows: s.rows.slice(0, MAX_IMPORT_ROWS) };
    });
  }, false);
}

/** Checks incoming rows against an existing database for duplicate email, phone or chosen column values. */
export async function checkImportDuplicatesAction(input: {
  databaseId: string;
  mappings: { header: string; targetPropId: string | "new" | "skip"; newType?: PropType }[];
  rows: Record<string, string>[];
  matchPropId: string | "auto";
}) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({
        databaseId: uuid,
        mappings: z.array(z.object({ header: z.string(), targetPropId: z.string(), newType: z.enum(PROP_TYPES).optional() })),
        rows: z.array(z.record(z.string(), z.string())).max(MAX_IMPORT_ROWS),
        matchPropId: z.string().min(1),
      })
      .parse(input);
    const table = await requirePage(user, v.databaseId, "edit");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");
    const props = (await getProps(table.id)) as Prop[];
    const existing = await loadRows(table.id, { covers: false });
    const titleProp = props.find((p) => p.type === "title");
    const propById = new Map(props.map((p) => [p.id, p]));

    const incoming = v.rows.map((r, rowIndex) => {
      let title = "";
      const cells: Record<string, unknown> = {};
      for (const m of v.mappings) {
        if (m.targetPropId === "skip" || m.targetPropId === "new") continue;
        const p = propById.get(m.targetPropId);
        if (!p) continue;
        const raw = r[m.header] ?? "";
        if (p.id === titleProp?.id) title = raw.trim();
        else {
          const clone = { ...p, options: [...p.options] };
          cells[p.id] = coerceImportedCell(clone, raw);
        }
      }
      return { rowIndex, title, cells };
    });

    return detectImportDuplicates({ incoming, existing, props, matchPropId: v.matchPropId }) as {
      matchedPropId: string | null;
      matches: DuplicateMatch[];
    };
  }, false);
}

const newSheetSchema = z.object({
  mode: z.literal("new"),
  teamspaceId: uuid.nullish(),
  parentId: uuid.nullish(),
  sheets: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        columns: z.array(z.object({ header: z.string().min(1).max(100), type: z.enum(IMPORTABLE_TYPES as [PropType, ...PropType[]]) })).min(1).max(100),
        rows: z.array(z.record(z.string(), z.string())).max(MAX_IMPORT_ROWS),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_SHEETS),
});

const existingImportSchema = z.object({
  mode: z.literal("existing"),
  databaseId: uuid,
  mappings: z.array(
    z.object({
      header: z.string().min(1).max(100),
      targetPropId: z.string().min(1),
      newType: z.enum(IMPORTABLE_TYPES as [PropType, ...PropType[]]).optional(),
    }),
  ),
  rows: z.array(z.record(z.string(), z.string())).max(MAX_IMPORT_ROWS),
  matchPropId: z.string().default("auto"),
  defaultResolution: z.enum(["skip", "merge", "keep"]).default("skip"),
  decisions: z.record(z.string(), z.enum(["skip", "merge", "keep"])).default({}),
});

/** Imports parsed spreadsheet sheets into new tables (1 per sheet) or into an existing table with duplicate handling. */
export async function executeSpreadsheetImport(input: z.infer<typeof newSheetSchema> | z.infer<typeof existingImportSchema>) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.discriminatedUnion("mode", [newSheetSchema, existingImportSchema]).parse(input);

    if (v.mode === "new") {
      let home: { teamspaceId: string | null; ownerId: string | null };
      if (v.parentId) {
        const parent = await requirePage(user, v.parentId);
        home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
      } else if (v.teamspaceId) {
        await requireTeamspace(user, v.teamspaceId);
        home = { teamspaceId: v.teamspaceId, ownerId: null };
      } else {
        home = { teamspaceId: null, ownerId: user.id };
      }

      const createdDatabaseIds: string[] = [];
      let totalRows = 0;

      for (const sheet of v.sheets) {
        const dbId = await db.transaction(async (tx) => {
          const pos = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
          const [table] = await tx
            .insert(pages)
            .values({
              workspaceId: user.workspaceId,
              teamspaceId: home.teamspaceId,
              ownerId: home.ownerId,
              parentId: v.parentId ?? null,
              kind: "database",
              title: sheet.name,
              iconEmoji: "🗃️",
              position: pos,
              createdBy: user.id,
              ...touch(user),
            })
            .returning({ id: pages.id });

          // Ensure at least one title column exists cleanly.
          const hasTitleCol = sheet.columns.some((c) => c.type === "title");
          const colDefs = hasTitleCol
            ? sheet.columns
            : [{ header: "Name", type: "title" as PropType, synthetic: true }, ...sheet.columns.map((c) => ({ ...c, synthetic: false }))];

          const colKeys = generateNKeysBetween(null, null, colDefs.length);
          const props: (Prop & { header: string; synthetic?: boolean })[] = colDefs.map((c, i) => ({
            id: crypto.randomUUID(),
            name: c.header,
            type: c.type,
            options: [],
            config: {},
            description: null,
            header: c.header,
            synthetic: "synthetic" in c ? c.synthetic : false,
          }));

          const titleProp = props.find((p) => p.type === "title")!;
          const rowPositions = sheet.rows.length ? generateNKeysBetween(null, null, sheet.rows.length) : [];
          const rowNumbers = sheet.rows.length ? await nextRowNumbers(tx, table.id, sheet.rows.length) : [];

          const parsedRows = sheet.rows.map((r, idx) => {
            const cells: Record<string, unknown> = {};
            for (const p of props) {
              if (p.id === titleProp.id || p.synthetic) continue;
              const raw = r[p.header] ?? "";
              const cleaned = coerceImportedCell(p, raw);
              if (cleaned !== null && cleaned !== undefined) cells[p.id] = cleaned;
            }
            const rawTitle = titleProp.synthetic ? `Row ${idx + 1}` : (r[titleProp.header] ?? "").trim() || `Row ${idx + 1}`;
            return { title: rawTitle.slice(0, 2000), cells };
          });

          await tx.insert(databaseProps).values(
            props.map((p, i) => ({
              id: p.id,
              databasePageId: table.id,
              name: p.name,
              type: p.type,
              options: p.options,
              config: {},
              position: colKeys[i],
            })),
          );

          await tx.insert(databaseViews).values({
            databasePageId: table.id,
            name: "Table",
            spec: validateViewSpec(defaultSpec("table"), props),
            position: "a0",
            createdBy: user.id,
          });

          const now = new Date();
          for (let start = 0; start < parsedRows.length; start += 500) {
            const slice = parsedRows.slice(start, start + 500);
            await tx.insert(pages).values(
              slice.map((row, k) => ({
                workspaceId: user.workspaceId,
                teamspaceId: home.teamspaceId,
                ownerId: home.ownerId,
                parentId: table.id,
                title: row.title,
                props: row.cells,
                position: rowPositions[start + k],
                rowNumber: rowNumbers[start + k],
                createdBy: user.id,
                lastEditedBy: user.id,
                lastEditedAt: now,
                updatedAt: now,
              })),
            );
          }

          await tx.insert(auditLog).values({
            workspaceId: user.workspaceId,
            actorId: user.id,
            pageId: table.id,
            action: "table.import",
            detail: { mode: "new", rows: parsedRows.length, columns: props.length },
          });

          totalRows += parsedRows.length;
          return table.id;
        });
        createdDatabaseIds.push(dbId);
      }

      return { databaseId: createdDatabaseIds[0], databaseIds: createdDatabaseIds, inserted: totalRows, merged: 0, skipped: 0 };
    }

    // Mode: existing table
    const table = await requirePage(user, v.databaseId, "edit");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Table not found.");

    return db.transaction(async (tx) => {
      const existingProps = (await getProps(table.id)) as Prop[];
      const mutableProps = existingProps.map((p) => ({ ...p, options: [...p.options] }));
      const titleProp = mutableProps.find((p) => p.type === "title");
      const lastCol = (
        await tx
          .select({ p: databaseProps.position })
          .from(databaseProps)
          .where(eq(databaseProps.databasePageId, table.id))
          .orderBy(sql`${databaseProps.position} collate "C" desc`)
          .limit(1)
      )[0]?.p;

      // Create any new columns requested by mapping
      const newMaps = v.mappings.filter((m) => m.targetPropId === "new");
      const newColKeys = newMaps.length ? generateNKeysBetween(lastCol ?? null, null, newMaps.length) : [];
      const headerToProp = new Map<string, Prop>();
      let newIdx = 0;

      for (const m of v.mappings) {
        if (m.targetPropId === "skip") continue;
        if (m.targetPropId === "new") {
          const type: PropType = m.newType && m.newType !== "title" ? m.newType : "text";
          const created: Prop = { id: crypto.randomUUID(), name: m.header, type, options: [], config: {}, description: null };
          await tx.insert(databaseProps).values({
            id: created.id,
            databasePageId: table.id,
            name: created.name,
            type: created.type,
            options: [],
            config: {},
            position: newColKeys[newIdx++],
          });
          mutableProps.push(created);
          headerToProp.set(m.header, created);
        } else {
          const found = mutableProps.find((p) => p.id === m.targetPropId);
          if (found) headerToProp.set(m.header, found);
        }
      }

      const incoming = v.rows.map((r, rowIndex) => {
        let title = "";
        const cells: Record<string, unknown> = {};
        for (const [header, p] of headerToProp) {
          const raw = r[header] ?? "";
          if (p.id === titleProp?.id) title = raw.trim();
          else {
            const val = coerceImportedCell(p, raw);
            if (val !== null && val !== undefined) cells[p.id] = val;
          }
        }
        return { rowIndex, title, cells };
      });

      const existingRows = await loadRows(table.id, { covers: false });
      const { matches } = detectImportDuplicates({ incoming, existing: existingRows, props: mutableProps, matchPropId: v.matchPropId });
      const matchByIdx = new Map(matches.map((m) => [m.incomingIndex, m]));
      const existingById = new Map(existingRows.map((r) => [r.id, r]));

      const toInsert: typeof incoming = [];
      let merged = 0;
      let skipped = 0;
      const touchedIds: string[] = [];
      const now = new Date();

      for (const inc of incoming) {
        const hit = matchByIdx.get(inc.rowIndex);
        if (!hit) {
          toInsert.push(inc);
          continue;
        }
        const decision: DuplicateResolution = v.decisions[String(inc.rowIndex)] ?? v.defaultResolution;
        if (decision === "skip") {
          skipped++;
        } else if (decision === "keep") {
          toInsert.push(inc);
        } else {
          const cur = existingById.get(hit.existingRowId);
          if (cur) {
            const mergedProps = { ...cur.props, ...inc.cells };
            await tx
              .update(pages)
              .set({
                ...(inc.title ? { title: inc.title.slice(0, 2000) } : {}),
                props: mergedProps,
                lastEditedBy: user.id,
                lastEditedAt: now,
                updatedAt: now,
              })
              .where(eq(pages.id, cur.id));
            touchedIds.push(cur.id);
            merged++;
          }
        }
      }

      // Persist newly discovered select/multi_select/status options back to databaseProps.
      for (const p of mutableProps) {
        const orig = existingProps.find((x) => x.id === p.id);
        if (!orig || p.options.length !== orig.options.length) {
          await tx.update(databaseProps).set({ options: p.options }).where(eq(databaseProps.id, p.id));
        }
      }

      if (toInsert.length) {
        const startPos = await lastSiblingPosition(table, table.id);
        const posKeys = generateNKeysBetween(startPos, null, toInsert.length);
        const nums = await nextRowNumbers(tx, table.id, toInsert.length);
        for (let start = 0; start < toInsert.length; start += 500) {
          const slice = toInsert.slice(start, start + 500);
          const inserted = await tx
            .insert(pages)
            .values(
              slice.map((row, k) => ({
                workspaceId: table.workspaceId,
                teamspaceId: table.teamspaceId,
                ownerId: table.ownerId,
                parentId: table.id,
                title: row.title || "Imported row",
                props: row.cells,
                position: posKeys[start + k],
                rowNumber: nums[start + k],
                createdBy: user.id,
                lastEditedBy: user.id,
                lastEditedAt: now,
                updatedAt: now,
              })),
            )
            .returning({ id: pages.id });
          touchedIds.push(...inserted.map((x) => x.id));
        }
      }

      if (touchedIds.length) {
        await recompute(tx, table, touchedIds);
      }

      await tx.insert(auditLog).values({
        workspaceId: user.workspaceId,
        actorId: user.id,
        pageId: table.id,
        action: "table.import",
        detail: { mode: "existing", inserted: toInsert.length, merged, skipped },
      });

      return { databaseId: table.id, databaseIds: [table.id], inserted: toInsert.length, merged, skipped };
    });
  });
}
