/*
 * 7.8 GP-2, GP-12: Settings ▸ About and health, for owners and admins: the version, whether each part works and the
 * counts. The checks answer with fixed words only: no addresses, paths, secrets or error text. Not a "use server" file.
 */
import "server-only";
import { and, count, eq, isNull } from "drizzle-orm";
import pkg from "../../../package.json";
import { db, schema } from "@/server/db";
import { requireAdmin } from "@/server/org-run";
import { runChecks } from "./checks";

export async function getAboutInfo() {
  const user = await requireAdmin();
  // The same checks, and words, as the setup wizard (./checks.ts).
  const checks = await runChecks({ workspaceId: user.workspaceId });
  const [people] = await db.select({ n: count() }).from(schema.users).where(and(eq(schema.users.workspaceId, user.workspaceId), eq(schema.users.active, true), isNull(schema.users.removedAt)));
  const [spaces] = await db.select({ n: count() }).from(schema.teamspaces).where(and(eq(schema.teamspaces.workspaceId, user.workspaceId), isNull(schema.teamspaces.archivedAt)));
  return { version: pkg.version, checks, people: people.n, teamspaces: spaces.n };
}
