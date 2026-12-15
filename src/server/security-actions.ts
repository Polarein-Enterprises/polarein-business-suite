"use server";

/* Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4): owners change it, one audit row per save. */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { readSecurity, securitySchema, type Security } from "@/lib/org-security";
import { db, schema } from "./db";
import { audit, requireAdmin, requireOwner, run } from "./org-run";

const { workspaces, auditLog, users, pages } = schema;

export type AuditRow = { id: string; at: string; actor: string | null; action: string; page: { id: string; title: string } | null; detail: Record<string, unknown> };
const PAGE = 50;
// Postgres keeps microseconds, the cursor (a JS Date) milliseconds: order and compare at milliseconds so none are skipped.
const ms = sql`date_trunc('milliseconds', ${auditLog.createdAt})`;
const filterSchema = z.object({ actorId: z.uuid().nullish(), action: z.string().max(80).nullish(), cursor: z.object({ at: z.iso.datetime(), id: z.uuid() }).nullish() });

/**
 * Audit log (spec §2.4), this organisation only, newest first, 50 at a time. `cursor` is the last row shown
 * (its time and id), so "Load more" never repeats or skips rows written meanwhile. Owners and admins.
 */
export async function listAudit(input: z.input<typeof filterSchema> = {}): Promise<{ rows: AuditRow[]; next: { at: string; id: string } | null }> {
  const user = await requireAdmin();
  const f = filterSchema.parse(input);
  const found = await db
    .select({ id: auditLog.id, at: auditLog.createdAt, actor: users.name, action: auditLog.action, pageId: pages.id, pageTitle: pages.title, detail: auditLog.detail })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .leftJoin(pages, eq(pages.id, auditLog.pageId))
    .where(
      and(
        eq(auditLog.workspaceId, user.workspaceId),
        f.actorId ? eq(auditLog.actorId, f.actorId) : undefined,
        f.action ? eq(auditLog.action, f.action) : undefined,
        f.cursor ? sql`(${ms}, ${auditLog.id}) < (${f.cursor.at}::timestamptz, ${f.cursor.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(ms), desc(auditLog.id))
    .limit(PAGE + 1);
  const rows = found.slice(0, PAGE).map((r) => ({ id: r.id, at: r.at.toISOString(), actor: r.actor, action: r.action, page: r.pageId ? { id: r.pageId, title: r.pageTitle || "Untitled" } : null, detail: r.detail }));
  const last = rows.at(-1);
  return { rows, next: found.length > PAGE && last ? { at: last.at, id: last.id } : null };
}

/** The filter choices: everyone who has an entry here, and the actions recorded. */
export async function auditFilters() {
  const user = await requireAdmin();
  const [people, actions] = await Promise.all([
    db.selectDistinct({ id: users.id, name: users.name }).from(auditLog).innerJoin(users, eq(users.id, auditLog.actorId)).where(eq(auditLog.workspaceId, user.workspaceId)).orderBy(asc(users.name)),
    db.selectDistinct({ action: auditLog.action }).from(auditLog).where(eq(auditLog.workspaceId, user.workspaceId)).orderBy(asc(auditLog.action)),
  ]);
  return { people, actions: actions.map((a) => a.action) };
}

/** Merge `patch` into workspaces.settings["org.security"]; other settings keys are kept. */
export async function saveSecurity(patch: Partial<Security>) {
  return run(async () => {
    const user = await requireOwner();
    await db.transaction(async (tx) => {
      const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId)).for("update");
      const before = readSecurity(ws?.settings);
      // Validate the merged whole (strict: unknown keys refused); a partial schema would fill defaults in.
      const next = securitySchema.parse({ ...before, ...patch });
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => before[k as keyof Security] !== v));
      if (!Object.keys(changed).length) return;
      await tx
        .update(workspaces)
        .set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": next })}::jsonb` })
        .where(eq(workspaces.id, user.workspaceId));
      await audit(user, "org.security", changed, tx);
    });
  });
}
