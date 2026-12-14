"use server";

/*
 * 7.2.14 Dashboards (TB-14): create a `kind = 'dashboard'` page and update its multi-table widgets grid.
 */
import { eq } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dashboardWidgetsListSchema, type DashboardWidget } from "@/lib/dashboards";
import { db, schema } from "./db";
import { AppError, lastSiblingPosition, requirePage, requireTeamspace } from "./pages";
import { touch } from "./page-data";
import { getCurrentUser } from "./session";

const { pages } = schema;
const uuid = z.uuid();

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check dashboard settings and try again." };
    throw e;
  }
}

/** Creates a new Dashboard page (`kind = "dashboard"`) at the end of its parent or teamspace. */
export async function createDashboard(input: { teamspaceId?: string | null; parentId?: string | null; title?: string }) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ teamspaceId: uuid.nullish(), parentId: uuid.nullish(), title: z.string().trim().max(200).optional() }).parse(input);
    let home: { teamspaceId: string | null; ownerId: string | null };
    if (v.parentId) {
      const parent = await requirePage(user, v.parentId);
      if (parent.deletedAt) throw new AppError("CONFLICT", "That page is in Trash.");
      home = { teamspaceId: parent.teamspaceId, ownerId: parent.ownerId };
    } else if (v.teamspaceId) {
      await requireTeamspace(user, v.teamspaceId);
      home = { teamspaceId: v.teamspaceId, ownerId: null };
    } else {
      home = { teamspaceId: null, ownerId: user.id };
    }
    const position = generateKeyBetween(await lastSiblingPosition(home, v.parentId ?? null), null);
    const [row] = await db
      .insert(pages)
      .values({
        workspaceId: user.workspaceId,
        teamspaceId: home.teamspaceId,
        ownerId: home.ownerId,
        parentId: v.parentId ?? null,
        kind: "dashboard",
        title: v.title || "Untitled dashboard",
        position,
        props: { widgets: [] },
        createdBy: user.id,
        ...touch(user),
      })
      .returning({ id: pages.id });
    return row.id;
  });
}

/** Persists the ordered list of widgets (`view`, `chart`, `kpi`) on a Dashboard page. */
export async function saveDashboardWidgets(pageId: string, widgets: DashboardWidget[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "edit");
    if (page.kind !== "dashboard" || page.deletedAt) throw new AppError("VALIDATION", "Page isn't an active dashboard.");
    const parsed = dashboardWidgetsListSchema.parse(widgets);
    await db
      .update(pages)
      .set({
        props: { ...(page.props ?? {}), widgets: parsed },
        ...touch(user),
      })
      .where(eq(pages.id, page.id));
  });
}
