"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { decideConsent, oauthOrigin } from "@/server/mcp/oauth";
import { getCurrentUser } from "@/server/session";
import { headers } from "next/headers";

const schema = z.object({ consentId: z.uuid(), approve: z.enum(["1", "0"]), write: z.string().optional() });

/** Allow or Cancel on the consent screen. Returns an error code only when nothing can be redirected to. */
export async function decideAction(formData: FormData): Promise<{ error: string } | void> {
  const user = await getCurrentUser();
  const p = schema.safeParse(Object.fromEntries(formData));
  if (!p.success) return { error: "consent" };
  const r = await decideConsent(user, { consentId: p.data.consentId, approve: p.data.approve === "1", write: p.data.write === "on" }, oauthOrigin((await headers()).get("host")));
  if (!r.ok) return { error: r.reason };
  redirect(r.redirectTo);
}
