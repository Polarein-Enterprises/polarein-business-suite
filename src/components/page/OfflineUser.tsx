"use client";

/* Who is signed in (or viewed as), for naming this browser's offline page copies per person (src/lib/offline-cleanup.ts). */
import { createContext, type ReactNode } from "react";

export const OfflineUserContext = createContext<string | null>(null);

export function OfflineUser({ id, children }: { id: string; children: ReactNode }) {
  return <OfflineUserContext.Provider value={id}>{children}</OfflineUserContext.Provider>;
}
