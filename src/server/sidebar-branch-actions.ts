"use server";

/* The sidebar's branches that weren't sent with the page (src/server/pages.ts sidebarTree). A read. */
import { z } from "zod";
import { sidebarBranches } from "./pages";
import { getCurrentUser } from "./session";

const input = z.object({ open: z.array(z.uuid()).max(600), active: z.uuid().nullable() });

export async function loadSidebarBranches(open: string[], active: string | null) {
  const v = input.parse({ open, active });
  return sidebarBranches(await getCurrentUser(), v.open, v.active);
}
