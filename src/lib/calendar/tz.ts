/* 7.4 D1: the zone a person sees the calendar in. Their own setting (general.timezone), else the workspace zone. Never the browser's. */

export const isTimeZone = (v: unknown): v is string => {
  if (typeof v !== "string" || !v.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v.trim() });
    return true;
  } catch {
    return false;
  }
};

/** `personSetting` is users.settings["general.timezone"] (anything, it is a JSON key); an unusable value falls through to the workspace zone. */
export function resolveTimezone(personSetting: unknown, workspaceZone: string): string {
  return isTimeZone(personSetting) ? personSetting.trim() : workspaceZone;
}
