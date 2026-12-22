import "server-only";
import { redirect } from "next/navigation";
import { workspaceMeta } from "../meetings/core";
import { getCurrentUser } from "../session";
import { resolveTimezone } from "../../lib/calendar/tz";
import { requireCalendarUser } from "./core";

/** The person for a Calendar, Team or My day page. Guests have none of these (D8, decision 18), so they go back to Home. */
export async function calendarPageUser() {
  const user = await getCurrentUser();
  try {
    return requireCalendarUser(user);
  } catch {
    redirect("/");
  }
}

/** The zone the page draws in: the person's own (general.timezone), else the workspace's. Never the browser's (D1). */
export async function calendarZone(user: { workspaceId: string; settings: Record<string, unknown> }) {
  return resolveTimezone(user.settings["general.timezone"], (await workspaceMeta(user.workspaceId)).timeZone);
}
