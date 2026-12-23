"use server";

/*
 * 7.2.14 Dashboards (TB-14): create a `kind = 'dashboard'` page and update its multi-table widgets grid.
 */
import { isClient } from "@/lib/access";
import { and, eq, inArray, ne } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { compactWidget, dashboardWidgetSchema } from "@/lib/dashboards";
import { crossOrg, db, schema } from "./db";
import { AppError, lastSiblingPosition, requirePage, requireTeamspace } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";
import { homeUnder } from "./page-tree";
import { lockRows } from "./table-engine";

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
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check dashboard settings and try again." };
    throw e;
  }
}

/** Creates a new Dashboard page (`kind = "dashboard"`) at the end of its parent or teamspace. */
export async function createDashboard(input: { teamspaceId?: string | null; parentId?: string | null; title?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid.nullish(), parentId: uuid.nullish(), title: z.string().trim().max(200).optional() }).parse(input);
    if (isClient(user)) throw new AppError("FORBIDDEN", "Guests can't create pages."); // 7.6: they could never open it again
    let home: { teamspaceId: string | null; ownerId: string | null };
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      if (parent.kind === "database" || parent.kind === "dashboard") throw new AppError("VALIDATION", "A dashboard can't go inside a table or another dashboard.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else {
      home = { teamspaceId: null, ownerId: user.id };
    }
    const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
    return db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      if (v.parentId) home = await homeUnder(tx, v.parentId, home);
      const [row] = await tx
      .insert(pages)
      .values({
        workspaceId: user.workspaceId,
        teamspaceId: home.teamspaceId,
        ownerId: home.ownerId,
        parentId: v.parentId ?? null,
        kind: "dashboard",
        title: v.title || "Untitled dashboard",
        position,
        props: { widgets: [] },
        createdBy: user.id,
        ...touch(user),
      })
      .returning({ id: pages.id });
      return row.id;
    });
  });
}

type Stored = { id?: unknown } & Record<string, unknown>;

/**
 * Changes one dashboard's widget list under a row lock, so two editors changing different widgets don't
 * overwrite each other (each call patches by widget id against the stored list, not a client copy).
 * No layout refresh: nothing in the sidebar changes, and the other widgets keep their data.
 */
async function changeWidgets<T>(pageId: string, fn: (list: Stored[]) => { list: Stored[]; out: T }) {
  const user = await getCurrentUser();
  const page = await requirePage(user, uuid.parse(pageId), "edit");
  if (page.kind !== "dashboard" || page.deletedAt) throw new AppError("VALIDATION", "Page isn't an active dashboard.");
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ props: pages.props }).from(pages).where(eq(pages.id, page.id)).for("update");
    const cur = Array.isArray(row?.props?.widgets) ? (row.props.widgets as Stored[]) : [];
    const { list, out } = fn(cur);
    if (list.length > 40) throw new AppError("VALIDATION", "A dashboard holds at most 40 widgets.");
    await tx.update(pages).set({ props: { ...(row?.props ?? {}), widgets: list }, ...touch(user) }).where(eq(pages.id, page.id));
    return { out, page };
  });
}

const widgetPatch = dashboardWidgetSchema.omit({ id: true, kind: true }).partial();

/** A widget may not name another organisation's table or view. An id that is nobody's is kept (masked when read). */
async function refuseForeignSources(w: { viewId?: string | null; databaseId?: string | null; config?: unknown }) {
  const tableId = (w.config as { tableId?: unknown } | undefined)?.tableId;
  const tables = [w.databaseId, tableId].filter((x): x is string => uuid.safeParse(x).success);
  if (!tables.length && !w.viewId) return;
  const { workspaceId } = await getCurrentUser();
  const table = tables.length ? await crossOrg(db, (q) => q.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, tables), ne(pages.workspaceId, workspaceId)))) : [];
  const view = w.viewId ? await crossOrg(db, (q) => q.select({ id: databaseViews.id }).from(databaseViews).innerJoin(pages, eq(pages.id, databaseViews.databasePageId)).where(and(eq(databaseViews.id, w.viewId!), ne(pages.workspaceId, workspaceId)))) : [];
  if (table.length || view.length) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
}

/** Appends a widget. */
export async function addDashboardWidget(pageId: string, widget: unknown) {
  return run(async () => {
    const w = compactWidget(widget);
    await refuseForeignSources(w);
    await changeWidgets(pageId, (list) => {
      if (list.some((x) => x.id === w.id)) throw new AppError("CONFLICT", "That widget already exists.");
      return { list: [...list, w], out: null };
    });
  }, false);
}

/** Patches one widget by id (span, title, linked view, config). */
export async function updateDashboardWidget(pageId: string, widgetId: string, patch: unknown) {
  return run(async () => {
    const p = widgetPatch.parse(patch);
    // Only what the patch brings in; what the widget already holds is left alone.
    await refuseForeignSources(p.config === undefined ? p : { ...p, config: compactWidget({ id: "x", kind: "chart", config: p.config }).config });
    await changeWidgets(pageId, (list) => {
      const i = list.findIndex((x) => x.id === widgetId);
      if (i < 0) throw new AppError("NOT_FOUND", "That widget was removed.");
      const next = compactWidget({ ...list[i], ...p, config: p.config !== undefined ? p.config : list[i].config });
      return { list: list.map((x, j) => (j === i ? next : x)), out: null };
    });
  }, false);
}

/** Removes a widget and the linked view it created (its database_views row on this page). */
export async function removeDashboardWidget(pageId: string, widgetId: string) {
  return run(async () => {
    const id = z.string().min(1).max(64).parse(widgetId);
    const { page } = await changeWidgets(pageId, (list) => ({ list: list.filter((x) => x.id !== id), out: null }));
    await db.delete(databaseViews).where(and(eq(databaseViews.hostPageId, page.id), eq(databaseViews.hostBlockId, id)));
  }, false);
}
