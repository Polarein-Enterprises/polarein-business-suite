"use server";
/*
 * 7.2 database actions. Same shape as actions.ts: who is asking, zod, access through requirePage on the
 * database page, one transaction, refresh. A database is a page (kind 'database'); its rows are its child pages.
 * Every write that can change a formula's inputs recomputes stored results in the same transaction
 * (src/server/table-engine.ts) and returns them as `rows: [{id, computed}]`.
 * ponytail: last writer wins per cell (and per options list). Realtime co-editing of rows comes with TB-15.
 */
import { ownSentence } from "@/lib/refusal";
import { checkRules } from "./automations/rules";
import { isClient } from "@/lib/access";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { keyForDrop } from "./positions";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cleanValue, convertColumn, OPTION_COLORS, PROP_TYPES, type Prop } from "@/lib/db-props";
import { renameImpact } from "@/lib/prop-impact";
import { BUILTIN_TEMPLATES, instantiate, type DefConfig, type Definition } from "@/lib/db-templates";
import { uniquePropName } from "@/lib/props/names";
import { defaultOptions, descriptionSchema, parseConfig, REGISTRY, rollupFn, rollupFnsFor } from "@/lib/props/registry";
import { isIconEmojiValue } from "@/lib/teamspace-icon";
import { ACTOR_TYPES } from "@/lib/props/more";
import { copyFileRows, linkedFiles, relinkValue } from "./file-rows";
import { bindActor } from "./more-types";
import type { PropConfig } from "@/lib/props/types";
import { render as renderFormula } from "@/lib/formula";
import { PAYROLL_MONTHS_META } from "@/lib/templates/salary";
import { canBeTemplatePart, canBeTitle, parseTemplate, planSwap, primaryOf, swapColumns, swapRow, titleConfigSchema, type TitleConfig } from "@/lib/title";
import { CALC_LABEL, defaultSpec, readViewSpec } from "@/lib/views/spec";
import { pinViewDates } from "@/lib/views/workload";
import { crossOrg, db, schema } from "./db";
import { getDatabase, getProps, getVisibleProps, listTemplates, workspacePeople } from "./databases";
import { AppError, lastSiblingPosition, myTeamspaceIds, requirePage, requireTeamspace, requireTemplateEditor, requireUnlockedSchema, openPageIds, pageAccess } from "./pages";
import { keepTitlesSafe, propForCell, propForSchema, refuseHidden, refuseHiddenReads } from "./prop-access";
import { withoutOutsiders } from "./outsiders";
import { impactToken, propImpactFor, requireImpactConfirmed } from "./prop-impact";
import { countMcpWriters, listApiConsumersForTable } from "./api/consumers";
import { AUDIENCES, hiddenForAudience, hiddenPropIds, keepHidden, withoutHidden } from "./hidden-props";
import { followAsCreator } from "./notify/events";
import { linkPayrollMonthRows, onlyViewable, shrinkToOneLink, viewableRowIds } from "./relations";
import { dropTemplates, workspaceTemplates } from "./template-cache";
import { getCurrentUser, type CurrentUser } from "./session";
import { addLateCells, saveVersion } from "./table-versions";
import { requireColumnRoom } from "./table-limits";
import { keepFilterType } from "./filter-types";
import { readLibrary, stampOptions } from "./workspace-options";
import { compileAll, compileFormula, crossCycleMessage, crossDepth, crossRels, engineCtx, existingPeopleRows, findCrossCycle, isBigTable, loadProps, lockRows, narrowerAccess, nextRowNumbers, planPeopleRows, previewFormula, reachableProps, recompute, relatedOf, rollupBreakdown, rollupsLostProp, syncTitles, tableNotify, sameTypes } from "./table-engine";
import { addWork, changeColumns, recomputeColumns, retryWork, settleTable, writeRetyped } from "./table-work";
import { homeUnder } from "./page-tree";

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
      // TB-13 (10): sent on an option being deleted: cells that held it take this one instead.
      replaceWith: z.string().max(64).optional(),
      // Creator stamps are the server's: read leniently so a round trip doesn't fail, then replaced (stampOptions).
      createdBy: z.string().nullable().optional(),
      createdAt: z.string().optional(),
    }),
  )
  .max(200);

async function requireDatabase(user: CurrentUser, id: string) {
  const page = await requirePage(user, uuid.parse(id));
  if (page.kind !== "database") throw new AppError("VALIDATION", "That page isn't a table.");
  if (page.deletedAt) throw new AppError("CONFLICT", "Restore this table from Trash to edit it.");
  return page;
}

const requireProp = propForSchema;

const touch = (user: CurrentUser) => ({ lastEditedBy: user.id, lastEditedAt: new Date(), updatedAt: new Date() });

/** A column's config sent by the client, validated for its type, with any formula compiled against `props` (server re-check). */
function compiledConfig(type: Prop["type"], config: PropConfig | undefined, props: (Pick<Prop, "id" | "name" | "type"> & { config?: PropConfig })[], selfId: string): PropConfig {
  const c = { ...(config ?? {}) } as PropConfig;
  if (type === "formula" && c.formula?.text !== undefined) {
    c.formula = { ...compileFormula(c.formula.text, props, selfId), ...(c.formula.format ? { format: c.formula.format } : {}), ...(c.formula.latex ? { latex: true } : {}) };
    // The editor won't save a broken formula; refuse one sent anyway (this is also where cycles are refused).
    if (c.formula.error) throw new AppError("VALIDATION", c.formula.error);
  }
  if (type === "rollup" && c.rollup) {
    // The target column's type, from the relation's related columns (loadProps), so a duration rollup shows hh:mm.
    // ponytail: set on save only; retyping the target leaves it stale until the rollup is saved again.
    const { targetType: _, paused: __, gone: ___, ...r } = c.rollup; // set by the server only
    const t = (props as { id: string; related?: Prop[] }[]).find((p) => p.id === r.relationPropId)?.related?.find((p) => p.id === r.targetPropId)?.type;
    c.rollup = t ? { ...r, targetType: t } : r;
    // TB-6 (2): the calculation has to suit the property (sum of text, earliest of a number: refused).
    const rel = (props as { id: string; related?: Prop[] }[]).find((p) => p.id === r.relationPropId)?.related;
    const target = rel?.find((p) => p.id === r.targetPropId);
    if (typeof r.fn !== "string" || !Object.hasOwn(CALC_LABEL, rollupFn(r.fn))) throw new AppError("VALIDATION", "That isn't a calculation a rollup can do.");
    if (target && !rollupFnsFor(target).includes(rollupFn(r.fn))) throw new AppError("VALIDATION", `${target.name} can't be calculated as ${CALC_LABEL[r.fn].toLowerCase()}. Pick one of: ${rollupFnsFor(target).filter((f) => f !== "show_original" && f !== "show_unique").map((f) => CALC_LABEL[f].toLowerCase()).join(", ")}.`);
  }
  return parseConfig(type, c);
}

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** C1: a rollup, or a formula reading through a relation, needs Can view on every table it reads from. */
async function requireCrossTargets(user: CurrentUser, candidate: Parameters<typeof findCrossCycle>[1]["prop"], props: Prop[], storedTarget?: string) {
  // A newly picked rollup target must be a column of the related table. One saved earlier, or since deleted, is left alone.
  const rollup = candidate.type === "rollup" ? (candidate.config as PropConfig | undefined)?.rollup : undefined;
  if (rollup && rollup.targetPropId !== storedTarget && z.uuid().safeParse(rollup.targetPropId).success) {
    const related = (props as (Prop & { related?: Prop[] })[]).find((p) => p.id === rollup.relationPropId)?.related;
    // A column that exists but isn't the related table's, in any organisation: separated, another's would look like a deleted one.
    if (!related?.some((p) => p.id === rollup.targetPropId) && (await crossOrg(db, (q) => q.select({ id: databaseProps.id }).from(databaseProps).where(eq(databaseProps.id, rollup.targetPropId)))).length)
      throw new AppError("VALIDATION", "That column no longer exists.");
  }
  for (const relId of crossRels(candidate as unknown as Parameters<typeof crossRels>[0], props)) {
    const rel = props.find((p) => p.id === relId);
    if (rel?.config?.links) continue; // 7.2.5: a relation that links any object reads no table's rows
    const target = rel?.config?.relation?.databaseId;
    if (!target) throw new AppError("VALIDATION", "Pick a relation for this property first.");
    await requirePage(user, target, "view");
  }
}

async function assertNoCrossCycle(tx: DbTx, user: CurrentUser, databaseId: string, candidate: Parameters<typeof findCrossCycle>[1]["prop"]) {
  if (candidate.type !== "formula" && candidate.type !== "rollup") return;
  const tables = await reachableProps(tx, databaseId, [candidate]);
  const path = findCrossCycle(tables, { tableId: databaseId, prop: candidate });
  if (!path) {
    // TB-6 (3) and TB-7 (8): a chain of more than 10 steps is refused.
    if (crossDepth(tables, { tableId: databaseId, prop: candidate }) > 10) throw new AppError("VALIDATION", `This ${candidate.type} depends on too many other formulas and rollups. Shorten the chain.`);
    return;
  }
  const ids = [...new Set(path.map((k) => k.split("/")[0]))];
  const rows = ids.length ? await tx.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, ids)) : [];
  // A table the person can't open names neither itself nor its columns.
  const open = await openPageIds(user, ids);
  const names = new Map(rows.filter((r) => open.has(r.id)).map((r) => [r.id, r.title]));
  throw new AppError("VALIDATION", crossCycleMessage(tables, path, names, databaseId, candidate, new Set(ids.filter((id) => !open.has(id)))));
}

async function syncRelationPartner(
  tx: DbTx,
  user: CurrentUser,
  database: { id: string; title: string },
  propId: string,
  prevCfg: PropConfig["relation"],
  nextCfg: PropConfig["relation"],
  selfName = "",
): Promise<PropConfig["relation"]> {
  if (!nextCfg) return undefined;
  const { pairedName, pairedLimit, ...cfg } = nextCfg;
  nextCfg = cfg; // pairedName and pairedLimit only shape the other side; they aren't stored here
  // TB-5 (9): the related table is fixed once chosen; to change it, delete both sides and make a new relation.
  if (prevCfg?.databaseId && prevCfg.databaseId !== nextCfg.databaseId) throw new AppError("VALIDATION", "A relation can't point at another table. Delete both sides and make a new relation.");
  await requirePage(user, nextCfg.databaseId, "view");
  // Sentinel "auto" from PropEditor creates a paired column on the target table.
  if (nextCfg.pairedPropId === "auto") {
    // TB-5 (1): the other table gets a field too, so full access on both.
    await requirePage(user, database.id, "full");
    requireUnlockedSchema(await requirePage(user, nextCfg.databaseId, "full"));
    const partnerId = crypto.randomUUID();
    const sibs = await tx.select({ p: databaseProps.position, n: databaseProps.name }).from(databaseProps).where(eq(databaseProps.databasePageId, nextCfg.databaseId)).orderBy(sql`${databaseProps.position} collate "C" desc`);
    const taken = new Set(sibs.map((x) => x.n.toLowerCase()));
    const base = pairedName?.trim() || database.title || "Related";
    let name = base;
    for (let i = 2; taken.has(name.toLowerCase()) || (nextCfg.databaseId === database.id && name.toLowerCase() === selfName.toLowerCase()); i++) name = `${base.slice(0, 55)} ${i}`;
    await tx.insert(databaseProps).values({
      id: partnerId,
      databasePageId: nextCfg.databaseId,
      name,
      type: "relation",
      options: [],
      config: { relation: { databaseId: database.id, pairedPropId: propId, limit: pairedLimit ?? null } },
      position: generateKeyBetween(sibs[0]?.p ?? null, null),
    });
    return { ...nextCfg, pairedPropId: partnerId };
  }
  const partnerId = nextCfg.pairedPropId;
  const [partner] = partnerId ? await tx.select().from(databaseProps).where(eq(databaseProps.id, partnerId)) : [];
  // The other side must be a relation column of the related table, or a crafted id could rewrite any column anywhere.
  if (partnerId && (!partner || partner.type !== "relation" || partner.databasePageId !== nextCfg.databaseId)) throw new AppError("VALIDATION", "That paired column isn't in the related table.");
  if (prevCfg?.pairedPropId && prevCfg.pairedPropId !== nextCfg.pairedPropId) {
    const [old] = await tx.select().from(databaseProps).where(eq(databaseProps.id, prevCfg.pairedPropId));
    if (old?.type === "relation") {
      const pc = (old.config ?? {}) as PropConfig;
      if (pc.relation) await tx.update(databaseProps).set({ config: { ...pc, relation: { ...pc.relation, pairedPropId: null } } }).where(eq(databaseProps.id, old.id));
    }
  }
  // Edit relation: the other side's name and "Allow several" change from this panel too.
  if (partner?.type === "relation" && (pairedName !== undefined || pairedLimit !== undefined)) {
    await requirePage(user, partner.databasePageId, "full");
    const pc = (partner.config ?? {}) as PropConfig;
    const set: Partial<typeof databaseProps.$inferInsert> = {};
    if (pairedName?.trim() && pairedName.trim() !== partner.name) {
      const clash = await tx.select({ id: databaseProps.id }).from(databaseProps).where(and(eq(databaseProps.databasePageId, partner.databasePageId), sql`lower(${databaseProps.name}) = ${pairedName.trim().toLowerCase()}`, sql`${databaseProps.id} <> ${partner.id}`));
      if (clash.length) throw new AppError("VALIDATION", `A property named "${pairedName.trim()}" already exists in that table.`);
      set.name = pairedName.trim();
    }
    if (pairedLimit !== undefined && pc.relation && (pc.relation.limit ?? null) !== pairedLimit) {
      set.config = { ...pc, relation: { ...pc.relation, limit: pairedLimit } };
    }
    if (Object.keys(set).length) await tx.update(databaseProps).set(set).where(eq(databaseProps.id, partner.id));
    if (set.config && pairedLimit === 1) await shrinkToOneLink(tx, user, { id: partner.id, databasePageId: partner.databasePageId }, { id: propId, databasePageId: database.id });
    await tableNotify(tx, partner.databasePageId);
  }
  // This side switched to "one row": keep each row's first link.
  if (nextCfg.limit === 1 && prevCfg && prevCfg.limit !== 1) {
    await shrinkToOneLink(tx, user, { id: propId, databasePageId: database.id }, partner ? { id: partner.id, databasePageId: partner.databasePageId } : null);
  }
  return nextCfg;
}

/** Saved templates for the "Table ▸" menu. A read, so it doesn't refresh anything. */
export async function listDbTemplates() {
  const user = await getCurrentUser();
  if (isClient(user)) return []; // 7.6: workspace templates are staff content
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
      const id = uuid.parse(v.template);
      const saved = (await workspaceTemplates(user.workspaceId)).tables.find((x) => x.id === id);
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
    const id = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      if (v.parentId) home = await homeUnder(tx, v.parentId, home);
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
      await tx.insert(databaseProps).values(props.map((p, i) => ({ id: p.id, databasePageId: page.id, name: p.name, type: p.type, options: p.options, config: p.config, description: p.description, hiddenFrom: p.hiddenFrom ?? [], position: keys[i] })));
      if (t.views.length) {
        const viewKeys = generateNKeysBetween(null, null, t.views.length);
        await tx.insert(databaseViews).values(
          t.views.map((view, i) => ({ databasePageId: page.id, name: view.name, spec: readViewSpec({ ...defaultSpec(view.spec.type), ...view.spec }, props) as Record<string, unknown>, position: viewKeys[i], createdBy: user.id })),
        );
      }
      if (t.rows.length) {
        const rowKeys = generateNKeysBetween(null, null, t.rows.length);
        // R34-6: rows that brought files from the template get their own rows for them.
        const ids = t.rows.map(() => crypto.randomUUID());
        const named = new Map<string, string>();
        t.rows.forEach((r, i) => r.files?.forEach((file) => named.set(file, ids[i])));
        const own = await copyFileRows(tx, user.id, user.workspaceId, [], new Map(), named);
        await tx.insert(pages).values(t.rows.map((r, i) => ({ id: ids[i], workspaceId: user.workspaceId, ...home, parentId: page.id, title: r.title, props: relinkValue(r.props, own.map), position: rowKeys[i], rowNumber: i + 1, createdBy: user.id, ...touch(user) })));
        await own.add();
        await recompute(tx, { id: page.id, workspaceId: user.workspaceId }, null);
      }
      if (v.template === "salary") {
        // 3C: paired "Payroll months" table rolling up each month's salary rows.
        const pmPos = generateKeyBetween(position, null);
        const [pm] = await tx
          .insert(pages)
          .values({
            workspaceId: user.workspaceId,
            ...home,
            parentId: v.parentId ?? null,
            kind: "database",
            title: PAYROLL_MONTHS_META.title,
            iconEmoji: PAYROLL_MONTHS_META.icon,
            position: pmPos,
            createdBy: user.id,
            accessRestricted: true,
            props: { note: PAYROLL_MONTHS_META.note },
            ...touch(user),
          })
          .returning({ id: pages.id });
        await tx.insert(pageShares).values({ pageId: pm.id, userId: user.id, level: "full", createdBy: user.id });

        const salRelId = crypto.randomUUID();
        const pmLinesId = crypto.randomUUID();
        const lastSalPos = keys[keys.length - 1] ?? null;
        await tx.insert(databaseProps).values({
          id: salRelId,
          databasePageId: page.id,
          name: "Payroll month",
          type: "relation",
          options: [],
          config: { relation: { databaseId: pm.id, pairedPropId: pmLinesId, limit: 1 } },
          position: generateKeyBetween(lastSalPos, null),
        });

        const byName = (n: string) => props.find((p) => p.name === n)?.id ?? "";
        const grossId = crypto.randomUUID();
        const netId = crypto.randomUUID();
        const pfId = crypto.randomUUID();
        const empPfId = crypto.randomUUID();
        const tdsId = crypto.randomUUID();
        const totalCostId = crypto.randomUUID();
        const pmRawProps = compileAll([
          { id: crypto.randomUUID(), name: "Month", type: "title" as const, options: [], config: {}, description: null },
          { id: pmLinesId, name: "Lines", type: "relation" as const, options: [], config: { relation: { databaseId: page.id, pairedPropId: salRelId, limit: null } }, description: null },
          { id: crypto.randomUUID(), name: "Status", type: "status" as const, options: PAYROLL_MONTHS_META.statusOptions, config: {}, description: null },
          { id: crypto.randomUUID(), name: "Headcount", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("Name"), fn: "count_all" as const } }, description: null },
          { id: grossId, name: "Total gross", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("Gross"), fn: "sum" as const, format: PAYROLL_MONTHS_META.inr } }, description: null },
          { id: netId, name: "Total net", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("Net pay"), fn: "sum" as const, format: PAYROLL_MONTHS_META.inr } }, description: null },
          { id: pfId, name: "Total PF", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("PF"), fn: "sum" as const, format: PAYROLL_MONTHS_META.inr } }, description: null },
          { id: empPfId, name: "Total employer PF", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("Employer PF"), fn: "sum" as const, format: PAYROLL_MONTHS_META.inr } }, description: null },
          { id: tdsId, name: "Total TDS", type: "rollup" as const, options: [], config: { rollup: { relationPropId: pmLinesId, targetPropId: byName("TDS"), fn: "sum" as const, format: PAYROLL_MONTHS_META.inr } }, description: null },
          { id: totalCostId, name: "Total cost", type: "formula" as const, options: [], config: { formula: { text: 'prop("Total gross") + prop("Total employer PF")', format: PAYROLL_MONTHS_META.inr } }, description: null },
        ]);
        const pmKeys = generateNKeysBetween(null, null, pmRawProps.length);
        await tx.insert(databaseProps).values(pmRawProps.map((p, i) => ({ id: p.id, databasePageId: pm.id, name: p.name, type: p.type, options: p.options, config: parseConfig(p.type, p.config), description: p.description, position: pmKeys[i] })));
      }
      return page.id;
    });
    await followAsCreator(user, id);
    return id;
  });
}

/** New empty row at the bottom. Returns its id. */
export async function addRow(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const id = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      // Read under the lock, so rows added at once don't get the same place.
      const position = generateKeyBetween(await lastSiblingPosition(database, database.id, tx), null);
      const [rowNumber] = await nextRowNumbers(tx, database.id, 1);
      const [row] = await tx
        .insert(pages)
        .values({ workspaceId: user.workspaceId, ...(await homeUnder(tx, database.id, database)), parentId: database.id, title: "", props: {}, position, rowNumber, createdBy: user.id, ...touch(user) })
        .returning({ id: pages.id });
      await recompute(tx, database, [row.id]);
      return row.id;
    });
    await followAsCreator(user, id);
    return id;
  });
}

/**
 * Sets one cell. Null clears it. Only this cell changes, so two people editing other cells don't collide.
 * Returns the row's recomputed formula results.
 */
/** `inView`: the caller is an open view that loads its rows again itself, so the app around it isn't rendered again. */
export async function setCell(rowId: string, propId: string, value: unknown, inView?: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database, row } = await propForCell(user, rowId, propId);
    let clean: unknown;
    // Verification, approval, signature and vote are stamped with, and limited to, the person writing them (server/more-types.ts).
    const bound = ACTOR_TYPES.has(prop.type) ? bindActor(user, prop, (row.props as Record<string, unknown> | null)?.[prop.id], value) : { value };
    try {
      clean = cleanValue(prop, bound.value);
    } catch (e) {
      throw new AppError("VALIDATION", ownSentence(e));
    }
    clean = await withoutOutsiders(user.workspaceId, prop.type, clean);
    const rows = await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      await sameTypes(tx, [prop]);
      if (bound.audit) await tx.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: row.id, action: bound.audit.action, detail: { propId: prop.id, prop: prop.name, ...bound.audit.detail } });
      await tx
        .update(pages)
        .set({
          props: clean === null ? sql`coalesce(${pages.props}, '{}'::jsonb) - ${prop.id}::text` : sql`coalesce(${pages.props}, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, ${JSON.stringify(clean)}::jsonb)`,
          ...touch(user),
        })
        .where(eq(pages.id, row.id));
      return recompute(tx, database, [row.id], [prop.id]);
    });
    (await import("./analytics")).recordEdit(user.id, row.id); // 7.4: a property edit, counted once per 5-minute stretch
    return { rows: await onlyViewable(user, rows), local: inView === true };
  }, inView !== true);
}

/** New column at the end. A formula column's config carries at least its text; it is compiled here and backfilled. */
export async function addProp(databaseId: string, input: { name: string; type: Prop["type"]; config?: PropConfig; description?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ name: propName, type: propType.exclude(["title"]), config: z.record(z.string(), z.unknown()).optional(), description: descriptionSchema.optional() }).parse(input);
    const database = await requireDatabase(user, databaseId);
    requireUnlockedSchema(database);
    const target = (v.config as PropConfig | undefined)?.relation?.databaseId;
    return changeColumns([database.id, ...(v.type === "relation" && target ? [target] : [])], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      // A relation to the same table adds its other side here too.
      const paired = v.type === "relation" && target && (v.config as PropConfig | undefined)?.relation?.pairedPropId;
      await requireColumnRoom(tx, database.id, paired && target === database.id ? 2 : 1);
      if (paired && target !== database.id) await requireColumnRoom(tx, target);
      const existing = await loadProps(tx, database.id);
      const id = crypto.randomUUID();
      let config = compiledConfig(v.type, v.config as PropConfig | undefined, [...existing, { id, name: v.name, type: v.type, config: {} }], id);
      await refuseHiddenReads(user, v.type, config as Record<string, unknown>);
      if (v.type === "relation" && config.relation) {
        const partner = await syncRelationPartner(tx, user, database, id, undefined, config.relation, v.name);
        config = { ...config, relation: partner };
      }
      const candidate = { id, name: v.name, type: v.type, options: defaultOptions(v.type), config, description: v.description ?? null } as Parameters<typeof findCrossCycle>[1]["prop"];
      await requireCrossTargets(user, candidate, existing);
      await assertNoCrossCycle(tx, user, database.id, candidate);
      const last = existing.length ? (await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, database.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1))[0]?.p : null;
      await tx.insert(databaseProps).values({ id, databasePageId: database.id, name: v.name, type: v.type, options: defaultOptions(v.type), config, description: v.description ?? null, position: generateKeyBetween(last ?? null, null) });
      // Calendar, timeline and workload views that never chose a date column keep the one they show now, not the new one.
      for (const view of await tx.select({ id: databaseViews.id, spec: databaseViews.spec }).from(databaseViews).where(eq(databaseViews.databasePageId, database.id))) {
        const before = readViewSpec(view.spec, existing);
        const pinned = pinViewDates(before, existing);
        const key = before.type as "calendar" | "timeline" | "workload"; // the only types pinViewDates changes
        if (pinned !== before) await tx.update(databaseViews).set({ spec: { ...view.spec, [key]: pinned[key] } }).where(eq(databaseViews.id, view.id));
      }
      if (v.type === "formula" || v.type === "rollup") await recomputeColumns(tx, database, [id]);
      return id;
    });
  });
}

/**
 * Renames a column, replaces its options, or changes its config or description. Removing an option clears it
 * from every row. A changed formula is recompiled (a cycle is refused with its path) and backfilled.
 */
export async function updateProp(propId: string, patch: { name?: string; options?: Prop["options"]; config?: PropConfig; description?: string | null; icon?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ icon: z.string().refine(isIconEmojiValue, "Pick an emoji or an icon.").nullable().optional(), name: propName.optional(), options: options.optional(), config: z.record(z.string(), z.unknown()).optional(), description: descriptionSchema.optional() }).parse(patch);
    const { prop, database } = await requireProp(user, propId);
    const replace = new Map((v.options ?? []).flatMap((o) => (o.replaceWith === undefined ? [] : [[o.id, o.replaceWith] as const])));
    if (replace.size) v.options = v.options!.filter((o) => !replace.has(o.id));
    const optionsChanged = v.options !== undefined && JSON.stringify(v.options) !== JSON.stringify(prop.options);
    if (v.name !== undefined || v.config !== undefined || v.description !== undefined || v.icon !== undefined || optionsChanged) requireUnlockedSchema(database);
    await changeColumns([database.id], user.workspaceId, (tx) => keepTitlesSafe(tx, user.workspaceId, async () => {
      await lockRows(tx, user.workspaceId);
      const all = await loadProps(tx, database.id);
      const set: Partial<typeof databaseProps.$inferInsert> = {};
      if (v.name !== undefined) set.name = v.name;
      if (v.options !== undefined) set.options = v.options = await stampOptions(tx, database.workspaceId, user.id, prop.type, prop.options, v.options);
      if (v.description !== undefined) set.description = v.description;
      if (v.config !== undefined) {
        const others = all.map((p) => (p.id === prop.id ? { ...p, name: v.name ?? p.name } : p));
        let nextCfg = compiledConfig(prop.type, v.config as PropConfig, others, prop.id);
        await refuseHiddenReads(user, prop.type, nextCfg as Record<string, unknown>);
        // L1: the sub-items / dependencies markers aren't in the editor's config; keep them.
        const was = (prop.config as PropConfig)?.relation;
        if (nextCfg.relation && was && nextCfg.relation.databaseId === was.databaseId && (was.parentItem || was.blockedBy)) nextCfg = { ...nextCfg, relation: { ...nextCfg.relation, ...(was.parentItem ? { parentItem: true } : {}), ...(was.blockedBy ? { blockedBy: true } : {}) } };
        if (prop.type === "relation") {
          const partner = await syncRelationPartner(tx, user, database, prop.id, (prop.config as PropConfig)?.relation, nextCfg.relation, v.name ?? prop.name);
          nextCfg = partner ? { ...nextCfg, relation: partner } : nextCfg;
          // TB-5 (2): a new relation still named "Relation" takes the other table's name.
          if (v.name === undefined && !(prop.config as PropConfig)?.relation?.databaseId && nextCfg.relation?.databaseId && /^Relation( \d+)?$/.test(prop.name)) {
            const [t] = await tx.select({ title: pages.title }).from(pages).where(eq(pages.id, nextCfg.relation.databaseId));
            const taken = new Set(all.filter((p) => p.id !== prop.id && p.id !== nextCfg.relation?.pairedPropId).map((p) => p.name.toLowerCase()));
            let nm = (t?.title || "Related").slice(0, 55);
            const base = nm;
            for (let i = 2; taken.has(nm.toLowerCase()); i++) nm = `${base} ${i}`;
            set.name = nm;
          }
        }
        if (prop.config?.title) nextCfg = { ...nextCfg, title: prop.config.title }; // the property editor doesn't carry the title settings
        const candidate = { ...prop, name: v.name ?? prop.name, config: nextCfg } as Parameters<typeof findCrossCycle>[1]["prop"];
        await requireCrossTargets(user, candidate, all, (prop.config as PropConfig)?.rollup?.targetPropId);
        await assertNoCrossCycle(tx, user, database.id, candidate);
        set.config = nextCfg;
      }
      // The label icon rides in config but isn't part of the property editor's config: keep it, or set / clear it.
      const icon = v.icon === undefined ? prop.config?.icon : (v.icon ?? undefined);
      if (v.icon !== undefined || set.config) {
        const { icon: _drop, ...rest } = (set.config ?? prop.config ?? {}) as PropConfig;
        set.config = (icon ? { ...rest, icon } : rest) as PropConfig;
      }
      if (Object.keys(set).length) await tx.update(databaseProps).set(set).where(eq(databaseProps.id, prop.id));
      // Search holds option names: the rows of a renamed one are touched, and the search loop reads them again (R35-12).
      const renamed = (v.options ?? []).filter((o) => prop.options.some((was) => was.id === o.id && was.name !== o.name)).map((o) => o.id);
      if (renamed.length)
        await tx.execute(sql`update pages set updated_at = now() where parent_id = ${database.id} and deleted_at is null
          and (${sql.join(renamed.map((id) => sql`jsonb_exists(case jsonb_typeof(props->${prop.id}::text) when 'array' then props->${prop.id}::text else jsonb_build_array(props->${prop.id}::text) end, ${id})`), sql` or `)})`);
      // TB-7 edge case: a renamed field rewrites the text of every formula that reads it, here or through a relation.
      if (set.name !== undefined && set.name !== prop.name)
        for (const p of await formulasMentioning(tx, prop.id)) {
          if (!p.config.formula?.ast) continue;
          const mine = await loadProps(tx, p.databasePageId);
          await tx.update(databaseProps).set({ config: { ...p.config, formula: { ...p.config.formula, text: renderFormula(p.config.formula.ast, mine, relatedOf(mine)) } } }).where(eq(databaseProps.id, p.id));
          await tableNotify(tx, p.databasePageId);
        }
      await tableNotify(tx, database.id); // 7.2.15: renames and option edits show on every open screen
      if (set.config) await recomputeColumns(tx, database, [prop.id]);
      if (!v.options) return;
      const kept = new Set(v.options.map((o) => o.id));
      const gone = prop.options.filter((o) => !kept.has(o.id)).map((o) => o.id);
      if (!gone.length) return;
      const rows = await tx.select({ id: pages.id, props: pages.props }).from(pages).where(eq(pages.parentId, database.id));
      const changed: string[] = [];
      for (const r of rows) {
        const cur = r.props?.[prop.id];
        if (cur === undefined) continue;
        const stays = (x: unknown) => (kept.has(x as string) ? x : kept.has(replace.get(x as string) ?? "") ? replace.get(x as string) : null);
        const next = Array.isArray(cur) ? [...new Set(cur.map(stays).filter((x) => x !== null))] : stays(cur);
        if (JSON.stringify(next) === JSON.stringify(cur)) continue;
        const props = { ...r.props };
        if (next === null || (Array.isArray(next) && !next.length)) delete props[prop.id];
        else props[prop.id] = next;
        await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
        changed.push(r.id);
      }
      await recompute(tx, database, changed, [prop.id]);
    }));
  });
}

/** The workspace's saved options (every Select, Multi-select and Status option made in any table) with creators' names. A read. */
export async function optionLibrary() {
  return run(async () => readLibrary(await getCurrentUser()), false);
}

/** Copies a column (name "<name> copy", unique) beside the original, with its icon, options and values (not relations). Returns the new id. */
export async function duplicateProp(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    if (prop.type === "title" || prop.config?.title) throw new AppError("VALIDATION", "The title column can't be duplicated.");
    const all = await loadProps(db, database.id);
    const id = crypto.randomUUID();
    const config = prop.type === "relation" || prop.type === "formula" || prop.type === "rollup" ? parseConfig(prop.type, prop.config) : prop.config;
    await changeColumns([database.id], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      await requireColumnRoom(tx, database.id);
      const last = (await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, database.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1))[0]?.p;
      await tx.insert(databaseProps).values({ id, databasePageId: database.id, name: uniquePropName(`${prop.name} copy`, all.map((p) => p.name)), type: prop.type, options: prop.options, config: config as PropConfig, description: prop.description, hiddenFrom: prop.hiddenFrom, position: generateKeyBetween(last ?? null, null) });
      if (prop.type !== "relation" && REGISTRY[prop.type].editable) {
        await tx.execute(sql`update pages set props = props || jsonb_build_object(${id}::text, props->${prop.id}::text) where parent_id = ${database.id} and props ? ${prop.id}::text`);
      }
      await tableNotify(tx, database.id);
      if (prop.type === "formula" || prop.type === "rollup") await recomputeColumns(tx, database, [id]);
    });
    return id;
  });
}

const isComputed = (type: Prop["type"]) => type === "formula" || type === "rollup";
const peopleOf = (workspaceId: string) => db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true)));

/** What a delete or a change to `to` would do: the dependants (TB-13) and, for a change of type, the values it would leave empty. */
async function previewOf(user: CurrentUser, prop: Prop & { config: PropConfig }, database: { id: string }, to?: Prop["type"]) {
  const impact = await propImpactFor(user, prop, database);
  if (!to || to === prop.type || to === "title" || to === "relation" || prop.type === "title") return impact;
  const cell = sql`${sql.raw(isComputed(prop.type) ? "computed" : "props")}->${prop.id}::text`;
  const values = [...(await db.execute<{ v: unknown }>(sql`select ${cell} as v from pages where parent_id = ${database.id} and deleted_at is null order by id`))].map((r) => r.v ?? null);
  const out = convertColumn(prop, to, values, { people: to === "person" ? await peopleOf(user.workspaceId) : [] }).values;
  const lost = values.filter((v, i) => v !== null && v !== "" && !(Array.isArray(v) && !v.length) && !(v && typeof v === "object" && "error" in v) && (out[i] === null || out[i] === undefined)).length;
  return lost ? { ...impact, lost } : impact;
}

/** Changes a column's type and converts every row's value (see convertColumn). Dependents (TB-13) need `confirmed`. */
export async function changePropType(propId: string, type: Prop["type"], confirmed: boolean | string = false) {
  return run(async () => {
    const user = await getCurrentUser();
    const to = propType.parse(type);
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    if (prop.type === to) return;
    if (prop.type === "relation" || to === "relation") throw new AppError("VALIDATION", "A relation can't change type. Delete both sides and make a new one.");
    const primary = primaryOf(await getProps(database.id));
    if (primary?.id === prop.id) return changePrimaryType(user, prop, database, to === "title" ? "text" : to, confirmed);
    if (to === "title") throw new AppError("VALIDATION", "Use Set as title column to make this column the title.");
    requireImpactConfirmed(await previewOf(user, prop, database, to), confirmed);
    // A formula's or rollup's results are in `computed`; they become its values (TB-13 "Convert formula to value").
    const computed = isComputed(prop.type);
    const cell = sql`${sql.raw(computed ? "computed" : "props")}->${prop.id}::text`;
    const people = to === "person" ? await peopleOf(user.workspaceId) : [];
    const before = { auto: false, label: `Before changing "${prop.name}"`, field: { id: prop.id, name: prop.name } };
    await settleTable(database.id); // an earlier change to this table finishes first
    const read = async (q: Parameters<typeof loadProps>[0]) =>
      [...(await q.execute<{ id: string; v: unknown }>(sql`select id, ${cell} as v from pages where parent_id = ${database.id}`))];
    // A big table is read, and its version committed, before anyone has to wait for the lock; its values are written in pieces.
    const early = (await isBigTable(db, database.id))
      ? await db.transaction(async (tx) => ({ version: await saveVersion(tx, database, user.id, before), rows: await read(tx) }), { isolationLevel: "repeatable read" })
      : null;
    // 7.6 AC-25: a formula hidden because of what it reads stays hidden once its results are plain values.
    const stillHidden = computed ? (await Promise.all(AUDIENCES.map(async (a) => ((await hiddenForAudience(a, user.workspaceId, database.id)).has(prop.id) ? a : null)))).filter((a) => a !== null) : [];
    const hiddenFrom = [...new Set([...(prop.hiddenFrom ?? []), ...stillHidden])].sort();
    await changeColumns([database.id], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      if (!early) await saveVersion(tx, database, user.id, before);
      // What changed since the early read, asked for in one statement. The version gets those cells too.
      let rows = early?.rows ?? (await read(tx));
      if (early) {
        await addLateCells(tx, early.version, database.id, prop.id);
        const changed = await tx.execute<{ id: string; v: unknown }>(sql`
          select p.id, p.${cell} as v from pages p
          left join jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as x(id uuid, v jsonb) on x.id = p.id
          where p.parent_id = ${database.id} and coalesce(p.${cell}, 'null') is distinct from coalesce(x.v, 'null')`);
        if (changed.length) {
          const now = new Map(rows.map((r) => [r.id, r.v]));
          for (const c of changed) now.set(c.id, c.v);
          rows = [...now].map(([id, v]) => ({ id, v }));
        }
      }
      // The results move to where values live, so the rewrite (now or in pieces) finds them.
      if (computed)
        await tx.execute(sql`update pages set props = coalesce(props, '{}'::jsonb) || jsonb_build_object(${prop.id}::text, computed->${prop.id}::text), computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
      const out = convertColumn(prop, to, rows.map((r) => r.v ?? null), { people });
      // The old type's settings don't carry over (a number format stays useful for a formula, nothing else does).
      const keep = prop.config.icon ? { icon: prop.config.icon } : {};
      const config: PropConfig = to === "formula" && prop.config.number ? { ...keep, formula: { text: "", ast: null, deps: [], type: "empty", volatile: false, error: null, format: prop.config.number } } : keep;
      await keepFilterType(tx, database.id, prop.id, prop.type, to);
      await tx.update(databaseProps).set({ type: to, options: out.options, config, hiddenFrom }).where(eq(databaseProps.id, prop.id));
      const pairs = new Map(rows.flatMap((r, i) => (r.v == null ? [] : [[JSON.stringify(r.v), [r.v, out.values[i]] as [unknown, unknown]] as const])));
      const work = { kind: "retype" as const, prop: prop.id, to, pairs: [...pairs.values()], version: before.label };
      if (early) await addWork(tx, database, work);
      else if (rows.length) {
        await writeRetyped(tx, database, work, rows.map((r) => r.id));
        await recompute(tx, database, null, [prop.id]);
      }
    });
  });
}

type TitleSnapshot = { type: Prop["type"]; options: Prop["options"]; config: PropConfig; rows: { id: string; title: string; value: unknown }[] };

/** Changes the title column's type in place (src/lib/title.ts): the names convert like any column's values; a Text target makes it the plain title column. Returns what undoes it. */
async function changePrimaryType(user: CurrentUser, prop: Prop & { config: PropConfig }, database: Awaited<ReturnType<typeof requireDatabase>>, to: Prop["type"], confirmed: boolean | string) {
  if (!canBeTitle(to)) throw new AppError("VALIDATION", "The title column can be Text, Number, Date, Select, Email, URL, Phone, ID, Formula, Created time or Person.");
  if (prop.type !== "title") requireImpactConfirmed(await previewOf(user, prop, database, to), confirmed);
  const people = to === "person" ? await peopleOf(user.workspaceId) : [];
  return changeColumns([database.id], user.workspaceId, (tx) => keepTitlesSafe(tx, user.workspaceId, async () => {
    await lockRows(tx, user.workspaceId);
    const rows = await tx.select({ id: pages.id, title: pages.title, props: pages.props, computed: pages.computed }).from(pages).where(eq(pages.parentId, database.id)).for("update");
    const stored = (r: (typeof rows)[number]) => (isComputed(prop.type) ? r.computed?.[prop.id] : r.props?.[prop.id]) ?? null;
    const undo: TitleSnapshot = { type: prop.type, options: prop.options, config: prop.config, rows: rows.map((r) => ({ id: r.id, title: r.title, value: prop.type === "title" ? null : (r.props?.[prop.id] ?? null) })) };
    const settings = prop.config?.title ?? {};
    let type: Prop["type"] = to;
    let out: { options: Prop["options"]; values: unknown[] };
    if (to === "text") {
      type = "title"; // a Text title is the page's own name
      out = { options: [], values: rows.map(() => null) };
    } else out = convertColumn(prop.type === "title" ? ({ ...prop, type: "text" } as never) : prop, to, rows.map((r) => (prop.type === "title" ? r.title || null : stored(r))), { people });
    const config: PropConfig = type === "title" ? (Object.keys(settings).length ? { title: settings } : {}) : { title: settings };
    await keepFilterType(tx, database.id, prop.id, prop.type, type);
    await tx.update(databaseProps).set({ type, options: out.options, config }).where(eq(databaseProps.id, prop.id));
    for (const [i, r] of rows.entries()) {
      const props = { ...r.props };
      if (out.values[i] === null || out.values[i] === undefined) delete props[prop.id];
      else props[prop.id] = out.values[i];
      await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
    }
    await tx.execute(sql`update pages set computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
    await recompute(tx, database, null, [prop.id]);
    return { undo };
  }));
}

/** Puts the title column back as a snapshot from changePropType's `undo` left it (names, values, type, settings). */
export async function restoreTitleColumn(propId: string, snapshot: TitleSnapshot) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ type: propType, options, config: z.record(z.string(), z.unknown()), rows: z.array(z.object({ id: uuid, title: z.string().max(500), value: z.unknown() })).max(50_000) })
      .parse(snapshot);
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    const settings = z.object({ title: titleConfigSchema.optional() }).parse(v.config).title;
    const config = { ...parseConfig(v.type, v.config), ...(settings ? { title: settings } : {}) } as PropConfig;
    await changeColumns([database.id], user.workspaceId, (tx) => keepTitlesSafe(tx, user.workspaceId, async () => {
      await lockRows(tx, user.workspaceId);
      await keepFilterType(tx, database.id, prop.id, prop.type, v.type);
      await tx.update(databaseProps).set({ type: v.type, options: v.options, config }).where(eq(databaseProps.id, prop.id));
      for (const r of v.rows) {
        const [row] = await tx.select({ props: pages.props }).from(pages).where(and(eq(pages.id, r.id), eq(pages.parentId, database.id))).for("update");
        if (!row) continue;
        const props = { ...row.props };
        if (r.value === null || r.value === undefined) delete props[prop.id];
        else props[prop.id] = r.value;
        await tx.update(pages).set({ title: r.title, props }).where(eq(pages.id, r.id));
      }
      await tx.execute(sql`update pages set computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
      await recompute(tx, database, null, [prop.id]);
    }));
  });
}

/** Makes another column the title column (Airtable's primary field); the old title becomes a normal Text column with its values. */
export async function setTitleColumn(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    const all = await getProps(database.id);
    const plan = planSwap(all, prop.id);
    if ("error" in plan) throw new AppError("VALIDATION", plan.error);
    const old = all.find((p) => p.id === plan.oldId)!;
    const next = swapColumns(plan, old, prop);
    await changeColumns([database.id], user.workspaceId, (tx) => keepTitlesSafe(tx, user.workspaceId, async () => {
      await lockRows(tx, user.workspaceId);
      const rows = await tx.select({ id: pages.id, title: pages.title, props: pages.props }).from(pages).where(eq(pages.parentId, database.id)).for("update");
      await keepFilterType(tx, database.id, old.id, old.type, next.old.type);
      await keepFilterType(tx, database.id, prop.id, prop.type, next.target.type);
      await tx.update(databaseProps).set({ type: next.old.type, config: next.old.config, options: next.old.type === "text" ? [] : old.options }).where(eq(databaseProps.id, old.id));
      await tx.update(databaseProps).set({ type: next.target.type, config: next.target.config, options: next.target.type === "title" ? [] : prop.options }).where(eq(databaseProps.id, prop.id));
      for (const r of rows) {
        const out = swapRow(plan, { title: r.title, props: r.props ?? {} });
        await tx.update(pages).set({ title: out.title, props: out.props }).where(eq(pages.id, r.id));
      }
      await tx.execute(sql`update pages set computed = computed - ${old.id}::text - ${prop.id}::text where parent_id = ${database.id}`);
      await recompute(tx, database, null, [old.id, prop.id]);
    }));
  });
}

const titleSettingsInput = z.object({ template: z.string().max(500).nullable(), settings: titleConfigSchema.omit({ template: true }) });

/**
 * Saves the table's title settings (src/lib/title.ts) on its primary column and rewrites every row's title.
 * `template` holds column ids in braces (null: the title comes from the primary column alone). Starting a template
 * on a plain title column keeps the typed names in a new Text column first.
 */
export async function updateTitleSettings(databaseId: string, input: { template: string | null; settings: Omit<TitleConfig, "template"> }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = titleSettingsInput.parse(input);
    const database = await requireDatabase(user, databaseId);
    requireUnlockedSchema(database);
    const all = await getProps(database.id);
    const primary = primaryOf(all);
    if (!primary) throw new AppError("VALIDATION", "This table has no title column.");
    const template = v.template?.trim() ? v.template : null;
    if (template) {
      // 7.6 AC-25: a title is read by everyone, so it can't be made of a column hidden from the person saving it.
      const hidden = await hiddenPropIds(user, database.id);
      for (const x of parseTemplate(template)) {
        const p = "ref" in x ? all.find((a) => a.id === x.ref && !hidden.has(a.id)) : null;
        if ("ref" in x && (!p || !canBeTemplatePart(p.type))) throw new AppError("VALIDATION", "The template uses a column that can't be part of a title.");
      }
    }
    const clean = Object.fromEntries(Object.entries({ ...v.settings, ...(template ? { template } : {}) }).filter(([, x]) => x !== undefined && x !== "")) as TitleConfig;
    await changeColumns([database.id], user.workspaceId, (tx) => keepTitlesSafe(tx, user.workspaceId, async () => {
      await lockRows(tx, user.workspaceId);
      if (template && primary.type === "title" && !primary.config?.title?.template) {
        const rows = await tx.select({ id: pages.id, title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt)));
        if (rows.some((r) => r.title)) {
          const id = crypto.randomUUID();
          const last = (await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, database.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1))[0]?.p;
          await tx.insert(databaseProps).values({ id, databasePageId: database.id, name: `${primary.name} (before template)`.slice(0, 100), type: "text", options: [], config: {}, description: null, position: generateKeyBetween(last ?? null, null) });
          for (const r of rows) if (r.title) await tx.update(pages).set({ props: { ...(r.props ?? {}), [id]: r.title } }).where(eq(pages.id, r.id));
        }
      }
      const { title: _was, ...rest } = primary.config ?? {};
      const config: PropConfig = Object.keys(clean).length || primary.type !== "title" ? { ...rest, title: clean } : rest;
      await tx.update(databaseProps).set({ config }).where(eq(databaseProps.id, primary.id));
      await syncTitles(tx, database, await loadProps(tx, database.id), null, null, true);
      await tableNotify(tx, database.id);
    }));
  });
}

/** Rollups and formulas of a table that read through the relation `relId` just deleted show their error (the engine sees no such relation). */
async function recomputeReaders(tx: DbTx, tableId: string, relId: string, workspaceId: string) {
  const props = await loadProps(tx, tableId);
  const ids = props.filter((p) => p.config?.rollup?.relationPropId === relId).map((p) => p.id);
  if (ids.length) await recompute(tx, { id: tableId, workspaceId }, null, null); // ponytail: whole table; narrow to the rollups' downstream if big tables show it
}

/** Deletes a column and its values. The title column stays. Formulas that read it show an error until edited. Dependents (TB-13) need `confirmed`. */
export async function deleteProp(propId: string, confirmed: boolean | string = false) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    if (prop.type === "title" || prop.config?.title) throw new AppError("VALIDATION", "Every row needs a title column. Set another column as the title first, then delete this one.");
    requireImpactConfirmed(await previewOf(user, prop, database), confirmed);
    // TB-5 (9): deleting either side of a relation deletes both.
    const pairedId = prop.type === "relation" ? (prop.config as PropConfig)?.relation?.pairedPropId : null;
    const [pairedRow] = pairedId ? await db.select().from(databaseProps).where(eq(databaseProps.id, pairedId)) : [];
    const partner = pairedRow?.type === "relation" ? pairedRow : null;
    if (partner) {
      const pdb = await requirePage(user, partner.databasePageId, "full");
      requireUnlockedSchema(pdb);
      requireImpactConfirmed(await propImpactFor(user, partner as never, pdb as never), confirmed !== false);
    }
    // TB-2 logic 14: the field and its values can be brought back from Page history. A relation comes back with the whole version.
    const version = { auto: false, label: `Before deleting "${prop.name}"`, field: prop.type === "relation" ? undefined : { id: prop.id, name: prop.name } };
    // A big table's version is committed before the lock is taken (and so before the field goes).
    await settleTable(database.id); // the version holds finished values only
    const early = prop.type !== "relation" && (await isBigTable(db, database.id)) ? await db.transaction((tx) => saveVersion(tx, database, user.id, version), { isolationLevel: "repeatable read" }) : null;
    await changeColumns([database.id, ...(partner ? [partner.databasePageId] : [])], user.workspaceId, async (tx) => {
      await lockRows(tx, user.workspaceId);
      if (!early) await saveVersion(tx, database, user.id, version);
      else await addLateCells(tx, early, database.id, prop.id);
      await keepHidden(tx, user.workspaceId, [prop.id, ...(partner ? [partner.id] : [])]);
      if (partner) {
        await tx.delete(databaseProps).where(eq(databaseProps.id, partner.id));
        await tableNotify(tx, partner.databasePageId);
        await recomputeReaders(tx, partner.databasePageId, partner.id, user.workspaceId);
      }
      const recomputeLost = await rollupsLostProp(tx, prop); // before it goes: rollups that read it keep its name for their error
      await tx.delete(databaseProps).where(eq(databaseProps.id, prop.id));
      await recomputeLost();
      if (prop.type === "relation") await recomputeReaders(tx, database.id, prop.id, user.workspaceId);
      await tableNotify(tx, database.id);
      // A big table's leftover values are dropped afterwards, in pieces; the version already holds them.
      if (early) await addWork(tx, database, { kind: "strip", prop: prop.id, version: version.label });
      else {
        await tx.execute(sql`update pages set props = props - ${prop.id}::text where parent_id = ${database.id} and props ? ${prop.id}::text`);
        await tx.execute(sql`update pages set computed = computed - ${prop.id}::text where parent_id = ${database.id} and computed ? ${prop.id}::text`);
      }
      // TB-7 (11): formulas that read it, here or through a relation from another table, show the error.
      for (const p of await formulasMentioning(tx, prop.id)) {
        const message = `The field {${prop.name}} was deleted. Restore it or edit this formula.`;
        await tx.update(databaseProps).set({ config: { ...p.config, formula: { ...p.config.formula!, error: message } } }).where(eq(databaseProps.id, p.id));
        const table = { id: p.databasePageId, workspaceId: user.workspaceId };
        if (await isBigTable(tx, table.id)) await addWork(tx, table, { kind: "stamp", prop: p.id, message });
        else await tx.execute(sql`update pages set computed = coalesce(computed, '{}'::jsonb) || jsonb_build_object(${p.id}::text, jsonb_build_object('error', ${message}::text)) where parent_id = ${p.databasePageId} and deleted_at is null`);
      }
    });
    // 7.9 AU-1: rules that used the column (or its other side) stop, and their creators hear of it now.
    for (const id of [database.id, ...(partner ? [partner.databasePageId] : [])]) await checkRules(user.workspaceId, id);
  });
}

/** Formula columns, in any table, whose stored formula names the field `fieldId` (its id is in the AST). */
async function formulasMentioning(tx: Pick<typeof db, "select">, fieldId: string) {
  return tx
    .select({ id: databaseProps.id, databasePageId: databaseProps.databasePageId, config: databaseProps.config })
    .from(databaseProps)
    .where(and(eq(databaseProps.type, "formula"), sql`${databaseProps.config}::text like ${`%${fieldId}%`}`)) as Promise<{ id: string; databasePageId: string; config: PropConfig }[]>;
}

/** TB-6: the linked rows one rollup cell counted, with the value read from each (a read, limited to rows the person can open). */
export async function rollupRows(rowId: string, propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const row = await requirePage(user, uuid.parse(rowId), "view");
    const props = await loadProps(db, row.parentId ?? "");
    const p = props.find((x) => x.id === uuid.parse(propId) && x.type === "rollup");
    if (!p?.config?.rollup) throw new AppError("VALIDATION", "That isn't a rollup.");
    await refuseHidden(user, { id: p.id, databasePageId: row.parentId! }); // 7.6 AC-25: its items are the values it reads
    return rollupBreakdown(db, row.id, p, props, await engineCtx(db, user.workspaceId), (t) => viewableRowIds(user, t));
  }, false);
}

/** TB-7: a formula's value on one row, reading through relations (the editor's "Preview on row"). A read. */
export async function formulaPreview(rowId: string, propId: string, text: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const row = await requirePage(user, uuid.parse(rowId), "view");
    return previewFormula(db, row.id, uuid.parse(propId), text.slice(0, 2000), await engineCtx(db, user.workspaceId), (t) => viewableRowIds(user, t), await hiddenPropIds(user));
  }, false);
}

/** TB-6 (8): whether a rollup reading through `relationPropId` crosses into a table that some people who can open this one can't (a read). */
export async function rollupExposure(propId: string, relationPropId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { database } = await requireProp(user, z.uuid().parse(propId));
    const rel = withoutHidden(await loadProps(db, database.id), await hiddenPropIds(user, database.id)).find((p) => p.id === relationPropId && p.type === "relation");
    const targetId = rel?.config?.relation?.databaseId;
    if (!targetId) return { narrower: false, target: "" };
    const target = await requirePage(user, targetId, "view");
    return { narrower: await narrowerAccess(db, database.id, targetId), target: target.title };
  }, false);
}

/** Tries again what a table's unfinished work set aside after failing (table-work.ts). */
export async function retryTableWork(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    await retryWork({ id: database.id, workspaceId: user.workspaceId });
  });
}

/** TB-15 "Recalculate all": every formula and rollup of the table is worked out again. A big table does it in pieces. */
export async function recalculateAll(databaseId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    await changeColumns([database.id], user.workspaceId, async (tx) => {
      const ids = (await loadProps(tx, database.id)).filter((p) => isComputed(p.type)).map((p) => p.id);
      if (ids.length) await recomputeColumns(tx, database, ids);
    });
  });
}

/** 7.2.13 Inspects everything depending on a column before deleting, renaming or retyping it (src/server/prop-impact.ts). */
/** The table around a column (all columns, rows, people) for the Edit property dialog when no view provided it. */
export async function loadPropTable(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { database } = await requireProp(user, z.uuid().parse(propId));
    const { props, rows, people } = await getDatabase(user, database);
    return { props, rows, people };
  }, false);
}

/** A new column in the same table as `propId`, for an editor that knows its column but not its table (a rollup adding the relation it needs). */
export async function addPropBeside(propId: string, input: Parameters<typeof addProp>[1]) {
  const found = await run(async () => (await requireProp(await getCurrentUser(), z.uuid().parse(propId))).database.id, false);
  return found.ok ? addProp(found.data, input) : found;
}

export async function inspectPropImpact(propId: string, action?: "rename", type?: Prop["type"]) {
  return run(async () => {
    const user = await getCurrentUser();
    const { prop, database } = await requireProp(user, propId);
    const shown = await previewOf(user, prop, database, type === undefined ? undefined : propType.parse(type));
    const impact = { ...shown, token: impactToken(shown) };
    const out = action === "rename" ? renameImpact(impact) : impact;
    // 7.7 SN-11: warn which API tokens reach this table. The dialog's only: requireImpactConfirmed doesn't count them.
    const apiTokens = (await listApiConsumersForTable(user.workspaceId, database.id)).map((t) => t.name);
    return apiTokens.length ? { ...out, apiTokens, mcpWriters: await countMcpWriters(user.workspaceId), total: out.total + apiTokens.length } : out;
  }, false);
}

/** Moves a column between two neighbours (ids of the columns it lands between; null at either end). */
export async function moveProp(propId: string, beforeId: string | null, afterId: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ beforeId: uuid.nullable(), afterId: uuid.nullable() }).parse({ beforeId, afterId });
    const { prop, database } = await requireProp(user, propId);
    requireUnlockedSchema(database);
    await db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const position = await keyForDrop(tx, { table: "database_props", where: sql`database_page_id = ${database.id}` }, v.beforeId, v.afterId, prop.id);
      await tx.update(databaseProps).set({ position }).where(eq(databaseProps.id, prop.id));
    });
    await tableNotify(db, database.id);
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
    getVisibleProps(user, database.id),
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
    const props = await getVisibleProps(user, database.id); // 7.6 AC-25: nothing hidden is written or matched on
    const personProp = props.find((p) => p.id === v.personPropId && p.type === "person");
    if (!personProp) throw new AppError("VALIDATION", "Pick a person column.");
    const monthPropId = v.months?.length ? (v.monthPropId ?? null) : null;
    if (v.months?.length && !props.some((p) => p.id === monthPropId && p.type === "date")) throw new AppError("VALIDATION", "Pick a date column for the month.");

    let people: { id: string; name: string }[];
    const active = and(eq(users.workspaceId, user.workspaceId), eq(users.active, true));
    if (isClient(user) && v.source.kind !== "people") throw new AppError("FORBIDDEN", "Guests can't list the organisation's people."); // 7.6
    if (v.source.kind === "teamspace") {
      await requireTeamspace(user, v.source.teamspaceId, "view");
      people = await db.select({ id: users.id, name: users.name }).from(teamspaceMembers).innerJoin(users, eq(users.id, teamspaceMembers.userId)).where(and(eq(teamspaceMembers.teamspaceId, v.source.teamspaceId), active)).orderBy(asc(users.name));
    } else if (v.source.kind === "people") people = await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, v.source.userIds), active)).orderBy(asc(users.name));
    else people = await workspacePeople(user);

    return db.transaction(async (tx) => {
      await lockRows(tx, user.workspaceId);
      const existing = await existingPeopleRows(tx, database.id, personProp.id, monthPropId);
      const plan = planPeopleRows({ people, months: v.months ?? [], props, personPropId: personProp.id, monthPropId, existing, copyFromPrevious: v.copyFromPrevious, skipExisting: v.skipExisting });
      const summary = { people: people.length, months: Math.max(1, monthPropId ? new Set(v.months).size : 1), added: plan.rows.length, skipped: plan.skipped };
      if (plan.rows.length > MAX_BULK) throw new AppError("VALIDATION", `That makes ${plan.rows.length} rows; add at most ${MAX_BULK} at a time.`);
      if (v.dryRun || !plan.rows.length) return summary;
      const keys = generateNKeysBetween(await lastSiblingPosition(database, database.id), null, plan.rows.length);
      const numbers = await nextRowNumbers(tx, database.id, plan.rows.length);
      const home = await homeUnder(tx, database.id, database);
      const inserted = await tx
        .insert(pages)
        .values(plan.rows.map((r, i) => ({ workspaceId: user.workspaceId, ...home, parentId: database.id, title: r.title, props: r.props, position: keys[i], rowNumber: numbers[i], createdBy: user.id, ...touch(user) })))
        .returning({ id: pages.id });
      const monthItems = inserted.flatMap((r, i) => (plan.rows[i].month ? [{ rowId: r.id, month: plan.rows[i].month! }] : []));
      if (monthItems.length) await linkPayrollMonthRows(tx, user, database, monthItems);
      await recompute(tx, database, inserted.map((r) => r.id));
      return summary;
    });
  }, input?.dryRun !== true);
}

/* ---------- templates ---------- */

/** Rows for a saved template, each listing the linked files it holds itself (R34-6). */
async function withHeldFiles(workspaceId: string, rows: { id: string; title: string; props: Record<string, unknown> | null }[]) {
  const links = new Map(rows.map((r) => [r.id, linkedFiles(r.props)]));
  const wanted = [...links.values()].flat();
  const { files } = schema;
  const held = new Set(
    wanted.length ? (await db.select({ id: files.id, pageId: files.pageId }).from(files).where(and(eq(files.workspaceId, workspaceId), inArray(files.id, wanted)))).map((f) => `${f.pageId} ${f.id}`) : [],
  );
  return rows.map((r) => {
    const own = links.get(r.id)!.filter((id) => held.has(`${r.id} ${id}`));
    return { title: r.title, props: r.props ?? {}, ...(own.length ? { files: own } : {}) };
  });
}

/** Saves the table's columns, shared views and privacy (and, if asked, its rows' titles and values, no bodies) as a workspace template. */
export async function saveDbTemplate(databaseId: string, input: { name: string; description?: string; includeRows?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z
      .object({ name: z.string().trim().min(1, "Give the template a name.").max(100), description: z.string().trim().max(200).optional(), includeRows: z.boolean().default(false) })
      .parse(input);
    const database = await requireDatabase(user, databaseId);
    // 7.6 AC-25: a template carries every column and value, so only someone who sees them all can save one.
    if ((await hiddenPropIds(user, database.id)).size) throw new AppError("FORBIDDEN", "Only owners and admins can save this table as a template while it has hidden fields.");
    const [props, views] = await Promise.all([
      getProps(database.id),
      db
        .select({ name: databaseViews.name, spec: databaseViews.spec })
        .from(databaseViews)
        .where(and(eq(databaseViews.databasePageId, database.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId)))
        .orderBy(sql`${databaseViews.position} collate "C"`),
    ]);
    // 7.6 AC-25: a table made from the template hides the same columns from the same people.
    const not = await Promise.all(AUDIENCES.map(async (a) => [a, await hiddenForAudience(a, user.workspaceId, database.id)] as const));
    const hiddenFrom = (id: string) => not.flatMap(([a, hidden]) => (hidden.has(id) ? [a] : []));
    const rows = v.includeRows
      ? await db.select({ id: pages.id, title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, database.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`)
      : [];
    const note = typeof database.props?.note === "string" ? database.props.note : undefined;
    const definition: Definition = {
      icon: database.iconEmoji,
      props: props.map((p) => ({ id: p.id, name: p.name, type: p.type, options: p.options, config: (p.config ?? {}) as DefConfig, description: p.description ?? null, ...(hiddenFrom(p.id).length ? { hiddenFrom: hiddenFrom(p.id) } : {}) })),
      ...(views.length ? { views: views.map((x) => ({ name: x.name, spec: readViewSpec(x.spec, props) })) } : {}),
      ...(database.accessRestricted ? { restricted: true } : {}),
      ...(note ? { note } : {}),
      ...(v.includeRows ? { rows: await withHeldFiles(user.workspaceId, rows) } : {}),
    };
    const [t] = await db.insert(dbTemplates).values({ workspaceId: user.workspaceId, name: v.name, description: v.description || null, definition, createdBy: user.id }).returning({ id: dbTemplates.id });
    dropTemplates(user.workspaceId);
    return t.id;
  });
}

export async function renameDbTemplate(templateId: string, name: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ id: uuid, name: z.string().trim().min(1, "Give the template a name.").max(100) }).parse({ id: templateId, name });
    const [t] = await db.select({ createdBy: dbTemplates.createdBy }).from(dbTemplates).where(and(eq(dbTemplates.id, v.id), eq(dbTemplates.workspaceId, user.workspaceId)));
    if (!t) throw new AppError("NOT_FOUND", "That template no longer exists.");
    requireTemplateEditor(user, t.createdBy);
    await db.update(dbTemplates).set({ name: v.name }).where(eq(dbTemplates.id, v.id));
    dropTemplates(user.workspaceId);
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
    dropTemplates(user.workspaceId);
  });
}

/** The one-line description under an inline table's title (stored in pages.props.description; a full page uses its body instead). */
export async function setDatabaseDescription(databaseId: string, text: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const database = await requireDatabase(user, databaseId);
    const description = z.string().max(300, "Keep the description under 300 characters.").parse(text).replace(/\s+/g, " ").trim();
    const { description: _old, ...rest } = (database.props ?? {}) as Record<string, unknown>;
    await db.update(pages).set({ props: description ? { ...rest, description } : rest, ...touch(user) }).where(eq(pages.id, database.id));
  });
}
