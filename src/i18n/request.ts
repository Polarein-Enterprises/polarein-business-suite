/* 7.8 GP-14: next-intl's request configuration, without locale in the URL (next.config.ts: createNextIntlPlugin()). */
import { cache } from "react";
import { getRequestConfig } from "next-intl/server";
import { getSignedInUser, getWorkspace } from "@/server/session";
import { DEFAULT_LOCALE, SHARED_AREAS, pickLocale } from "./config";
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

export default getRequestConfig(async () => {
  const locale = await requestLocale();
  return { locale, messages: loadMessages(locale) };
});
