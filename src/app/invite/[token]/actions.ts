"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isToken } from "@/lib/auth";
import { endSession } from "@/server/auth";
import { VIEW_AS_COOKIE } from "@/server/session";

/** Signs out and comes back to the invitation (signOut goes to /login and would lose it). */
export async function switchAccount(token: string) {
  // gate: public (it only ends this browser's own session)
  await endSession();
  (await cookies()).delete(VIEW_AS_COOKIE);
  redirect(isToken(token) ? `/invite/${token}` : "/login");
}
