/* 7.8 GP-13, GP-14: text and formats for every client component of the signed-in app. Used once, in src/app/(app)/layout.tsx. */
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { appMessages, getUserLocale } from "./request";
import { UserLocaleProvider } from "./user-locale";

export async function AppProviders({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider messages={await appMessages()}>
      <UserLocaleProvider value={await getUserLocale()}>{children}</UserLocaleProvider>
    </NextIntlClientProvider>
  );
}
