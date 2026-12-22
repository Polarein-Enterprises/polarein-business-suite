"use client";
/*
 * 7.8 GP-13, GP-14: the two Drive dialogs that open from plain functions draw with their own createRoot, outside the app's
 * providers. The app's text and the person's formats are kept here as the screen reads them, and handed to the new root.
 */
import { NextIntlClientProvider, useLocale, useMessages, type AbstractIntlMessages } from "next-intl";
import { useEffect, type ReactNode } from "react";
import { UserLocaleProvider, useUserLocale } from "@/i18n/user-locale";
import type { UserLocale } from "@/lib/format";
import common from "../../../messages/en/common.json";
import drive from "../../../messages/en/drive.json";

// ponytail: English only until a screen has handed its own over (useGoogleConnected, which every page's menu calls). A caller
// that can pass them in itself (upload-client, the slash menu) would make this store unnecessary.
let kept: { locale: string; messages: AbstractIntlMessages; userLocale: UserLocale } = { locale: "en", messages: { common, drive }, userLocale: { language: "en" } };

export function useKeepAppText() {
  const locale = useLocale();
  const messages = useMessages();
  const userLocale = useUserLocale();
  useEffect(() => {
    kept = { locale, messages, userLocale };
  }, [locale, messages, userLocale]);
}

export const DetachedText = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale={kept.locale} messages={kept.messages}>
    <UserLocaleProvider value={kept.userLocale}>{children}</UserLocaleProvider>
  </NextIntlClientProvider>
);

/** For dates these screens show in the browser's own locale and zone. */
export const browserToday = () => {
  const { locale, timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return { locale, timeZone };
};
