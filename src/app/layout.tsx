import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { SIDEBAR_SCRIPT } from "@/lib/sidebar";
import { DEFAULTS, resolveSettings, toDataAttrs } from "@/lib/appearance";
import { getSignedInUser, getWorkspace } from "@/server/session";
import { BuildWatcher } from "@/components/shell/BuildWatcher";
import { buildId } from "@/server/build-id";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { PressGuard } from "@/components/ui/PressGuard";
import { areaMessages } from "@/i18n/request";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "PBS", template: "%s · PBS" },
  applicationName: "Polarein Business Suite",
};

/** Light and dark follow the device by default; Settings ▸ Appearance can fix one (data-theme below, styled in globals.css). */
/* viewportFit "cover": the app draws under the notch and home indicator itself and pads with env(safe-area-inset-*). */
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
  colorScheme: "light dark",
  interactiveWidget: "resizes-content",
  viewportFit: "cover",
};

/**
 * Appearance tokens (ui.theme, density, dividers, accent, icons, motion: DESIGN.md "Configurable appearance") as
 * data attributes on <html>, resolved workspace default < person. Defaults when there is no person (public pages,
 * an unseeded database), so the root layout always renders.
 */
async function appearanceAttrs() {
  try {
    const user = await getSignedInUser();
    if (!user) return toDataAttrs({});
    const ws = await getWorkspace(user.workspaceId);
    return toDataAttrs(resolveSettings(DEFAULTS, ws?.settings, user.settings));
  } catch {
    return toDataAttrs({});
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const attrs = await appearanceAttrs();
  return (
    <html lang={await getLocale()} className={fontVariables} style={{ colorScheme: attrs["data-theme"] === "light" ? "light" : attrs["data-theme"] === "system" ? "light dark" : "dark" }} {...attrs} suppressHydrationWarning>
      <head>
        {/* Sidebar collapsed state and width, before the first paint (src/components/shell/SidebarCollapse.tsx). */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas text-ink antialiased">
        <NextIntlClientProvider messages={await areaMessages()}>
          <BuildWatcher id={buildId()} />
          <TooltipProvider>{children}</TooltipProvider>
          <PressGuard />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
