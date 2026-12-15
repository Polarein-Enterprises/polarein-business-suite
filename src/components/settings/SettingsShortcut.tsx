"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";

/** sessionStorage: the last page outside Settings (Esc / ← go back to it) and the last settings page (⌘, reopens it). */
export const SETTINGS_FROM = "pbs.settings.from";
const SETTINGS_LAST = "pbs.settings.last";

/** Cmd/Ctrl+, opens Settings, as in VS Code, at the settings page used last. */
export function SettingsShortcut() {
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    sessionStorage.setItem(path.startsWith("/settings") ? SETTINGS_LAST : SETTINGS_FROM, path === "/settings" ? "/settings/account" : path);
  }, [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        router.push(sessionStorage.getItem(SETTINGS_LAST) ?? "/settings/account");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  return null;
}
