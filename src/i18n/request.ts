/* 7.8 GP-14: next-intl's request configuration, without locale in the URL (next.config.ts: createNextIntlPlugin()). */
import { DEFAULTS, readWorkspaceSettings } from "@/lib/appearance";
import { cache } from "react";
import { getRequestConfig } from "next-intl/server";
import { getSignedInUser, getWorkspace } from "@/server/session";
import { resolveUserLocale, type UserLocale } from "@/lib/format";
import { DEFAULT_LOCALE, SERVER_AREAS, SHARED_AREAS, pickLocale } from "./config";
import { listLanguages, loadMessages } from "./translator";

const requestLocale = cache(async () => {
  const available = listLanguages().map((l) => l.code);
  // English only: nothing to choose, so no session or database read.
  if (available.length < 2) return DEFAULT_LOCALE;
  try {
    const user = await getSignedInUser();
    if (!user) return DEFAULT_LOCALE;
    const workspace = await getWorkspace(user.workspaceId);
    const setting = (bag: unknown, key: string) => (bag as Record<string, unknown> | null | undefined)?.[key];
    return pickLocale(available, setting(user.settings, "general.language"), setting(workspace?.settings, "workspace.language"));
  } catch {
    return DEFAULT_LOCALE;
  }
});

/** What a screen's client components get: the shared areas and the ones named (see ./config). */
export async function areaMessages(...areas: string[]) {
  return loadMessages(await requestLocale(), [...SHARED_AREAS, ...areas]);
}

/**
 * For the app layout: the merged file for every area a browser may need (PRD: read once on app load).
 * ponytail: about 35 KB compressed per full page load; split by route with areaMessages if it ever shows in a profile.
 */
export async function appMessages() {
  return Object.fromEntries(Object.entries(loadMessages(await requestLocale())).filter(([area]) => !SERVER_AREAS.includes(area)));
}

/** What the signed-in person, then the workspace, chose for dates and numbers. Nobody signed in: nothing chosen. */
export const getUserLocale = cache(async (): Promise<UserLocale> => {
  const user = await getSignedInUser();
  if (!user) return { language: DEFAULT_LOCALE };
  const settings = (await getWorkspace(user.workspaceId))?.settings;
  return { ...resolveUserLocale(user.settings, settings), firmTimeZone: readWorkspaceSettings(settings)["workspace.timezone"] ?? DEFAULTS["workspace.timezone"] };
});

export default getRequestConfig(async () => {
  const locale = await requestLocale();
  return { locale, messages: loadMessages(locale) };
});
