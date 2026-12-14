import "server-only";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { db, schema } from "./db";

export type CurrentUser = typeof schema.users.$inferSelect;

/**
 * The person making the request.
 * ponytail: sign-in (7.6) is not built, so everyone is the seeded PBS_DEV_USER_EMAIL person.
 * Replace with the real session lookup when 7.6 lands; every caller already goes through here.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser> => {
  const email = process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com";
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  if (!user) throw new Error(`No user ${email}. Run pnpm db:seed.`);
  return user;
});
