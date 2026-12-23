"use server";
/*
 * 7.2 row templates (TB-9) and grid writes (package 3D). Same shape as database-actions.ts: who is asking, zod,
 * requirePage on the table, one transaction, recompute (src/server/table-engine.ts), refresh.
 * - Row templates: named defaults per table, with "me" / "today" tokens (src/lib/row-templates.ts), one default
 *   per view (or for the whole table), optionally a page whose body new rows copy.
 * - addRowFrom: the "New" button. A template's defaults, then the group's values ("+ New" under a group).
 * - setCells: many cells at once (paste, fill down, clear), each cleaned again here; bad cells are reported.
 */
import { copyFileRows, linkedFiles, relinkDoc } from "./file-rows";
import { ownSentence } from "@/lib/refusal";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cleanValue, REGISTRY } from "@/lib/props/registry";
import { isToken, resolveDefaults } from "@/lib/row-templates";
import { followAsCreator } from "./notify/events";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, requirePage } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { onlyViewable } from "./relations";
import { hiddenPropIds, stripValues } from "./hidden-props";
import { withoutOutsiders } from "./outsiders";
import { loadProps, lockRows, nextRowNumbers, recompute, sameTypes } from "./table-engine";
import { homeUnder } from "./page-tree";
import { workspaceTimeZone } from "./views";

const { pages, pageDocs, rowTemplates, databaseViews } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const touch = (user: CurrentUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });

async function requireDatabase(user: CurrentUser, id: string, need: "view" | "edit" = "edit") {
  const page = await requirePage(user, uuid.parse(id), need);
  if (page.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return page;
}

export type RowTemplate = { id: string; name: string; defaults: Record<string, unknown>; isDefault: boolean; viewId: string | null; contentPageId: string | null };

/** The table's row templates, in order. A read. */
export async function listRowTemplates(databaseId: string): Promise<RowTemplate[]> {
  const user = await getCurrentUser();
  const database = await requireDatabase(user, databaseId, "view");
  const rows = await db
    .select({ id: rowTemplates.id, name: rowTemplates.name, defaults: rowTemplates.defaults, isDefault: rowTemplates.isDefault, viewId: rowTemplates.viewId, contentPageId: rowTemplates.contentPageId })
    .from(rowTemplates)
    .where(eq(rowTemplates.databasePageId, database.id))
    .orderBy(sql`${rowTemplates.position} collate "C"`, asc(rowTemplates.createdAt));
  const hidden = await hiddenPropIds(user, database.id); // 7.6 AC-25
  return hidden.size ? rows.map((t) => ({ ...t, defaults: stripValues(t.defaults, hidden) })) : rows;
}

/** Defaults sent by the client: known, editable columns only; each value a token or a value its column takes. */
async function checkDefaults(workspaceId: string, databaseId: string, raw: Record<string, unknown>) {
  const props = await loadProps(db, databaseId);
  const out: Record<string, unknown> = {};
  for (const [id, v] of Object.entries(raw)) {
    const p = props.find((x) => x.id === id);
    if (!p || p.type === "title" || !REGISTRY[p.type].editable || v === null || v === undefined) continue;
    if (isToken(v)) {
      const days = v.token === "today" || v.token === "now" ? z.number().int().min(-3650).max(3650).catch(0).parse(v.offset_days) : 0;
      if ((v.token === "me") === (p.type === "person") && (p.type === "person" || p.type === "date")) out[id] = { token: v.token, ...(days ? { offset_days: days } : {}) };
      continue;
    }
    try {
      const c = await withoutOutsiders(workspaceId, p.type, cleanValue(p, v));
      if (c !== null) out[id] = c;
    } catch (e) {
      throw new AppError("VALIDATION", `${p.name}: ${ownSentence(e)}`);
    }
  }
  return out;
}

const templateInput = z.object({
  name: z.string().trim().min(1, "Give the template a name.").max(100),
  defaults: z.record(z.string().max(64), z.unknown()).default({}),
  contentPageId: uuid.nullish(),
});

/** New row template at the end, or (with id) changes one. Returns its id. */
export async function saveRowTemplate(databaseId: string, input: z.input<typeof templateInput> & { id?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const v = templateInput.parse(input);
    // 7.6 AC-25: a hidden column's default can't be set by someone who can't see it, and one already saved stays.
    const hidden = await hiddenPropIds(user, database.id);
    const defaults = await checkDefaults(user.workspaceId, database.id, stripValues(v.defaults, hidden));
    if (v.contentPageId) await requirePage(user, v.contentPageId, "view");
    if (input.id) {
      const [had] = await db.select({ defaults: rowTemplates.defaults }).from(rowTemplates).where(and(eq(rowTemplates.id, uuid.parse(input.id)), eq(rowTemplates.databasePageId, database.id)));
      for (const [k, x] of Object.entries(had?.defaults ?? {})) if (hidden.has(k)) defaults[k] = x;
      const [t] = await db
        .update(rowTemplates)
        .set({ name: v.name, defaults, ...(v.contentPageId !== undefined ? { contentPageId: v.contentPageId } : {}) })
        .where(and(eq(rowTemplates.id, uuid.parse(input.id)), eq(rowTemplates.databasePageId, database.id)))
        .returning({ id: rowTemplates.id });
      if (!t) throw new AppError("NOT_FOUND", "That template no longer exists.");
      return t.id;
    }
    const [last] = await db.select({ p: rowTemplates.position }).from(rowTemplates).where(eq(rowTemplates.databasePageId, database.id)).orderBy(sql`${rowTemplates.position} collate "C" desc`).limit(1);
    const [t] = await db
      .insert(rowTemplates)
      .values({ databasePageId: database.id, name: v.name, defaults, contentPageId: v.contentPageId ?? null, position: generateKeyBetween(last?.p ?? null, null), createdBy: user.id })
      .returning({ id: rowTemplates.id });
    return t.id;
  });
}

export async function deleteRowTemplate(templateId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const [t] = await db.select().from(rowTemplates).where(eq(rowTemplates.id, uuid.parse(templateId)));
    if (!t) return;
    await requireDatabase(user, t.databasePageId);
    await db.delete(rowTemplates).where(eq(rowTemplates.id, t.id));
  });
}

/**
 * Makes a template the default for a view (viewId; null is the whole table, which also covers the unsaved
 * default tab), or with templateId null clears that default. One default per view.
 */
export async function setDefaultRowTemplate(databaseId: string, templateId: string | null, viewId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const v = z.object({ templateId: uuid.nullable(), viewId: uuid.nullable() }).parse({ templateId, viewId });
    if (v.viewId) {
      const [view] = await db.select({ id: databaseViews.id }).from(databaseViews).where(and(eq(databaseViews.id, v.viewId), eq(databaseViews.databasePageId, database.id)));
      if (!view) throw new AppError("NOT_FOUND", "That view no longer exists.");
    }
    await db.transaction(async (tx) => {
      const scope = v.viewId ? eq(rowTemplates.viewId, v.viewId) : isNull(rowTemplates.viewId);
      await tx.update(rowTemplates).set({ isDefault: false, viewId: null }).where(and(eq(rowTemplates.databasePageId, database.id), eq(rowTemplates.isDefault, true), scope));
      if (v.templateId) await tx.update(rowTemplates).set({ isDefault: true, viewId: v.viewId }).where(and(eq(rowTemplates.id, v.templateId), eq(rowTemplates.databasePageId, database.id)));
    });
  });
}

/**
 * New row at the bottom. templateId: that template; null: blank; undefined: the view's default template (or
 * the table's). `values` (a group's values) win over the template's. Returns the new row's id.
 */
export async function addRowFrom(databaseId: string, input: { templateId?: string | null; viewId?: string | null; values?: Record<string, unknown> } = {}) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const v = z.object({ templateId: uuid.nullish(), viewId: uuid.nullish(), values: z.record(z.string().max(64), z.unknown()).default({}) }).parse(input);
    const props = await loadProps(db, database.id);
    // 7.6 AC-25: a person can't set a column hidden from them (a template's own defaults still apply).
    const hidden = await hiddenPropIds(user, database.id);
    for (const k of Object.keys(v.values)) if (hidden.has(k)) delete v.values[k];
    const mine = eq(rowTemplates.databasePageId, database.id);
    let template: typeof rowTemplates.$inferSelect | undefined;
    if (v.templateId) [template] = await db.select().from(rowTemplates).where(and(mine, eq(rowTemplates.id, v.templateId)));
    else if (v.templateId === undefined) {
      // 7.2.9: the view's own default (spec.defaultTemplateId) first, then a template marked default for the view, then the table's.
      const [view] = v.viewId ? await db.select({ spec: databaseViews.spec }).from(databaseViews).where(and(eq(databaseViews.id, v.viewId), eq(databaseViews.databasePageId, database.id))) : [];
      const viewDefault = (view?.spec as { defaultTemplateId?: unknown } | undefined)?.defaultTemplateId;
      if (typeof viewDefault === "string") [template] = await db.select().from(rowTemplates).where(and(mine, eq(rowTemplates.id, viewDefault)));
      if (!template) {
        const defaults = await db.select().from(rowTemplates).where(and(mine, eq(rowTemplates.isDefault, true)));
        template = defaults.find((t) => v.viewId && t.viewId === v.viewId) ?? defaults.find((t) => !t.viewId);
      }
    }
    const timeZone = await workspaceTimeZone(user.workspaceId); // "today" tokens
    const cells = {
      ...(template ? resolveDefaults(template.defaults, props, { me: user.id, now: new Date(), timeZone }) : {}),
      ...resolveDefaults(v.values, props, { me: user.id, now: new Date(), timeZone }),
    };
    for (const p of props) {
      // TB-1 logic 7: a status nobody set starts at the first to-do option. A null in `values` asks for empty.
      if (v.values[p.id] === null) delete cells[p.id];
      else if (p.type === "status" && cells[p.id] === undefined && !hidden.has(p.id)) {
        const first = p.options.find((o) => o.group === "todo");
        if (first) cells[p.id] = first.id;
      }
    }
    let body: Uint8Array | null = null;
    if (template?.contentPageId) {
      const ok = await requirePage(user, template.contentPageId, "view").catch(() => null);
      if (ok) body = (await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, template.contentPageId)))[0]?.state ?? null;
    }
    const position = generateKeyBetween(await lastSiblingPosition(database, database.id), null);
    const id = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const [rowNumber] = await nextRowNumbers(tx, database.id, 1);
      const [row] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, ...(await homeUnder(tx, database.id, database)), parentId: database.id, title: "", props: cells, position, rowNumber, createdBy: user.id, ...touch(user) })
        .returning({ id: pages.id });
      if (body) {
        // R34-6: the new row gets its own rows for the files the template's page holds.
        const own = await copyFileRows(tx, user.id, user.workspaceId, linkedFiles(body), new Map([[template!.contentPageId!, row.id]]));
        await own.add();
        await tx.insert(pageDocs).values({ pageId: row.id, state: relinkDoc(body, own.map) });
      }
      await recompute(tx, database, [row.id]);
      return row.id;
    });
    await followAsCreator(user, id);
    return id;
  });
}

const MAX_CELLS = 5000;
const cellsInput = z.object({
  cells: z.array(z.object({ rowId: uuid, propId: uuid, value: z.unknown() })).max(MAX_CELLS, `Paste at most ${MAX_CELLS} cells at a time.`),
  titles: z.array(z.object({ rowId: uuid, title: z.string().max(500) })).max(MAX_CELLS).default([]),
});

/**
 * Sets many cells of one table at once (paste, fill down, clear a selection). Every value is cleaned again;
 * cells that don't fit their column are skipped and returned in `rejected`. One transaction, one recompute.
 */
export async function setCells(databaseId: string, input: z.input<typeof cellsInput>, inView?: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const v = cellsInput.parse(input);
    const hidden = await hiddenPropIds(user, database.id);
    const props = new Map((await loadProps(db, database.id)).filter((p) => !hidden.has(p.id)).map((p) => [p.id, p]));
    const rowIds = [...new Set([...v.cells.map((c) => c.rowId), ...v.titles.map((t) => t.rowId)])];
    if (!rowIds.length) return { rows: [], rejected: [], local: inView === true };
    const live = new Set((await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, rowIds), eq(pages.parentId, database.id), isNull(pages.deletedAt)))).map((r) => r.id));
    const rejected: { rowId: string; propId: string; error: string }[] = [];
    const patch = new Map<string, { set: Record<string, unknown>; clear: string[] }>();
    for (const c of v.cells) {
      const p = props.get(c.propId);
      if (!live.has(c.rowId) || !p) {
        rejected.push({ ...c, error: p ? "That row isn't in this table." : "That column no longer exists." });
        continue;
      }
      try {
        const clean = await withoutOutsiders(user.workspaceId, p.type, cleanValue(p, c.value));
        const e = patch.get(c.rowId) ?? patch.set(c.rowId, { set: {}, clear: [] }).get(c.rowId)!;
        if (clean === null) e.clear.push(p.id);
        else e.set[p.id] = clean;
      } catch (err) {
        rejected.push({ rowId: c.rowId, propId: c.propId, error: (err as Error).message });
      }
    }
    // recompute() also returns rows of dependent tables; send back only rows this user can open.
    const out = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      await sameTypes(tx, [...new Set([...patch.values()].flatMap((e) => Object.keys(e.set)))].map((id) => props.get(id)!));
      for (const [id, e] of patch)
        await tx
          .update(pages)
          .set({ props: sql`(coalesce(${pages.props}, '{}'::jsonb) - array[${sql.join(e.clear.map((k) => sql`${k}::text`), sql`, `)}]::text[]) || ${JSON.stringify(e.set)}::jsonb`, ...touch(user) })
          .where(eq(pages.id, id));
      for (const t of v.titles) if (live.has(t.rowId)) await tx.update(pages).set({ title: t.title, ...touch(user) }).where(eq(pages.id, t.rowId));
      // Formulas can read a row's title, so renamed rows recompute too.
      const titled = v.titles.filter((t) => live.has(t.rowId)).map((t) => t.rowId);
      const titleProp = [...props.values()].find((p) => p.type === "title");
      const changed = [...new Set([...v.cells.map((c) => c.propId), ...(titled.length && titleProp ? [titleProp.id] : [])])];
      const touched = [...new Set([...patch.keys(), ...titled])];
      const rows = touched.length ? await recompute(tx, database, touched, changed) : [];
      return { rows, rejected };
    });
    return { ...out, rows: await onlyViewable(user, out.rows), local: inView === true };
  }, inView !== true);
}
