"use server";
/*
 * PBS-7.2.18 recurring rows (TB-19): the Repeat menu's reads and writes. Same shape as template-actions.ts: who is
 * asking, zod, requirePage on the row's table (edit to change a schedule), refresh. The copies themselves are made
 * by the scheduler (server/recurrence.ts) as the schedule's owner: the person who last saved it.
 * Editing a schedule changes future copies only: it picks up after the last copy made (resumeFrom).
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { atLeast } from "@/lib/access";
import { describeRule, madeThrough, nextOccurrence, resumeFrom, scheduleSchema, STOPPED, todayIn, type ScheduleInput } from "@/lib/recurrence";
import { db, schema } from "./db";
import { AppError, pageAccess, requirePage } from "./pages";
import { hiddenPropIds, withoutHidden } from "./hidden-props";
import { getCurrentUser, type CurrentUser } from "./session";
import { workspaceTimeZone } from "./views";

const { databaseProps, recurrences, recurrenceRuns, rowTemplates } = schema;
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

/** The row and its table; `need` is checked on the table (a row's schedule is a table edit). */
async function rowAndTable(user: CurrentUser, rowId: string, need: "view" | "edit") {
  const row = await requirePage(user, uuid.parse(rowId), "view");
  if (!row.parentId) throw new AppError("VALIDATION", "Only table rows can repeat.");
  const table = await requirePage(user, row.parentId, need);
  if (table.kind !== "database") throw new AppError("VALIDATION", "Only table rows can repeat.");
  if (row.deletedAt || table.deletedAt) throw new AppError("CONFLICT", "Restore this row from Trash first.");
  return { row, table };
}

const getOne = async (rowId: string) => (await db.select().from(recurrences).where(eq(recurrences.rowId, rowId)))[0];
/** A live or paused schedule; a stopped one reads as none. */
const getLive = async (rowId: string) => {
  const r = await getOne(rowId);
  return r?.pausedReason === STOPPED ? undefined : r;
};

export type RepeatState = {
  canEdit: boolean;
  schedule: z.output<typeof scheduleSchema> | null;
  summary: string | null;
  next: string | null;
  pausedReason: string | null;
  dateProps: { id: string; name: string }[];
  templates: { id: string; name: string }[];
  /** The row's own due date (first date column), to start a new schedule from. */
  rowDate: string | null;
};

/** What the Repeat menu shows for a row. A read. */
export async function getRepeat(rowId: string): Promise<RepeatState> {
  const user = await getCurrentUser();
  const { row, table } = await rowAndTable(user, rowId, "view");
  const [r, level, allDateProps, templates, hidden] = await Promise.all([
    getLive(row.id),
    pageAccess(user, table.id).then((a) => a?.level ?? null),
    db.select({ id: databaseProps.id, name: databaseProps.name }).from(databaseProps).where(and(eq(databaseProps.databasePageId, table.id), eq(databaseProps.type, "date"))).orderBy(sql`${databaseProps.position} collate "C"`),
    db.select({ id: rowTemplates.id, name: rowTemplates.name }).from(rowTemplates).where(eq(rowTemplates.databasePageId, table.id)).orderBy(sql`${rowTemplates.position} collate "C"`, asc(rowTemplates.createdAt)),
    hiddenPropIds(user, table.id),
  ]);
  // 7.6 AC-25: a schedule on a date column hidden from this person reads as one they can't see or change.
  const dateProps = withoutHidden(allDateProps, hidden);
  const parsed = r ? scheduleSchema.safeParse(r.schedule) : null;
  const secret = Boolean(parsed?.success && parsed.data.datePropId && hidden.has(parsed.data.datePropId));
  const schedule = parsed?.success && !secret ? parsed.data : null;
  const dueProp = schedule?.datePropId ?? dateProps[0]?.id;
  const due = dueProp ? row.props?.[dueProp] : null;
  return {
    canEdit: atLeast(level, "edit") && !secret,
    schedule,
    summary: schedule ? describeRule(schedule.rule, schedule.start) : null,
    next: secret ? null : (r?.nextDate ?? null),
    pausedReason: r?.pausedReason ?? null,
    dateProps,
    templates,
    rowDate: typeof due === "string" ? due.slice(0, 10) : null,
  };
}

/**
 * Sets or edits a row's schedule; the person saving becomes its owner (copies are made as them) and a paused
 * schedule resumes. A new schedule starts after the row's own due date, since the row is that occurrence.
 */
export async function setRepeat(rowId: string, input: ScheduleInput) {
  return run(async () => {
    const user = await getCurrentUser();
    const { row, table } = await rowAndTable(user, rowId, "edit");
    const s = scheduleSchema.parse(input);
    if (s.datePropId) {
      if ((await hiddenPropIds(user, table.id)).has(s.datePropId)) throw new AppError("VALIDATION", "Pick a date column of this table."); // 7.6 AC-25
      const [p] = await db.select({ id: databaseProps.id }).from(databaseProps).where(and(eq(databaseProps.id, s.datePropId), eq(databaseProps.databasePageId, table.id), eq(databaseProps.type, "date")));
      if (!p) throw new AppError("VALIDATION", "Pick a date column of this table.");
    }
    if (s.templateId) {
      const [t] = await db.select({ id: rowTemplates.id }).from(rowTemplates).where(and(eq(rowTemplates.id, s.templateId), eq(rowTemplates.databasePageId, table.id)));
      if (!t) throw new AppError("VALIDATION", "That template no longer exists.");
    }
    const existing = await getOne(row.id);
    const own = s.datePropId ? row.props?.[s.datePropId] : null;
    const series = { rule: s.rule, start: s.start, end: s.end, count: s.count };
    // A stopped schedule kept its lastMade and runs, so starting again never repeats a day already made.
    const lastMade = madeThrough(series, existing?.lastMade ?? null, typeof own === "string" ? own.slice(0, 10) : null);
    const nextDate = resumeFrom(series, todayIn(await workspaceTimeZone(user.workspaceId)), lastMade);
    const values = { schedule: s as Record<string, unknown>, ownerId: user.id, nextDate, lastMade, pausedReason: null, updatedAt: new Date() };
    await db
      .insert(recurrences)
      .values({ workspaceId: user.workspaceId, databasePageId: table.id, rowId: row.id, ...values })
      .onConflictDoUpdate({ target: recurrences.rowId, set: values });
    return { next: nextDate };
  });
}

/** Stop repeating: no more copies; copies already made stay. The record stays (as STOPPED) so a restart knows what was made. */
export async function stopRepeat(rowId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { row } = await rowAndTable(user, rowId, "edit");
    await db.update(recurrences).set({ pausedReason: STOPPED, nextDate: null, updatedAt: new Date() }).where(eq(recurrences.rowId, row.id));
  });
}

/** Skip next: the next occurrence is marked skipped (the scheduler won't make it) and the one after becomes next. */
export async function skipNextRepeat(rowId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const { row } = await rowAndTable(user, rowId, "edit");
    const r = await getLive(row.id);
    if (!r?.nextDate) throw new AppError("CONFLICT", "There's no next copy to skip.");
    const s = scheduleSchema.parse(r.schedule);
    const skipped = r.nextDate;
    const next = nextOccurrence({ rule: s.rule, start: s.start, end: s.end, count: s.count }, skipped);
    await db.transaction(async (tx) => {
      await tx.insert(recurrenceRuns).values({ recurrenceId: r.id, occurrence: skipped, skipped: true }).onConflictDoNothing();
      await tx
        .update(recurrences)
        .set({ nextDate: next, lastMade: r.lastMade && r.lastMade > skipped ? r.lastMade : skipped, updatedAt: new Date() })
        .where(eq(recurrences.id, r.id));
    });
    return { next };
  });
}
