"use server";
/*
 * 7.2 saved view actions (TB-4): create, update, duplicate, reorder, delete, make personal / shared.
 * Shared views need Can edit on the table; a personal view (owner_id = me) is mine to change at any level.
 * Specs are checked strictly on write (validateViewSpec); reads are lenient (readViewSpec).
 */
import { checkRules } from "./automations/rules";
import { stampFilter } from "@/lib/views/exact";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { defaultSpec, readViewSpec, validateViewSpec, VIEW_TYPES, type ViewSpec } from "@/lib/views/spec";
import { SAVE_VIEW_LEVEL, sharedChanged } from "@/lib/views/draft";
import { pinViewDates } from "@/lib/views/workload";
import { db, schema } from "./db";
import { requireViewRoom } from "./table-limits";
import { getProps } from "./databases";
import { blankOutsiders } from "./outsiders";
import { AppError, pageAccess, requireUnlockedSchema } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { addsHiddenRule, hiddenPropIds } from "./hidden-props";
import { CANT_SAVE_VIEW, GONE_COLUMN, requireView, runView, takeTab, viewSave, type QueryOpts } from "./views";

const { databaseViews } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the view settings and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const viewName = z.string().trim().min(1, "Give the view a name.").max(100);

/** The table, with my level on it. `need` "view" is enough for personal views. */
async function requireTable(user: CurrentUser, databaseId: string, need: "view" | "edit") {
  const a = await pageAccess(user, uuid.parse(databaseId));
  if (!a?.level || a.page.kind !== "database") throw new AppError("NOT_FOUND", "That table no longer exists.");
  if (a.page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to change its views.");
  if (!atLeast(a.level, need)) throw new AppError("FORBIDDEN", "You need Can edit on this table to change its shared views.");
  return a.page;
}

async function requireSave(user: CurrentUser, databaseId: string) {
  if (!atLeast((await pageAccess(user, databaseId))?.level, SAVE_VIEW_LEVEL)) throw new AppError("FORBIDDEN", CANT_SAVE_VIEW);
}

/** H2: a locked table's shared views can't change; personal views still can. */
async function requireUnlockedView(view: { databasePageId: string; ownerId: string | null }) {
  if (view.ownerId) return;
  const [t] = await db.select({ pageOptions: schema.pages.pageOptions }).from(schema.pages).where(eq(schema.pages.id, view.databasePageId));
  if (t) requireUnlockedSchema(t);
}

async function lastPosition(databaseId: string) {
  const [last] = await db
    .select({ p: databaseViews.position })
    .from(databaseViews)
    .where(eq(databaseViews.databasePageId, databaseId))
    .orderBy(sql`${databaseViews.position} collate "C" desc`)
    .limit(1);
  return generateKeyBetween(last?.p ?? null, null);
}

/** New tab at the end. Returns its id. `spec` defaults to an empty view of `type`. */
export async function createView(databaseId: string, input: { name: string; type?: ViewSpec["type"]; personal?: boolean; spec?: unknown }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: viewName, type: z.enum(VIEW_TYPES).default("table"), personal: z.boolean().default(false), spec: z.unknown().optional() }).parse(input);
    const table = await requireTable(user, databaseId, v.personal ? "view" : "edit");
    if (!v.personal) requireUnlockedSchema(table);
    const props = await getProps(table.id);
    const hidden = await hiddenPropIds(user, table.id); // 7.6 AC-25
    if (v.spec !== undefined && addsHiddenRule(validateViewSpec(v.spec, props), hidden)) throw new AppError("NOT_FOUND", GONE_COLUMN);
    // Date views keep the date columns they open with (pinViewDates), so a column added later doesn't move them.
    const spec = await blankOutsiders(user.workspaceId, pinViewDates(validateViewSpec(v.spec ?? readViewSpec(defaultSpec(v.type), props), props), props));
    spec.filter = stampFilter(spec.filter, null, props);
    // A table with no saved views shows an unsaved "Table" tab: keep it as a shared view so it doesn't vanish.
    const [any] = await db.select({ id: databaseViews.id }).from(databaseViews).where(eq(databaseViews.databasePageId, table.id)).limit(1);
    if (!any && atLeast((await pageAccess(user, table.id))?.level, "edit"))
      await db.insert(databaseViews).values({ databasePageId: table.id, name: "Table", spec: readViewSpec(defaultSpec(), props), position: await lastPosition(table.id), createdBy: user.id });
    const position = await lastPosition(table.id);
    return db.transaction(async (tx) => {
      await requireViewRoom(tx, table.id);
      const [row] = await tx
        .insert(databaseViews)
        .values({ databasePageId: table.id, name: v.name, ownerId: v.personal ? user.id : null, spec, position, createdBy: user.id })
        .returning({ id: databaseViews.id });
      return row.id;
    });
  });
}

/**
 * Renames a view or replaces its spec. On a shared view, changing filter, sort, group, visible fields or layout needs
 * SAVE_VIEW_LEVEL (TB-3 logic 11). `dropBroken` removes conditions on deleted fields. `viewId` null is the unsaved default tab of a table with no views:
 * the first change stores it as a shared view named "Table". Returns the view id.
 */
export async function updateView(databaseId: string, viewId: string | null, patch: { name?: string; spec?: unknown; base?: unknown; dropBroken?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: viewName.optional(), spec: z.unknown().optional(), base: z.unknown().optional(), dropBroken: z.boolean().optional() }).parse(patch);
    if (viewId === null) {
      const table = await requireTable(user, databaseId, "edit");
      requireUnlockedSchema(table);
      const props = await getProps(table.id);
      if (v.spec !== undefined && addsHiddenRule(validateViewSpec(v.spec, props), await hiddenPropIds(user, table.id))) throw new AppError("NOT_FOUND", GONE_COLUMN);
      const spec = await blankOutsiders(user.workspaceId, validateViewSpec(v.spec ?? readViewSpec(defaultSpec(), props), props));
      spec.filter = stampFilter(spec.filter, null, props);
      if (sharedChanged(readViewSpec(defaultSpec(), props), spec)) await requireSave(user, table.id);
      const [row] = await db
        .insert(databaseViews)
        .values({ databasePageId: table.id, name: v.name ?? "Table", spec, position: await lastPosition(table.id), createdBy: user.id })
        .returning({ id: databaseViews.id });
      return row.id;
    }
    const view = await requireView(user, uuid.parse(viewId), "edit");
    if (view.databasePageId !== databaseId) throw new AppError("NOT_FOUND", "That view no longer exists.");
    await requireUnlockedView(view);
    const props = v.spec === undefined ? [] : await getProps(view.databasePageId);
    const next = v.spec === undefined ? undefined : validateViewSpec(v.spec, props);
    await db.transaction(async (tx) => {
      // Locked until written, so two people's saves are merged one after the other.
      const [row] = await tx.select({ spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.id, view.id)).for("update");
      if (!row) throw new AppError("NOT_FOUND", "That view no longer exists.");
      const save = next && (await viewSave(user, view.databasePageId, row.spec, next, props, { dropBroken: v.dropBroken, base: v.base }));
      if (save?.held && !view.ownerId) await requireSave(user, view.databasePageId);
      const spec = save && (await blankOutsiders(user.workspaceId, save.spec));
      await tx
        .update(databaseViews)
        .set({ ...(v.name ? { name: v.name } : {}), ...(spec ? { spec } : {}), updatedAt: new Date() })
        .where(eq(databaseViews.id, view.id));
    });
    return view.id;
  });
}

/** Copy placed right after the original, named "<name> (copy)". A personal view's copy is personal too. */
export async function duplicateView(viewId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const view = await requireView(user, uuid.parse(viewId), "view");
    await requireTable(user, view.databasePageId, view.ownerId ? "view" : "edit");
    await requireUnlockedView(view);
    const [next] = await db
      .select({ p: databaseViews.position })
      .from(databaseViews)
      .where(and(eq(databaseViews.databasePageId, view.databasePageId), sql`${databaseViews.position} collate "C" > ${view.position}`))
      .orderBy(sql`${databaseViews.position} collate "C"`)
      .limit(1);
    return db.transaction(async (tx) => {
      if (!view.hostPageId) await requireViewRoom(tx, view.databasePageId);
      const [row] = await tx
        .insert(databaseViews)
        .values({
          databasePageId: view.databasePageId,
          hostPageId: view.hostPageId,
          name: `${view.name} (copy)`.slice(0, 100),
          ownerId: view.ownerId,
          spec: view.spec,
          position: generateKeyBetween(view.position, next?.p ?? null),
          createdBy: user.id,
        })
        .returning({ id: databaseViews.id });
      return row.id;
    });
  });
}

/** Moves a tab between two neighbours (sortDrop in src/lib/dnd.ts). */
export async function moveView(viewId: string, beforeId: string | null, afterId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ beforeId: uuid.nullable(), afterId: uuid.nullable() }).parse({ beforeId, afterId });
    const view = await requireView(user, uuid.parse(viewId), "edit");
    await requireUnlockedView(view);
    const ids = [v.beforeId, v.afterId].filter((x): x is string => Boolean(x));
    const near = ids.length
      ? await db.select({ id: databaseViews.id, p: databaseViews.position }).from(databaseViews).where(and(inArray(databaseViews.id, ids), eq(databaseViews.databasePageId, view.databasePageId)))
      : [];
    const pos = (id: string | null) => (id ? (near.find((n) => n.id === id)?.p ?? null) : null);
    await db.update(databaseViews).set({ position: generateKeyBetween(pos(v.beforeId), pos(v.afterId)) }).where(eq(databaseViews.id, view.id));
  });
}

export async function deleteView(viewId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const view = await requireView(user, uuid.parse(viewId), "edit");
    await requireUnlockedView(view);
    await takeTab(view, (tx) => tx.delete(databaseViews).where(eq(databaseViews.id, view.id)));
    await checkRules(user.workspaceId, view.databasePageId); // 7.9 AU-1: a rule watching this view stops
  });
}

/** Personal: only I see it. Shared: everyone with access sees it. Either way needs Can edit on the table. */
export async function setViewPersonal(viewId: string, personal: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const view = await requireView(user, uuid.parse(viewId), "view");
    requireUnlockedSchema(await requireTable(user, view.databasePageId, "edit"));
    const write = (tx: Parameters<Parameters<typeof takeTab>[1]>[0]) => tx.update(databaseViews).set({ ownerId: personal ? user.id : null, updatedAt: new Date() }).where(eq(databaseViews.id, view.id));
    // Making a shared tab personal takes it from everyone else.
    if (personal) await takeTab(view, write);
    else await db.transaction(write);
  });
}

/** Temporary view run for viewers who cannot save changes to a shared view (does not write to DB). */
export async function previewView(databaseId: string, specInput: unknown, opts: QueryOpts = {}) {
  return run(async () => {
    const user = await getCurrentUser();
    const table = await requireTable(user, databaseId, "view");
    const props = await getProps(table.id);
    // A temporary view may name a column deleted since: drop that part rather than refuse the whole view.
    const spec = readViewSpec(z.record(z.string().max(40), z.unknown()).parse(specInput), props);
    return runView(user, table.id, spec, { ...opts, screen: true }, { props });
  }, false);
}
