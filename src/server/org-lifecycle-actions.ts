"use server";
/*
 * Settings ▸ Organisation ▸ General ▸ Danger zone (docs/org-settings-spec.md §2.6): leave, transfer ownership,
 * delete and cancel deletion. The rules and the writes are in org-lifecycle.ts; here: who is asking, the audit-ed
 * transaction, then where the browser goes next.
 */
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WORKSPACE_COOKIE } from "@/lib/auth";
import { deleteNameMatches, deletesOn } from "@/lib/org-lifecycle";
import { cookieOptions, endSession } from "./auth";
import { db } from "./db";
import { leaveOrg, membershipRows, setOrgDeleted, transferOwnership as transfer } from "./org-lifecycle";
import { requireOwner, run, type OrgResult } from "./org-run";
import { AppError } from "./pages";
import { getCurrentUser, getSignedInEmail, getWorkspace, VIEW_AS_COOKIE } from "./session";
import { handleUserRemoved } from "./user-removed";

/** In a transaction; a refusal rolls it back and comes back as { ok: false, error }. */
const inTx = (fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<string | null | void>) =>
  db.transaction(async (tx) => {
    const err = await fn(tx);
    if (err) throw new AppError("FORBIDDEN", err);
  });

/** After leaving or deleting: the oldest other organisation I'm in and Home, else signed out to /login with `note`. */
async function moveOn(leftId: string, note: string): Promise<never> {
  const email = await getSignedInEmail();
  const next = email ? (await membershipRows(email)).find((r) => r.workspaceId !== leftId) : undefined;
  const jar = await cookies();
  jar.delete(VIEW_AS_COOKIE);
  revalidatePath("/", "layout");
  if (next) {
    jar.set(WORKSPACE_COOKIE, next.workspaceId, cookieOptions(365 * 86400));
    redirect("/");
  }
  await endSession();
  redirect(`/login?m=${encodeURIComponent(note)}`);
}

/** Leave organisation: everyone except the last active owner. */
export async function leaveOrganisation(): Promise<OrgResult> {
  const user = await getCurrentUser();
  const name = (await getWorkspace(user.workspaceId))?.name ?? "the organisation";
  const r = await run(() => inTx((tx) => leaveOrg(user, tx)));
  // After the commit, as for someone an admin removes: voice profile, Google, connected apps, API tokens, push, open connections.
  if (r.ok) await handleUserRemoved(user.workspaceId, user.id);
  return r.ok ? moveOn(user.workspaceId, `You've left ${name}.`) : r;
}

/** Transfer ownership (keepMe false: I become an admin) or Make owner (keepMe true). Owners only. */
export async function transferOwnership(targetUserId: string, keepMe: boolean): Promise<OrgResult> {
  return run(async () => {
    const user = await requireOwner();
    const id = z.uuid().parse(targetUserId);
    await inTx((tx) => transfer(user, id, z.boolean().parse(keepMe), tx));
  });
}

/** Delete organisation: owners, with the name typed exactly. Marks it deleted; any owner can cancel for 7 days. */
export async function deleteOrganisation(confirmName: string): Promise<OrgResult> {
  let name = "";
  const r = await run(async () => {
    const user = await requireOwner();
    const ws = await getWorkspace(user.workspaceId);
    name = ws?.name ?? "";
    if (ws?.deletedAt) throw new AppError("CONFLICT", "This organisation is already being deleted.");
    if (!deleteNameMatches(String(confirmName ?? ""), name)) throw new AppError("VALIDATION", "Type the organisation's name exactly to confirm.");
    await inTx((tx) => setOrgDeleted(user, true, tx));
  });
  return r.ok ? moveOn((await getCurrentUser()).workspaceId, `${name} will be deleted on ${deletesOn(new Date())}.`) : r;
}

/** Cancel deletion: owners, from the "{org} will be deleted on {date}" screen. */
export async function cancelOrganisationDeletion(): Promise<OrgResult> {
  return run(async () => {
    const user = await requireOwner();
    await inTx((tx) => setOrgDeleted(user, false, tx));
  });
}
