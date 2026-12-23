"use server";

/*
 * Notion's model: a database is one object (columns, rows, named views), full page or inline in a page.
 * - Inline database (`/table`): a hidden `database` page (`parentId = hostPageId`, `props.inline`) whose views are the
 *   database's own (`hostPageId` null): the same tabs here and on its full page. The block only remembers which one shows.
 * - Linked view (`/linked view`): the only thing with views of its own over an existing database: `database_views` rows
 *   anchored to `(hostPageId, hostBlockId)`. Editing them never changes the source database's views.
 * The tab actions below work on either kind of view (`scope`).
 */
import { tableUpdating } from "./table-work";
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast, type Level } from "@/lib/access";
import type { Prop } from "@/lib/props/types";
import { defaultSpec, kindOf, LOAD_LIMITS, readViewSpec, validateViewSpec, VIEW_TYPES, type Condition, type ViewSpec } from "@/lib/views/spec";
import { ME, parseConfig, TODAY, type Config } from "@/lib/components";
import { db, schema } from "./db";
import { getProps, getVisibleProps, workspacePeople } from "./databases";
import { AppError, lastSiblingPosition, pageAccess, pageLevels, requireDownload, requirePage, requireNotTrashed, requireUnlocked, requireUnlockedSchema } from "./pages";
import { copyPageTree } from "./duplicate";
import { reparent } from "./page-tree";
import { insertInlineDatabase, startTemplate, type InlineSeed } from "./inline-table";
import { blankOutsiders } from "./outsiders";
import { blockedClientViews } from "./client-limit";
import { getCurrentUser } from "./session";
import { parseSpreadsheetBuffer, SpreadsheetError } from "./spreadsheet";
import { SAVE_VIEW_LEVEL } from "@/lib/views/draft";
import { addsHiddenRule, hiddenPropIds, hasHiddenPart } from "./hidden-props";
import { brokenCounter, CANT_SAVE_VIEW, runView, GONE_COLUMN, takeTab, viewSave, type QueryOpts, type TableRow } from "./views";

const { pages, databaseViews } = schema;
const uuid = z.uuid();

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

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

/** Creates an inline database under `hostPageId` (hidden from the sidebar); the block shows the database's own views. */
export async function createInlineTable(input: { hostPageId: string; hostBlockId: string; title?: string; template?: string; seed?: InlineSeed }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({
        hostPageId: uuid,
        hostBlockId: z.string().min(1).max(80),
        title: z.string().trim().max(120).optional(),
        // A quick-start template (db-templates BUILTIN_TEMPLATES key); "blank" or none gives Name, Status and Tags.
        template: z.string().max(40).optional(),
        // A plain grid turned into a database: its first row names the columns, the rest become rows.
        seed: z.object({ columns: z.array(z.string().max(2000)).min(1).max(50), rows: z.array(z.array(z.string().max(10000)).max(50)).max(500) }).optional(),
      })
      .parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    requireUnlocked(host);
    if (v.template && v.template !== "blank" && !v.seed && !startTemplate(v.template)) throw new AppError("VALIDATION", "Pick one of the listed templates.");
    return db.transaction((tx) => insertInlineDatabase(tx, { host, userId: user.id, blockId: v.hostBlockId, title: v.title, template: v.template, seed: v.seed }));
  });
}

/** "Import CSV / Excel" in a new table's start panel: the file's first sheet becomes the inline table (columns typed from their cells, up to 500 rows and 50 columns). */
export async function importInlineTable(form: FormData) {
  return run(async () => {
    const user = await getCurrentUser();
    const file = form.get("file");
    const hostPageId = uuid.parse(form.get("hostPageId"));
    const hostBlockId = z.string().min(1).max(80).parse(form.get("hostBlockId"));
    if (!(file instanceof File) || !file.size) throw new AppError("VALIDATION", "Choose a .csv or .xlsx file.");
    if (file.size > 1024 * 1024) throw new AppError("VALIDATION", "Files up to 1 MB can be imported here. For a bigger file use + ▸ Import CSV / Excel in the sidebar.");
    const host = await requirePage(user, hostPageId, "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    requireUnlocked(host);
    let sheets;
    try {
      sheets = await parseSpreadsheetBuffer(file.name, new Uint8Array(await file.arrayBuffer()), { who: { org: user.workspaceId } });
    } catch (e) {
      if (e instanceof SpreadsheetError) throw new AppError("VALIDATION", e.message);
      throw e;
    }
    const sheet = sheets[0];
    if (!sheet) throw new AppError("VALIDATION", "No rows found in that file.");
    if (sheet.headers.length > 50 || sheet.rows.length > 500) throw new AppError("VALIDATION", "A table made here holds up to 500 rows and 50 columns. For a bigger file use + ▸ Import CSV / Excel in the sidebar.");
    const columns = sheet.headers;
    const seed = { columns, rows: sheet.rows.map((r) => columns.map((h) => r[h] ?? "")) };
    return db.transaction((tx) => insertInlineDatabase(tx, { host, userId: user.id, blockId: hostBlockId, title: sheet.name.slice(0, 120) || undefined, seed }));
  });
}

const firstViewId = async (databaseId: string) =>
  (await db.select({ id: databaseViews.id }).from(databaseViews).where(and(eq(databaseViews.databasePageId, databaseId), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId))).orderBy(sql`${databaseViews.position} collate "C"`).limit(1))[0]?.id ?? "";

/**
 * An inline database block whose `hostBlock` isn't its own id was copied (Cmd+D, copy and paste) or moved (cut and paste,
 * drag to another page). `original`: the block that made the database is still in this page, so it is a copy and, like
 * Notion, duplicating the block duplicates the database (columns, rows, views); the copy is returned for the block to show.
 * Otherwise the same database follows the block: it moves under this page if it was elsewhere.
 */
export async function claimInlineDatabase(input: { databaseId: string; hostPageId: string; blockId: string; original: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ databaseId: uuid, hostPageId: uuid, blockId: z.string().min(1).max(80), original: z.boolean() }).parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    const src = await requirePage(user, v.databaseId, v.original ? "view" : "edit");
    if (src.kind !== "database" || src.deletedAt) throw new AppError("NOT_FOUND", "This table no longer exists.");
    const props = (src.props ?? {}) as Record<string, unknown>;
    if (props.block === v.blockId) return { databaseId: src.id, viewId: await firstViewId(src.id), copied: false, title: src.title };
    if (v.original) {
      // Copying is "copy" in the Make a copy sense (src/server/copy-actions.ts): a viewer whose owner turned off download can't.
      await requireDownload(user, src.id);
      const copy = await db.transaction(async (tx) => {
        // An inline table's page is a child of the page it is in (7.2), so the copy goes under this one and takes its home.
        const to = src.parentId === host.id ? {} : { dest: { parentId: host.id, teamspaceId: host.teamspaceId }, keepRestricted: true };
        const id = await copyPageTree(tx, user.id, src, { viewer: user, ...to });
        await tx.update(pages).set({ props: { ...props, inline: true, block: v.blockId } }).where(eq(pages.id, id));
        return id;
      });
      const [row] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, copy));
      return { databaseId: copy, viewId: await firstViewId(copy), copied: true, title: row?.title ?? "" };
    }
    // A table block pasted into one of the table's own rows must not put the table inside itself.
    await db.transaction(async (tx) => {
      // The table and its rows take the host's home, or the old teamspace would still read the rows.
      await reparent(tx, { workspaceId: user.workspaceId, pageId: src.id, parentId: host.id, home: host, set: { props: { ...props, inline: true, block: v.blockId } } });
    });
    return { databaseId: src.id, viewId: await firstViewId(src.id), copied: false, title: src.title };
  });
}

/** "Turn into page": the inline database becomes a page under its host in the sidebar. The same database: columns, rows and views stay. */
export async function inlineTableToPage(input: { databaseId: string; hostPageId: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ databaseId: uuid, hostPageId: uuid }).parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    const table = await requirePage(user, v.databaseId, "edit");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "This table no longer exists.");
    const { inline: _i, block: _b, ...rest } = (table.props ?? {}) as Record<string, unknown>;
    const last = await lastSiblingPosition(host, host.id);
    await db.update(pages).set({ props: rest, position: generateKeyBetween(last, null), updatedAt: new Date() }).where(eq(pages.id, table.id));
    return { title: table.title };
  });
}

/** The reverse, for a page-link block that points at a database under this page: it shows inline again, still the same database. */
export async function pageToInlineTable(input: { databaseId: string; hostPageId: string; blockId: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ databaseId: uuid, hostPageId: uuid, blockId: z.string().min(1).max(80) }).parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    const table = await requirePage(user, v.databaseId, "edit");
    if (table.kind !== "database" || table.deletedAt || table.parentId !== host.id) throw new AppError("VALIDATION", "Only a table inside this page can be shown inline.");
    await db.update(pages).set({ props: { ...((table.props ?? {}) as Record<string, unknown>), inline: true, block: v.blockId }, updatedAt: new Date() }).where(eq(pages.id, table.id));
    return { databaseId: table.id, viewId: await firstViewId(table.id) };
  });
}

/** Creates a new independent `database_views` row on `(hostPageId, hostBlockId)` for an existing database. */
export async function createLinkedView(input: { hostPageId: string; hostBlockId: string; databaseId: string; type?: ViewSpec["type"]; name?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({
        hostPageId: uuid,
        hostBlockId: z.string().min(1).max(80),
        databaseId: uuid,
        type: z.enum(VIEW_TYPES).optional(),
        name: z.string().trim().max(120).optional(),
      })
      .parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    requireUnlocked(host);
    const dbPage = await requirePage(user, v.databaseId, "view");
    if (dbPage.kind !== "database" || dbPage.deletedAt) throw new AppError("NOT_FOUND", "Target table no longer exists.");
    const props = await getProps(dbPage.id);

    // Seed from the table's first shared view if available (and type not overridden), otherwise default.
    const [firstSource] = await db
      .select({ spec: databaseViews.spec })
      .from(databaseViews)
      .where(and(eq(databaseViews.databasePageId, dbPage.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId)))
      .orderBy(sql`${databaseViews.position} collate "C"`)
      .limit(1);

    const base = firstSource && !v.type ? readViewSpec(firstSource.spec, props) : readViewSpec(defaultSpec(v.type ?? "table"), props);
    const spec = validateViewSpec(base, props);
    const [row] = await db
      .insert(databaseViews)
      .values({
        databasePageId: dbPage.id,
        hostPageId: host.id,
        hostBlockId: v.hostBlockId,
        name: v.name || dbPage.title || "Linked view",
        spec,
        position: "a0",
        createdBy: user.id,
      })
      .returning({ id: databaseViews.id });

    return { viewId: row.id, databaseId: dbPage.id };
  });
}

/** Updates a view's saved spec or name: a linked view's own, or one of a database's views (shown inline and on its full page). */
export async function updateLinkedView(viewId: string, patch: { name?: string; spec?: unknown; base?: unknown; dropBroken?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: z.string().trim().min(1).max(120).optional(), spec: z.unknown().optional(), base: z.unknown().optional(), dropBroken: z.boolean().optional() }).parse(patch);
    const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, uuid.parse(viewId)));
    if (!view || view.ownerId) throw new AppError("NOT_FOUND", "View not found.");
    const tableAccess = await viewEditAccess(user, view);
    requireUnlockedSchema(tableAccess.page);
    const props = v.spec !== undefined ? await getProps(view.databasePageId) : [];
    const next = v.spec !== undefined ? validateViewSpec(v.spec, props) : undefined;
    await db.transaction(async (tx) => {
      // Locked until written, so two people's saves are merged one after the other.
      const [row] = await tx.select({ spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.id, view.id)).for("update");
      if (!row) throw new AppError("NOT_FOUND", "View not found.");
      const save = next && (await viewSave(user, view.databasePageId, row.spec, next, props, { dropBroken: v.dropBroken, base: v.base }));
      // TB-3 logic 11: a linked view saves with Can edit on its host page (above); a table's own tab needs SAVE_VIEW_LEVEL.
      if (save?.held && !view.hostPageId && !atLeast(tableAccess.level, SAVE_VIEW_LEVEL)) throw new AppError("FORBIDDEN", CANT_SAVE_VIEW);
      const nextSpec = save && (await blankOutsiders(user.workspaceId, save.spec));
      await tx
        .update(databaseViews)
        .set({
          ...(v.name ? { name: v.name } : {}),
          ...(nextSpec ? { spec: nextSpec } : {}),
          updatedAt: new Date(),
        })
        .where(eq(databaseViews.id, view.id));
    });
    return view.id;
  });
}

type ViewRow = typeof databaseViews.$inferSelect;

/**
 * Editing a view: a linked view needs Can edit on its host page or the table; a database's own view (no host) needs
 * Can edit on the database, as on its full page.
 */
async function viewEditAccess(user: Awaited<ReturnType<typeof getCurrentUser>>, view: ViewRow) {
  const tableAccess = await pageAccess(user, view.databasePageId);
  if (!tableAccess?.level) throw new AppError("NOT_FOUND", "No access");
  const host = view.hostPageId ? await pageAccess(user, view.hostPageId) : null;
  const hostLevel = host?.level ?? null;
  const ok = view.hostPageId ? Boolean(hostLevel && atLeast(hostLevel, "edit")) || atLeast(tableAccess.level, "edit") : atLeast(tableAccess.level, "edit");
  if (!ok) throw new AppError("FORBIDDEN", view.hostPageId ? "You can't change this linked view." : "You need Can edit on this table to change its views.");
  requireNotTrashed(tableAccess.page);
  requireNotTrashed(host?.page);
  return tableAccess;
}

/** The views that sit side by side as tabs with `view`: the same linked block's, or the database's shared ones. */
const tabScope = (view: Pick<ViewRow, "hostPageId" | "hostBlockId" | "databasePageId">) =>
  view.hostPageId
    ? and(eq(databaseViews.hostPageId, view.hostPageId), eq(databaseViews.hostBlockId, view.hostBlockId ?? ""), eq(databaseViews.databasePageId, view.databasePageId))
    : and(eq(databaseViews.databasePageId, view.databasePageId), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId));

/** A block's other views need the same rights as editing one. */
async function siblingViewAccess(viewId: string) {
  const user = await getCurrentUser();
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, uuid.parse(viewId)));
  if (!view || view.ownerId) throw new AppError("NOT_FOUND", "View not found.");
  const tableAccess = await viewEditAccess(user, view);
  requireUnlockedSchema(tableAccess.page);
  return { user, view };
}

async function nextPosition(view: Pick<ViewRow, "hostPageId" | "hostBlockId" | "databasePageId">, after?: string) {
  const sib = await db
    .select({ p: databaseViews.position })
    .from(databaseViews)
    .where(tabScope(view))
    .orderBy(sql`${databaseViews.position} collate "C"`);
  const ps = sib.map((x) => x.p);
  // The first key above it: tabs can share a key, and nothing fits between equal ones.
  if (after) return generateKeyBetween(after, ps.find((p) => p > after) ?? null);
  return generateKeyBetween(ps[ps.length - 1] ?? null, null);
}

/** "+" on a block's view tabs: a new view of `type` next to the others. Returns its id (the block then shows it). */
export async function addBlockView(viewId: string, input: { type: ViewSpec["type"]; name: string }) {
  return run(async () => {
    const v = z.object({ type: z.enum(VIEW_TYPES), name: z.string().trim().min(1).max(100) }).parse(input);
    const { user, view } = await siblingViewAccess(viewId);
    const props = await getProps(view.databasePageId);
    const spec = validateViewSpec(readViewSpec(defaultSpec(v.type), props), props);
    const [row] = await db
      .insert(databaseViews)
      .values({ databasePageId: view.databasePageId, hostPageId: view.hostPageId, hostBlockId: view.hostBlockId, name: v.name, spec, position: await nextPosition(view), createdBy: user.id })
      .returning({ id: databaseViews.id });
    return row.id;
  });
}

export async function duplicateBlockView(viewId: string) {
  return run(async () => {
    const { user, view } = await siblingViewAccess(viewId);
    const [row] = await db
      .insert(databaseViews)
      .values({ databasePageId: view.databasePageId, hostPageId: view.hostPageId, hostBlockId: view.hostBlockId, name: `${view.name} (copy)`.slice(0, 100), spec: view.spec, position: await nextPosition(view, view.position), createdBy: user.id })
      .returning({ id: databaseViews.id });
    return row.id;
  });
}

/** Deletes a view of a block or database and returns the id of one that remains; the last view of a block can't go. */
export async function deleteBlockView(viewId: string) {
  return run(async () => {
    const { view } = await siblingViewAccess(viewId);
    const sib = await db
      .select({ id: databaseViews.id })
      .from(databaseViews)
      .where(tabScope(view))
      .orderBy(sql`${databaseViews.position} collate "C"`);
    const rest = sib.filter((x) => x.id !== view.id);
    if (!rest.length) throw new AppError("CONFLICT", "A table needs at least one view.");
    await takeTab(view, (tx) => tx.delete(databaseViews).where(eq(databaseViews.id, view.id)));
    return rest[Math.max(0, sib.findIndex((x) => x.id === view.id) - 1)].id;
  });
}

/** L5: what a client may ask of a view run. `shown` is Load more per group (bounded like ?more= on the table page). */
const queryOpts = z
  .object({
    shown: z.record(z.string().max(200), z.number().int().min(0).max(10_000)).refine((o) => Object.keys(o).length <= 100, "Too many groups.").optional(),
    search: z.string().max(200).optional(),
    groupKey: z.string().max(200).optional(),
    offset: z.number().int().min(0).max(100_000).optional(),
    window: z.object({ start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).optional(),
  });

/** Loads a linked or inline view for rendering inside a page. Returns `{ status: "denied" }` when source table is restricted. */
export async function loadLinkedView(input: { viewId?: string; databaseId?: string; opts?: QueryOpts; specOverride?: Partial<ViewSpec> }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ viewId: uuid.optional(), databaseId: uuid.optional(), opts: queryOpts.optional(), specOverride: z.record(z.string().max(40), z.unknown()).optional() }).parse(input);
    let [view] = v.viewId ? await db.select().from(databaseViews).where(eq(databaseViews.id, v.viewId)) : [];
    if (view?.ownerId && view.ownerId !== user.id) view = undefined as never; // R32-2: another person's personal view isn't there
    // An inline database block remembers its current view, but the views belong to the database: when that view is gone
    // (deleted on the full page) or never set, show the database's first one.
    if (v.databaseId && (!view || view.databasePageId !== v.databaseId || view.hostPageId || view.ownerId)) {
      [view] = await db.select().from(databaseViews).where(and(eq(databaseViews.databasePageId, v.databaseId), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId))).orderBy(sql`${databaseViews.position} collate "C"`).limit(1);
    }
    if (!view) return { status: "missing" as const };
    const tableAccess = await pageAccess(user, view.databasePageId);
    if (!tableAccess?.level || tableAccess.page.deletedAt || tableAccess.page.kind !== "database") {
      return { status: "denied" as const };
    }
    const hostLevel = view.hostPageId ? (await pageAccess(user, view.hostPageId))?.level ?? null : null;
    const [props, people] = await Promise.all([getVisibleProps(user, view.databasePageId) as Promise<Prop[]>, workspacePeople(user)]);
    const savedSpec = readViewSpec(view.spec, props);
    // A temporary view may name a column deleted since: drop that part rather than refuse the whole view.
    const effectiveSpec = v.specOverride ? readViewSpec({ ...savedSpec, ...v.specOverride }, props) : savedSpec;
    const data = await runView(user, view.databasePageId, effectiveSpec, { ...v.opts, screen: true }, { props, people });
    // The tabs: a database's own views (the same as on its full page), or for a linked view the ones on its block.
    const siblings = await db
      .select({ id: databaseViews.id, name: databaseViews.name, spec: databaseViews.spec })
      .from(databaseViews)
      .where(view.ownerId ? eq(databaseViews.id, view.id) : tabScope(view))
      .orderBy(sql`${databaseViews.position} collate "C"`);
    const broken = await brokenCounter(view.databasePageId, props);
    const listed = siblings.length ? siblings : [{ id: view.id, name: view.name, spec: view.spec }];
    const blocked = await blockedClientViews(user, view.databasePageId, listed.map((t) => t.id));
    const unseen = await hiddenPropIds(user, view.databasePageId);
    const tabs = listed.map((t) => ({ hiddenFilter: hasHiddenPart((t.spec as { filter?: unknown }).filter, unseen), id: t.id as string | null, name: t.name, personal: false, spec: readViewSpec(t.spec, props), broken: broken(t.spec), ...(blocked.has(t.id) ? { clientsSeeNothing: blocked.get(t.id) } : {}) }));
    const canSaveView = view.hostPageId ? Boolean(hostLevel && atLeast(hostLevel, "edit")) || atLeast(tableAccess.level, "edit") : atLeast(tableAccess.level, "edit");
    return {
      status: "ready" as const,
      viewId: view.id,
      viewName: view.name,
      database: {
        id: tableAccess.page.id,
        title: tableAccess.page.title,
        iconEmoji: tableAccess.page.iconEmoji,
        dbLocked: Boolean(tableAccess.page.pageOptions?.dbLocked),
        /** The one-line description under an inline table's title, and whether the gear shows it. */
        description: String((tableAccess.page.props as Record<string, unknown> | null)?.description ?? ""),
        showDescription: tableAccess.page.pageOptions?.showDescription !== false,
        isInline: Boolean((tableAccess.page.props as Record<string, unknown> | null)?.inline),
        /** The block that made this inline database; a block with another id is a copy (see claimInlineDatabase). */
        block: ((tableAccess.page.props as Record<string, unknown> | null)?.block as string | undefined) ?? null,
      },
      /** A linked view of the database (its own views); false for the database's own views. */
      linked: Boolean(view.hostPageId),
      tableLevel: tableAccess.level as Level,
      updating: await tableUpdating(view.databasePageId),
      canSaveView,
      /** May press "Save" (TB-3 logic 11): a linked view with Can edit, the table's own tabs with SAVE_VIEW_LEVEL. */
      canSaveShared: view.hostPageId ? canSaveView : atLeast(tableAccess.level, SAVE_VIEW_LEVEL),
      props,
      people,
      spec: effectiveSpec,
      tabs,
      data,
    };
  }, false);
}

/** Databases the current user can open (to pick a source table for `/linked view`). */
export async function listTablesForLinkedView() {
  return run(async () => {
    const user = await getCurrentUser();
    const rows = await db
      .select({
        id: pages.id,
        parentId: pages.parentId,
        teamspaceId: pages.teamspaceId,
        ownerId: pages.ownerId,
        kind: pages.kind,
        accessRestricted: pages.accessRestricted,
        title: pages.title,
        iconEmoji: pages.iconEmoji,
      })
      .from(pages)
      .where(and(isNull(pages.deletedAt), eq(pages.workspaceId, user.workspaceId)));
    const levels = await pageLevels(user, rows);
    return rows
      .filter((r) => r.kind === "database" && levels.get(r.id))
      .map((r) => ({ id: r.id, title: r.title || "Untitled", iconEmoji: r.iconEmoji }))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, false);
}

/**
 * M3: a block owns its view: (hostPageId, hostBlockId) is stored on the view row. A block that shows someone else's
 * view (Cmd+D, copy and paste, a template) gets its own copy here, so changing one never changes the other; the
 * caller stores the returned id in the block. The original stays with its block (or is swept later, src/server/orphans.ts).
 */
export async function claimEmbeddedView(input: { viewId: string; hostPageId: string; hostBlockId: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ viewId: uuid, hostPageId: uuid, hostBlockId: z.string().min(1).max(80) }).parse(input);
    const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, v.viewId));
    if (!view || (view.hostPageId === v.hostPageId && view.hostBlockId === v.hostBlockId)) return { viewId: v.viewId };
    if (view.ownerId && view.ownerId !== user.id) throw new AppError("NOT_FOUND", "View not found."); // R32-2: nor copied into a block
    await requirePage(user, v.hostPageId, "edit");
    if (!(await pageAccess(user, view.databasePageId))?.level) throw new AppError("FORBIDDEN", "No access");
    const [copy] = await db
      .insert(databaseViews)
      .values({ databasePageId: view.databasePageId, hostPageId: v.hostPageId, hostBlockId: v.hostBlockId, name: view.name, spec: view.spec, position: view.position, createdBy: user.id })
      .returning({ id: databaseViews.id });
    return { viewId: copy.id };
  }, false);
}

/**
 * M5: an old "table" page component (filters, sort and columns in its own config) becomes a linked view on first load
 * by an editor; the block keeps its old config next to the new viewId, so older readers still show it.
 */
export async function migrateTableComponent(input: { hostPageId: string; hostBlockId: string; config: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ hostPageId: uuid, hostBlockId: z.string().min(1).max(80), config: z.string().max(20_000) }).parse(input);
    const c = parseConfig(v.config);
    if (!c.tableId) throw new AppError("VALIDATION", "Choose a table first.");
    requireUnlocked(await requirePage(user, v.hostPageId, "edit"));
    const table = await requirePage(user, c.tableId, "view");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Target table no longer exists.");
    const props = (await getProps(table.id)) as Prop[];
    const spec = await blankOutsiders(user.workspaceId, validateViewSpec(legacyTableSpec(c, props), props));
    if (addsHiddenRule(spec, await hiddenPropIds(user, table.id))) throw new AppError("NOT_FOUND", GONE_COLUMN); // 7.6 AC-25
    const [row] = await db
      .insert(databaseViews)
      .values({ databasePageId: table.id, hostPageId: v.hostPageId, hostBlockId: v.hostBlockId, name: c.title || table.title || "Table", spec, position: "a0", createdBy: user.id })
      .returning({ id: databaseViews.id });
    return { viewId: row.id };
  });
}

/** The old component's filters (equals/contains/empty/…), sort, columns and row limit as a view spec. */
function legacyTableSpec(c: Config, props: Prop[]): ViewSpec {
  const spec = defaultSpec("table");
  const token = (v: string) => (v === ME ? { token: "me" } : v === TODAY ? { relative: "today" } : v);
  const children = c.filters.flatMap((f): Condition[] => {
    const p = props.find((x) => x.id === f.propId);
    if (!p) return [];
    if (f.op === "empty" || f.op === "not_empty" || f.op === "checked" || f.op === "unchecked") return [{ propId: p.id, op: f.op }];
    const kind = kindOf(p);
    if (kind === "checkbox") return [{ propId: p.id, op: f.value === "true" ? "checked" : "unchecked" }];
    if (kind === "number") return [{ propId: p.id, op: "eq", value: Number(f.value) }];
    if (kind === "list") return [{ propId: p.id, op: "contains", value: token(f.value) }];
    if (kind === "text") return [{ propId: p.id, op: f.op === "contains" ? "contains" : "is", value: f.value }];
    return [{ propId: p.id, op: "is", value: token(f.value) }];
  });
  const title = props.find((p) => p.type === "title");
  const shown = c.fields.length ? c.fields : props.filter((p) => p.type !== "title").slice(0, 4).map((p) => p.id);
  const order = [...(title ? [title.id] : []), ...shown.filter((id) => props.some((p) => p.id === id)), ...props.map((p) => p.id).filter((id) => id !== title?.id && !shown.includes(id))];
  return {
    ...spec,
    filter: { op: "and", children },
    sorts: c.sort ? [c.sort] : [],
    props: order.map((id) => ({ id, visible: id === title?.id || shown.includes(id) })),
    loadLimit: LOAD_LIMITS.find((n) => n >= c.limit) ?? 500,
  };
}

export type LinkedViewPayload = Extract<Awaited<ReturnType<typeof loadLinkedView>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never, { status: "ready" }>;
export type { TableRow };
