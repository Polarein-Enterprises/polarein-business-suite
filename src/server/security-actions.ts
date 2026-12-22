"use server";

/* Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4): owners change it, one audit row per save. */
import { asc, eq } from "drizzle-orm";
import type { Security } from "@/lib/org-security";
import { db, schema } from "./db";
import { applySecurityPatch } from "./org-security";
import { requireCapability, requireOwner, run } from "./org-run";
import { queryAudit, type AuditFilter, type AuditLine } from "./audit";

const { auditLog, users } = schema;

export type AuditRow = AuditLine;

/**
 * Audit log (spec §2.4, 7.6 AC-17), this organisation only, newest first, 50 at a time. `cursor` is the last row shown
 * (its time and id), so "Load more" never repeats or skips rows written meanwhile. Owners and admins.
 */
export async function listAudit(input: AuditFilter = {}): Promise<{ rows: AuditRow[]; next: { at: string; id: string } | null }> {
  const user = await requireCapability("view_audit");
  return queryAudit(user.workspaceId, input);
}

/** The filter choices: everyone who has an entry here, and the actions recorded. */
export async function auditFilters() {
  const user = await requireCapability("view_audit");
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
    await db.transaction((tx) => applySecurityPatch(user, patch, tx));
  });
}
