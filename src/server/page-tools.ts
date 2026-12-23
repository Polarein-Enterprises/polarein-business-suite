"use server";
/*
 * Page tools (7.1): page options, covers, templates (WS-9), history (WS-10). Same shape as actions.ts:
 * who is asking, zod, requirePage, one transaction, refresh. Import and export are route handlers
 * (src/app/api/pages/*) because they move files.
 */
import { requireNewFile } from "./files";
import { bodyFor } from "./reader-body";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import * as Y from "yjs";
import { z } from "zod";
import { isClient } from "@/lib/access";
import { isCoverValue, patchPageOptions, pageOptionsSchema, type PageOptionKey, type PageOptions } from "@/lib/page-options";
import { BUILTIN_PAGE_TEMPLATES, instantiatePages, type TemplatePage } from "@/lib/page-templates";
import { fileIdOf, ICON_IMAGE_TYPES, isFileUrl } from "@/lib/teamspace-icon";
import { blocksToState, stateToHTML } from "./blocknote";
import { followAsCreator } from "./notify/events";
import { copyFileRows, linkedFiles, relinkDoc, relinkValue } from "./file-rows";
import { db, schema } from "./db";
import { changeLiveDoc, replaceBody } from "./live-doc";
import { findMoveTargets, insertPages, moveTargets, pageSubtree, resolveHome, touch } from "./page-data";
import { lockRows } from "./table-engine";
import { AppError, requirePage, requireTemplateEditor } from "./pages";
import { dropTemplates, workspaceTemplates } from "./template-cache";
import { pruneToViewable } from "./relations";
import { getCurrentUser } from "./session";

const { pages, pageTemplates, pageVersions, users, files } = schema;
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
const moveSearch = z.object({ q: z.string().max(200), exclude: uuid.optional(), homes: z.array(uuid.nullable()).max(500).optional() });
const b64 = (u: Uint8Array | null) => (u?.length ? Buffer.from(u).toString("base64") : null);

async function editablePage(pageId: string) {
  const user = await getCurrentUser();
  const page = await requirePage(user, uuid.parse(pageId));
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash to change it.");
  return { user, page };
}

/* Options and cover ------------------------------------------------------ */

const optionPatch = z.object(Object.fromEntries(Object.entries(pageOptionsSchema.shape).map(([k, v]) => [k, v.nullable()]))).strict() as unknown as z.ZodType<{ [K in PageOptionKey]?: PageOptions[K] | null }>;

/** Sets page options; null puts one back to the person's default. Lock still lets you change options and unlock. */
export async function updatePageOptions(pageId: string, patch: Record<string, unknown>) {
  return run(async () => {
    const { user, page } = await editablePage(pageId);
    const v = optionPatch.parse(patch);
    // Merged into what is stored now, key by key: never the object as read, which would undo another change (and `pending`,
    // a big table's unfinished work, is the server's own).
    const next = patchPageOptions(page.pageOptions, v) as Record<string, unknown>;
    const set = Object.fromEntries(Object.keys(v).flatMap((k) => (next[k] === undefined ? [] : [[k, next[k]]])));
    let options = sql`coalesce(${pages.pageOptions}, '{}'::jsonb) || ${JSON.stringify(set)}::jsonb`;
    for (const k of Object.keys(v)) if (next[k] === undefined) options = sql`(${options}) - ${k}::text`;
    await db.update(pages).set({
      pageOptions: options,
      ...touch(user),
    }).where(eq(pages.id, page.id));
  });
}

/** Whether a page's body is locked, for a place that opens it outside the page itself (row peek). */
export async function getPageLock(pageId: string) {
  return run(async () => !!(await requirePage(await getCurrentUser(), uuid.parse(pageId), "view")).pageOptions?.locked, false);
}

/** Cover: an uploaded image (images only) or a gallery gradient; null removes it. Position 0 to 100. */
export async function setPageCover(pageId: string, input: { coverUrl?: string | null; coverPosition?: number }) {
  return run(async () => {
    const { user, page } = await editablePage(pageId);
    const v = z
      .object({ coverUrl: z.string().refine(isCoverValue, "Pick a cover from the gallery or upload an image.").nullable().optional(), coverPosition: z.number().min(0).max(100).optional() })
      .parse(input);
    if (page.pageOptions?.locked) throw new AppError("CONFLICT", "This page is locked. Unlock it to change the cover.");
    if (v.coverUrl && isFileUrl(v.coverUrl)) {
      const [f] = await db.select({ mime: files.mime }).from(files).where(and(eq(files.id, fileIdOf(v.coverUrl)), eq(files.workspaceId, user.workspaceId)));
      if (!f || !ICON_IMAGE_TYPES.includes(f.mime)) throw new AppError("VALIDATION", "Use a PNG, JPEG, WebP or GIF image.");
    }
    await requireNewFile(user, v.coverUrl, page.coverUrl);
    await db
      .update(pages)
      .set({ ...(v.coverUrl !== undefined ? { coverUrl: v.coverUrl, coverPosition: 50 } : {}), ...(v.coverPosition !== undefined ? { coverPosition: Math.round(v.coverPosition) } : {}), ...touch(user) })
      .where(eq(pages.id, page.id));
  });
}

/** Destinations for "Move to…" and "Import". A read. */
export async function listMoveTargets() {
  return moveTargets(await getCurrentUser());
}

/** A title search of the destinations, when there are too many to send at once. A read. */
export async function searchMoveTargets(q: string, exclude?: string, homes?: (string | null)[]) {
  const v = moveSearch.parse({ q, exclude, homes });
  return findMoveTargets(await getCurrentUser(), v.q.trim(), v.exclude, v.homes);
}

/* Templates (WS-9) -------------------------------------------------------- */

/** Saved page templates for the "Page ▸" menu. A read. */
export async function listPageTemplates() {
  const user = await getCurrentUser();
  if (isClient(user)) return []; // 7.6: a guest is shown no organisation lists
  const rows = [...(await workspaceTemplates(user.workspaceId)).pages].sort((a, b) => a.name.localeCompare(b.name));
  return rows.map((t) => ({ id: t.id, name: t.name, icon: t.content[0]?.iconEmoji ?? null, subpages: t.content.length - 1, mine: t.createdBy === user.id }));
}

/**
 * Saves the page as a workspace template: title, icon, cover, options, a copy of its body and, if asked,
 * its subpages. With replaceId, overwrites that template (yours only); pages made from it don't change.
 */
export async function savePageTemplate(pageId: string, input: { name: string; includeSubpages?: boolean; replaceId?: string | null }) {
  return run(async () => {
    const { user, page } = await editablePage(pageId);
    const v = z.object({ name: z.string().trim().min(1, "Give the template a name.").max(100), includeSubpages: z.boolean().default(false), replaceId: uuid.nullish() }).parse(input);
    if (page.kind === "database") throw new AppError("VALIDATION", "Save tables from the table's own menu.");
    // ponytail: bodies come from page_docs, which trails live typing by the collab debounce (2 to 10 s).
    const all = await pageSubtree(page.id, v.includeSubpages);
    // The template is the whole organisation's, so it carries only what the person saving it can open (as export and Make a copy do).
    const kept = await pruneToViewable(user, all.map((p) => ({ id: p.id, parentId: p.parentId })), page.id);
    const tree = all.filter((p) => kept.has(p.id));
    // R34-6: which of the linked files each page holds itself; only those are copied when the template is used.
    const links = new Map(tree.map((p) => [p.id, linkedFiles(p.coverUrl, p.state)]));
    const held = new Set(
      (await db.select({ id: files.id, pageId: files.pageId }).from(files).where(and(eq(files.workspaceId, user.workspaceId), inArray(files.pageId, [...links.keys()]))))
        .map((f) => `${f.pageId} ${f.id}`),
    );
    const content: TemplatePage[] = tree.map((p) => ({
      key: p.id,
      parent: p.id === page.id ? null : p.parentId,
      title: p.title,
      iconEmoji: p.iconEmoji,
      coverUrl: p.coverUrl,
      coverPosition: p.coverPosition,
      options: { ...p.pageOptions, locked: undefined },
      files: links.get(p.id)!.filter((id) => held.has(`${p.id} ${id}`)),
      state: b64(p.state),
    }));
    if (v.replaceId) {
      const [t] = await db.select({ createdBy: pageTemplates.createdBy }).from(pageTemplates).where(and(eq(pageTemplates.id, v.replaceId), eq(pageTemplates.workspaceId, user.workspaceId)));
      if (!t) throw new AppError("NOT_FOUND", "That template no longer exists.");
      if (t.createdBy !== user.id) throw new AppError("FORBIDDEN", "Only the person who saved this template can replace it.");
      await db.update(pageTemplates).set({ name: v.name, content, updatedAt: new Date() }).where(eq(pageTemplates.id, v.replaceId));
      dropTemplates(user.workspaceId);
      return v.replaceId;
    }
    const [t] = await db.insert(pageTemplates).values({ workspaceId: user.workspaceId, name: v.name, content, createdBy: user.id }).returning({ id: pageTemplates.id });
    dropTemplates(user.workspaceId);
    return t.id;
  }, false);
}

export async function renamePageTemplate(templateId: string, name: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ id: uuid, name: z.string().trim().min(1, "Give the template a name.").max(100) }).parse({ id: templateId, name });
    const [t] = await db.select({ createdBy: pageTemplates.createdBy }).from(pageTemplates).where(and(eq(pageTemplates.id, v.id), eq(pageTemplates.workspaceId, user.workspaceId)));
    if (!t) throw new AppError("NOT_FOUND", "That template no longer exists.");
    requireTemplateEditor(user, t.createdBy);
    await db.update(pageTemplates).set({ name: v.name, updatedAt: new Date() }).where(eq(pageTemplates.id, v.id));
    dropTemplates(user.workspaceId);
  }, false);
}

/** ponytail: only the person who saved a template can delete it; workspace admins get this with roles (7.6). */
export async function deletePageTemplate(templateId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(templateId);
    const [t] = await db.select({ createdBy: pageTemplates.createdBy }).from(pageTemplates).where(and(eq(pageTemplates.id, id), eq(pageTemplates.workspaceId, user.workspaceId)));
    if (!t) return;
    if (t.createdBy !== user.id) throw new AppError("FORBIDDEN", "Only the person who saved this template can delete it.");
    await db.delete(pageTemplates).where(eq(pageTemplates.id, id));
    dropTemplates(user.workspaceId);
  }, false);
}

/** New page (and subpages) from a built-in template key or a saved template id, at the end of its siblings. Copies the bodies. */
export async function createPageFromTemplate(input: { teamspaceId?: string | null; parentId?: string | null; template: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid.nullish(), parentId: uuid.nullish(), template: z.string().min(1).max(64) }).parse(input);
    const builtin = BUILTIN_PAGE_TEMPLATES.find((t) => t.key === v.template);
    let content: TemplatePage[];
    if (builtin) content = [{ key: "root", parent: null, title: builtin.name, iconEmoji: builtin.icon, coverUrl: null, coverPosition: 50, options: {}, state: b64(await blocksToState(builtin.blocks)) }];
    else {
      const id = uuid.parse(v.template);
      const t = (await workspaceTemplates(user.workspaceId)).pages.find((x) => x.id === id);
      if (!t) throw new AppError("NOT_FOUND", "That template no longer exists.");
      content = t.content;
    }
    const home = await resolveHome(user, v);
    const list = instantiatePages(content).map((p) => ({ ...p, coverUrl: p.coverUrl && isCoverValue(p.coverUrl) ? p.coverUrl : null, state: p.state ? new Uint8Array(Buffer.from(p.state, "base64")) : null }));
    const id = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId); // before the file rows below are held, or "Delete forever" at the same moment deadlocks
      // R34-6: each new page gets its own rows for the files its template page held. Older templates list none:
      // there a file is copied only while the page it was saved from still holds it.
      const newId = new Map(content.map((c, i) => [c.key, list.find((p) => p.key === c.key)!.id]));
      const named = new Map<string, string>();
      for (const c of content) for (const file of c.files ?? []) named.set(file, newId.get(c.key)!);
      const old = content.filter((c) => !c.files);
      const own = await copyFileRows(tx, user.id, user.workspaceId, linkedFiles(...old.flatMap((c) => [c.coverUrl, c.state ? Buffer.from(c.state, "base64") : null])), new Map(old.map((c) => [c.key, newId.get(c.key)!])), named);
      const first = await insertPages(tx, user, home, v.parentId ?? null, list.map((p) => ({ ...p, coverUrl: relinkValue(p.coverUrl, own.map), state: p.state ? relinkDoc(p.state, own.map) : p.state })));
      await own.add();
      return first;
    });
    await followAsCreator(user, id);
    return id;
  });
}

/* History (WS-10) ---------------------------------------------------------- */

/** Versions newest first, with who edited. A read: View is enough (PRD 7.6); restoring needs Edit. */
export async function listPageVersions(pageId: string) {
  const user = await getCurrentUser();
  const page = await requirePage(user, uuid.parse(pageId), "view");
  if (isClient(user)) throw new AppError("NOT_FOUND", "That version no longer exists."); // 7.6 AC-14: page history doesn't exist for clients (old versions hold the internal comments)
  const rows = await db.select({ id: pageVersions.id, createdAt: pageVersions.createdAt, editorIds: pageVersions.editorIds }).from(pageVersions).where(eq(pageVersions.pageId, page.id)).orderBy(desc(pageVersions.createdAt)).limit(200);
  const ids = [...new Set(rows.flatMap((r) => r.editorIds))];
  const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  return rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), editors: r.editorIds.map((id) => names.get(id) ?? "Someone") }));
}

async function requireVersion(versionId: string) {
  const user = await getCurrentUser();
  const [v] = await db.select().from(pageVersions).where(eq(pageVersions.id, uuid.parse(versionId)));
  if (!v) throw new AppError("NOT_FOUND", "That version no longer exists.");
  const page = await requirePage(user, v.pageId, "view");
  if (isClient(user)) throw new AppError("NOT_FOUND", "That version no longer exists."); // 7.6 AC-14: page history doesn't exist for clients
  return { user, page, version: v };
}

/** The version as read-only HTML (BlockNote's export; custom blocks are left out). */
export async function previewPageVersion(versionId: string) {
  return run(async () => {
    const { user, version } = await requireVersion(versionId);
    return { html: await stateToHTML(await bodyFor(user, version.state)) };
  }, false);
}

/**
 * Restores a version as a new change on the live document, so everyone with the page open converges.
 * The current body is saved as a version first, so a restore can itself be undone from history.
 */
export async function restorePageVersion(versionId: string) {
  return run(async () => {
    const { user, page, version } = await requireVersion(versionId);
    await requirePage(user, page.id);
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    if (page.pageOptions?.locked) throw new AppError("CONFLICT", "This page is locked. Unlock it to restore a version.");
    const startedAt = new Date();
    const before = await changeLiveDoc(page.id, user.name, (doc) => {
      const current = Y.encodeStateAsUpdate(doc);
      replaceBody(doc, version.state);
      return current;
    });
    await db.insert(pageVersions).values({ pageId: page.id, state: before, editorIds: [user.id], createdAt: startedAt });
    await db.update(pages).set(touch(user)).where(eq(pages.id, page.id));
  });
}

/* 7.4: page analytics (src/server/analytics.ts). Reads, for people who can edit the page. ------------------------ */

export async function getPageAnalytics(pageId: string) {
  return run(async () => (await import("./analytics")).pageAnalytics(await getCurrentUser(), uuid.parse(pageId)), false);
}

export async function getPageActivity(pageId: string, o: { filters?: string[]; userId?: string | null; offset?: number }) {
  return run(
    async () =>
      (await import("./analytics")).pageActivity(await getCurrentUser(), uuid.parse(pageId), {
        filters: z.array(z.string().max(20)).max(10).optional().parse(o.filters),
        userId: uuid.nullish().parse(o.userId),
        offset: z.number().int().min(0).max(100_000).optional().parse(o.offset),
      }),
    false,
  );
}

/** The "N views" line under the title; data is null when the person can't see analytics. */
export async function getPageStats(pageId: string) {
  return run(async () => (await import("./analytics")).pageStats(await getCurrentUser(), uuid.parse(pageId)), false);
}
