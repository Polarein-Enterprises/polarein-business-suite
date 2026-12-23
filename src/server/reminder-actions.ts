"use server";
/*
 * 4C date property reminders: "Remind me" on a row's date cell. One reminders row per person, row and
 * column (source_id "prop:<propId>"), firing offset_minutes before the date in the workspace time zone.
 * server/reminders.ts keeps remind_at in step when the date changes and delivers it.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { DEFAULTS, readWorkspaceSettings } from "@/lib/appearance";
import { DATE_OFFSETS, initialSent, propRemindAt } from "@/lib/reminders";
import { db, schema } from "./db";
import { AppError, requirePage, requireNotTrashed } from "./pages";
import { refuseHidden } from "./prop-access";
import { getCurrentUser } from "./session";

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
const { reminders, pages, databaseProps, workspaces } = schema;
const ids = z.object({ rowId: z.uuid(), propId: z.uuid() });

async function load(rowId: string, propId: string) {
  const user = await getCurrentUser();
  const row = await requirePage(user, rowId, "view");
  const [prop] = await db.select({ type: databaseProps.type }).from(databaseProps).where(and(eq(databaseProps.id, propId), eq(databaseProps.databasePageId, row.parentId ?? rowId)));
  if (!prop || prop.type !== "date") throw new AppError("VALIDATION", "That column isn't a date.");
  await refuseHidden(user, { id: propId, databasePageId: row.parentId ?? rowId }); // 7.6 AC-25: the reminder's time would tell the date
  return { user, row };
}

/** My reminder offset (minutes before) on this cell, or null for none. */
export async function getDateReminder(rowId: string, propId: string): Promise<number | null> {
  const v = ids.parse({ rowId, propId });
  const user = await getCurrentUser();
  const [r] = await db
    .select({ offset: reminders.offsetMinutes })
    .from(reminders)
    .where(and(eq(reminders.userId, user.id), eq(reminders.pageId, v.rowId), eq(reminders.sourceId, `prop:${v.propId}`)));
  return r ? (r.offset ?? 0) : null;
}

/** Sets (offset in minutes) or clears (null) my reminder on a date cell. */
export async function setDateReminder(rowId: string, propId: string, offset: number | null): Promise<Result<null>> {
  try {
    const v = ids.extend({ offset: z.number().int().refine((n) => DATE_OFFSETS.some((o) => o.min === n), "Pick a reminder from the list.").nullable() }).parse({ rowId, propId, offset });
    const { user, row } = await load(v.rowId, v.propId);
    requireNotTrashed(row);
    const where = and(eq(reminders.userId, user.id), eq(reminders.pageId, v.rowId), eq(reminders.sourceId, `prop:${v.propId}`));
    if (v.offset === null) {
      await db.delete(reminders).where(where);
      return { ok: true, data: null };
    }
    const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
    const tz = readWorkspaceSettings(ws?.settings)["workspace.timezone"] ?? DEFAULTS["workspace.timezone"];
    const [cur] = await db.select({ props: pages.props }).from(pages).where(eq(pages.id, row.id));
    const at = propRemindAt(cur?.props?.[v.propId], v.offset, tz);
    if (!at) throw new AppError("VALIDATION", "Set a date first.");
    const sentAt = initialSent(at, new Date());
    await db
      .insert(reminders)
      .values({ workspaceId: user.workspaceId, userId: user.id, pageId: v.rowId, sourceId: `prop:${v.propId}`, remindAt: at, sentAt, offsetMinutes: v.offset })
      .onConflictDoUpdate({ target: [reminders.userId, reminders.pageId, reminders.sourceId], set: { remindAt: at, sentAt, offsetMinutes: v.offset } });
    return { ok: true, data: null };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}
