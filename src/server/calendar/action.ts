import { AppError } from "@/server/app-error";
import { unstable_rethrow } from "next/navigation";
import "server-only";
/*
 * 7.4 Calendar: one wrapper for every calendar server action. Signs the person in, refuses guests (D8), maps known errors to
 * { ok: false, error, code } and never leaks internals. Every calendar-*-actions.ts file uses this, none writes its own.
 */
import { z } from "zod";
import { MeetingError } from "../meetings/core";
import { getCurrentUser } from "../session";
import { requireCalendarUser } from "./core";
import { GoogleReconnect, GoogleUnavailable } from "./google";

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
export type CalendarUser = Awaited<ReturnType<typeof getCurrentUser>>;

export async function calendarAction<T>(fn: (user: CalendarUser) => Promise<T>): Promise<Result<T>> {
  try {
    const user = requireCalendarUser(await getCurrentUser());
    return { ok: true, data: await fn(user) };
  } catch (e) {
    if (e instanceof MeetingError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof AppError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof GoogleReconnect) return { ok: false, error: "Reconnect Google to refresh your events.", code: "GOOGLE_RECONNECT" };
    if (e instanceof GoogleUnavailable) return { ok: false, error: "Google Calendar isn't answering. Try again in a minute.", code: "GOOGLE_UNAVAILABLE" };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again.", code: "VALIDATION" };
    unstable_rethrow(e); // redirect() / notFound()
    console.error("[calendar]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
