"use server";
/*
 * 7.2 database actions. Same shape as actions.ts: who is asking, zod, access through requirePage on the
 * database page, one transaction, refresh. A database is a page (kind 'database'); its rows are its child pages.
 * Every write that can change a formula's inputs recomputes stored results in the same transaction
 * (src/server/table-engine.ts) and returns them as `rows: [{id, computed}]`.
 * ponytail: last writer wins per cell (and per options list). Realtime co-editing of rows comes with TB-15.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cleanValue, convertColumn, OPTION_COLORS, PROP_TYPES, type Prop } from "@/lib/db-props";
import { BUILTIN_TEMPLATES, instantiate, type DefConfig, type Definition } from "@/lib/db-templates";
import { defaultOptions, descriptionSchema, parseConfig } from "@/lib/props/registry";
import type { PropConfig } from "@/lib/props/types";
import { defaultSpec, readViewSpec } from "@/lib/views/spec";
import { db, schema } from "./db";
import { getProps, listTemplates, workspacePeople } from "./databases";
import { AppError, lastSiblingPosition, myTeamspaceIds, requirePage, requireTeamspace } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { compileAll, compileFormula, existingPeopleRows, loadProps, nextRowNumbers, planPeopleRows, recompute } from "./table-engine";

const { pages, databaseProps, databaseViews, dbTemplates, pageShares, teamspaces, teamspaceMembers, users } = schema;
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
const propName = z.string().trim().min(1, "Give the column a name.").max(100);
const propType = z.enum(PROP_TYPES);
const options = z
  .array(
    z.object({
      id: z.string().min(1).max(64),
      name: z.string().trim().min(1, "Give the option a name.").max(100),
      color: z.enum(OPTION_COLORS),
      group: z.enum(["todo", "in_progress", "complete"]).optional(),
    }),
  )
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
  return { prop: prop as typeof prop & Prop & { config: PropConfig }, database };
}

const touch = (user: CurrentUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });

/** A column's config sent by the client, validated for its type, with any formula compiled against `props` (server re-check). */
function compiledConfig(type: Prop["type"], config: PropConfig | undefined, props: (Pick<Prop, "id" | "name" | "type"> & { config?: PropConfig })[], selfId: string): PropConfig {
  const c = { ...(config ?? {}) } as PropConfig;
  if (type === "formula" && c.formula?.text !== undefined) {
    c.formula = { ...compileFormula(c.formula.text, props, selfId), ...(c.formula.format ? { format: c.formula.format } : {}) };
    // The editor won't save a broken formula; refuse one sent anyway (this is also where cycles are refused).
    if (c.formula.error) throw new AppError("VALIDATION", c.formula.error);
  }
  return parseConfig(type, c);
}

/** Saved templates for the "Table ▸" menu. A read, so it doesn't refresh anything. */
export async function listDbTemplates() {
  const user = await getCurrentUser();
  return (await listTemplates(user)).map(({ createdBy, ...t }) => ({ ...t, mine: createdBy === user.id }));
}

/**
 * New table at the end of its siblings (teamspace, My pages, or under a parent), from a built-in template
 * key or a saved template id. Returns the new page id. A restricted template (salary) makes a table that stops
 * inheriting, with a full-access share for its creator: only they and teamspace owners can open it (D8).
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
    } else if (v.template === "salary") name = "Salary";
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
    const props = compileAll(t.props).map((p) => ({ ...p, config: parseConfig(p.type, p.config) }));
    return db.transaction(async (tx) => {
      const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
      const [page] = await tx
        .insert(pages)
        .values({
          workspaceId: user.workspaceId,
          ...home,
          parentId: v.parentId ?? null,
          kind: "database",
          title: name,
          iconEmoji: t.icon,
          position,
          createdBy: user.id,
          accessRestricted: t.restricted,
          // A table page's own props are unused by rows; `note` is the template's callout above the table.
          props: t.note ? { note: t.note } : null,
          ...touch(user),
        })
        .returning({ id: pages.id });
      if (t.restricted) await tx.insert(pageShares).values({ pageId: page.id, userId: user.id, level: "full", createdBy: user.id });
      const keys = generateNKeysBetween(null, null, props.length);
      await tx.insert(databaseProps).values(props.map((p, i) => ({ id: p.id, databasePageId: page.id, name: p.name, type: p.type, options: p.options, config: p.config, description: p.description, position: keys[i] })));
      if (t.views.length) {
        const viewKeys = generateNKeysBetween(null, null, t.views.length);
        await tx.insert(databaseViews).values(
          t.views.map((view, i) => ({ databasePageId: page.id, name: view.name, spec: readViewSpec({ ...defaultSpec(view.spec.type), ...view.spec }, props) as Record<string, unknown>, position: viewKeys[i], createdBy: user.id })),
        );
      }
      if (t.rows.length) {
        const rowKeys = generateNKeysBetween(null, null, t.rows.length);
        await tx.insert(pages).values(t.rows.map((r, i) => ({ workspaceId: user.workspaceId, ...home, parentId: page.id, title: r.title, props: r.props, position: rowKeys[i], rowNumber: i + 1, createdBy: user.id, ...touch(user) })));
        await recompute(tx, { id: page.id, workspaceId: user.workspaceId }, null);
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
    return db.transaction(async (tx) => {
      const [rowNumber] = await nextRowNumbers(tx, database.id, 1);
      const [row] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, teamspaceId: database.teamspaceId, ownerId: database.ownerId, parentId: database.id, title: "", props: {}, position, rowNumber, createdBy: user.id, ...touch(user) })
        .returning({ id: pages.id });
      await recompute(tx, database, [row.id]);
      return row.id;
    });
  });
}

/**
 * Sets one cell. Null clears it. Only this cell changes, so two people editing other cells don't collide.
 * Returns the row's recomputed formula results.
 */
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
    return db.transaction(async (tx) => {
      await tx
        .update(pages)
        .set({
          props: clean === null ? sql`coalesce(${pages.props}, '{}'::jsonb) - ${prop.id}::text` : sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, ${JSON.stringify(clean)}::jsonb)`,
          ...touch(user),
        })
        .where(eq(pages.id, row.id));
      return { rows: await recompute(tx, database, [row.id], [prop.id]) };
    });
  });
}

/** New column at the end. A formula column's config carries at least its text; it is compiled here and backfilled. */
export async function addProp(databaseId: string, input: { name: string; type: Prop["type"]; config?: PropConfig; description?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: propName, type: propType.exclude(["title"]), config: z.record(z.string(), z.unknown()).optional(), description: descriptionSchema.optional() }).parse(input);
    const database = await requireDatabase(user, databaseId);
    return db.transaction(async (tx) => {
      const existing = await loadProps(tx, database.id);
      const id = crypto.randomUUID();
      const config = compiledConfig(v.type, v.config as PropConfig | undefined, [...existing, { id, name: v.name, type: v.type, config: {} }], id);
      const last = existing.length ? (await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, database.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1))[0]?.p : null;
      await tx.insert(databaseProps).values({ id, databasePageId: database.id, name: v.name, type: v.type, options: defaultOptions(v.type), config, description: v.description ?? null, position: generateKeyBetween(last ?? null, null) });
      if (v.type === "formula") await recompute(tx, database, null, [id]);
      return id;
    });
  });
}

/**
 * Renames a column, replaces its options, or changes its config or description. Removing an option clears it
 * from every row. A changed formula is recompiled (a cycle is refused with its path) and backfilled.
 */
export async function updateProp(propId: string, patch: { name?: string; options?: Prop["options"]; config?: PropConfig; description?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: propName.optional(), options: options.optional(), config: z.record(z.string(), z.unknown()).optional(), description: descriptionSchema.optional() }).parse(patch);
    const { prop, database } = await requireProp(user, propId);
    await db.transaction(async (tx) => {
      const all = await loadProps(tx, database.id);
      const set: Partial<typeof databaseProps.$inferInsert> = {};
      if (v.name !== undefined) set.name = v.name;
      if (v.options !== undefined) set.options = v.options;
      if (v.description !== undefined) set.description = v.description;
      if (v.config !== undefined) {
        const others = all.map((p) => (p.id === prop.id ? { ...p, name: v.name ?? p.name } : p));
        set.config = compiledConfig(prop.type, v.config as PropConfig, others, prop.id);
      }
      if (Object.keys(set).length) await tx.update(databaseProps).set(set).where(eq(databaseProps.id, prop.id));
      if (set.config) await recompute(tx, database, null, [prop.id]);
      if (!v.options) return;
      const kept = new Set(v.options.map((o) => o.id));
      const gone = prop.options.filter((o) => !kept.has(o.id)).map((o) => o.id);
      if (!gone.length) return;
      const rows = await tx.select({ id: pages.id, props: pages.props }).from(pages).where(eq(pages.parentId, database.id));
      const changed: string[] = [];
      for (const r of rows) {
        const cur = r.props?.[prop.id];
        if (cur === undefined) continue;
        const next = Array.isArray(cur) ? cur.filter((x) => kept.has(x)) : kept.has(cur as string) ? cur : null;
        if (JSON.stringify(next) === JSON.stringify(cur)) continue;
        const props = { ...r.props };
        if (next === null || (Array.isArray(next) && !next.length)) delete props[prop.id];
        else props[prop.id] = next;
        await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
        changed.push(r.id);
      }
      await recompute(tx, database, changed, [prop.id]);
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
      // The old type's settings don't carry over (a number format stays useful for a formula, nothing else does).
      const config: PropConfig = to === "formula" && prop.config.number ? { formula: { text: "", ast: null, deps: [], type: "empty", volatile: false, error: null, format: prop.config.number } } : {};
      await tx.update(databaseProps).set({ type: to, options: out.options, config }).where(eq(databaseProps.id, prop.id));
      for (const [i, r] of rows.entries()) {
        const before = r.props?.[prop.id] ?? null;
        if (before === null && out.values[i] === null) continue;
        const props = { ...r.props };
        if (out.values[i] === null) delete props[prop.id];
        else props[prop.id] = out.values[i];
        await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
      }
      await tx.execute(sql`update pages set computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
      await recompute(tx, database, null, [prop.id]);
    });
  });
}

/** Deletes a column and its values. The title column stays. Formulas that read it show an error until edited. */
export async function deleteProp(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    if (prop.type === "title") throw new AppError("VALIDATION", "The title column can't be deleted.");
    await db.transaction(async (tx) => {
      await tx.delete(databaseProps).where(eq(databaseProps.id, prop.id));
      await tx.execute(sql`update pages set props = props - ${prop.id}::text where parent_id = ${database.id} and props ? ${prop.id}::text`);
      await tx.execute(sql`update pages set computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
      for (const p of await loadProps(tx, database.id)) {
        if (!p.config.formula?.deps?.includes(prop.id)) continue;
        await tx.update(databaseProps).set({ config: { ...p.config, formula: { ...p.config.formula, error: `This formula reads ${prop.name}, which was deleted.` } } }).where(eq(databaseProps.id, p.id));
        await tx.execute(sql`update pages set computed = computed - ${p.id}::text where parent_id = ${database.id} and computed ? ${p.id}::text`);
      }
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

/* ---------- add rows from people (workspace-plan §2.2) ---------- */

const MAX_BULK = 1000;
const bulkInput = z.object({
  personPropId: uuid,
  source: z.discriminatedUnion("kind", [z.object({ kind: z.literal("teamspace"), teamspaceId: uuid }), z.object({ kind: z.literal("workspace") }), z.object({ kind: z.literal("people"), userIds: z.array(uuid).min(1, "Pick at least one person.").max(MAX_BULK) })]),
  months: z
    .array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/))
    .max(36, "Pick at most 36 months.")
    .optional(),
  monthPropId: uuid.nullish(),
  copyFromPrevious: z.boolean().default(false),
  skipExisting: z.boolean().default(true),
  dryRun: z.boolean().default(false),
});
export type BulkAddInput = z.input<typeof bulkInput>;

/** What the dialog offers: the person and date columns, my teamspaces (the table's own first) and the workspace's people. */
export async function bulkAddOptions(databaseId: string) {
  const user = await getCurrentUser();
  const database = await requirePage(user, uuid.parse(databaseId), "view");
  const [props, people, ts] = await Promise.all([
    getProps(database.id),
    workspacePeople(user),
    db
      .select({ id: teamspaces.id, name: teamspaces.name, members: sql<number>`(select count(*)::int from teamspace_members m join users u on u.id = m.user_id where m.teamspace_id = "teamspaces"."id" and u.active)` })
      .from(teamspaces)
      .where(inArray(teamspaces.id, await myTeamspaceIds(user)))
      .orderBy(asc(teamspaces.name)),
  ]);
  return {
    personProps: props.filter((p) => p.type === "person").map((p) => ({ id: p.id, name: p.name })),
    dateProps: props.filter((p) => p.type === "date").map((p) => ({ id: p.id, name: p.name })),
    teamspaces: [...ts.filter((t) => t.id === database.teamspaceId), ...ts.filter((t) => t.id !== database.teamspaceId)],
    people,
  };
}

/**
 * One row per person, or per person and month: titled "<name> · Dec 2026", the person and month set, editable
 * cells copied from the person's latest earlier row when asked. Skips pairs that already have a row. At most
 * 1,000 rows; one transaction, then recompute. `dryRun` only counts (the dialog's live summary).
 */
export async function addRowsFromPeople(databaseId: string, input: BulkAddInput) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = bulkInput.parse(input);
    const database = await requireDatabase(user, databaseId);
    const props = await getProps(database.id);
    const personProp = props.find((p) => p.id === v.personPropId && p.type === "person");
    if (!personProp) throw new AppError("VALIDATION", "Pick a person column.");
    const monthPropId = v.months?.length ? (v.monthPropId ?? null) : null;
    if (v.months?.length && !props.some((p) => p.id === monthPropId && p.type === "date")) throw new AppError("VALIDATION", "Pick a date column for the month.");

    let people: { id: string; name: string }[];
    const active = and(eq(users.workspaceId, user.workspaceId), eq(users.active, true));
    if (v.source.kind === "teamspace") {
      await requireTeamspace(user, v.source.teamspaceId, "view");
      people = await db.select({ id: users.id, name: users.name }).from(teamspaceMembers).innerJoin(users, eq(users.id, teamspaceMembers.userId)).where(and(eq(teamspaceMembers.teamspaceId, v.source.teamspaceId), active)).orderBy(asc(users.name));
    } else if (v.source.kind === "people") people = await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, v.source.userIds), active)).orderBy(asc(users.name));
    else people = await workspacePeople(user);

    return db.transaction(async (tx) => {
      const existing = await existingPeopleRows(tx, database.id, personProp.id, monthPropId);
      const plan = planPeopleRows({ people, months: v.months ?? [], props, personPropId: personProp.id, monthPropId, existing, copyFromPrevious: v.copyFromPrevious, skipExisting: v.skipExisting });
      const summary = { people: people.length, months: Math.max(1, monthPropId ? new Set(v.months).size : 1), added: plan.rows.length, skipped: plan.skipped };
      if (plan.rows.length > MAX_BULK) throw new AppError("VALIDATION", `That makes ${plan.rows.length} rows; add at most ${MAX_BULK} at a time.`);
      if (v.dryRun || !plan.rows.length) return summary;
      const keys = generateNKeysBetween(await lastSiblingPosition(database, database.id), null, plan.rows.length);
      const numbers = await nextRowNumbers(tx, database.id, plan.rows.length);
      const inserted = await tx
        .insert(pages)
        .values(plan.rows.map((r, i) => ({ workspaceId: user.workspaceId, teamspaceId: database.teamspaceId, ownerId: database.ownerId, parentId: database.id, title: r.title, props: r.props, position: keys[i], rowNumber: numbers[i], createdBy: user.id, ...touch(user) })))
        .returning({ id: pages.id });
      await recompute(tx, database, inserted.map((r) => r.id));
      return summary;
    });
  }, input?.dryRun !== true);
}

/* ---------- templates ---------- */

/** Saves the table's columns, shared views and privacy (and, if asked, its rows' titles and values, no bodies) as a workspace template. */
export async function saveDbTemplate(databaseId: string, input: { name: string; description?: string; includeRows?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ name: z.string().trim().min(1, "Give the template a name.").max(100), description: z.string().trim().max(200).optional(), includeRows: z.boolean().default(false) })
      .parse(input);
    const database = await requireDatabase(user, databaseId);
    const [props, views] = await Promise.all([
      getProps(database.id),
      db
        .select({ name: databaseViews.name, spec: databaseViews.spec })
        .from(databaseViews)
        .where(and(eq(databaseViews.databasePageId, database.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId)))
        .orderBy(sql`${databaseViews.position} collate "C"`),
    ]);
    const rows = v.includeRows
      ? await db.select({ title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`)
      : [];
    const note = typeof database.props?.note === "string" ? database.props.note : undefined;
    const definition: Definition = {
      icon: database.iconEmoji,
      props: props.map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: (p.config ?? {}) as DefConfig, description: p.description ?? null })),
      ...(views.length ? { views: views.map((x) => ({ name: x.name, spec: readViewSpec(x.spec, props) })) } : {}),
      ...(database.accessRestricted ? { restricted: true } : {}),
      ...(note ? { note } : {}),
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
