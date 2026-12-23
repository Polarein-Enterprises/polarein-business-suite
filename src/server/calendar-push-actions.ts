"use server";
/*
 * 7.4 Calendar, outbound (PBS-7.4.5): server actions for shared push calendars (Admin) and for pushing a source (Full access on
 * its table). Every body runs inside calendarAction (guests FORBIDDEN) and validates its input with zod.
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { calendarAction } from "./calendar/action";
import { db, schema } from "./db";
import { MeetingError } from "./meetings/core";
import { AppError, pageAccess, requirePage } from "./pages";
import { atLeast } from "@/lib/access";
import { appOrigin } from "./app-url";
import { createPushCalendar, listPushCalendars, reconcilePushAcl, removePushCalendar, requireAdminActor, takeOverPushCalendar, updatePushCalendar, type PushCalendarCard } from "./calendar/push-calendars";
import { applySourcePush, getCalendarPushStatus, getPushPreview, PushError, reconcilePushCalendar, retryPushItem, type PushPreview, type PushStatusView, type ReconcileResult } from "./calendar/push";
import type { CalendarUser } from "./calendar/action";

const id = z.string().uuid();
const name = z.string().trim().min(1, "Give the calendar a name.").max(80, "Use 80 characters or fewer.");
const emails = z.array(z.string().trim().toLowerCase().email("Check the email addresses.")).max(100, "Share with 100 people at most.");
const shareInput = z.object({ name, shareMode: z.enum(["domain", "people"]), emails: emails.default([]) }).refine((v) => v.shareMode === "domain" || v.emails.length > 0, { message: "Add at least one email address." });
const titleMode = z.enum(["row_title", "table_and_row", "busy_only"]);

const actor = (u: CalendarUser) => ({ id: u.id, workspaceId: u.workspaceId, role: u.role, email: u.email });

/** A source of this workspace on a table the person has Full access to; anything else reads as "not found". */
async function fullAccessSource(user: CalendarUser, sourceId: string) {
  const [s] = await db.select().from(schema.calendarSources).where(and(eq(schema.calendarSources.id, sourceId), eq(schema.calendarSources.workspaceId, user.workspaceId), isNull(schema.calendarSources.deletedAt)));
  if (!s) throw new MeetingError("NOT_FOUND", "This source doesn't exist or you can't open it.");
  try {
    await requirePage(user, s.tableId, "full");
  } catch (e) {
    if (e instanceof AppError) throw new MeetingError(e.code === "NOT_FOUND" ? "NOT_FOUND" : "FORBIDDEN", e.code === "NOT_FOUND" ? "This source doesn't exist or you can't open it." : "Only people with Full access to the table can push it.");
    throw e;
  }
  return s;
}
const pushErrors = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PushError) throw new MeetingError("VALIDATION", e.message);
    throw e;
  }
};

/* ---- Admin: shared calendars (Settings ▸ Calendar) ---- */

export async function listPushCalendarsAction() {
  return calendarAction(async (user): Promise<PushCalendarCard[]> => listPushCalendars(actor(user)));
}
export async function createPushCalendarAction(input: z.input<typeof shareInput>) {
  return calendarAction(async (user) => {
    requireAdminActor(user);
    const v = shareInput.parse(input);
    const c = await createPushCalendar(actor(user), v);
    return { id: c.id };
  });
}
export async function updatePushCalendarAction(pushCalendarId: string, patch: Partial<z.input<typeof shareInput>>) {
  return calendarAction(async (user) => {
    requireAdminActor(user);
    const v = z.object({ name: name.optional(), shareMode: z.enum(["domain", "people"]).optional(), emails: emails.optional() }).parse(patch);
    await updatePushCalendar(actor(user), id.parse(pushCalendarId), v);
    return { ok: true as const };
  });
}
export async function checkPushCalendarNowAction(pushCalendarId: string) {
  return calendarAction(async (user): Promise<ReconcileResult> => {
    requireAdminActor(user);
    const cid = id.parse(pushCalendarId);
    const mine = (await listPushCalendars(actor(user))).some((c) => c.id === cid);
    if (!mine) throw new MeetingError("NOT_FOUND", "That shared calendar doesn't exist.");
    await reconcilePushAcl(cid);
    return reconcilePushCalendar(cid, { origin: await appOrigin() });
  });
}
export async function takeOverPushCalendarAction(pushCalendarId: string) {
  return calendarAction(async (user) => {
    await takeOverPushCalendar(actor(user), id.parse(pushCalendarId));
    return { ok: true as const };
  });
}
export async function removePushCalendarAction(pushCalendarId: string) {
  return calendarAction(async (user) => {
    await removePushCalendar(actor(user), id.parse(pushCalendarId));
    return { ok: true as const };
  });
}

/* ---- Source menu: push dialog and status ---- */

/** The calendars a person may pick: those an Admin made in this workspace (names and state only). */
export async function listPushChoicesAction() {
  return calendarAction(async (user) => (await listPushCalendars(actor(user))).map((c) => ({ id: c.id, name: c.name, status: c.status })));
}
export async function getPushPreviewAction(sourceId: string, draft: { pushCalendarId: string; titleMode: z.infer<typeof titleMode> }) {
  return calendarAction(async (user): Promise<PushPreview> => {
    const s = await fullAccessSource(user, id.parse(sourceId));
    const d = z.object({ pushCalendarId: id, titleMode }).parse(draft);
    return pushErrors(() => getPushPreview(s, d, { origin: null }));
  });
}
export async function setSourcePushAction(sourceId: string, patch: { pushEnabled: boolean; pushCalendarId?: string; pushTitleMode?: z.infer<typeof titleMode> }) {
  return calendarAction(async (user) => {
    const s = await fullAccessSource(user, id.parse(sourceId));
    const v = z.object({ pushEnabled: z.boolean(), pushCalendarId: id.optional(), pushTitleMode: titleMode.optional() }).parse(patch);
    return pushErrors(() => applySourcePush(s, v, user.id, { origin: undefined }));
  });
}
export async function getCalendarPushStatusAction(sourceId: string) {
  return calendarAction(async (user): Promise<PushStatusView> => getCalendarPushStatus(await fullAccessSource(user, id.parse(sourceId))));
}
export async function retryPushItemAction(sourceId: string, itemId: string) {
  return calendarAction(async (user) => {
    const s = await fullAccessSource(user, id.parse(sourceId));
    if (!(await retryPushItem(id.parse(itemId), s.id))) throw new MeetingError("NOT_FOUND", "That row isn't waiting any more.");
    return { ok: true as const };
  });
}

/** Settings ▸ Calendar: the sources pushing now, only those on tables this Admin can open with Full access (a source name never leaks past table access). */
export async function listPushingSourcesAction() {
  return calendarAction(async (user) => {
    requireAdminActor(user);
    const rows = await db.select().from(schema.calendarSources).where(and(eq(schema.calendarSources.workspaceId, user.workspaceId), eq(schema.calendarSources.pushEnabled, true), isNull(schema.calendarSources.deletedAt)));
    const out: { id: string; name: string; colour: string; pushCalendarId: string | null; pushTitleMode: "row_title" | "table_and_row" | "busy_only"; pushStatus: string }[] = [];
    for (const r of rows) {
      const a = await pageAccess(user, r.tableId);
      if (a?.level && atLeast(a.level, "full")) out.push({ id: r.id, name: r.name, colour: r.colour, pushCalendarId: r.pushCalendarId, pushTitleMode: r.pushTitleMode, pushStatus: r.pushStatus });
    }
    return out;
  });
}
