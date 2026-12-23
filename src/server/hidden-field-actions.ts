"use server";
/*
 * 7.6 AC-25: who a column is hidden from. Only organisation owners and admins read or change it; everyone else gets
 * "can't set". The change and its admin-log line commit together. The reading side is src/server/hidden-props.ts.
 */
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canManageOrg } from "@/lib/org";
import { parseTemplate, primaryOf } from "@/lib/title";
import type { Prop } from "@/lib/props/types";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { getProps } from "./databases";
import { AUDIENCES, type Audience } from "./hidden-props";
import { AppError, requirePage } from "./pages";
import { keepTitlesSafe } from "./prop-access";
import { getCurrentUser } from "./session";
import { reindexTable } from "./search/index";
import { tableNotify } from "./table-engine";

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the details and try again." };
    throw e;
  }
}

async function load(propId: string) {
  const [prop] = await db.select().from(schema.databaseProps).where(eq(schema.databaseProps.id, z.uuid().parse(propId)));
  if (!prop) throw new AppError("NOT_FOUND", "That column no longer exists.");
  return prop;
}

/** The title column, and any column a title template reads, are the row's name everywhere: they can't be hidden. */
function cannotHide(props: Pick<Prop, "id" | "name" | "type" | "config">[], propId: string): boolean {
  const primary = primaryOf(props);
  if (!primary) return false;
  if (primary.id === propId) return true;
  const template = primary.config?.title?.template;
  return Boolean(template && parseTemplate(template).some((p) => "ref" in p && p.ref === propId));
}

/** Current setting for the property editor: `canSet` is false for anyone but an owner or admin (then nothing else is sent). */
export async function getFieldVisibility(propId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    if (!canManageOrg(user.role)) return { canSet: false as const };
    const prop = await load(propId);
    await requirePage(user, prop.databasePageId, "view");
    const locked = cannotHide((await getProps(prop.databasePageId)) as Prop[], prop.id);
    return { canSet: true as const, hiddenFrom: prop.hiddenFrom as Audience[], locked };
  });
}

export async function setFieldVisibility(propId: string, hiddenFrom: Audience[]) {
  return run(async () => {
    const user = await getCurrentUser();
    if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only owners and admins can hide fields.");
    const next = [...new Set(z.array(z.enum(AUDIENCES)).max(2).parse(hiddenFrom))].sort();
    const prop = await load(propId);
    const table = await requirePage(user, prop.databasePageId, "edit");
    if (table.kind !== "database" || table.workspaceId !== user.workspaceId) throw new AppError("NOT_FOUND", "That column no longer exists.");
    if (next.length && cannotHide((await getProps(table.id)) as Prop[], prop.id)) throw new AppError("VALIDATION", "The title column can't be hidden.");
    const was = [...(prop.hiddenFrom ?? [])].sort();
    if (JSON.stringify(was) === JSON.stringify(next)) return next;
    await db.transaction(async (tx) => {
      // A title made from a formula that reads this column would show it (cannotHide covers only what the title names).
      await keepTitlesSafe(tx, user.workspaceId, () => tx.update(schema.databaseProps).set({ hiddenFrom: next }).where(eq(schema.databaseProps.id, prop.id)));
      await writeAudit(tx, {
        workspaceId: user.workspaceId,
        actorId: user.id,
        actorLabel: user.name,
        action: "field.visibility_changed",
        pageId: table.id,
        targetType: "field",
        targetId: prop.id,
        targetLabel: prop.name,
        detail: { table: table.title, from: was, to: next },
      });
      await tableNotify(tx, table.id);
    });
    await reindexTable(table.id).catch(() => {}); // rows already indexed keep the old open/hidden split until rebuilt; the search sweep catches a miss (the version holds the columns' visibility)
    revalidatePath("/", "layout");
    return next;
  });
}
