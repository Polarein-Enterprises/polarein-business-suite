"use server";
/*
 * Dev-only "View as": act as another person from the people table to test access (7.6) before sign-in exists.
 * Refused in production; the cookie is ignored there too (src/server/session.ts).
 */
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { VIEW_AS_COOKIE, viewAsAllowed } from "./session";

export async function setViewAs(userId: string | null) {
  if (!viewAsAllowed()) return { ok: false as const, error: "View as is only for development." };
  const jar = await cookies();
  if (userId) jar.set(VIEW_AS_COOKIE, z.uuid().parse(userId), { httpOnly: true, sameSite: "lax", path: "/" });
  else jar.delete(VIEW_AS_COOKIE);
  revalidatePath("/", "layout");
  return { ok: true as const };
}
