"use server";
/*
 * Settings ▸ Organisation ▸ Keys & connections (7.3 phase B). Owners and admins only for keys. Every result is the
 * masked view ({ set, hint }); a secret value is accepted here and never returned.
 */
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import type { PlatformId } from "@/lib/integrations";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { IntegrationError, listIntegrations, removeIntegration, saveIntegration, setEnabled, testIntegration, type IntegrationView } from "./integrations";
import { platformStates } from "./meetings/platforms";
import { getCurrentUser } from "./session";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const PATH = "/settings/organisation/keys";

async function admin<T>(fn: (u: Awaited<ReturnType<typeof getCurrentUser>>) => Promise<T>): Promise<R<T>> {
  try {
    const u = await getCurrentUser();
    if (!canManageOrg(u.role)) return { ok: false, error: "Only organisation owners and admins can change keys and connections." };
    const data = await fn(u);
    revalidatePath(PATH);
    return { ok: true, data };
  } catch (e) {
    if (e instanceof IntegrationError) return { ok: false, error: e.message };
    console.error("[integrations]", e instanceof Error ? e.message : e);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}

export const saveKeys = async (provider: string, values: Record<string, string>) =>
  admin(async (u): Promise<IntegrationView[]> => {
    await saveIntegration(u.workspaceId, u.id, provider, values);
    return listIntegrations(u.workspaceId);
  });

export const removeKeys = async (provider: string) =>
  admin(async (u): Promise<IntegrationView[]> => {
    await removeIntegration(u.workspaceId, u.id, provider);
    return listIntegrations(u.workspaceId);
  });

export const setProviderEnabled = async (provider: string, enabled: boolean) =>
  admin(async (u): Promise<IntegrationView[]> => {
    await setEnabled(u.workspaceId, u.id, provider, enabled);
    return listIntegrations(u.workspaceId);
  });

export const testKeys = async (provider: string) =>
  admin(async (u) => {
    const result = await testIntegration(u.workspaceId, provider, fetch, u.id);
    return { result, views: await listIntegrations(u.workspaceId) };
  });

/** What the New meeting dropdown shows this person: each platform's state (no secrets), their last choice's default is the caller's. */
export async function meetingPlatformStates(): Promise<R<{ id: PlatformId; label: string; state: "ready" | "needs_key" | "needs_connection"; hint: string }[]>> {
  try {
    const u = await getCurrentUser();
    return { ok: true, data: await platformStates({ workspaceId: u.workspaceId, userId: u.id, email: u.email }) };
  } catch {
    return { ok: false, error: "Couldn't load the video platforms." };
  }
}

/** Disconnect my Google account: deletes the stored tokens (and asks Google to revoke the refresh token). */
export async function disconnectGoogle(): Promise<R<null>> {
  try {
    const u = await getCurrentUser();
    const uc = schema.userConnections;
    const [c] = await db.select({ refresh: uc.refreshSealed }).from(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "google")));
    await db.delete(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "google")));
    if (c?.refresh) {
      const { open } = await import("./secret-box");
      try {
        await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: open(c.refresh) }), signal: AbortSignal.timeout(8000) });
      } catch {}
    }
    revalidatePath(PATH);
    return { ok: true, data: null };
  } catch {
    return { ok: false, error: "Couldn't disconnect. Try again." };
  }
}

export async function myGoogleConnection() {
  const u = await getCurrentUser();
  const uc = schema.userConnections;
  const [c] = await db.select({ email: uc.accountEmail, status: uc.status }).from(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "google")));
  return c ?? null;
}

/** Disconnect my Microsoft account: deletes the stored tokens (Microsoft has no revoke call for them). */
export async function disconnectMicrosoft(): Promise<R<null>> {
  try {
    const u = await getCurrentUser();
    const uc = schema.userConnections;
    await db.delete(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "microsoft")));
    revalidatePath(PATH);
    return { ok: true, data: null };
  } catch {
    return { ok: false, error: "Couldn't disconnect. Try again." };
  }
}

export async function myMicrosoftConnection() {
  const u = await getCurrentUser();
  const uc = schema.userConnections;
  const [c] = await db.select({ email: uc.accountEmail, status: uc.status }).from(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "microsoft")));
  return c ?? null;
}

/** Disconnect my Webex account: deletes the stored tokens. */
export async function disconnectWebex(): Promise<R<null>> {
  try {
    const u = await getCurrentUser();
    const uc = schema.userConnections;
    await db.delete(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "webex")));
    revalidatePath(PATH);
    return { ok: true, data: null };
  } catch {
    return { ok: false, error: "Couldn't disconnect. Try again." };
  }
}

export async function myWebexConnection() {
  const u = await getCurrentUser();
  const uc = schema.userConnections;
  const [c] = await db.select({ email: uc.accountEmail, status: uc.status }).from(uc).where(and(eq(uc.userId, u.id), eq(uc.provider, "webex")));
  return c ?? null;
}
