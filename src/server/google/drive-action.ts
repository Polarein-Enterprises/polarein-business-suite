import { unstable_rethrow } from "next/navigation";
import "server-only";
/*
 * 7.5: one wrapper for every Drive server action. Signs the person in, refuses guests (clients have no Google connection and
 * never get Drive content, E4), and maps DriveError, validation and unknown failures to { ok: false, error, code } without leaking
 * internals. Every Drive action file uses this; none writes its own.
 */
import { z } from "zod";
import { AppError } from "../pages";
import { getCurrentUser } from "../session";
import { DriveError } from "./drive-client";

export type DriveResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
export type DriveUser = Awaited<ReturnType<typeof getCurrentUser>>;

/** `guests: true` lets a client through, for the one action that answers them without a Google call (resolving a card). */
export async function driveAction<T>(fn: (user: DriveUser) => Promise<T>, o: { guests?: boolean } = {}): Promise<DriveResult<T>> {
  try {
    const user = await getCurrentUser();
    if (user.role === "guest" && !o.guests) return { ok: false, error: "Google Drive isn't available to guests.", code: "FORBIDDEN" };
    return { ok: true, data: await fn(user) };
  } catch (e) {
    if (e instanceof DriveError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof AppError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again.", code: "VALIDATION" };
    unstable_rethrow(e); // redirect() / notFound()
    console.error("[drive]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
export const ctxOf = (u: DriveUser) => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });
