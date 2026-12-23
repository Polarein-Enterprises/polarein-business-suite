"use server";
/*
 * 4C page verification: "Verified by <person> until <date>" (pages.verified_by, verified_until; no expiry
 * when until is null). Past its date the page shows "Expired". Anyone who can edit the page can verify it.
 */
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db, schema } from "./db";
import { AppError, requirePage, requireNotTrashed } from "./pages";
import { getCurrentUser } from "./session";

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
export type Verification = { byName: string | null; until: string | null } | null;
const { pages, users } = schema;

export async function getVerification(pageId: string): Promise<Verification> {
  const user = await getCurrentUser();
  const page = await requirePage(user, z.uuid().parse(pageId), "view");
  if (!page.verifiedBy) return null;
  const [by] = await db.select({ name: users.name }).from(users).where(eq(users.id, page.verifiedBy));
  return { byName: by?.name ?? null, until: page.verifiedUntil?.toISOString() ?? null };
}

/** days: verify for that many days, 0 for no expiry, null to remove the verification. */
export async function setVerification(pageId: string, days: number | null): Promise<Result<Verification>> {
  try {
    const v = z.object({ pageId: z.uuid(), days: z.union([z.literal(0), z.literal(7), z.literal(30), z.literal(90)]).nullable() }).parse({ pageId, days });
    const user = await getCurrentUser();
    requireNotTrashed(await requirePage(user, v.pageId, "edit"));
    const until = v.days ? new Date(Date.now() + v.days * 86_400_000) : null;
    await db.update(pages).set(v.days === null ? { verifiedBy: null, verifiedUntil: null } : { verifiedBy: user.id, verifiedUntil: until }).where(eq(pages.id, v.pageId));
    revalidatePath(`/p/${v.pageId}`);
    return { ok: true, data: v.days === null ? null : { byName: user.name, until: until?.toISOString() ?? null } };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}
