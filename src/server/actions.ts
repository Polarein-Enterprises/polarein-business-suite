"use server";
/*
 * Server actions for 7.1. Each one: who is asking, validate with zod, check access, change in one
 * transaction, refresh the app shell. Errors come back as { error } with a plain message.
 */
import { keepHiddenUnder } from "./hidden-props";
import { settleTable } from "./table-work";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { keyForDrop } from "./positions";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { removeMemberError } from "@/lib/teamspace-roles";
import { isFileUrl, isIconEmojiValue } from "@/lib/teamspace-icon";
import { checkIconFile, requireNewFile } from "./files";
import { db, schema } from "./db";
import { copyPageTree } from "./duplicate";
import { filesOfDeleted } from "./file-rows";
import { followAsCreator, tellAdded } from "./notify/events";
import { homeUnder, reparent, lockAndFindLoop } from "./page-tree";
import { grantableUsers } from "./share-policy";
import { isClient } from "@/lib/access";
import { AppError, lastSiblingPosition, requireFiledPage, requirePage, requireTeamspace, requireTeamspaceManager } from "./pages";
import { createTeamspaceError, teamJoiners } from "./teamspace-access";
import { canManageOrg } from "@/lib/org";
import { parseReckonProject } from "./reckon";
import { subItemIds } from "./sub-items";
import { lockRows, MAX_ROWS, rowsChanged, rowWritten, setRollupsPaused, tableNotify, tablesAmong } from "./table-engine";
import { getCurrentUser } from "./session";
import { getProps } from "./databases";
import { isDerived, primaryOf } from "@/lib/title";

const { pages, teamspaces, teamspaceMembers, teamspaceResources, users, favorites } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh: (data: T) => boolean = () => true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh(data)) revalidatePath("/", "layout");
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

export async function createTeamspace(input: { name: string; iconEmoji?: string | null; iconUrl?: string | null; visibility?: "open" | "closed" | "private" }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ name: z.string().trim().min(1, "Give the teamspace a name.").max(60), iconEmoji: tsIcon.optional(), iconUrl: tsIconUrl.optional(), visibility: z.enum(["open", "closed", "private"]).default("open") })
      .parse(input);
    const cant = await createTeamspaceError(user);
    if (cant) throw new AppError("FORBIDDEN", cant);
    await checkIconFile(user.workspaceId, v.iconUrl);
    await requireNewFile(user, v.iconUrl, null);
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
 * Name, icon and access are its settings: teamspace owners and organisation owners/admins only. Members edit the
 * overview details (description, dates, status, progress) like any other content.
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
    if (v.name !== undefined || v.iconEmoji !== undefined || v.iconUrl !== undefined || v.visibility !== undefined) await requireTeamspaceManager(user, id);
    await checkIconFile(user.workspaceId, v.iconUrl);
    if (v.iconUrl) await requireNewFile(user, v.iconUrl, (await db.select({ iconUrl: teamspaces.iconUrl }).from(teamspaces).where(eq(teamspaces.id, id)))[0]?.iconUrl);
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

/** Adds someone from the workspace to the teamspace as a member, at the end of their sidebar. Owners and organisation admins only. */
export async function addTeamspaceMember(teamspaceId: string, userId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userId: uuid }).parse({ teamspaceId, userId });
    await requireTeamspaceManager(user, v.teamspaceId, true);
    const [person] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, v.userId), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
    if (!person) throw new AppError("NOT_FOUND", "That person isn't in this workspace.");
    await grantableUsers(user, [person.id], "view"); // a guest (client) joins only where this person may share with clients
    const [last] = await db.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, person.id)).orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C" desc`).limit(1);
    const added = await db.insert(teamspaceMembers).values({ teamspaceId: v.teamspaceId, userId: person.id, sidebarPosition: generateKeyBetween(last?.p ?? null, null) }).onConflictDoNothing().returning({ userId: teamspaceMembers.userId });
    await tellAdded(user, v.teamspaceId, added.map((a) => a.userId));
  });
}

/**
 * Adds several people at once (drag from a people list, or its "Add to teamspace" menu). Each lands at
 * the end of their own sidebar. Returns how many were actually added; existing members are skipped.
 * Owners and organisation admins only, same as addTeamspaceMember.
 */
export async function addTeamspaceMembers(teamspaceId: string, userIds: string[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userIds: z.array(uuid).min(1, "Pick at least one person.").max(500) }).parse({ teamspaceId, userIds });
    await requireTeamspaceManager(user, v.teamspaceId, true);
    const ids = [...new Set(v.userIds)];
    const added = await db.transaction(async (tx) => {
      const people = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
      if (people.length !== ids.length) throw new AppError("NOT_FOUND", "Some of those people aren't active in this workspace.");
      await grantableUsers(user, ids, "view"); // guests (clients) only where this person may share with clients
      return insertMembers(tx, v.teamspaceId, ids);
    });
    await tellAdded(user, v.teamspaceId, added);
    return added.length;
  });
}

/** Adds a whole team's active people (not guests) as members (spec item 22). Returns how many were added. */
export async function addTeamToTeamspace(teamspaceId: string, teamId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, teamId: uuid }).parse({ teamspaceId, teamId });
    await requireTeamspaceManager(user, v.teamspaceId, true);
    const added = await db.transaction(async (tx) => {
      const ids = await teamJoiners(user, v.teamspaceId, v.teamId, tx);
      if (!ids) throw new AppError("NOT_FOUND", "That team isn't in this organisation.");
      return ids.length ? insertMembers(tx, v.teamspaceId, ids) : [];
    });
    await tellAdded(user, v.teamspaceId, added);
    return added.length;
  });
}

/** Inserts members at the end of each one's own sidebar, skipping people already in; returns who was added. */
async function insertMembers(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], teamspaceId: string, ids: string[]) {
  const last = await tx
    .select({ userId: teamspaceMembers.userId, p: sql<string>`max(${teamspaceMembers.sidebarPosition} collate "C")` })
    .from(teamspaceMembers)
    .where(inArray(teamspaceMembers.userId, ids))
    .groupBy(teamspaceMembers.userId);
  const lastOf = new Map(last.map((r) => [r.userId, r.p]));
  const added = await tx
    .insert(teamspaceMembers)
    .values(ids.map((id) => ({ teamspaceId, userId: id, sidebarPosition: generateKeyBetween(lastOf.get(id) ?? null, null) })))
    .onConflictDoNothing()
    .returning({ userId: teamspaceMembers.userId });
  return added.map((a) => a.userId);
}

/**
 * Removes someone from the teamspace (rules in removeMemberError: anyone may leave, the last owner stays, only
 * teamspace owners and organisation owners/admins remove others).
 */
export async function removeTeamspaceMember(teamspaceId: string, userId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid, userId: uuid }).parse({ teamspaceId, userId });
    if (v.userId === user.id) await requireTeamspace(user, v.teamspaceId, "view");
    else await requireTeamspaceManager(user, v.teamspaceId, true);
    await db.transaction(async (tx) => {
      // Lock the teamspace's rows so two removals at once can't leave it without an owner.
      const rows = await tx.select({ userId: teamspaceMembers.userId, role: teamspaceMembers.role }).from(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, v.teamspaceId)).for("update");
      const roleOf = (id: string) => rows.find((r) => r.userId === id)?.role ?? null;
      const err = removeMemberError({ actor: canManageOrg(user.role) ? "owner" : roleOf(user.id), target: roleOf(v.userId), self: v.userId === user.id, ownerCount: rows.filter((r) => r.role === "owner").length });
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
    await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      let position: string;
      if (v.beforeId || v.afterId) position = await keyForDrop(tx, { table: "teamspace_members", key: "teamspace_id", position: "sidebar_position", where: sql`user_id = ${user.id}` }, v.beforeId, v.afterId, v.teamspaceId);
      else {
        const mine = await tx.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, user.id));
        position = generateKeyBetween(mine.map((m) => m.p).sort().at(-1) ?? null, null);
      }
      await tx.update(teamspaceMembers).set({ sidebarPosition: position }).where(and(eq(teamspaceMembers.teamspaceId, v.teamspaceId), eq(teamspaceMembers.userId, user.id)));
    });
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
    if (isClient(user)) throw new AppError("FORBIDDEN", "Guests can't create pages."); // 7.6: they could never open it again
    let home: { teamspaceId: string | null; ownerId: string | null };
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else home = { teamspaceId: null, ownerId: user.id };
    const page = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      if (v.parentId) home = await homeUnder(tx, v.parentId, home); // moved or trashed since the check above
      // Read under the lock, so two pages made at once don't get the same place.
      const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null, tx), null);
      const [made] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, ...home, parentId: v.parentId ?? null, title: v.title, position, createdBy: user.id, lastEditedBy: user.id, lastEditedAt: new Date() })
        .returning({ id: pages.id });
      if (v.parentId) await rowWritten(tx, made.id); // 1D: a page made inside a table is a row: number it, compute its formulas
      return made;
    });
    await followAsCreator(user, page.id);
    return page.id;
  });
}

export async function updatePageMeta(pageId: string, patch: { title?: string; iconEmoji?: string | null }, inView?: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ title: z.string().max(500).optional(), iconEmoji: emoji.optional() }).parse(patch);
    const page = await requirePage(user, uuid.parse(pageId));
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to edit it.");
    const [parent] = page.parentId ? await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, page.parentId)) : [];
    if (v.title !== undefined && v.title !== page.title && page.parentId) {
      if (parent?.kind === "database" && isDerived(primaryOf(await getProps(page.parentId)))) throw new AppError("VALIDATION", "This row's title comes from the table's title column. Edit that column instead.");
    }
    await db.update(pages).set({ ...v, lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() }).where(eq(pages.id, page.id));
    if (v.title !== undefined && page.parentId) await rowWritten(db, page.id); // 1D: formulas can read a row's title
    // A row renamed in an open view: the view loads its rows again. Any other page is named in the sidebar.
    return { local: inView === true && parent?.kind === "database" };
  }, (d) => !d.local);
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
    const page = await requireFiledPage(user, v.pageId);
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to move it.");
    let home: { teamspaceId: string | null; ownerId: string | null };
    let movedIntoDb = false;
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
      movedIntoDb = parent.kind === "database";
      // docs/7.1-nesting-rules.md section 3: only the table itself makes rows (reordering a row it already holds is fine).
      if (movedIntoDb && page.parentId !== parent.id) throw new AppError("VALIDATION", "Add rows to a table from the table itself.");
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else home = { teamspaceId: null, ownerId: user.id };

    const siblings = v.parentId
      ? sql`parent_id = ${v.parentId} and deleted_at is null`
      : sql`${home.teamspaceId ? sql`teamspace_id = ${home.teamspaceId}` : sql`teamspace_id is null and owner_id = ${home.ownerId}`} and parent_id is null and deleted_at is null`;

    await db.transaction(async (tx) => {
      // The locks in the order reparent takes them (the tree, then rows), before the neighbours are read.
      if (v.parentId) await lockAndFindLoop(tx, user.workspaceId, page.id, v.parentId);
      await lockRows(tx, user.workspaceId);
      const position = v.beforeId || v.afterId ? await keyForDrop(tx, { table: "pages", where: siblings }, v.beforeId, v.afterId, page.id) : generateKeyBetween(await lastSiblingPosition(home, v.parentId, tx), null);
      const { from } = await reparent(tx, { workspaceId: user.workspaceId, pageId: page.id, parentId: v.parentId, home, set: { position, updatedAt: new Date() } });
      if (movedIntoDb && from !== v.parentId) throw new AppError("VALIDATION", "Add rows to a table from the table itself.");
      if (movedIntoDb) await rowWritten(tx, page.id);
      if (from && from !== v.parentId) await tableNotify(tx, from); // 7.2.15: a row left its table
    });
  });
}

/** Sends the page and its live subpages to Trash, all tied to this page so they come back together. */
/** `withSubItems`: a row's sub-items go to Trash in the same entry, and come back with it (TB-17 logic 5). */
export async function trashPage(pageId: string, withSubItems = false) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requireFiledPage(user, uuid.parse(pageId));
    if (page.deletedAt) return;
    await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const extra = withSubItems === true ? await subItemIds(tx, [page.id]) : [];
      for (const id of extra) await requirePage(user, id, "edit");
      const roots = sql.join([page.id, ...extra].map((id) => sql`${id}::uuid`), sql`, `);
      const trashed = await tx.execute<{ id: string }>(sql`
        with recursive sub as (
          select id from pages where id in (${roots})
          union select p.id from pages p join sub on p.parent_id = sub.id where p.deleted_at is null
        ) update pages set deleted_at = now(), deleted_by = ${user.id}, trash_root_id = ${page.id} where id in (select id from sub) returning id`);
      // TB-6 (9): rollups that read a trashed table pause; H3: rollups elsewhere that read a trashed row drop it now.
      await setRollupsPaused(tx, await tablesAmong(tx, [...trashed].map((r) => r.id)), true);
      await rowsChanged(tx, [...trashed].map((r) => r.id));
    });
  });
}

/** Brings a Trash root back with its subpages. If its parent is gone, it lands at the top of its home. */
export async function restorePage(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    let page = await requireFiledPage(user, uuid.parse(pageId));
    if (!page.deletedAt) return;
    // One rule, so nothing ever loses its place: a row waits for its table (TB-1 logic 13), and a page that went to Trash with
    // its parent brings that whole Trash entry back.
    const requireTable = async (p: typeof page) => {
      if (!p.parentId) return;
      const [parent] = await db.select({ kind: pages.kind, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, p.parentId));
      if (parent?.kind === "database" && parent.deletedAt) throw new AppError("CONFLICT", "Restore the table first.");
    };
    await requireTable(page);
    if (page.trashRootId && page.trashRootId !== page.id) {
      page = await requirePage(user, page.trashRootId);
      await requireTable(page);
    }
    await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      // Read again under the lock: it may have been deleted for good meanwhile (FL-2).
      const [fresh] = await tx.select({ parentId: pages.parentId, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, page.id));
      if (!fresh) throw new AppError("CONFLICT", "This page was deleted for good, so it can't be restored.");
      if (!fresh.deletedAt) return;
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
      await tx.update(pages).set({ deletedAt: null, deletedBy: null, trashRootId: null, updatedAt: new Date() }).where(eq(pages.trashRootId, page.id));
      // TB-1: a table holds at most 50,000 rows, also after rows come back from Trash.
      for (const tableId of new Set(restoring.flatMap((r) => (r.parentId ? [r.parentId] : [])))) {
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(pages).where(and(eq(pages.parentId, tableId), isNull(pages.deletedAt), sql`${pages.rowNumber} is not null`));
        if (n > MAX_ROWS) throw new AppError("LIMIT", "This table is full. Delete some rows before restoring.");
      }
      await setRollupsPaused(tx, await tablesAmong(tx, restoring.map((r) => r.id)), false);
      // H3: restored rows (and the rollups that read them) are recomputed; a detached root is no longer a row.
      await rowsChanged(tx, restoring.map((r) => r.id));
    });
  });
}

export async function deletePageForever(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requireFiledPage(user, uuid.parse(pageId));
    if (!page.deletedAt) throw new AppError("CONFLICT", "Move the page to Trash first.");
    // Returns every id deleted (subpages and synced blocks included), so the browser drops their offline copies (M6).
    return db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      // Read again under the lock: a restore may have won (FL-2).
      const [fresh] = await tx.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, page.id));
      if (!fresh?.deletedAt) throw new AppError("CONFLICT", "This page is no longer in Trash, so it was not deleted.");
      // H3: recompute what reads these rows before their links cascade away with them.
      const gone = await tx.execute<{ id: string }>(sql`
        with recursive sub as (select id from pages where id = ${page.id} union select p.id from pages p join sub on p.parent_id = sub.id) select id from sub`);
      await rowsChanged(tx, [...gone].map((r) => r.id));
      const dropFiles = await filesOfDeleted(tx, user.workspaceId, [page.id]); // R34-6
      await keepHiddenUnder(tx, user.workspaceId, page.id); // 7.6 AC-25
      await tx.delete(pages).where(eq(pages.id, page.id)); // subpages and page_docs cascade
      await dropFiles();
      return [...gone].map((r) => r.id);
    });
  });
}

/** Copies the page and its live subpages (titles, icons, covers, options, bodies, tables with their columns and rows) right after the original. */
export async function duplicatePage(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const root = await requirePage(user, uuid.parse(pageId));
    if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't copy pages."); // 7.6 AC-11: a copy would carry the internal comments
    if (root.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
    // A row is a new row in its table: Can edit on the table is needed too.
    if (root.parentId && (await db.select({ k: pages.kind }).from(pages).where(eq(pages.id, root.parentId)))[0]?.k === "database") await requirePage(user, root.parentId, "edit");
    await settleTable(root.id);
    const copy = await db.transaction((tx) => copyPageTree(tx, user.id, root, { viewer: user }));
    await followAsCreator(user, copy);
    return copy;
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
