/*
 * 7.6 AC-17: one way to write an admin log line. Pass the caller's transaction so the line commits or rolls back with the change
 * it records. Labels are copied at write time so the line still reads after the person or page is gone; the table is append-only
 * (trigger audit_log_append_only, docs/migrations/7.6-access.sql). Never put secrets or tokens in `detail`.
 */
import "server-only";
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

/* ---- Reading the log (AC-17). Every query is scoped to one workspace; nothing here writes. ---- */
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLabel } from "@/lib/audit-labels";

export const AUDIT_PAGE = 50;
export const AUDIT_CSV_CHUNK = 5000;
export const AUDIT_CSV_MAX = 100_000;

// Postgres keeps microseconds, the cursor (a JS Date) milliseconds: order and compare at milliseconds so none are skipped.
const ms = sql`date_trunc('milliseconds', ${schema.auditLog.createdAt})`;

export const auditFilterSchema = z.object({
  actorId: z.uuid().nullish(),
  action: z.string().max(80).nullish(),
  target: z.string().trim().max(80).nullish(),
  from: z.iso.datetime().nullish(),
  to: z.iso.datetime().nullish(),
  cursor: z.object({ at: z.iso.datetime(), id: z.uuid() }).nullish(),
});
export type AuditFilter = z.input<typeof auditFilterSchema>;

const escLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

const SECRET_KEY = /token|secret|password|passwd|api[_-]?key|authorization|cookie|credential/i;
/** Defence in depth: writers must never put secrets in `detail`, but a stray one is masked on screen and in the CSV. */
export function redactDetail(v: unknown, depth = 0): unknown {
  if (depth > 6) return "…";
  if (Array.isArray(v)) return v.map((x) => redactDetail(x, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? "[hidden]" : redactDetail(x, depth + 1)]));
  return v;
}

/** A CSV cell that a spreadsheet can't run as a formula: a leading apostrophe on =, +, -, @, tab or CR (as 7.2's export). */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export type AuditLine = {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  targetType: string | null;
  targetLabel: string | null;
  page: { id: string; title: string } | null;
  detail: Record<string, unknown>;
};

/** One page of the log, newest first. Old rows (no labels) fall back to the live person and page names. */
export async function queryAudit(workspaceId: string, input: AuditFilter, limit = AUDIT_PAGE): Promise<{ rows: AuditLine[]; next: { at: string; id: string } | null }> {
  const f = auditFilterSchema.parse(input);
  const a = schema.auditLog;
  const found = await db
    .select({ id: a.id, at: a.createdAt, actor: sql<string | null>`coalesce(${a.actorLabel}, ${schema.users.name})`, action: a.action, targetType: a.targetType, targetLabel: a.targetLabel, pageId: schema.pages.id, pageTitle: schema.pages.title, detail: a.detail })
    .from(a)
    .leftJoin(schema.users, eq(schema.users.id, a.actorId))
    .leftJoin(schema.pages, eq(schema.pages.id, a.pageId))
    .where(
      and(
        eq(a.workspaceId, workspaceId),
        f.actorId ? eq(a.actorId, f.actorId) : undefined,
        f.action ? eq(a.action, f.action) : undefined,
        f.target ? sql`coalesce(${a.targetLabel}, ${schema.pages.title}, '') ilike ${`%${escLike(f.target)}%`}` : undefined,
        f.from ? gte(a.createdAt, new Date(f.from)) : undefined,
        f.to ? lt(a.createdAt, new Date(f.to)) : undefined,
        f.cursor ? sql`(${ms}, ${a.id}) < (${f.cursor.at}::timestamptz, ${f.cursor.id}::uuid)` : undefined,
      ),
    )
    .orderBy(desc(ms), desc(a.id))
    .limit(limit + 1);
  const rows: AuditLine[] = found.slice(0, limit).map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    actor: r.actor,
    action: r.action,
    targetType: r.targetType,
    targetLabel: r.targetLabel ?? (r.pageId ? r.pageTitle || "Untitled" : null),
    page: r.pageId ? { id: r.pageId, title: r.pageTitle || "Untitled" } : null,
    detail: redactDetail(r.detail) as Record<string, unknown>,
  }));
  const last = rows.at(-1);
  return { rows, next: found.length > limit && last ? { at: last.at, id: last.id } : null };
}

const CSV_HEAD = ["When (UTC)", "Who", "Action", "Action code", "Target type", "Target", "Detail"];
export const auditCsvLine = (r: AuditLine) => [r.at, r.actor ?? "", auditLabel(r.action), r.action, r.targetType ?? "", r.targetLabel ?? "", Object.keys(r.detail).length ? JSON.stringify(r.detail) : ""].map(csvCell).join(",") + "\r\n";

/** The filtered log as a CSV stream, 5,000 rows at a time, at most 100,000 rows. `onDone` gets the row count. */
export function auditCsvStream(workspaceId: string, filter: AuditFilter, onDone: (rows: number) => Promise<void>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let cursor = filter.cursor ?? null;
  let sent = 0;
  let started = false;
  return new ReadableStream({
    async pull(c) {
      if (!started) {
        started = true;
        c.enqueue(enc.encode("\uFEFF" + CSV_HEAD.map(csvCell).join(",") + "\r\n"));
        return;
      }
      if (sent >= AUDIT_CSV_MAX || (sent > 0 && !cursor)) {
        await onDone(sent);
        c.close();
        return;
      }
      const { rows, next } = await queryAudit(workspaceId, { ...filter, cursor }, Math.min(AUDIT_CSV_CHUNK, AUDIT_CSV_MAX - sent));
      sent += rows.length;
      cursor = next;
      c.enqueue(enc.encode(rows.map(auditCsvLine).join("")));
      if (!next && rows.length === 0) {
        await onDone(sent);
        c.close();
      }
    },
  });
}
