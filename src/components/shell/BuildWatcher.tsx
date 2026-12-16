"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { isNewBuild, isStaleAction } from "@/lib/version-skew";

/**
 * Renders nothing. When the tab regains focus it re-fetches the current route (router.refresh: sidebar and page pick up
 * changes made elsewhere, client state kept) and checks /api/version; if the server is a newer build, the next
 * navigation is a full page load. A server action from an old build ("Failed to find Server Action") reloads at once.
 */
export function BuildWatcher({ id }: { id: string }) {
  const stale = useRef(false);
  const path = useRef<string | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const lastRefresh = useRef(Date.now());

  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "hidden") return;
      // Layouts (the sidebar) aren't re-fetched on client navigation, so pull fresh data when the person comes back (at most every 5 s).
      if (Date.now() - lastRefresh.current > 5000) {
        lastRefresh.current = Date.now();
        router.refresh();
      }
      fetch("/api/version", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((v: { id?: string } | null) => {
          if (isNewBuild(id, v?.id)) stale.current = true;
        })
        .catch(() => {});
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      // One reload per minute at most, so a genuinely broken action can't loop.
      if (!isStaleAction(e.reason) || Date.now() - Number(sessionStorage.getItem("pbs-skew-reload") ?? 0) < 60_000) return;
      sessionStorage.setItem("pbs-skew-reload", String(Date.now()));
      location.reload();
    };
    check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [id, router]);

  useEffect(() => {
    if (path.current !== null && path.current !== pathname && stale.current) location.reload();
    path.current = pathname;
  }, [pathname]);

  return null;
}
