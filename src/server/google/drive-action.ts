import "server-only";
/*
 * 7.5: one wrapper for every Drive server action. Signs the person in, refuses guests (clients have no Google connection and
 * never get Drive content, E4), and maps DriveError, validation and unknown failures to { ok: false, error, code } without leaking
 * internals. Every Drive action file uses this; none writes its own.
 */
import { z } from "zod";
import { getCurrentUser } from "../session";
import { DriveError } from "./drive-client";

export type DriveResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
export type DriveUser = Awaited<ReturnType<typeof getCurrentUser>>;

export async function driveAction<T>(fn: (user: DriveUser) => Promise<T>): Promise<DriveResult<T>> {
  try {
    const user = await getCurrentUser();
    if (user.role === "guest") return { ok: false, error: "Google Drive isn't available to guests.", code: "FORBIDDEN" };
    return { ok: true, data: await fn(user) };
  } catch (e) {
    if (e instanceof DriveError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again.", code: "VALIDATION" };
    if (e && typeof e === "object" && "digest" in e) throw e; // redirect() / notFound()
    console.error("[drive]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
export const ctxOf = (u: DriveUser) => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });
