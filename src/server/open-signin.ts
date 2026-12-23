/*
 * Open sign-in for a test server: with PBS_OPEN_SIGNIN=1, anyone whose email Google has just verified becomes a plain
 * Member the first time they sign in. Off unless set. It also needs the server to hold exactly one organisation, so
 * switching it on by mistake where several firms live lets nobody in. Never set it on a server with real data.
 */
import "server-only";
import { isNull } from "drizzle-orm";
import { UNSAFE_CHARS } from "@/lib/setup/domain";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { asSystem } from "./db/tenant";

const { users, workspaces } = schema;

/** `email` must come from checkGoogleClaims. False: not open, or this email already has a row here (so a removed person stays out). */
export async function joinOpenServer(who: { email: string; name?: unknown }): Promise<boolean> {
  if (process.env.PBS_OPEN_SIGNIN !== "1") return false;
  return asSystem(() => db.transaction(async (tx) => {
    const open = await tx.select({ id: workspaces.id }).from(workspaces).where(isNull(workspaces.deletedAt)).limit(2);
    if (open.length !== 1) return false;
    const name = (typeof who.name === "string" ? who.name.replace(new RegExp(UNSAFE_CHARS, "g"), "").trim().slice(0, 80) : "") || who.email.split("@")[0];
    const [u] = await tx.insert(users).values({ workspaceId: open[0].id, email: who.email, name, role: "member" }).onConflictDoNothing().returning({ id: users.id });
    if (!u) return false;
    await writeAudit(tx, { workspaceId: open[0].id, actorId: u.id, actorLabel: name, action: "member.joined_open", targetType: "user", targetId: u.id });
    return true;
  }));
}
