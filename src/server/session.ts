import "server-only";
import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { pickWorkspace, WORKSPACE_COOKIE } from "@/lib/auth";
import { memberships, sessionEmail } from "./auth";
import { currentActor } from "./api/actor";
import { db, schema } from "./db";
import { setWorkspace } from "./db/tenant";

export type CurrentUser = typeof schema.users.$inferSelect;

/** Dev-only "View as" (src/server/dev-actions.ts): a person id in my workspace that stands in for me. */
export const VIEW_AS_COOKIE = "pbs_view_as";
export const viewAsAllowed = () => process.env.NODE_ENV !== "production";
/**
 * PBS_DEV_AUTOLOGIN=1: no session means PBS_DEV_USER_EMAIL is signed in. Development, or the local Docker run on this Mac
 * (PBS_PLAIN_HTTP=1, ports bound to 127.0.0.1): Aman, 21 Dec 2026, "keep it as it was earlier". Never on a hosted server.
 */
export const devAutologin = () => (process.env.NODE_ENV !== "production" || process.env.PBS_PLAIN_HTTP === "1") && process.env.PBS_DEV_AUTOLOGIN === "1";
function devEmail() {
  const email = process.env.PBS_DEV_USER_EMAIL?.trim();
  if (!email) throw new Error("PBS_DEV_AUTOLOGIN=1 needs PBS_DEV_USER_EMAIL (a seeded person's email) in .env.");
  return email;
}

/** Who is signed in (the session's email, else the dev autologin email), or null. */
export const getSignedInEmail = cache(async () => (await sessionEmail()) ?? (devAutologin() ? devEmail() : null));

/**
 * The signed-in email's users row in the workspace the pbs_ws cookie picks (validated), before any "View as".
 * Without the cookie it's the first membership, which is never one pending deletion while a live one exists.
 */
export const getBaseUser = cache(async (): Promise<CurrentUser | null> => {
  const email = await getSignedInEmail();
  if (!email) return null;
  const user = pickWorkspace(await memberships(email), (await cookies()).get(WORKSPACE_COOKIE)?.value);
  if (user) setWorkspace(user.workspaceId); // 7.8 GP-1: from here the request's queries see this organisation
  return user;
});

/** The person "View as" points at, or null when it's off (always null in production). */
export const getViewAs = cache(async (): Promise<CurrentUser | null> => {
  if (!viewAsAllowed()) return null;
  const id = (await cookies()).get(VIEW_AS_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const base = await getBaseUser();
  if (!base) return null;
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, id), eq(schema.users.workspaceId, base.workspaceId), eq(schema.users.active, true)));
  return user ?? null;
});

/** The person making the request, or null when nobody is signed in (public pages, /login). */
const cookieSignedInUser = cache(async (): Promise<CurrentUser | null> => (await getViewAs()) ?? (await getBaseUser()));
/** 7.7 SN-10: inside an authenticated API or MCP request (withActor) this is the token owner or grant person; everywhere else it is the cookie path above, unchanged. */
export const getSignedInUser = async (): Promise<CurrentUser | null> => currentActor() ?? (await cookieSignedInUser());

/** The person making the request; nobody signed in goes to /login. Every access check goes through here. */
export const getCurrentUser = async (): Promise<CurrentUser> => (await getSignedInUser()) ?? redirect("/login");

/** The workspace's name, settings and deletion mark, once per request (the root layout, the app layout and Home all read it). */
export const getWorkspace = cache(async (workspaceId: string) => {
  const [ws] = await db.select({ name: schema.workspaces.name, settings: schema.workspaces.settings, deletedAt: schema.workspaces.deletedAt }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  return ws;
});
