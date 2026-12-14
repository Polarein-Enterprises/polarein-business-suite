import type { Metadata, Viewport } from "next";
import { TooltipProvider } from "@/components/ui/Tooltip";
import { fontVariables } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "PBS", template: "%s · PBS" },
  applicationName: "Polarein Business Suite",
};

/** One theme: black, like Reckon. */
export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark", interactiveWidget: "resizes-content" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVariables} style={{ colorScheme: "dark" }}>
      <body className="min-h-dvh bg-canvas text-ink antialiased">
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
