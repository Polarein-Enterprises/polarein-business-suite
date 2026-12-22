/*
 * PBS-7.2.18 recurring rows (TB-19): a 60-second loop inside the collab process (started from server/collab.ts),
 * like server/reminders.ts. Each tick, for every live schedule (recurrences, paused_reason null):
 * 1. The owner must still edit the table, else the schedule pauses with the reason (the Repeat menu shows it).
 *    Paused schedules are re-checked every tick: once the owner can edit again (or the row is restored) it resumes
 *    from today, like saving it again would, without making the copies missed meanwhile. Stopped ones stay stopped.
 * 2. plan() (src/lib/recurrence.ts) lists the occurrences whose copy is due today in the workspace time zone
 *    (Asia/Kolkata by default), `leadDays` before the due date.
 * 3. Each copy is one transaction that first claims (recurrence_id, occurrence) in recurrence_runs: a restart or a
 *    second process gets a conflict and makes nothing, so copies are never duplicated.
 * Copies are made like addRowFrom (src/server/template-actions.ts) as the schedule's owner: the template's
 * defaults or the row's own cells, the due date moved to the occurrence, the body copied, a row number, then
 * recompute (formulas, rollups). Sub-items of the row are copied through the table's "Parent item" relation
 * (row_links, both sides), their dates moved by the same number of days.
 * ponytail: the access check repeats src/server/pages.ts pageAccess in a few lines, because that module is
 * server-only (Next) and can't load in this tsx process. Move both onto one shared module if access grows.
 * ponytail: every live schedule is checked each tick; filter by next_date if there are thousands.
 */
import * as Sentry from "@sentry/node";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { effectiveAccess, atLeast, roleLevel, type ChainNode, type Level } from "../src/lib/access";
import { REGISTRY } from "../src/lib/props/registry";
import type { Prop } from "../src/lib/props/types";
import { createOn, daysBetween, dueValue, plan, resumeFrom, scheduleSchema, shiftValue, STOPPED, todayIn, type Series } from "../src/lib/recurrence";
import { resolveDefaults } from "../src/lib/row-templates";
import { parentItemProp } from "../src/lib/views/apply";
import { db, schema } from "../src/server/db";
import { loadProps, nextRowNumbers, recompute } from "../src/server/table-engine";
import { withWorkspace } from "../src/server/db/tenant";

const { pages, pageDocs, recurrences, recurrenceRuns, rowLinks, rowTemplates, users, workspaces, teamspaces, teamspaceMembers, pageShares } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const DEFAULT_TZ = "Asia/Kolkata"; // appearance.ts DEFAULTS["workspace.timezone"]

// Cron check-ins; no-op until server/sentry.ts has initialised Sentry (no DSN = nothing sent).
const MONITOR = { schedule: { type: "interval", value: 1, unit: "minute" }, checkinMargin: 2, maxRuntime: 2 } as const;

export function startRecurrence(every = 60_000) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await Sentry.withMonitor("pbs-recurrence", () => recurrenceTick(), MONITOR);
    } catch (e) {
      console.error("[recurrence]", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(tick, every);
}

/** One pass of the loop. Returns the copies made, as [recurrence id, occurrence, new row id]. Exported for the check script. */
export async function recurrenceTick(now = new Date()) {
  const made: [string, string, string][] = [];
  const live = await db.select().from(recurrences).where(or(isNull(recurrences.pausedReason), ne(recurrences.pausedReason, STOPPED)));
  for (const r of live) {
    try {
      made.push(...(await withWorkspace(r.workspaceId, () => runOne(r, now))));
    } catch (e) {
      console.error("[recurrence]", r.id, e);
    }
  }
  return made;
}

type Rec = typeof recurrences.$inferSelect;
/** Pauses with `reason`; writes only when the reason changes (paused schedules are re-checked every tick). */
const pause = async (r: Rec, reason: string) => {
  if (r.pausedReason !== reason) await db.update(recurrences).set({ pausedReason: reason, updatedAt: new Date() }).where(and(eq(recurrences.id, r.id), or(isNull(recurrences.pausedReason), ne(recurrences.pausedReason, STOPPED))));
};

async function runOne(r: Rec, now: Date): Promise<[string, string, string][]> {
  const [row] = await db.select().from(pages).where(eq(pages.id, r.rowId));
  const [table] = await db.select().from(pages).where(eq(pages.id, r.databasePageId));
  if (!row || !table || row.deletedAt || table.deletedAt) return (await pause(r, "The row or its table is in Trash. It resumes when restored."), []);
  const [owner] = await db.select({ id: users.id, name: users.name, active: users.active, workspaceId: users.workspaceId }).from(users).where(eq(users.id, r.ownerId));
  if (!owner?.active || owner.workspaceId !== table.workspaceId || !atLeast(await levelOn(owner, table), "edit"))
    return (await pause(r, `Paused: ${owner?.name ?? "The owner"} can no longer edit this table. It resumes when they can, or when someone who can saves the schedule.`), []);
  const parsed = scheduleSchema.safeParse(r.schedule);
  if (!parsed.success) return (await pause(r, "The schedule is no longer valid. Set it again."), []);
  const s = parsed.data;
  const [ws] = await db.select({ tz: sql<string>`coalesce(${workspaces.settings} ->> 'workspace.timezone', ${DEFAULT_TZ})` }).from(workspaces).where(eq(workspaces.id, table.workspaceId));
  const today = todayIn(ws?.tz ?? DEFAULT_TZ, now);
  if (r.pausedReason) {
    // The reason is gone: pick up from today, skipping the days missed while paused. Only if still paused as read.
    const nextDate = resumeFrom({ rule: s.rule, start: s.start, end: s.end, count: s.count }, today, r.lastMade);
    const [ok] = await db
      .update(recurrences)
      .set({ pausedReason: null, nextDate, updatedAt: new Date() })
      .where(and(eq(recurrences.id, r.id), eq(recurrences.pausedReason, r.pausedReason)))
      .returning({ id: recurrences.id });
    if (!ok) return [];
    r = { ...r, pausedReason: null, nextDate };
  }
  if (!r.nextDate) return [];
  if (createOn(r.nextDate, s.leadDays) > today) return [];
  const done = new Set((await db.select({ d: recurrenceRuns.occurrence }).from(recurrenceRuns).where(eq(recurrenceRuns.recurrenceId, r.id))).map((x) => x.d));
  const series: Series = { rule: s.rule, start: s.start, end: s.end, count: s.count };
  const p = plan(series, r.nextDate, today, s.leadDays, done);
  const out: [string, string, string][] = [];
  for (const due of p.make) {
    const id = await db.transaction(async (tx) => {
      const [claim] = await tx.insert(recurrenceRuns).values({ recurrenceId: r.id, occurrence: due }).onConflictDoNothing().returning({ d: recurrenceRuns.occurrence });
      if (!claim) return null; // made by another run
      const newId = await makeCopy(tx, { row, table, ownerId: owner.id, due, datePropId: s.datePropId ?? null, templateId: s.templateId ?? null, tz: ws?.tz ?? DEFAULT_TZ, now });
      await tx.update(recurrenceRuns).set({ rowId: newId }).where(and(eq(recurrenceRuns.recurrenceId, r.id), eq(recurrenceRuns.occurrence, due)));
      return newId;
    });
    if (id) out.push([r.id, due, id]);
  }
  const last = p.make.at(-1);
  await db
    .update(recurrences)
    .set({ nextDate: p.next, ...(last && (!r.lastMade || last > r.lastMade) ? { lastMade: last } : {}), updatedAt: new Date() })
    .where(and(eq(recurrences.id, r.id), eq(recurrences.nextDate, r.nextDate))); // an edit made meanwhile wins
  return out;
}

/** The owner's level on the table: pageAccess (src/server/pages.ts) for one person, without React cache. */
async function levelOn(user: { id: string }, table: typeof pages.$inferSelect): Promise<Level | null> {
  const chain = [
    ...(await db.execute<{ id: string; parent_id: string | null; kind: string; access_restricted: boolean }>(sql`
      with recursive up as (
        select id, parent_id, kind, access_restricted, 0 as depth from pages where id = ${table.id}
        union all
        select p.id, p.parent_id, p.kind, p.access_restricted, up.depth + 1 from pages p join up on p.id = up.parent_id where up.depth < 100
      ) select id, parent_id, kind, access_restricted from up order by depth`)),
  ];
  const tsIds = (
    await db
      .select({ id: teamspaces.id, role: teamspaceMembers.role })
      .from(teamspaceMembers)
      .innerJoin(teamspaces, eq(teamspaces.id, teamspaceMembers.teamspaceId))
      .where(and(eq(teamspaceMembers.userId, user.id), isNull(teamspaces.archivedAt)))
  );
  const role = tsIds.find((t) => t.id === table.teamspaceId)?.role ?? null;
  const shares = await db
    .select({ pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level })
    .from(pageShares)
    .where(and(or(isNull(pageShares.expiresAt), sql`${pageShares.expiresAt} > now()`), inArray(pageShares.pageId, chain.map((c) => c.id)), tsIds.length ? or(eq(pageShares.userId, user.id), inArray(pageShares.teamspaceId, tsIds.map((t) => t.id))) : eq(pageShares.userId, user.id)));
  const nodes: ChainNode[] = chain.map((c, i) => ({
    id: c.id,
    restricted: c.access_restricted,
    isRow: chain[i + 1]?.kind === "database",
    shares: shares.filter((s) => s.pageId === c.id).map((s) => ({ principal: s.userId ? `user:${s.userId}` : `ts:${s.teamspaceId}`, level: s.level })),
  }));
  const own = !table.teamspaceId && table.ownerId === user.id;
  return effectiveAccess({ chain: nodes, base: own ? "full" : roleLevel(role), keepsBase: own || role === "owner" }).level;
}

type Page = typeof pages.$inferSelect;
/** Cells a copy keeps: editable columns only (relations live in row_links; computed columns are recomputed). */
const copyable = (values: Record<string, unknown> | null, props: Prop[]) =>
  Object.fromEntries(props.filter((p) => p.type !== "title" && p.type !== "relation" && REGISTRY[p.type]?.editable && values?.[p.id] != null).map((p) => [p.id, values![p.id]]));

async function lastRowPosition(tx: Tx, tableId: string) {
  const [last] = await tx.select({ p: pages.position }).from(pages).where(and(eq(pages.parentId, tableId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
  return last?.p ?? null;
}
const keyAfter = (k: string | null) => {
  try {
    return generateKeyBetween(k, null);
  } catch {
    return generateKeyBetween(null, null); // a hand-written key fractional-indexing can't extend
  }
};

async function insertRow(tx: Tx, table: Page, ownerId: string, title: string, props: Record<string, unknown>, body: Uint8Array | null, position: string) {
  const [rowNumber] = await nextRowNumbers(tx, table.id, 1);
  const now = new Date();
  const [r] = await tx
    .insert(pages)
    .values({ workspaceId: table.workspaceId, teamspaceId: table.teamspaceId, ownerId: table.ownerId, parentId: table.id, title, props, position, rowNumber, createdBy: ownerId, lastEditedBy: ownerId, lastEditedAt: now, updatedAt: now })
    .returning({ id: pages.id });
  if (body) await tx.insert(pageDocs).values({ pageId: r.id, state: body });
  return r.id;
}

const bodyOf = async (tx: Tx, pageId: string) => (await tx.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)))[0]?.state ?? null;

/** Makes one copy of `row` due on `due`, with its sub-items. Returns the new row's id. Exported for the check script. */
export async function makeCopy(tx: Tx, c: { row: Page; table: Page; ownerId: string; due: string; datePropId: string | null; templateId: string | null; tz: string; now: Date }) {
  const props = await loadProps(tx, c.table.id);
  const [template] = c.templateId ? await tx.select().from(rowTemplates).where(and(eq(rowTemplates.id, c.templateId), eq(rowTemplates.databasePageId, c.table.id))) : [];
  const cells = template ? resolveDefaults(template.defaults, props, { me: c.ownerId, now: c.now, timeZone: c.tz }) : copyable(c.row.props, props);
  const dateProp = c.datePropId ? props.find((p) => p.id === c.datePropId && p.type === "date") : undefined;
  const rowDue = dateProp ? c.row.props?.[dateProp.id] : undefined;
  const sourceDue = dateProp ? (cells[dateProp.id] ?? rowDue) : undefined;
  if (dateProp) cells[dateProp.id] = dueValue(sourceDue, c.due);
  // Sub-items keep their offset from the source row's due date (a template's "today" default isn't their anchor).
  const anchor = typeof rowDue === "string" ? rowDue : sourceDue;
  const shift = typeof anchor === "string" ? daysBetween(anchor.slice(0, 10), c.due) : 0;
  // The template's content page can be any page: copy it only if the owner may open it, like addRowFrom.
  const [content] = template?.contentPageId ? await tx.select().from(pages).where(and(eq(pages.id, template.contentPageId), eq(pages.workspaceId, c.table.workspaceId))) : [];
  const body = template ? (content && atLeast(await levelOn({ id: c.ownerId }, content), "view") ? await bodyOf(tx, content.id) : null) : await bodyOf(tx, c.row.id);
  let pos = keyAfter(await lastRowPosition(tx, c.table.id));
  const parentId = await insertRow(tx, c.table, c.ownerId, c.row.title, cells, body, pos);
  const made = [parentId];

  // Sub-items: the rows whose "Parent item" is the source row, copied under the new row.
  const parentProp = parentItemProp(props, c.table.id);
  const pairedId = parentProp?.config.relation?.pairedPropId ?? null;
  if (parentProp) {
    const kids = await tx
      .select({ id: pages.id, title: pages.title, props: pages.props, link: rowLinks.position })
      .from(rowLinks)
      .innerJoin(pages, eq(pages.id, rowLinks.fromRowId))
      .where(and(eq(rowLinks.propId, parentProp.id), eq(rowLinks.toRowId, c.row.id), isNull(pages.deletedAt)))
      .orderBy(sql`${rowLinks.position} collate "C"`);
    const dateIds = new Set(props.filter((p) => p.type === "date").map((p) => p.id));
    let mirror: string | null = null;
    for (const k of kids) {
      const kc = Object.fromEntries(Object.entries(copyable(k.props, props)).map(([id, v]) => [id, dateIds.has(id) ? shiftValue(v, shift) : v]));
      pos = keyAfter(pos);
      const kid = await insertRow(tx, c.table, c.ownerId, k.title, kc, await bodyOf(tx, k.id), pos);
      made.push(kid);
      await tx.insert(rowLinks).values({ propId: parentProp.id, fromRowId: kid, toRowId: parentId, position: keyAfter(null), createdBy: c.ownerId });
      if (pairedId) {
        mirror = keyAfter(mirror);
        await tx.insert(rowLinks).values({ propId: pairedId, fromRowId: parentId, toRowId: kid, position: mirror, createdBy: c.ownerId });
      }
    }
  }
  await recompute(tx, c.table, made);
  return parentId;
}
