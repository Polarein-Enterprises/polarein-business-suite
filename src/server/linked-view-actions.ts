"use server";

/*
 * 4B Inline tables (`/table`) and Linked views (`/linked view`):
 * - Inline table: creates a hidden `database` page (`parentId = hostPageId`, `props.inline = true`) plus
 *   an initial `database_views` row anchored to `(hostPageId, hostBlockId)`.
 * - Linked view: creates an independent `database_views` row (`hostPageId`, `hostBlockId`) pointing at
 *   any readable table. Editing the linked view's spec never modifies the source table's own views.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast, type Level } from "@/lib/access";
import type { Prop } from "@/lib/props/types";
import { defaultSpec, kindOf, LOAD_LIMITS, readViewSpec, validateViewSpec, VIEW_TYPES, type Condition, type ViewSpec } from "@/lib/views/spec";
import { ME, parseConfig, TODAY, type Config } from "@/lib/components";
import { db, schema } from "./db";
import { getProps, workspacePeople } from "./databases";
import { AppError, pageAccess, pageLevels, requirePage, requireUnlockedSchema } from "./pages";
import { touch } from "./page-data";
import { compileAll } from "./table-engine";
import { BUILTIN_TEMPLATES, instantiate } from "@/lib/db-templates";
import { parseConfig as parsePropConfig, statusDefaults } from "@/lib/props/registry";
import { getCurrentUser } from "./session";
import { coerceImportedCell } from "./spreadsheet";
import { seedTypes } from "@/lib/simple-table";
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
        // "Turn into database" on a simple table: its first row names the columns, the rest become rows.
        seed: z.object({ columns: z.array(z.string().max(2000)).min(1).max(50), rows: z.array(z.array(z.string().max(10000)).max(50)).max(500) }).optional(),
      })
      .parse(input);
    const host = await requirePage(user, v.hostPageId, "edit");
    if (host.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    const tpl = v.template && v.template !== "blank" && v.template !== "salary" && !v.seed ? BUILTIN_TEMPLATES.find((t) => t.key === v.template) : undefined;
    if (v.template && v.template !== "blank" && !v.seed && !tpl) throw new AppError("VALIDATION", "Pick one of the listed templates.");
    const title = v.title || tpl?.name || "Inline table";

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
          iconEmoji: tpl?.definition.icon ?? "🗃️",
          position: generateKeyBetween(null, null),
          props: { inline: true } as unknown as Record<string, unknown>,
          createdBy: user.id,
          ...touch(user),
        })
        .returning({ id: pages.id });

      const status = { name: "Status", type: "status" as const, options: statusDefaults() };
      type Col = { id: string; name: string; type: Prop["type"]; options: Prop["options"]; position: string; config?: Prop["config"] };
      const keyed = (cols: Omit<Col, "position">[]): Col[] => {
        const keys = generateNKeysBetween(null, null, cols.length);
        return cols.map((c, i) => ({ ...c, position: keys[i] }));
      };
      const seeded = v.seed ? seedColumns(v.seed.columns) : [];
      const typed = v.seed ? typeSeed(v.seed, seeded) : { cols: [], cells: [] as Record<string, unknown>[] };
      const propRows: Col[] = v.seed
        ? keyed([
            ...typed.cols.map((c, i) => ({ id: c.id, name: seeded[i], type: i ? c.type : ("title" as const), options: c.options })),
            // A converted grid gets a Status column too, unless it already had one.
            ...(seeded.some((n) => n.toLowerCase() === "status") ? [] : [{ id: crypto.randomUUID(), ...status }]),
          ])
        : tpl
          ? keyed(compileAll(instantiate(tpl.definition).props).map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: parsePropConfig(p.type, p.config) })))
          : [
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
          ...(p.config ? { config: p.config } : {}),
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

      const seedRows = v.seed?.rows.filter((r) => r.some((c) => c.trim())) ?? [];
      if (seedRows.length) {
        const keys = generateNKeysBetween(null, null, seedRows.length);
        await tx.insert(pages).values(
          seedRows.map((r, i) => ({
            workspaceId: host.workspaceId,
            teamspaceId: host.teamspaceId,
            ownerId: host.ownerId,
            parentId: table.id,
            title: (r[0] ?? "").trim().slice(0, 2000),
            props: typed.cells[i] ?? {},
            position: keys[i],
            rowNumber: i + 1,
            createdBy: user.id,
            ...touch(user),
          })),
        );
      }

      return { databaseId: table.id, viewId: view.id };
    });
  });
}

type InlineSeed = { columns: string[]; rows: string[][] };

/**
 * A converted grid's columns typed from their cells (seedTypes), and each kept row's values coerced to match
 * (`cells[i]` is the i-th non-blank row's props by column id). A column whose cells don't all read as its type stays Text.
 */
function typeSeed(seed: InlineSeed, names: string[]) {
  const kept = seed.rows.filter((r) => r.some((c) => c.trim()));
  const types = seedTypes(seed);
  const cells: Record<string, unknown>[] = kept.map(() => ({}));
  const cols = names.map((name, i) => {
    const col: Prop = { id: crypto.randomUUID(), name, type: types[i] === "select" ? "select" : types[i], options: [], config: {}, description: null } as Prop;
    if (i === 0) return col;
    let out: unknown[] = [];
    try {
      out = kept.map((r) => coerceImportedCell(col, r[i] ?? ""));
    } catch {
      col.type = "text";
      col.options = [];
      out = kept.map((r) => coerceImportedCell(col, r[i] ?? ""));
    }
    out.forEach((val, k) => {
      if (val !== null && val !== undefined) cells[k][col.id] = val;
    });
    return col;
  });
  return { cols, cells };
}

/** Column names from a simple table's first row: trimmed, no braces (formulas use them), unique ignoring case, "Column N" when blank. */
function seedColumns(cells: string[]): string[] {
  const seen = new Set<string>();
  return cells.map((c, i) => {
    const base = c.replace(/[{}]/g, "").trim().slice(0, 100) || (i ? `Column ${i + 1}` : "Name");
    let name = base;
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    seen.add(name.toLowerCase());
    return name;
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
    requireUnlockedSchema(tableAccess.page);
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

/** A block's other views need the same rights as editing one: Can edit on the host page or the table. */
async function siblingViewAccess(viewId: string) {
  const user = await getCurrentUser();
  const [view] = await db.select().from(databaseViews).where(eq(databaseViews.id, uuid.parse(viewId)));
  if (!view || !view.hostPageId || !view.hostBlockId) throw new AppError("NOT_FOUND", "Linked view not found.");
  const hostAccess = await pageAccess(user, view.hostPageId);
  const tableAccess = await pageAccess(user, view.databasePageId);
  if (!tableAccess?.level) throw new AppError("NOT_FOUND", "No access");
  if (!hostAccess?.level || (!atLeast(hostAccess.level, "edit") && !atLeast(tableAccess.level, "edit"))) throw new AppError("FORBIDDEN", "You can't change this linked view.");
  requireUnlockedSchema(tableAccess.page);
  return { user, view };
}

async function nextPosition(view: { hostPageId: string | null; hostBlockId: string | null; databasePageId: string }, after?: string) {
  const sib = await db
    .select({ p: databaseViews.position })
    .from(databaseViews)
    .where(and(eq(databaseViews.hostPageId, view.hostPageId!), eq(databaseViews.hostBlockId, view.hostBlockId!), eq(databaseViews.databasePageId, view.databasePageId)))
    .orderBy(sql`${databaseViews.position} collate "C"`);
  const ps = sib.map((x) => x.p);
  if (after) {
    const i = ps.indexOf(after);
    return generateKeyBetween(after, ps[i + 1] ?? null);
  }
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

/** Deletes a view of a block and returns the id of one that remains; the last view of a block can't go. */
export async function deleteBlockView(viewId: string) {
  return run(async () => {
    const { view } = await siblingViewAccess(viewId);
    const sib = await db
      .select({ id: databaseViews.id })
      .from(databaseViews)
      .where(and(eq(databaseViews.hostPageId, view.hostPageId!), eq(databaseViews.hostBlockId, view.hostBlockId!), eq(databaseViews.databasePageId, view.databasePageId)))
      .orderBy(sql`${databaseViews.position} collate "C"`);
    const rest = sib.filter((x) => x.id !== view.id);
    if (!rest.length) throw new AppError("CONFLICT", "A table needs at least one view.");
    await db.delete(databaseViews).where(eq(databaseViews.id, view.id));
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
export async function loadLinkedView(input: { viewId?: string; opts?: QueryOpts; specOverride?: Partial<ViewSpec> }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ viewId: uuid, opts: queryOpts.optional(), specOverride: z.record(z.string().max(40), z.unknown()).optional() }).parse(input);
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
    // The block's named views (tabs): every view on the same (host page, block) of this table.
    const siblings = view.hostPageId && view.hostBlockId
      ? await db
          .select({ id: databaseViews.id, name: databaseViews.name, spec: databaseViews.spec })
          .from(databaseViews)
          .where(and(eq(databaseViews.hostPageId, view.hostPageId), eq(databaseViews.hostBlockId, view.hostBlockId), eq(databaseViews.databasePageId, view.databasePageId)))
          .orderBy(sql`${databaseViews.position} collate "C"`)
      : [];
    const tabs = (siblings.length ? siblings : [{ id: view.id, name: view.name, spec: view.spec }]).map((t) => ({ id: t.id as string | null, name: t.name, personal: false, spec: readViewSpec(t.spec, props) }));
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
    await requirePage(user, v.hostPageId, "edit");
    const table = await requirePage(user, c.tableId, "view");
    if (table.kind !== "database" || table.deletedAt) throw new AppError("NOT_FOUND", "Target table no longer exists.");
    const props = (await getProps(table.id)) as Prop[];
    const spec = validateViewSpec(legacyTableSpec(c, props), props);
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
