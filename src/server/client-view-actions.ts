"use server";
/*
 * 7.6 phase 9: server actions for client table views. Members share and scope a view (Full access on the table); clients read,
 * peek, export and approve through their own share only. Every export calls getCurrentUser, and client-views.ts re-checks the
 * rest (who the person is, that the share is theirs and live, that a row is in scope).
 */
import { z } from "zod";
import { expiryFor, keepExpiry } from "@/lib/access";
import { approveClientRow, exportClientView, listClientViewShares, peekClientRow, readClientView, removeClientViewShare, rowsAllShown, shareViewWithClient, updateClientViewScope, viewShareExpiry, type Decision, type ScopeInput } from "./client-views";
import { workspaceTimeZone } from "./views";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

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

const uuid = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish();
const cond: z.ZodType = z.lazy(() => z.union([z.object({ propId: z.uuid(), op: z.string().max(30), value: z.unknown().optional() }), group]));
const group: z.ZodType = z.object({ op: z.enum(["and", "or"]), children: z.array(cond).max(50) });
const scope = z.object({ extraFilter: group, fieldIds: z.array(z.uuid()).min(1).max(60), companyMode: z.boolean(), allowRowPeek: z.boolean(), allowExport: z.boolean(), allowApproveProp: z.uuid().nullable() });

export async function listViewShares(viewId: string) {
  return run(async () => listClientViewShares(await getCurrentUser(), uuid.parse(viewId)));
}

export async function shareView(viewId: string, who: { userId?: string; teamId?: string }, input: unknown, expiresOn?: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const w = z.object({ userId: z.uuid().optional(), teamId: z.uuid().optional() }).parse(who);
    return shareViewWithClient(user, uuid.parse(viewId), w, scope.parse(input) as ScopeInput, expiryFor(day.parse(expiresOn), await workspaceTimeZone(user.workspaceId)));
  });
}

/** 7.6 AC-10: asked before saving a share; a number means every row will be visible. */
export async function everyRowCount(viewId: string, input: unknown) {
  return run(async () => rowsAllShown(await getCurrentUser(), uuid.parse(viewId), scope.parse(input) as ScopeInput));
}

export async function changeViewScope(viewShareId: string, input: unknown, expiresOn?: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(viewShareId);
    const ends = expiresOn === undefined ? {} : { expiresAt: keepExpiry(await viewShareExpiry(user.workspaceId, id), day.parse(expiresOn), await workspaceTimeZone(user.workspaceId)) };
    await updateClientViewScope(user, id, { ...(scope.parse(input) as ScopeInput), ...ends });
  });
}

export async function unshareView(viewShareId: string) {
  return run(async () => removeClientViewShare(await getCurrentUser(), uuid.parse(viewShareId)));
}

export async function getClientView(viewShareId: string, offset = 0) {
  return run(async () => readClientView(await getCurrentUser(), uuid.parse(viewShareId), z.number().int().min(0).max(1_000_000).parse(offset)));
}

export async function peekRow(viewShareId: string, rowId: string) {
  return run(async () => peekClientRow(await getCurrentUser(), uuid.parse(viewShareId), uuid.parse(rowId)));
}

export async function exportView(viewShareId: string) {
  return run(async () => exportClientView(await getCurrentUser(), uuid.parse(viewShareId)));
}

export async function decideRow(viewShareId: string, rowId: string, decision: Decision, comment?: string) {
  return run(async () => approveClientRow(await getCurrentUser(), uuid.parse(viewShareId), uuid.parse(rowId), z.enum(["approve", "send_back"]).parse(decision), z.string().max(1000).optional().parse(comment) ?? ""));
}
