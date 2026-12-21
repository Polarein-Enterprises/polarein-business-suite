import { isTimeZone } from "../appearance";

/* 7.4 D1: the zone a person sees the calendar in. Their own setting (general.timezone), else the workspace zone. Never the browser's. */

/** `personSetting` is users.settings["general.timezone"] (anything, it is a JSON key); an unusable value falls through to the workspace zone. */
export function resolveTimezone(personSetting: unknown, workspaceZone: string): string {
  return isTimeZone(personSetting) ? personSetting.trim() : workspaceZone;
}
