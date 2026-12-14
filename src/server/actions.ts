"use server";
/*
 * Server actions for 7.1. Each one: who is asking, validate with zod, check access, change in one
 * transaction, refresh the app shell. Errors come back as { error } with a plain message.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isSelfOrDescendant } from "@/lib/tree";
import { remapViewSpec } from "@/lib/db-templates";
import { remapDocRefs } from "@/lib/doc-refs";
import { remapIds } from "@/lib/props/registry";
import { removeMemberError } from "@/lib/teamspace-roles";
import { fileIdOf, ICON_IMAGE_TYPES, isFileUrl, isIconEmojiValue } from "@/lib/teamspace-icon";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, requirePage, requireTeamspace } from "./pages";
import { parseReckonProject } from "./reckon";
import { rowsChanged, rowWritten, tableNotify } from "./table-engine";
import { getCurrentUser } from "./session";

const { pages, pageDocs, teamspaces, teamspaceMembers, teamspaceResources, users, favorites } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const emoji = z.string().max(16).nullable();
/** Teamspace icons (src/lib/teamspace-icon.ts): an emoji or "icon:<name>", and an uploaded image as "/api/files/<uuid>" only. */
const tsIcon = z.string().refine(isIconEmojiValue, "Pick an emoji or one of the icons.").nullable();
const tsIconUrl = z.string().refine(isFileUrl, "Upload the image here; links to other sites can't be icons.").nullable();
async function checkIconFile(workspaceId: string, url: string | null | undefined) {
  if (!url) return;
  const [f] = await db.select({ mime: schema.files.mime }).from(schema.files).where(and(eq(schema.files.id, fileIdOf(url)), eq(schema.files.workspaceId, workspaceId)));
  if (!f || !ICON_IMAGE_TYPES.includes(f.mime)) throw new AppError("VALIDATION", "Use a PNG, JPEG, WebP or GIF image.");
}

export async function createTeamspace(input: { name: string; iconEmoji?: string | null; iconUrl?: string | null; visibility?: "open" | "closed" | "private" }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ name: z.string().trim().min(1, "Give the teamspace a name.").max(60), iconEmoji: tsIcon.optional(), iconUrl: tsIconUrl.optional(), visibility: z.enum(["open", "closed", "private"]).default("open") })
      .parse(input);
    await checkIconFile(user.workspaceId, v.iconUrl);
    return db.transaction(async (tx) => {
      const taken = await tx.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), sql`lower(${teamspaces.name}) = lower(${v.name})`));
      if (taken.length) throw new AppError("CONFLICT", "A teamspace with this name already exists.");
      const [last] = await tx.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, user.id)).orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C" desc`).limit(1);
      const [ts] = await tx.insert(teamspaces).values({ workspaceId: user.workspaceId, name: v.name, iconEmoji: v.iconEmoji ?? null, iconUrl: v.iconUrl ?? null, visibility: v.visibility, createdBy: user.id }).returning();
      await tx.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: user.id, role: "owner", sidebarPosition: generateKeyBetween(last?.p ?? null, null) });
      return ts.id;
    });
  });
}

/** Blank text clears the field. */
const optText = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable().optional();
const day = z.iso.date("Use a valid date.").nullable().optional();

/**
 * Edits a teamspace's name, icon, access and overview details. Fields left out stay as they are.
 * ponytail: any member can edit the teamspace and its people; owner-only rights come with roles (7.6).
 */
export async function updateTeamspace(
  teamspaceId: string,
  patch: {
    name?: string;
    iconEmoji?: string | null;
    /** "/api/files/<uuid>" from uploadFile; null clears it. */
    iconUrl?: string | null;
    description?: string | null;
    client?: string | null;
    project?: string | null;
    scope?: string | null;
    status?: "planning" | "active" | "on_hold" | "done";
    progress?: number | null;
    startDate?: string | null;
    targetDate?: string | null;
    visibility?: "open" | "closed" | "private";
    showProgress?: boolean;
    /** Reckon project id or link; "" or null unlinks. */
    reckonProject?: string | null;
    /** Progress source "From a table": a table in this teamspace; null is "Manual". */
    progressTable?: string | null;
  },
) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(teamspaceId);
    const v = z
      .object({
        name: z.string().trim().min(1, "Give the teamspace a name.").max(60).optional(),
        iconEmoji: tsIcon.optional(),
        iconUrl: tsIconUrl.optional(),
        description: optText(4000),
        client: optText(200),
        project: optText(200),
        scope: optText(4000),
        status: z.enum(["planning", "active", "on_hold", "done"]).optional(),
        progress: z.number().int("Progress is a whole number.").min(0, "Progress is between 0 and 100.").max(100, "Progress is between 0 and 100.").nullable().optional(),
        startDate: day,
        targetDate: day,
        visibility: z.enum(["open", "closed", "private"]).optional(),
        showProgress: z.boolean().optional(),
        reckonProject: optText(300)
          .refine((s) => !s || parseReckonProject(s), "Paste the Reckon project's id or link.")
          .transform((s) => (s ? parseReckonProject(s) : s)),
        progressTable: uuid.nullable().optional(),
      })
      .parse(patch);
    await requireTeamspace(user, id);
    await checkIconFile(user.workspaceId, v.iconUrl);
    if (v.progressTable) {
      const [t] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, v.progressTable), eq(pages.teamspaceId, id), eq(pages.kind, "database"), isNull(pages.deletedAt)));
      if (!t) throw new AppError("VALIDATION", "Pick a table in this teamspace for progress.");
    }
    if (v.startDate && v.targetDate && v.targetDate < v.startDate) throw new AppError("VALIDATION", "The target date can't be before the start date.");
    if (v.name) {
      const taken = await db.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), ne(teamspaces.id, id), sql`lower(${teamspaces.name}) = lower(${v.name})`));
      if (taken.length) throw new AppError("CONFLICT", "A teamspace with this name already exists.");
    }
    await db.update(teamspaces).set({ ...v, updatedAt: new Date() }).where(eq(teamspaces.id, id));
  });
}

/** Turns the teamspace's progress bar and % on or off (the "+" menu toggle). run() revalidates the whole layout, so "/" and /t/<id> refresh. */
export async function setTeamspaceShowProgress(teamspaceId: string, show: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, show: z.boolean() }).parse({ teamspaceId, show });
    await requireTeamspace(user, v.teamspaceId);
    await db.update(teamspaces).set({ showProgress: v.show, updatedAt: new Date() }).where(eq(teamspaces.id, v.teamspaceId));
  });
}

/** Adds someone from the workspace to the teamspace as a member, at the end of their sidebar. */
export async function addTeamspaceMember(teamspaceId: string, userId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userId: uuid }).parse({ teamspaceId, userId });
    await requireTeamspace(user, v.teamspaceId);
    const [person] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, v.userId), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
    if (!person) throw new AppError("NOT_FOUND", "That person isn't in this workspace.");
    const [last] = await db.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, person.id)).orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C" desc`).limit(1);
    await db.insert(teamspaceMembers).values({ teamspaceId: v.teamspaceId, userId: person.id, sidebarPosition: generateKeyBetween(last?.p ?? null, null) }).onConflictDoNothing();
  });
}

/**
 * Adds several people at once (drag from a people list, or its "Add to teamspace" menu). Each lands at
 * the end of their own sidebar. Returns how many were actually added; existing members are skipped.
 * ponytail: any member can add people until roles land (7.6), same as addTeamspaceMember.
 */
export async function addTeamspaceMembers(teamspaceId: string, userIds: string[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userIds: z.array(uuid).min(1, "Pick at least one person.").max(500) }).parse({ teamspaceId, userIds });
    await requireTeamspace(user, v.teamspaceId);
    const ids = [...new Set(v.userIds)];
    return db.transaction(async (tx) => {
      const people = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
      if (people.length !== ids.length) throw new AppError("NOT_FOUND", "Some of those people aren't active in this workspace.");
      const last = await tx
        .select({ userId: teamspaceMembers.userId, p: sql<string>`max(${teamspaceMembers.sidebarPosition} collate "C")` })
        .from(teamspaceMembers)
        .where(inArray(teamspaceMembers.userId, ids))
        .groupBy(teamspaceMembers.userId);
      const lastOf = new Map(last.map((r) => [r.userId, r.p]));
      const added = await tx
        .insert(teamspaceMembers)
        .values(ids.map((id) => ({ teamspaceId: v.teamspaceId, userId: id, sidebarPosition: generateKeyBetween(lastOf.get(id) ?? null, null) })))
        .onConflictDoNothing()
        .returning({ userId: teamspaceMembers.userId });
      return added.length;
    });
  });
}

/** Removes someone from the teamspace (rules in removeMemberError: anyone may leave, the last owner stays). */
export async function removeTeamspaceMember(teamspaceId: string, userId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userId: uuid }).parse({ teamspaceId, userId });
    await requireTeamspace(user, v.teamspaceId, "view");
    await db.transaction(async (tx) => {
      // Lock the teamspace's rows so two removals at once can't leave it without an owner.
      const rows = await tx.select({ userId: teamspaceMembers.userId, role: teamspaceMembers.role }).from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, v.teamspaceId)).for("update");
      const roleOf = (id: string) => rows.find((r) => r.userId === id)?.role ?? null;
      const err = removeMemberError({ actor: roleOf(user.id), target: roleOf(v.userId), self: v.userId === user.id, ownerCount: rows.filter((r) => r.role === "owner").length });
      if (err) throw new AppError("FORBIDDEN", err);
      await tx.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, v.teamspaceId), eq(teamspaceMembers.userId, v.userId)));
    });
  });
}

/**
 * Moves a teamspace in my own sidebar between two of my teamspaces (dragging its header). Only my
 * teamspace_members.sidebar_position changes; both neighbours null means "at the end".
 */
export async function moveTeamspace(teamspaceId: string, beforeId: string | null, afterId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, beforeId: uuid.nullable(), afterId: uuid.nullable() }).parse({ teamspaceId, beforeId, afterId });
    await requireTeamspace(user, v.teamspaceId, "view");
    const mine = await db.select({ id: teamspaceMembers.teamspaceId, p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, user.id));
    const pos = (id: string | null) => (id ? (mine.find((m) => m.id === id)?.p ?? null) : null);
    let before = pos(v.beforeId);
    const after = pos(v.afterId);
    if (!before && !after) before = mine.map((m) => m.p).sort().at(-1) ?? null;
    if (before && after && before >= after) throw new AppError("CONFLICT", "The sidebar changed. Refresh and try again.");
    await db
      .update(teamspaceMembers)
      .set({ sidebarPosition: generateKeyBetween(before, after) })
      .where(and(eq(teamspaceMembers.teamspaceId, v.teamspaceId), eq(teamspaceMembers.userId, user.id)));
  });
}

/** Adds a link to the teamspace's resources. Only http and https links; the title defaults to the site name. */
export async function addResource(teamspaceId: string, input: { title?: string; url: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(teamspaceId);
    const v = z
      .object({ title: z.string().trim().max(200).default(""), url: z.url({ protocol: /^https?$/, error: "Use a full link starting with http:// or https://." }).max(2000) })
      .parse(input);
    await requireTeamspace(user, id);
    const [last] = await db.select({ p: teamspaceResources.position }).from(teamspaceResources).where(eq(teamspaceResources.teamspaceId, id)).orderBy(sql`${teamspaceResources.position} collate "C" desc`).limit(1);
    await db.insert(teamspaceResources).values({ teamspaceId: id, title: v.title || new URL(v.url).hostname, url: v.url, position: generateKeyBetween(last?.p ?? null, null), createdBy: user.id });
  });
}

export async function removeResource(resourceId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const [r] = await db.select({ id: teamspaceResources.id, teamspaceId: teamspaceResources.teamspaceId }).from(teamspaceResources).where(eq(teamspaceResources.id, uuid.parse(resourceId)));
    if (!r) return;
    await requireTeamspace(user, r.teamspaceId);
    await db.delete(teamspaceResources).where(eq(teamspaceResources.id, r.id));
  });
}

/** New page at the end of its siblings: in a teamspace, in My pages (teamspaceId null), or under a parent. */
export async function createPage(input: { teamspaceId?: string | null; parentId?: string | null; title?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid.nullish(), parentId: uuid.nullish(), title: z.string().max(500).default("") }).parse(input);
    let home: { teamspaceId: string | null; ownerId: string | null };
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else home = { teamspaceId: null, ownerId: user.id };
    const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
    const [page] = await db
      .insert(pages)
      .values({ workspaceId: user.workspaceId, ...home, parentId: v.parentId ?? null, title: v.title, position, createdBy: user.id, lastEditedBy: user.id, lastEditedAt: new Date() })
      .returning({ id: pages.id });
    if (v.parentId) await rowWritten(db, page.id); // 1D: a page made inside a table is a row: number it, compute its formulas
    return page.id;
  });
}

export async function updatePageMeta(pageId: string, patch: { title?: string; iconEmoji?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ title: z.string().max(500).optional(), iconEmoji: emoji.optional() }).parse(patch);
    const page = await requirePage(user, uuid.parse(pageId));
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to edit it.");
    await db.update(pages).set({ ...v, lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() }).where(eq(pages.id, page.id));
    if (v.title !== undefined && page.parentId) await rowWritten(db, page.id); // 1D: formulas can read a row's title
  });
}

/**
 * Moves a page under another page, or to the top level of a teamspace or My pages, between two
 * siblings (beforeId/afterId are the neighbours it lands between; both null means "at the end").
 * Every descendant follows it into the new home.
 */
export async function movePage(input: { pageId: string; parentId: string | null; teamspaceId: string | null; beforeId?: string | null; afterId?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ pageId: uuid, parentId: uuid.nullable(), teamspaceId: uuid.nullable(), beforeId: uuid.nullish(), afterId: uuid.nullish() }).parse(input);
    const page = await requirePage(user, v.pageId);
    let home: { teamspaceId: string | null; ownerId: string | null };
    let movedIntoDb = false;
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
      movedIntoDb = parent.kind === "database";
      const rows = await db.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(eq(pages.workspaceId, user.workspaceId));
      if (isSelfOrDescendant(new Map(rows.map((r) => [r.id, r.parentId])), page.id, v.parentId)) throw new AppError("VALIDATION", "A page can't move inside itself.");
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else home = { teamspaceId: null, ownerId: user.id };

    const neighbour = async (id: string | null | undefined) => (id ? (await db.select({ p: pages.position }).from(pages).where(eq(pages.id, id)))[0]?.p ?? null : null);
    const before = await neighbour(v.beforeId);
    const after = await neighbour(v.afterId);
    const position = before || after ? generateKeyBetween(before, after) : generateKeyBetween(await lastSiblingPosition(home, v.parentId), null);

    await db.transaction(async (tx) => {
      await tx.update(pages).set({ parentId: v.parentId, position, updatedAt: new Date() }).where(eq(pages.id, page.id));
      await tx.execute(sql`
        with recursive sub as (select id from pages where id = ${page.id} union all select p.id from pages p join sub on p.parent_id = sub.id)
        update pages set teamspace_id = ${home.teamspaceId}, owner_id = ${home.ownerId} where id in (select id from sub)`);
      if (movedIntoDb) await rowWritten(tx, page.id);
      if (page.parentId && page.parentId !== v.parentId) await tableNotify(tx, page.parentId); // 7.2.15: a row left its table
    });
  });
}

/** Sends the page and its live subpages to Trash, all tied to this page so they come back together. */
export async function trashPage(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId));
    if (page.deletedAt) return;
    await db.transaction(async (tx) => {
      const trashed = await tx.execute<{ id: string }>(sql`
        with recursive sub as (
          select id from pages where id = ${page.id}
          union all select p.id from pages p join sub on p.parent_id = sub.id where p.deleted_at is null
        ) update pages set deleted_at = now(), deleted_by = ${user.id}, trash_root_id = ${page.id} where id in (select id from sub) returning id`);
      // H3: rollups elsewhere that read a trashed row drop it now.
      await rowsChanged(tx, [...trashed].map((r) => r.id));
    });
  });
}

/** Brings a Trash root back with its subpages. If its parent is gone, it lands at the top of its home. */
export async function restorePage(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId));
    if (!page.deletedAt) return;
    await db.transaction(async (tx) => {
      let detached = false;
      if (page.parentId) {
        const [parent] = await tx.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, page.parentId));
        if (!parent || parent.deletedAt) {
          detached = true;
          const position = generateKeyBetween(await lastSiblingPosition(page, null), null);
          await tx.update(pages).set({ parentId: null, position }).where(eq(pages.id, page.id));
        }
      }
      const restoring = await tx.select({ id: pages.id, parentId: pages.parentId }).from(pages).where(eq(pages.trashRootId, page.id));
      await tx.update(pages).set({ deletedAt: null, deletedBy: null, trashRootId: null }).where(eq(pages.trashRootId, page.id));
      // H3: restored rows (and the rollups that read them) are recomputed; a detached root is no longer a row.
      await rowsChanged(tx, restoring.map((r) => r.id));
    });
  });
}

export async function deletePageForever(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId));
    if (!page.deletedAt) throw new AppError("CONFLICT", "Move the page to Trash first.");
    // Returns every id deleted (subpages and synced blocks included), so the browser drops their offline copies (M6).
    return db.transaction(async (tx) => {
      // H3: recompute what reads these rows before their links cascade away with them.
      const gone = await tx.execute<{ id: string }>(sql`
        with recursive sub as (select id from pages where id = ${page.id} union all select p.id from pages p join sub on p.parent_id = sub.id) select id from sub`);
      await rowsChanged(tx, [...gone].map((r) => r.id));
      await tx.delete(pages).where(eq(pages.id, page.id)); // subpages and page_docs cascade
      return [...gone].map((r) => r.id);
    });
  });
}

/** Copies the page and its live subpages (titles, icons, covers, options, bodies, tables with their columns and rows) right after the original. */
export async function duplicatePage(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const root = await requirePage(user, uuid.parse(pageId));
    if (root.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
    return db.transaction(async (tx) => {
      const tree = await tx.execute<{ id: string }>(sql`
        with recursive sub as (select id, 0 as d from pages where id = ${root.id}
          union all select p.id, sub.d + 1 from pages p join sub on p.parent_id = sub.id where p.deleted_at is null)
        select id from sub order by d`);
      const ids = [...tree].map((r) => r.id);
      const src = await tx.select().from(pages).where(inArray(pages.id, ids));
      const docs = await tx.select().from(pageDocs).where(inArray(pageDocs.pageId, ids));
      const newId = new Map(ids.map((id) => [id, crypto.randomUUID()]));
      // Tables in the copy get their own columns; their rows' values move onto the new column ids.
      const dbIds = src.filter((p) => p.kind === "database").map((p) => p.id);
      const cols = dbIds.length ? await tx.select().from(schema.databaseProps).where(inArray(schema.databaseProps.databasePageId, dbIds)) : [];
      const newCol = new Map(cols.map((c) => [c.id, crypto.randomUUID()]));
      const remap = (props: Record<string, unknown> | null) => (props ? Object.fromEntries(Object.entries(props).map(([k, v]) => [newCol.get(k) ?? k, v])) : props);
      // Dashboards in the copy get their own linked views (database_views hosted on them); widgets point at the copies.
      // M3: so do linked views and inline tables in page bodies (synced blocks' pages included); the copied docs point at them.
      const hosted = await tx.select().from(schema.databaseViews).where(inArray(schema.databaseViews.hostPageId, ids));
      const newView = new Map(hosted.map((v) => [v.id, crypto.randomUUID()]));
      const remapWidgets = (props: Record<string, unknown> | null) =>
        props && Array.isArray(props.widgets)
          ? { ...props, widgets: props.widgets.map((w: { viewId?: string | null }) => (w?.viewId && newView.has(w.viewId) ? { ...w, viewId: newView.get(w.viewId) } : w)) }
          : props;
      // 1D: columns (formula ASTs and deps remapped through the registry) and shared views are inserted after the pages they belong to.
      const copyTables = async () => {
        // A restricted page stays restricted in the copy (a salary table must not open up), and its copier keeps full access.
        const locked = src.filter((p) => p.accessRestricted).map((p) => ({ pageId: newId.get(p.id)!, userId: user.id, level: "full" as const, createdBy: user.id }));
        if (locked.length) await tx.insert(schema.pageShares).values(locked);
        if (!cols.length) return;
        await tx.insert(schema.databaseProps).values(cols.map((c) => ({ ...c, id: newCol.get(c.id)!, databasePageId: newId.get(c.databasePageId)!, config: remapIds(c.config, newCol), createdAt: undefined })));
        const views = await tx.select().from(schema.databaseViews).where(and(inArray(schema.databaseViews.databasePageId, dbIds), isNull(schema.databaseViews.hostPageId), isNull(schema.databaseViews.ownerId)));
        if (views.length) await tx.insert(schema.databaseViews).values(views.map((v) => ({ ...v, id: undefined, databasePageId: newId.get(v.databasePageId)!, spec: remapViewSpec(v.spec, newCol), createdBy: user.id, createdAt: undefined, updatedAt: undefined })));
      };
      const [next] = await tx
        .select({ p: pages.position })
        .from(pages)
        .where(and(root.parentId ? eq(pages.parentId, root.parentId) : isNull(pages.parentId), root.teamspaceId ? eq(pages.teamspaceId, root.teamspaceId) : eq(pages.ownerId, root.ownerId!), isNull(pages.deletedAt), sql`${pages.position} collate "C" > ${root.position} collate "C"`))
        .orderBy(sql`${pages.position} collate "C"`)
        .limit(1);
      const now = new Date();
      await tx.insert(pages).values(
        ids.map((id) => {
          const s = src.find((p) => p.id === id)!;
          const isRoot = id === root.id;
          return {
            id: newId.get(id)!,
            workspaceId: s.workspaceId,
            teamspaceId: s.teamspaceId,
            ownerId: s.ownerId,
            parentId: isRoot ? s.parentId : newId.get(s.parentId!)!,
            title: isRoot ? `${s.title || "Untitled"} (copy)` : s.title,
            iconEmoji: s.iconEmoji,
            kind: s.kind,
            props: s.kind === "dashboard" ? remapWidgets(s.props) : remap(s.props),
            computed: remap(s.computed),
            rowNumber: s.rowNumber,
            accessRestricted: s.accessRestricted,
            pageOptions: s.pageOptions,
            coverUrl: s.coverUrl,
            coverPosition: s.coverPosition,
            position: isRoot ? generateKeyBetween(root.position, next?.p ?? null) : s.position,
            createdBy: user.id,
            lastEditedBy: user.id,
            lastEditedAt: now,
          };
        }),
      );
      const refs = new Map([...newId, ...newView]);
      if (docs.length) await tx.insert(pageDocs).values(docs.map((d) => ({ pageId: newId.get(d.pageId)!, state: remapDocRefs(d.state, refs) })));
      await copyTables();
      if (hosted.length)
        await tx.insert(schema.databaseViews).values(
          hosted.map((v) => {
            const inCopy = newId.has(v.databasePageId);
            return { ...v, id: newView.get(v.id)!, hostPageId: newId.get(v.hostPageId!)!, databasePageId: newId.get(v.databasePageId) ?? v.databasePageId, spec: inCopy ? remapViewSpec(v.spec, newCol) : v.spec, createdBy: user.id, createdAt: undefined, updatedAt: undefined };
          }),
        );
      if (root.parentId) await tableNotify(tx, root.parentId); // 7.2.15: a duplicated row shows on every open screen
      return newId.get(root.id)!;
    });
  });
}

export async function setFavorite(pageId: string, on: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "view");
    if (!on) {
      await db.delete(favorites).where(and(eq(favorites.userId, user.id), eq(favorites.pageId, page.id)));
      return;
    }
    const [last] = await db.select({ p: favorites.position }).from(favorites).where(eq(favorites.userId, user.id)).orderBy(sql`${favorites.position} collate "C" desc`).limit(1);
    await db.insert(favorites).values({ userId: user.id, pageId: page.id, position: generateKeyBetween(last?.p ?? null, null) }).onConflictDoNothing();
  });
}
