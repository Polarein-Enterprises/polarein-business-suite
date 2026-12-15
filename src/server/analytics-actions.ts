"use server";
/*
 * Settings ▸ Organisation ▸ General ▸ Page analytics: turn view tracking off or on (workspaces.settings
 * "analytics.trackViews", true when absent). Off stops recording views; edits, changes and the audit log carry on,
 * and views already recorded stay. Owners and admins only.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { TRACK_VIEWS_KEY } from "@/lib/page-events";
import { db, schema } from "./db";
import { audit, requireAdmin, run, type OrgResult } from "./org-run";

export async function setTrackViews(on: boolean): Promise<OrgResult> {
  return run(async () => {
    const user = await requireAdmin();
    const v = z.boolean().parse(on);
    const ws = schema.workspaces;
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ settings: ws.settings }).from(ws).where(eq(ws.id, user.workspaceId)).for("update");
      const s = { ...(row?.settings ?? {}) };
      if (v) delete s[TRACK_VIEWS_KEY];
      else s[TRACK_VIEWS_KEY] = false;
      await tx.update(ws).set({ settings: s }).where(eq(ws.id, user.workspaceId));
      await audit(user, "workspace.analytics", { trackViews: v }, tx);
    });
  });
}
