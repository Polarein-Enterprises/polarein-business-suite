"use server";
/*
 * 7.2 saved view actions (TB-4): create, update, duplicate, reorder, delete, make personal / shared.
 * Shared views need Can edit on the table; a personal view (owner_id = me) is mine to change at any level.
 * Specs are checked strictly on write (validateViewSpec); reads are lenient (readViewSpec).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { defaultSpec, readViewSpec, validateViewSpec, VIEW_TYPES, type ViewSpec } from "@/lib/views/spec";
import { pinViewDates } from "@/lib/views/workload";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { hiddenPropIds, mergeHiddenRules } from "./hidden-props";
import { blankOutsiders } from "./outsiders";
import { AppError, pageAccess, requireUnlockedSchema } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { requireView, runView, type QueryOpts } from "./views";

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
    // Date views keep the date columns they open with (pinViewDates), so a column added later doesn't move them.
    const spec = await blankOutsiders(user.workspaceId, pinViewDates(validateViewSpec(v.spec ?? readViewSpec(defaultSpec(v.type), props), props), props));
    // A table with no saved views shows an unsaved "Table" tab: keep it as a shared view so it doesn't vanish.
    const [any] = await db.select({ id: databaseViews.id }).from(databaseViews).where(eq(databaseViews.databasePageId, table.id)).limit(1);
    if (!any && atLeast((await pageAccess(user, table.id))?.level, "edit"))
      await db.insert(databaseViews).values({ databasePageId: table.id, name: "Table", spec: readViewSpec(defaultSpec(), props), position: await lastPosition(table.id), createdBy: user.id });
    const [row] = await db
      .insert(databaseViews)
      .values({ databasePageId: table.id, name: v.name, ownerId: v.personal ? user.id : null, spec, position: await lastPosition(table.id), createdBy: user.id })
      .returning({ id: databaseViews.id });
    return row.id;
  });
}

/**
 * Renames a view or replaces its spec. `viewId` null is the unsaved default tab of a table with no views:
 * the first change stores it as a shared view named "Table". Returns the view id.
 */
export async function updateView(databaseId: string, viewId: string | null, patch: { name?: string; spec?: unknown }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: viewName.optional(), spec: z.unknown().optional() }).parse(patch);
    if (viewId === null) {
      const table = await requireTable(user, databaseId, "edit");
      requireUnlockedSchema(table);
      const props = await getProps(table.id);
      const spec = await blankOutsiders(user.workspaceId, validateViewSpec(v.spec ?? readViewSpec(defaultSpec(), props), props));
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
    // AC-25: the saver never saw rules on columns hidden from them; keep what is stored for those.
    const hidden = v.spec === undefined ? new Set<string>() : await hiddenPropIds(user, view.databasePageId);
    const spec = v.spec === undefined ? undefined : await blankOutsiders(user.workspaceId, mergeHiddenRules(readViewSpec(view.spec, props), validateViewSpec(v.spec, props), hidden));
    await db
      .update(databaseViews)
      .set({ ...(v.name ? { name: v.name } : {}), ...(spec ? { spec } : {}), updatedAt: new Date() })
      .where(eq(databaseViews.id, view.id));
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
    const [row] = await db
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
    await db.delete(databaseViews).where(eq(databaseViews.id, view.id));
  });
}

/** Personal: only I see it. Shared: everyone with access sees it. Either way needs Can edit on the table. */
export async function setViewPersonal(viewId: string, personal: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const view = await requireView(user, uuid.parse(viewId), "view");
    requireUnlockedSchema(await requireTable(user, view.databasePageId, "edit"));
    await db.update(databaseViews).set({ ownerId: personal ? user.id : null, updatedAt: new Date() }).where(eq(databaseViews.id, view.id));
  });
}

/** Temporary view run for viewers who cannot save changes to a shared view (does not write to DB). */
export async function previewView(databaseId: string, specInput: unknown, opts: QueryOpts = {}) {
  return run(async () => {
    const user = await getCurrentUser();
    const table = await requireTable(user, databaseId, "view");
    const props = await getProps(table.id);
    const spec = validateViewSpec(specInput, props);
    return runView(user, table.id, spec, opts, { props });
  }, false);
}
