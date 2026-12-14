"use server";
/*
 * 7.2 database actions. Same shape as actions.ts: who is asking, zod, access through requirePage on the
 * database page, one transaction, refresh. A database is a page (kind 'database'); its rows are its child pages.
 * ponytail: last writer wins per cell (and per options list). Realtime co-editing of rows comes with TB-15.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cleanValue, convertColumn, OPTION_COLORS, PROP_TYPES, type Prop } from "@/lib/db-props";
import { BUILTIN_TEMPLATES, instantiate, type Definition } from "@/lib/db-templates";
import { db, schema } from "./db";
import { getProps, listTemplates } from "./databases";
import { AppError, lastSiblingPosition, requirePage, requireTeamspace } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";

const { pages, databaseProps, dbTemplates } = schema;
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
const propName = z.string().trim().min(1, "Give the column a name.").max(100);
const propType = z.enum(PROP_TYPES);
const options = z
  .array(z.object({ id: z.string().min(1).max(64), name: z.string().trim().min(1, "Give the option a name.").max(100), color: z.enum(OPTION_COLORS) }))
  .max(200);

async function requireDatabase(user: CurrentUser, id: string) {
  const page = await requirePage(user, uuid.parse(id));
  if (page.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return page;
}

async function requireProp(user: CurrentUser, propId: string) {
  const [prop] = await db.select().from(databaseProps).where(eq(databaseProps.id, uuid.parse(propId)));
  if (!prop) throw new AppError("NOT_FOUND", "That column no longer exists.");
  const database = await requireDatabase(user, prop.databasePageId);
  return { prop: prop as typeof prop & Prop, database };
}

const touch = (user: CurrentUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });

/** Saved templates for the "Table ▸" menu. A read, so it doesn't refresh anything. */
export async function listDbTemplates() {
  const user = await getCurrentUser();
  return (await listTemplates(user)).map(({ createdBy, ...t }) => ({ ...t, mine: createdBy === user.id }));
}

/**
 * New table at the end of its siblings (teamspace, My pages, or under a parent), from a built-in template
 * key or a saved template id. Returns the new page id.
 */
export async function createDatabase(input: { teamspaceId?: string | null; parentId?: string | null; template: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid.nullish(), parentId: uuid.nullish(), template: z.string().min(1).max(64) }).parse(input);
    let def: Definition | undefined = BUILTIN_TEMPLATES.find((t) => t.key === v.template)?.definition;
    let name = "";
    if (!def) {
      const [saved] = await db.select().from(dbTemplates).where(and(eq(dbTemplates.id, uuid.parse(v.template)), eq(dbTemplates.workspaceId, user.workspaceId)));
      if (!saved) throw new AppError("NOT_FOUND", "That template no longer exists.");
      def = saved.definition;
      name = saved.name;
    }
    let home: { teamspaceId: string | null; ownerId: string | null };
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else home = { teamspaceId: null, ownerId: user.id };

    const t = instantiate(def);
    return db.transaction(async (tx) => {
      const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
      const [page] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, ...home, parentId: v.parentId ?? null, kind: "database", title: name, iconEmoji: t.icon, position, createdBy: user.id, ...touch(user) })
        .returning({ id: pages.id });
      const keys = generateNKeysBetween(null, null, t.props.length);
      await tx.insert(databaseProps).values(t.props.map((p, i) => ({ id: p.id, databasePageId: page.id, name: p.name, type: p.type, options: p.options, position: keys[i] })));
      if (t.rows.length) {
        const rowKeys = generateNKeysBetween(null, null, t.rows.length);
        await tx.insert(pages).values(t.rows.map((r, i) => ({ workspaceId: user.workspaceId, ...home, parentId: page.id, title: r.title, props: r.props, position: rowKeys[i], createdBy: user.id, ...touch(user) })));
      }
      return page.id;
    });
  });
}

/** New empty row at the bottom. Returns its id. */
export async function addRow(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const position = generateKeyBetween(await lastSiblingPosition(database, database.id), null);
    const [row] = await db
      .insert(pages)
      .values({ workspaceId: user.workspaceId, teamspaceId: database.teamspaceId, ownerId: database.ownerId, parentId: database.id, title: "", props: {}, position, createdBy: user.id, ...touch(user) })
      .returning({ id: pages.id });
    return row.id;
  });
}

/** Sets one cell. Null clears it. Only this cell changes, so two people editing other cells don't collide. */
export async function setCell(rowId: string, propId: string, value: unknown) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    const row = await requirePage(user, uuid.parse(rowId));
    if (row.parentId !== database.id) throw new AppError("VALIDATION", "That row isn't in this table.");
    let clean: unknown;
    try {
      clean = cleanValue(prop, value);
    } catch (e) {
      throw new AppError("VALIDATION", (e as Error).message);
    }
    await db
      .update(pages)
      .set({
        props: clean === null ? sql`coalesce(${pages.props}, '{}'::jsonb) - ${prop.id}::text` : sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, ${JSON.stringify(clean)}::jsonb)`,
        ...touch(user),
      })
      .where(eq(pages.id, row.id));
  });
}

/** New column at the end. */
export async function addProp(databaseId: string, input: { name: string; type: Prop["type"] }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: propName, type: propType.exclude(["title"]) }).parse(input);
    const database = await requireDatabase(user, databaseId);
    const props = await db.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, database.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1);
    const [row] = await db
      .insert(databaseProps)
      .values({ databasePageId: database.id, name: v.name, type: v.type, options: [], position: generateKeyBetween(props[0]?.p ?? null, null) })
      .returning({ id: databaseProps.id });
    return row.id;
  });
}

/** Renames a column or replaces its options. Removing an option clears it from every row. */
export async function updateProp(propId: string, patch: { name?: string; options?: Prop["options"] }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: propName.optional(), options: options.optional() }).parse(patch);
    const { prop, database } = await requireProp(user, propId);
    await db.transaction(async (tx) => {
      await tx.update(databaseProps).set(v).where(eq(databaseProps.id, prop.id));
      if (!v.options) return;
      const kept = new Set(v.options.map((o) => o.id));
      const gone = prop.options.filter((o) => !kept.has(o.id)).map((o) => o.id);
      if (!gone.length) return;
      const rows = await tx.select({ id: pages.id, props: pages.props }).from(pages).where(eq(pages.parentId, database.id));
      for (const r of rows) {
        const cur = r.props?.[prop.id];
        if (cur === undefined) continue;
        const next = Array.isArray(cur) ? cur.filter((x) => kept.has(x)) : kept.has(cur as string) ? cur : null;
        if (JSON.stringify(next) === JSON.stringify(cur)) continue;
        const props = { ...r.props };
        if (next === null || (Array.isArray(next) && !next.length)) delete props[prop.id];
        else props[prop.id] = next;
        await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
      }
    });
  });
}

/** Changes a column's type and converts every row's value (see convertColumn). */
export async function changePropType(propId: string, type: Prop["type"]) {
  return run(async () => {
    const user = await getCurrentUser();
    const to = propType.exclude(["title"]).parse(type);
    const { prop, database } = await requireProp(user, propId);
    if (prop.type === "title") throw new AppError("VALIDATION", "The title column can't change type.");
    if (prop.type === to) return;
    await db.transaction(async (tx) => {
      const rows = await tx.select({ id: pages.id, props: pages.props }).from(pages).where(eq(pages.parentId, database.id)).for("update");
      const out = convertColumn(prop, to, rows.map((r) => r.props?.[prop.id] ?? null));
      await tx.update(databaseProps).set({ type: to, options: out.options }).where(eq(databaseProps.id, prop.id));
      for (const [i, r] of rows.entries()) {
        const before = r.props?.[prop.id] ?? null;
        if (before === null && out.values[i] === null) continue;
        const props = { ...r.props };
        if (out.values[i] === null) delete props[prop.id];
        else props[prop.id] = out.values[i];
        await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
      }
    });
  });
}

/** Deletes a column and its values. The title column stays. */
export async function deleteProp(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    if (prop.type === "title") throw new AppError("VALIDATION", "The title column can't be deleted.");
    await db.transaction(async (tx) => {
      await tx.delete(databaseProps).where(eq(databaseProps.id, prop.id));
      await tx.execute(sql`update pages set props = props - ${prop.id}::text where parent_id = ${database.id} and props ? ${prop.id}::text`);
    });
  });
}

/** Moves a column between two neighbours (ids of the columns it lands between; null at either end). */
export async function moveProp(propId: string, beforeId: string | null, afterId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ beforeId: uuid.nullable(), afterId: uuid.nullable() }).parse({ beforeId, afterId });
    const { prop, database } = await requireProp(user, propId);
    const ids = [v.beforeId, v.afterId].filter((x): x is string => Boolean(x));
    const near = ids.length ? await db.select({ id: databaseProps.id, p: databaseProps.position }).from(databaseProps).where(and(inArray(databaseProps.id, ids), eq(databaseProps.databasePageId, database.id))) : [];
    const pos = (id: string | null) => (id ? (near.find((n) => n.id === id)?.p ?? null) : null);
    await db.update(databaseProps).set({ position: generateKeyBetween(pos(v.beforeId), pos(v.afterId)) }).where(eq(databaseProps.id, prop.id));
  });
}

/** Saves the table's columns (and, if asked, its rows' titles and values, no bodies) as a workspace template. */
export async function saveDbTemplate(databaseId: string, input: { name: string; description?: string; includeRows?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ name: z.string().trim().min(1, "Give the template a name.").max(100), description: z.string().trim().max(200).optional(), includeRows: z.boolean().default(false) })
      .parse(input);
    const database = await requireDatabase(user, databaseId);
    const props = await getProps(database.id);
    const rows = v.includeRows
      ? await db.select({ title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`)
      : [];
    const definition: Definition = {
      icon: database.iconEmoji,
      props: props.map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options })),
      ...(v.includeRows ? { rows: rows.map((r) => ({ title: r.title, props: r.props ?? {} })) } : {}),
    };
    const [t] = await db.insert(dbTemplates).values({ workspaceId: user.workspaceId, name: v.name, description: v.description || null, definition, createdBy: user.id }).returning({ id: dbTemplates.id });
    return t.id;
  });
}

export async function renameDbTemplate(templateId: string, name: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ id: uuid, name: z.string().trim().min(1, "Give the template a name.").max(100) }).parse({ id: templateId, name });
    await db.update(dbTemplates).set({ name: v.name }).where(and(eq(dbTemplates.id, v.id), eq(dbTemplates.workspaceId, user.workspaceId)));
  });
}

/** ponytail: only the person who saved a template can delete it; workspace admins get this with roles (7.6). */
export async function deleteDbTemplate(templateId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const [t] = await db.select({ createdBy: dbTemplates.createdBy }).from(dbTemplates).where(and(eq(dbTemplates.id, uuid.parse(templateId)), eq(dbTemplates.workspaceId, user.workspaceId)));
    if (!t) return;
    if (t.createdBy !== user.id) throw new AppError("FORBIDDEN", "Only the person who saved this template can delete it.");
    await db.delete(dbTemplates).where(eq(dbTemplates.id, uuid.parse(templateId)));
  });
}
