"use server";
/*
 * Data and writes for page components (docs/components-catalogue.md). Every read is for the person asking:
 * a table loads only through requirePage(user, table, "view"), so a component on a shared page shows each
 * viewer only the tables they can open, and charts never count rows they couldn't. Writes need "edit" and
 * the same cleanValue check as the table itself.
 */
import { ownSentence } from "@/lib/refusal";
import { isClient } from "@/lib/access";
import { hiddenPropIds, stripValues } from "./hidden-props";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { z } from "zod";
import { cleanValue, type Prop, type Row } from "@/lib/db-props";
import { myTasks, resolveToken, type TaskTable } from "@/lib/components";
import { db, schema } from "./db";
import { getDatabase } from "./databases";
import { AppError, chainOf, emailFor, lastSiblingPosition, myTeamspaceIds, openPageIds, pageAccess, pageLevels, requirePage, requireTeamspace } from "./pages";
import { touch } from "./page-data";
import { getReckonSync, parseReckonProject } from "./reckon";
import { getTableProgress } from "./teamspace-progress";
import { notInlineTable } from "./page-filters";
import { getCurrentUser, type CurrentUser } from "./session";
import { dropTemplates, workspaceTemplates } from "./template-cache";
import { rowWritten, lockRows, sameTypes } from "./table-engine";
import { withoutOutsiders } from "./outsiders";
import { homeUnder } from "./page-tree";

const { pages, databaseProps, teamspaces, teamspaceMembers, users, savedComponents } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const notARow = sql`not exists (select 1 from pages db where db.id = ${pages.parentId} and db.kind = 'database')`;

/**
 * Tables I can open, by title. Same rule as the sidebar (getSidebar): every live non-row page, kept when my level is set.
 * ponytail: walks the whole workspace's pages; a table nested inside a row page is missed (its row ancestor isn't loaded).
 */
async function visibleTables(user: CurrentUser) {
  const rows = await db
    .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted, title: pages.title, iconEmoji: pages.iconEmoji })
    .from(pages)
    .where(and(isNull(pages.deletedAt), eq(pages.workspaceId, user.workspaceId), notARow));
  const levels = await pageLevels(user, rows);
  return rows.filter((r) => r.kind === "database" && levels.get(r.id)).sort((a, b) => (a.title || "Untitled").localeCompare(b.title || "Untitled"));
}

/** What the settings popovers offer: tables I can open and my teamspaces. */
export async function listComponentSources() {
  return run(async () => {
    const user = await getCurrentUser();
    const tsIds = await myTeamspaceIds(user);
    const [tables, ts] = await Promise.all([
      visibleTables(user),
      tsIds.length ? db.select({ id: teamspaces.id, name: teamspaces.name, reckonProject: teamspaces.reckonProject }).from(teamspaces).where(inArray(teamspaces.id, tsIds)).orderBy(asc(teamspaces.name)) : [],
    ]);
    // Where each table lives: the page it sits on (inline tables), else its teamspace.
    // Only the pages they can open lend their name.
    const parentIds = [...(await openPageIds(user, [...new Set(tables.map((t) => t.parentId).filter((x): x is string => Boolean(x)))]))];
    const parents = parentIds.length ? await db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, parentIds)) : [];
    const parentTitle = new Map(parents.map((p) => [p.id, p.title || "Untitled"]));
    const tsName = new Map(ts.map((t) => [t.id, t.name]));
    const where = (t: (typeof tables)[number]) => (t.parentId && parentTitle.get(t.parentId)) || (t.teamspaceId && tsName.get(t.teamspaceId)) || "Private";
    return { me: user.id, tables: tables.map((t) => ({ id: t.id, title: t.title || "Untitled", iconEmoji: t.iconEmoji, parentId: t.parentId, where: where(t) })), teamspaces: ts.map((t) => ({ id: t.id, name: t.name, reckon: Boolean(t.reckonProject) })) };
  });
}

/** A table's columns, rows and people, if I can open it, plus whether I can edit its rows. */
export async function loadTable(tableId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(tableId), "view");
    if (page.kind !== "database" || page.deletedAt) throw new AppError("NOT_FOUND", "That table no longer exists.");
    const [data, access] = await Promise.all([getDatabase(user, page), pageAccess(user, page.id)]);
    return { me: user.id, table: { id: page.id, title: page.title || "Untitled", iconEmoji: page.iconEmoji }, ...data, canEdit: access?.level === "edit" || access?.level === "full" };
  });
}

/** Open rows assigned to me across every table I can open (src/lib/components.ts myTasks). */
export async function loadMyTasks(today: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const day = isoDay.parse(today);
    const tables = await visibleTables(user);
    if (!tables.length) return [];
    const ids = tables.map((t) => t.id);
    const [propRows, rowRows] = await Promise.all([
      db.select({ db: databaseProps.databasePageId, id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options }).from(databaseProps).where(inArray(databaseProps.databasePageId, ids)).orderBy(sql`${databaseProps.position} collate "C"`),
      // ponytail: loads every row of every table with a person field; filter in SQL (props->person ? me) past a few thousand rows.
      db.select({ db: pages.parentId, id: pages.id, title: pages.title, props: pages.props }).from(pages).where(and(inArray(pages.parentId, ids), isNull(pages.deletedAt))),
    ]);
    const hidden = await hiddenPropIds(user); // 7.6 AC-25: columns hidden from this person don't decide what shows as theirs
    const list: TaskTable[] = tables.map((t) => ({
      id: t.id,
      title: t.title || "Untitled",
      props: propRows.filter((p) => p.db === t.id && !hidden.has(p.id)).map(({ db: _d, ...p }) => p as Prop),
      rows: rowRows.filter((r) => r.db === t.id).map((r): Row => ({ id: r.id, title: r.title, props: stripValues(r.props ?? {}, hidden) })),
    }));
    return myTasks(list, user.id, day);
  });
}

/** A teamspace's members (I must be in it), or everyone in the workspace. */
export async function loadPeople(teamspaceId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    if (isClient(user)) return { name: "Everyone", people: [] }; // 7.6: a guest sees no directory
    if (!teamspaceId) {
      const people = await db.select({ id: users.id, name: users.name, email: emailFor(user), jobTitle: users.jobTitle }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true))).orderBy(asc(users.name));
      return { name: "Everyone", people: people.map((p) => ({ ...p, role: null as string | null, title: null as string | null })) };
    }
    await requireTeamspace(user, uuid.parse(teamspaceId), "view");
    const [[ts], people] = await Promise.all([
      db.select({ name: teamspaces.name }).from(teamspaces).where(eq(teamspaces.id, teamspaceId)),
      db
        .select({ id: users.id, name: users.name, email: emailFor(user), jobTitle: users.jobTitle, role: teamspaceMembers.role, title: teamspaceMembers.title })
        .from(teamspaceMembers)
        .innerJoin(users, eq(users.id, teamspaceMembers.userId))
        .where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(users.active, true)))
        .orderBy(asc(users.name)),
    ]);
    return { name: ts?.name ?? "Teamspace", people: people.map((p) => ({ ...p, role: p.role as string | null })) };
  });
}

/** The page's live subpages (tables included) that I can open, in order. */
export async function loadChildPages(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "view");
    if (page.kind === "database") return [];
    const [children, chain] = await Promise.all([
      db
        .select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted, title: pages.title, iconEmoji: pages.iconEmoji, lastEditedAt: pages.lastEditedAt })
        .from(pages)
        .where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt), sql`${pages.kind} <> 'synced'`, notInlineTable))
        .orderBy(sql`${pages.position} collate "C"`),
      chainOf(page.id),
    ]);
    const ancestors = chain.map((c) => ({ id: c.id, parentId: c.parent_id, teamspaceId: null, ownerId: null, kind: c.kind, accessRestricted: c.access_restricted }));
    const levels = await pageLevels(user, [...children, ...ancestors]);
    return children.filter((c) => levels.get(c.id)).map((c) => ({ id: c.id, title: c.title || "Untitled", iconEmoji: c.iconEmoji, kind: c.kind, lastEditedAt: c.lastEditedAt?.toISOString() ?? null }));
  });
}

/** Progress for a teamspace I'm in (Reckon when linked, else its typed %), or for a pasted Reckon project link. */
export async function loadReckon(input: { teamspaceId: string | null; project: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    let projectId: string | null = null;
    let name = "";
    if (input.teamspaceId) {
      await requireTeamspace(user, uuid.parse(input.teamspaceId), "view");
      const [ts] = await db.select({ name: teamspaces.name, progress: teamspaces.progress, reckonProject: teamspaces.reckonProject, progressTable: teamspaces.progressTable }).from(teamspaces).where(eq(teamspaces.id, input.teamspaceId));
      if (!ts) throw new AppError("NOT_FOUND", "That teamspace no longer exists.");
      if (ts.progressTable) {
        const t = await getTableProgress(ts.progressTable);
        return { name: ts.name, percent: t.ok ? t.progress.percent : null, done: t.ok ? t.progress.done : null, total: t.ok ? t.progress.total : null, url: null, from: "teamspace" as const };
      }
      if (!ts.reckonProject) return { name: ts.name, percent: ts.progress, done: null, total: null, url: null, from: "teamspace" as const };
      projectId = ts.reckonProject;
      name = ts.name;
    } else projectId = parseReckonProject(z.string().max(300).parse(input.project));
    if (!projectId) throw new AppError("VALIDATION", "Paste a Reckon project link, or pick a teamspace linked to Reckon.");
    // Only projects this organisation has linked to one of its teamspaces: a pasted id can't probe another firm's Reckon data.
    if (!input.teamspaceId) {
      const [linked] = await db.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), sql`lower(${teamspaces.reckonProject}) = ${projectId}`)).limit(1);
      if (!linked) throw new AppError("NOT_FOUND", "Reckon has no such project.");
    }
    const r = await getReckonSync(projectId);
    if (!r.ok) throw new AppError("NOT_FOUND", r.reason === "not_found" ? "Reckon has no such project." : "Reckon isn't reachable right now.");
    return { name: name || r.project.name, percent: r.progress.percent, done: r.progress.done, total: r.progress.total, url: r.url, from: "reckon" as const };
  });
}

/**
 * New row from a button or a form: title plus cell values, "@me" and "@today" filled in. Each value goes
 * through cleanValue for its column, so a component can't write what the table wouldn't accept.
 */
export async function addComponentRow(tableId: string, input: { title?: string; values?: Record<string, unknown>; today: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ title: z.string().trim().max(2000).optional(), values: z.record(z.string().max(64), z.unknown()).optional(), today: isoDay }).parse(input);
    const table = await requirePage(user, uuid.parse(tableId), "edit");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "That table no longer exists.");
    const props = await db.select({ id: databaseProps.id, name: databaseProps.name, type: databaseProps.type, options: databaseProps.options }).from(databaseProps).where(eq(databaseProps.databasePageId, table.id)).then(async (all) => { const hidden = await hiddenPropIds(user, table.id); return all.filter((p) => !hidden.has(p.id)); });
    const cells: Record<string, unknown> = {};
    for (const [propId, raw] of Object.entries(v.values ?? {})) {
      const prop = props.find((p) => p.id === propId) as Prop | undefined;
      if (!prop || prop.type === "title") continue; // a column removed since the component was set up
      try {
        const clean = await withoutOutsiders(user.workspaceId, prop.type, cleanValue(prop, resolveToken(raw, user.id, v.today)));
        if (clean !== null) cells[prop.id] = clean;
      } catch (e) {
        throw new AppError("VALIDATION", `${prop.name}: ${ownSentence(e)}`);
      }
    }
    const position = generateKeyBetween(await lastSiblingPosition(table, table.id), null);
    return db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      await sameTypes(tx, (props as Prop[]).filter((p) => p.id in cells));
      const [row] = await tx
      .insert(pages)
      .values({ workspaceId: user.workspaceId, ...(await homeUnder(tx, table.id, table)), parentId: table.id, title: v.title ?? "", props: cells, position, createdBy: user.id, ...touch(user) })
      .returning({ id: pages.id });
      await rowWritten(tx, row.id); // 1D: number the row and compute its formulas
      return row.id;
    });
  });
}

/* My components ------------------------------------------------------------------------------------------ */

const blockList = z
  .array(z.record(z.string(), z.unknown()))
  .min(1, "Select at least one block.")
  .max(200, "That's more than 200 blocks. Save a smaller part.")
  .refine((b) => JSON.stringify(b).length <= 500_000, "That selection is too big to save.");

export async function listSavedComponents() {
  return run(async () => {
    const user = await getCurrentUser();
    if (isClient(user)) return []; // 7.6: workspace content is staff content
    const rows = (await workspaceTemplates(user.workspaceId)).components;
    return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, blocks: r.blocks, mine: r.createdBy === user.id }));
  });
}

/** Saves blocks (ids stripped by the caller) as a workspace-wide component. */
export async function saveComponent(input: { name: string; description?: string; blocks: unknown[] }) {
  return run(async () => {
    const user = await getCurrentUser();
    if (isClient(user)) throw new AppError("FORBIDDEN", "Guests can't save components.");
    const v = z.object({ name: z.string().trim().min(1, "Give it a name.").max(100), description: z.string().trim().max(200).optional(), blocks: blockList }).parse(input);
    const [row] = await db.insert(savedComponents).values({ workspaceId: user.workspaceId, name: v.name, description: v.description || null, blocks: v.blocks, createdBy: user.id }).returning({ id: savedComponents.id });
    dropTemplates(user.workspaceId);
    return row.id;
  });
}

async function mySaved(id: string) {
  const user = await getCurrentUser();
  const [row] = await db.select({ createdBy: savedComponents.createdBy }).from(savedComponents).where(and(eq(savedComponents.id, uuid.parse(id)), eq(savedComponents.workspaceId, user.workspaceId)));
  if (!row) throw new AppError("NOT_FOUND", "That component no longer exists.");
  if (row.createdBy !== user.id) throw new AppError("FORBIDDEN", "Only the person who saved this component can change it.");
  return user;
}

export async function renameSavedComponent(id: string, name: string) {
  return run(async () => {
    const user = await mySaved(id);
    await db.update(savedComponents).set({ name: z.string().trim().min(1, "Give it a name.").max(100).parse(name) }).where(eq(savedComponents.id, id));
    dropTemplates(user.workspaceId);
  });
}

export async function deleteSavedComponent(id: string) {
  return run(async () => {
    const user = await mySaved(id);
    await db.delete(savedComponents).where(eq(savedComponents.id, id));
    dropTemplates(user.workspaceId);
  });
}
