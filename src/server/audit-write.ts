/*
 * 7.6 AC-17: one way to write an admin log line (re-exported by audit.ts). No "server-only", so code the collab process loads can
 * use it. Pass the caller's transaction so the line commits or rolls back with the change it records. Labels are copied at write
 * time so the line still reads after the person or page is gone; the table is append-only (trigger audit_log_append_only,
 * docs/migrations/7.6-access.sql). Never put secrets or tokens in `detail`.
 */
import { db, schema } from "./db";

type Writer = Pick<typeof db, "insert">;

export type AuditEntry = {
  workspaceId: string;
  actorId: string | null;
  actorLabel?: string | null;
  action: string;
  pageId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  targetLabel?: string | null;
  detail?: Record<string, unknown>;
};

export async function writeAudit(q: Writer, e: AuditEntry): Promise<void> {
  await q.insert(schema.auditLog).values({
    workspaceId: e.workspaceId,
    actorId: e.actorId,
    actorLabel: e.actorLabel ?? null,
    action: e.action,
    pageId: e.pageId ?? null,
    targetType: e.targetType ?? null,
    targetId: e.targetId ?? null,
    targetLabel: e.targetLabel ?? null,
    detail: e.detail ?? {},
  });
}
