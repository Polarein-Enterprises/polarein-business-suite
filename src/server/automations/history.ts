"use server";

/* 7.9: what connectors, webhooks and workflows changed on one row, for its history dialog. */
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { isClient } from "@/lib/access";
import { sourceLabel } from "@/lib/automations/source-label";
import { db, schema } from "../db";
import { hiddenPropIds } from "../hidden-props";
import { getProps } from "../databases";
import { requirePage } from "../pages";
import { getCurrentUser } from "../session";

export type RowChange = { id: string; at: string; by: string; created: boolean; columns: string[] };

export async function listRowChanges(pageId: string): Promise<RowChange[]> {
  const user = await getCurrentUser();
  const page = await requirePage(user, z.uuid().parse(pageId), "view");
  if (isClient(user) || !page.parentId) return [];
  const { rowChangeLog } = schema;
  const rows = await db.select().from(rowChangeLog).where(eq(rowChangeLog.pageId, page.id)).orderBy(desc(rowChangeLog.at)).limit(50);
  if (!rows.length) return [];
  const hidden = await hiddenPropIds(user, page.parentId);
  const props = await getProps(page.parentId);
  const names = new Map(props.filter((p) => !hidden.has(p.id)).map((p) => [p.id, p.name]));
  const title = props.find((p) => p.type === "title")?.name;
  const changes = rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    by: sourceLabel(r.kind, r.label),
    created: r.created,
    columns: r.propIds.flatMap((c) => (c === "title" ? (title ?? []) : (names.get(c) ?? []))),
  }));
  return changes.filter((c) => c.created || c.columns.length); // a change to hidden columns alone isn't told either
}
