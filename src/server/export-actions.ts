"use server";
/*
 * 7.8 GP-4: Settings ▸ Organisation ▸ Data. Owners only. Ask for the full export, list the asks, and get a one-time download token:
 * POST it as the `token` form field to the returned url (app/api/organisation/exports/[id]).
 */
import { z } from "zod";
import { db } from "./db";
import { ExportError, issueDownload, requestExport } from "./general/export";
import { requireOwner, run, type OrgResult } from "./org-run";
import { AppError } from "./pages";

const asApp = <T>(p: Promise<T>) =>
  p.catch((e) => {
    throw e instanceof ExportError ? new AppError("FORBIDDEN", e.message) : e;
  });

export async function requestWorkspaceExport(confirmName: string): Promise<OrgResult> {
  return run(async () => {
    const user = await requireOwner();
    await asApp(requestExport(db.$client, user, z.string().max(200).parse(confirmName)));
    return "The export is being made. You can download it here once, within 24 hours of it being ready.";
  });
}

export type WorkspaceExport = { id: string; status: string; bytes: number | null; error: string | null; createdAt: string; expiresAt: string | null; mine: boolean };

export async function listWorkspaceExports(): Promise<WorkspaceExport[]> {
  const user = await requireOwner();
  const rows = await db.$client<{ id: string; status: string; bytes: string | null; error: string | null; created_at: string; expires_at: string | null; mine: boolean | null }[]>`
    select id, status, bytes, error, created_at, expires_at, requested_by = ${user.id} as mine from workspace_exports
    where workspace_id = ${user.workspaceId} order by created_at desc limit 10`;
  return rows.map((r) => ({ id: r.id, status: r.status, bytes: r.bytes === null ? null : Number(r.bytes), error: r.error, createdAt: new Date(r.created_at).toISOString(), expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null, mine: Boolean(r.mine) }));
}

export async function createExportDownload(exportId: string): Promise<{ ok: true; url: string; token: string } | { ok: false; error: string }> {
  try {
    const user = await requireOwner();
    const id = z.uuid().parse(exportId);
    return { ok: true, url: `/api/organisation/exports/${id}`, token: await issueDownload(db.$client, user, id) };
  } catch (e) {
    if (e instanceof ExportError || e instanceof AppError) return { ok: false, error: e.message };
    throw e;
  }
}
