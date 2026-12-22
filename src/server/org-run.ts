/*
 * Shared by the Settings ▸ Organisation server actions (org-actions.ts and its siblings): run one change, map
 * refusals to { ok: false, error }, refresh the app shell; who may change the organisation; the audit row.
 */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canManageOrg, type OrgCapability } from "@/lib/org";
import { hasCapability } from "./capabilities";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";

export type OrgResult = { ok: true; message?: string } | { ok: false; error: string };

export async function run(fn: () => Promise<string | void>): Promise<OrgResult> {
  try {
    const message = await fn();
    revalidatePath("/", "layout");
    return message ? { ok: true, message } : { ok: true };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** Owners and admins; anyone else is refused. */
export async function requireAdmin(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change this.");
  return user;
}

/** Owners and admins, or a Member whose custom role holds `cap` (7.6 AC-20); anyone else is refused. */
export async function requireCapability(cap: OrgCapability): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!(await hasCapability(user, cap))) throw new AppError("FORBIDDEN", "Only organisation owners and admins can change this.");
  return user;
}

/** Owners only (Security, transfer, delete). */
export async function requireOwner(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (user.role !== "owner") throw new AppError("FORBIDDEN", "Only organisation owners can change this.");
  return user;
}

type Tx = Pick<typeof db, "insert">;
/** One audit_log row for this organisation; pass the transaction to write it inside one. */
export const audit = (user: Pick<CurrentUser, "id" | "workspaceId">, action: string, detail: Record<string, unknown>, q: Tx = db) =>
  q.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action, detail });
