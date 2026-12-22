import "server-only";
/* 7.8 GP-6: is this link's invitation for the signed-in address? Answers nothing for anybody else. */
import { and, eq, isNull } from "drizzle-orm";
import { hashToken, isToken } from "@/lib/auth";
import { db, schema } from "@/server/db";

const { invitations, workspaces } = schema;

export async function myInvitation(token: string, email: string) {
  if (!isToken(token)) return null;
  const [row] = await db
    .select({ status: invitations.status, workspaceId: invitations.workspaceId, organisation: workspaces.name })
    .from(invitations)
    .innerJoin(workspaces, and(eq(workspaces.id, invitations.workspaceId), isNull(workspaces.deletedAt)))
    .where(and(eq(invitations.tokenHash, hashToken(token)), eq(invitations.email, email)));
  return row ?? null;
}
