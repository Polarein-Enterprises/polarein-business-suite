"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * The page area enters on every route change and on first load, the way a Reckon view appears: the `enter`
 * utility (stagger spring, 8 px rise, 200 ms fade); rows inside add their own `enter` 30 ms apart (capped at
 * 180 ms). Keyed by pathname, so search-param changes don't replay it. Pure CSS, so the server HTML animates on
 * first paint; reduced motion is a 150 ms fade.
 */
export function RouteEnter({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="enter">
      {children}
    </div>
  );
}
