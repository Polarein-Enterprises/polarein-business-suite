"use server";

/*
 * 4B Inline tables (`/table`) and Linked views (`/linked view`):
 * - Inline table: creates a hidden `database` page (`parentId = hostPageId`, `props.inline = true`) plus
 *   an initial `database_views` row anchored to `(hostPageId, hostBlockId)`.
 * - Linked view: creates an independent `database_views` row (`hostPageId`, `hostBlockId`) pointing at
 *   any readable table. Editing the linked view's spec never modifies the source table's own views.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast, type Level } from "@/lib/access";
import type { Prop } from "@/lib/props/types";
import { defaultSpec, readViewSpec, validateViewSpec, VIEW_TYPES, type ViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps, workspacePeople } from "./databases";
import { AppError, pageAccess, pageLevels, requirePage } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";
import { runView, type QueryOpts, type TableRow } from "./views";

const { pages, databaseProps, databaseViews } = schema;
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

/** Creates an inline database under `hostPageId` (hidden from sidebar) and a host `database_views` row. */
export async function createInlineTable(input: { hostPageId: string; hostBlockId: string; title?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ hostPageId: uuid, hostBlockId: z.string().min(1).max(80), title: z.string().trim().max(120).optional() }).parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    const title = v.title || "Inline table";

    return db.transaction(async (tx) => {
      const [table] = await tx
        .insert(pages)
        .values({
          workspaceId: host.workspaceId,
          teamspaceId: host.teamspaceId,
          ownerId: host.ownerId,
          parentId: host.id,
          kind: "database",
          title,
          iconEmoji: "🗃️",
          position: generateKeyBetween(null, null),
          props: { inline: true } as unknown as Record<string, unknown>,
          createdBy: user.id,
          ...touch(user),
        })
        .returning({ id: pages.id });

      const propRows = [
        { id: crypto.randomUUID(), name: "Name", type: "title" as const, options: [], position: "a0" },
        {
          id: crypto.randomUUID(),
          name: "Status",
          type: "status" as const,
          options: [
            { id: "todo", name: "Not started", color: "gray" as const, group: "todo" as const },
            { id: "doing", name: "In progress", color: "blue" as const, group: "in_progress" as const },
            { id: "done", name: "Done", color: "green" as const, group: "complete" as const },
          ],
          position: "a1",
        },
        { id: crypto.randomUUID(), name: "Tags", type: "multi_select" as const, options: [], position: "a2" },
      ];
      await tx.insert(databaseProps).values(
        propRows.map((p) => ({
          id: p.id,
          databasePageId: table.id,
          name: p.name,
          type: p.type,
          options: p.options,
          position: p.position,
        })),
      );
      const spec = validateViewSpec(defaultSpec("table"), propRows);
      const [view] = await tx
        .insert(databaseViews)
        .values({
          databasePageId: table.id,
          hostPageId: host.id,
          hostBlockId: v.hostBlockId,
          name: title,
          spec,
          position: "a0",
          createdBy: user.id,
        })
        .returning({ id: databaseViews.id });

      return { databaseId: table.id, viewId: view.id };
    });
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

/** Updates a linked view's saved spec or name without affecting the source database's tabs. */
export async function updateLinkedView(viewId: string, patch: { name?: string; spec?: unknown }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: z.string().trim().min(1).max(120).optional(), spec: z.unknown().optional() }).parse(patch);
    const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, uuid.parse(viewId)));
    if (!view || !view.hostPageId) throw new AppError("NOT_FOUND", "Linked view not found.");
    const hostAccess = await pageAccess(user, view.hostPageId);
    const tableAccess = await pageAccess(user, view.databasePageId);
    if (!tableAccess?.level) throw new AppError("NOT_FOUND", "No access");
    if (!hostAccess?.level || (!atLeast(hostAccess.level, "edit") && !atLeast(tableAccess.level, "edit"))) {
      throw new AppError("FORBIDDEN", "You can't change this linked view.");
    }
    const props = v.spec !== undefined ? await getProps(view.databasePageId) : [];
    const nextSpec = v.spec !== undefined ? validateViewSpec(v.spec, props) : undefined;
    await db
      .update(databaseViews)
      .set({
        ...(v.name ? { name: v.name } : {}),
        ...(nextSpec ? { spec: nextSpec } : {}),
        updatedAt: new Date(),
      })
      .where(eq(databaseViews.id, view.id));
    return view.id;
  });
}

/** Loads a linked or inline view for rendering inside a page. Returns `{ status: "denied" }` when source table is restricted. */
export async function loadLinkedView(input: { viewId?: string; opts?: QueryOpts; specOverride?: Partial<ViewSpec> }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ viewId: uuid, opts: z.custom<QueryOpts>().optional(), specOverride: z.custom<Partial<ViewSpec>>().optional() }).parse(input);
    const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, v.viewId));
    if (!view) return { status: "missing" as const };
    const tableAccess = await pageAccess(user, view.databasePageId);
    if (!tableAccess?.level || tableAccess.page.deletedAt || tableAccess.page.kind !== "database") {
      return { status: "denied" as const };
    }
    const hostLevel = view.hostPageId ? (await pageAccess(user, view.hostPageId))?.level ?? null : tableAccess.level;
    const [props, people] = await Promise.all([getProps(view.databasePageId) as Promise<Prop[]>, workspacePeople(user)]);
    const savedSpec = readViewSpec(view.spec, props);
    const effectiveSpec = v.specOverride ? validateViewSpec({ ...savedSpec, ...v.specOverride }, props) : savedSpec;
    const data = await runView(user, view.databasePageId, effectiveSpec, v.opts ?? {}, { props, people });
    const canSaveView = Boolean(hostLevel && atLeast(hostLevel, "edit")) || atLeast(tableAccess.level, "edit");
    return {
      status: "ready" as const,
      viewId: view.id,
      viewName: view.name,
      database: {
        id: tableAccess.page.id,
        title: tableAccess.page.title,
        iconEmoji: tableAccess.page.iconEmoji,
        dbLocked: Boolean(tableAccess.page.pageOptions?.dbLocked),
        isInline: Boolean((tableAccess.page.props as Record<string, unknown> | null)?.inline),
      },
      tableLevel: tableAccess.level as Level,
      canSaveView,
      props,
      people,
      spec: effectiveSpec,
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

export type LinkedViewPayload = Extract<Awaited<ReturnType<typeof loadLinkedView>> extends infer R ? (R extends { ok: true; data: infer D } ? D : never) : never, { status: "ready" }>;
export type { TableRow };
