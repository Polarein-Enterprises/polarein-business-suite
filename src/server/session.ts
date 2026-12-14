import "server-only";
import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";
import { db, schema } from "./db";

export type CurrentUser = typeof schema.users.$inferSelect;

/** Dev-only "View as" (src/server/dev-actions.ts): a person id that stands in for PBS_DEV_USER_EMAIL. */
export const VIEW_AS_COOKIE = "pbs_view_as";
export const viewAsAllowed = () => process.env.NODE_ENV !== "production";

/** The seeded dev person, before any "View as". */
export const getDevUser = cache(async (): Promise<CurrentUser> => {
  const email = process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com";
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error(`No user ${email}. Run pnpm db:seed.`);
  return user;
});

/** The person "View as" points at, or null when it's off (always null in production). */
export const getViewAs = cache(async (): Promise<CurrentUser | null> => {
  if (!viewAsAllowed()) return null;
  const id = (await cookies()).get(VIEW_AS_COOKIE)?.value;
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const dev = await getDevUser();
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, id), eq(schema.users.workspaceId, dev.workspaceId), eq(schema.users.active, true)));
  return user ?? null;
});

/**
 * The person making the request.
 * ponytail: sign-in (7.6) is not built, so everyone is the seeded PBS_DEV_USER_EMAIL person, or in dev the
 * person picked with "View as". Replace with the real session lookup when sign-in lands; every caller already
 * goes through here.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser> => (await getViewAs()) ?? (await getDevUser()));

/** The workspace's name and settings, once per request (the root layout, the app layout and Home all read it). */
export const getWorkspace = cache(async (workspaceId: string) => {
  const [ws] = await db.select({ name: schema.workspaces.name, settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  return ws;
});
