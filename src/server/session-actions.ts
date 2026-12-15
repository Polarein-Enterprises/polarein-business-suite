"use server";
/* Settings ▸ Sessions and devices: the list, and Log out per session / of all others. Audit-logged like other settings. */
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hashToken, isToken, SESSION_COOKIE } from "@/lib/auth";
import { parseUserAgent } from "@/lib/user-agent";
import { audit } from "./org-run";
import { activeSessions, revokeOthers, revokeSession } from "./sessions";
import { getBaseUser, getCurrentUser, getSignedInEmail } from "./session";

export type SessionRow = { id: string; device: string; kind: "desktop" | "phone" | "tablet"; ip: string | null; signedInAt: string; lastActive: string; current: boolean };

async function who() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return { email: await getSignedInEmail(), currentId: isToken(token) ? hashToken(token) : null, me: (await getBaseUser()) ?? (await getCurrentUser()) };
}

export async function listSessions(): Promise<SessionRow[]> {
  const { email, currentId } = await who();
  if (!email) return [];
  return (await activeSessions(email)).map((s) => {
    const d = parseUserAgent(s.userAgent);
    return { id: s.id, device: `${d.browser} on ${d.os}`, kind: d.kind, ip: s.ip, signedInAt: s.createdAt.toISOString(), lastActive: s.lastSeen.toISOString(), current: s.id === currentId };
  });
}

type Done = { ok: true } | { ok: false; error: string };

export async function logOutSession(id: unknown): Promise<Done> {
  const r = z.string().regex(/^[0-9a-f]{64}$/).safeParse(id);
  const { email, currentId, me } = await who();
  if (!r.success || !email) return { ok: false, error: "That session no longer exists." };
  if (r.data === currentId) return { ok: false, error: "Use Log out in the account menu for this device." };
  if (!(await revokeSession(email, r.data))) return { ok: false, error: "That session no longer exists." };
  await audit(me, "account.session.revoke", { scope: "one" });
  revalidatePath("/settings/sessions");
  return { ok: true };
}

export async function logOutOtherSessions(): Promise<Done & { count?: number }> {
  const { email, currentId, me } = await who();
  if (!email) return { ok: false, error: "Not signed in." };
  const count = await revokeOthers(email, currentId);
  await audit(me, "account.session.revoke", { scope: "others", count });
  revalidatePath("/settings/sessions");
  return { ok: true, count };
}
