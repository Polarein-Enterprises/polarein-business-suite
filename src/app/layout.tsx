import type { Metadata, Viewport } from "next";
import { eq } from "drizzle-orm";
import { SIDEBAR_SCRIPT } from "@/lib/sidebar";
import { DEFAULTS, resolveSettings, toDataAttrs } from "@/lib/appearance";
import { db, schema } from "@/server/db";
import { getCurrentUser } from "@/server/session";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "PBS", template: "%s · PBS" },
  applicationName: "Polarein Business Suite",
};

/** Black, like Reckon, by default; Settings ▸ Appearance can pick graphite or paper (data-theme below). */
export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark", interactiveWidget: "resizes-content" };

/**
 * Appearance tokens (ui.theme, density, dividers, accent, icons, motion: DESIGN.md "Configurable appearance") as
 * data attributes on <html>, resolved workspace default < person. Defaults when there is no person (public pages,
 * an unseeded database), so the root layout always renders.
 */
async function appearanceAttrs() {
  try {
    const user = await getCurrentUser();
    const [ws] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, user.workspaceId));
    return toDataAttrs(resolveSettings(DEFAULTS, ws?.settings, user.settings));
  } catch {
    return toDataAttrs({});
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const attrs = await appearanceAttrs();
  return (
    <html lang="en" className={fontVariables} style={{ colorScheme: attrs["data-theme"] === "paper" ? "light" : "dark" }} {...attrs} suppressHydrationWarning>
      <head>
        {/* Sidebar collapsed state and width, before the first paint (src/components/shell/SidebarCollapse.tsx). */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas text-ink antialiased">
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
