"use client";

import { usePathname } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";

/**
 * The page area enters on every route change and on first load, the way a Reckon view appears: the `enter`
 * utility (stagger spring rise, 200 ms fade) with Reckon's tab-panel rise of 6 px. Rows inside add their own
 * 12 px `enter`, 30 ms apart. Keyed by pathname, so search-param changes don't replay it. Pure CSS, so the
 * server HTML animates on first paint; reduced motion is a 150 ms fade.
 */
export function RouteEnter({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="enter" style={{ "--enter-rise": "6px" } as CSSProperties}>
      {children}
    </div>
  );
}
