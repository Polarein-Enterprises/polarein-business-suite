/*
 * 7.7 digest unsubscribe: the public page a digest email links to. GET only shows the button and never acts
 * (mail scanners open links); the button posts the signed token to unsubscribeDigest (notification-prefs-actions.ts).
 * Outside the app shell, so no sign-in. No-store and noindex come from next.config.ts and the metadata below.
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { areaMessages } from "@/i18n/request";
import { UnsubscribeButton } from "./UnsubscribeButton";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.unsubscribe");
  return { title: t("title"), robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };
}

export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 24, background: "var(--bg, Canvas)", color: "var(--fg, CanvasText)" }}>
      <NextIntlClientProvider messages={await areaMessages("public")}>
        <UnsubscribeButton token={token} />
      </NextIntlClientProvider>
    </main>
  );
}
