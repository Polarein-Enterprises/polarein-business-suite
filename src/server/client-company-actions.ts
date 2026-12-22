"use server";
/*
 * 7.6 AC-23 client companies: a client's firm. Owners and admins only (requireAdmin). A company with clients in it can't be
 * deleted, and a client can't be taken out of a company: either would turn them into a plain guest, who sees more than a client.
 * Every change writes an audit line in its own transaction. Emails are returned to owners and admins only.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { writeAudit } from "./audit";
import { plainName, runClient } from "./client-run";
import { requireAdmin } from "./org-run";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

const { clientCompanies, users } = schema;
const uuid = z.uuid();
const name = plainName(80, "Give the company a name.");
const GONE = "That company isn't available.";

const label = (user: CurrentUser) => user.name;

/** The companies of this organisation with how many active clients each has. */
export async function listClientCompanies() {
  return runClient(async () => {
    const user = await requireAdmin();
    return db
      .select({ id: clientCompanies.id, name: clientCompanies.name, clients: sql<number>`(select count(*)::int from users u where u.client_company_id = ${clientCompanies.id} and u.removed_at is null)` })
      .from(clientCompanies)
      .where(eq(clientCompanies.workspaceId, user.workspaceId))
      .orderBy(asc(clientCompanies.name));
  });
}

/** Every client (a guest with a company) with the company's name. */
export async function listClients() {
  return runClient(async () => {
    const user = await requireAdmin();
    const rows = await db
      .select({ id: users.id, name: users.name, email: users.email, active: users.active, companyId: clientCompanies.id, company: clientCompanies.name })
      .from(users)
      .innerJoin(clientCompanies, eq(clientCompanies.id, users.clientCompanyId))
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.role, "guest"), isNull(users.removedAt)))
      .orderBy(asc(clientCompanies.name), asc(users.name));
    return rows;
  });
}

export async function createClientCompany(input: string) {
  return runClient(async () => {
    const user = await requireAdmin();
    const n = name.parse(input);
    return db.transaction(async (tx) => {
      const [row] = await tx.insert(clientCompanies).values({ workspaceId: user.workspaceId, name: n, createdBy: user.id }).onConflictDoNothing().returning({ id: clientCompanies.id, name: clientCompanies.name });
      if (!row) throw new AppError("CONFLICT", "A company with that name already exists.");
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.add", targetType: "client_company", targetId: row.id, targetLabel: row.name });
      return row;
    });
  });
}

export async function renameClientCompany(companyId: string, input: string) {
  return runClient(async () => {
    const user = await requireAdmin();
    const id = uuid.parse(companyId);
    const n = name.parse(input);
    await db.transaction(async (tx) => {
      const [was] = await tx.select({ name: clientCompanies.name }).from(clientCompanies).where(and(eq(clientCompanies.id, id), eq(clientCompanies.workspaceId, user.workspaceId))).for("update");
      if (!was) throw new AppError("NOT_FOUND", GONE);
      const [dupe] = await tx.select({ id: clientCompanies.id }).from(clientCompanies).where(and(eq(clientCompanies.workspaceId, user.workspaceId), sql`lower(${clientCompanies.name}) = lower(${n})`, sql`${clientCompanies.id} <> ${id}`));
      if (dupe) throw new AppError("CONFLICT", "A company with that name already exists.");
      await tx.update(clientCompanies).set({ name: n }).where(eq(clientCompanies.id, id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.rename", targetType: "client_company", targetId: id, targetLabel: n, detail: { from: was.name } });
    });
  });
}

export async function deleteClientCompany(companyId: string) {
  return runClient(async () => {
    const user = await requireAdmin();
    const id = uuid.parse(companyId);
    await db.transaction(async (tx) => {
      const [c] = await tx.select({ name: clientCompanies.name }).from(clientCompanies).where(and(eq(clientCompanies.id, id), eq(clientCompanies.workspaceId, user.workspaceId))).for("update");
      if (!c) throw new AppError("NOT_FOUND", GONE);
      const [still] = await tx.select({ id: users.id }).from(users).where(eq(users.clientCompanyId, id)).limit(1); // removed clients count too: the company link would drop them to plain guests
      if (still) throw new AppError("VALIDATION", "This company still has clients, including removed ones. Move them first.");
      await tx.delete(clientCompanies).where(eq(clientCompanies.id, id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.delete", targetType: "client_company", targetId: id, targetLabel: c.name });
    });
  });
}

/** Moves a client to another company (never out of companies: that would make them a plain guest). */
export async function moveClient(userId: string, companyId: string) {
  return runClient(async () => {
    const user = await requireAdmin();
    const id = uuid.parse(userId);
    const cid = uuid.parse(companyId);
    await db.transaction(async (tx) => {
      const [to] = await tx.select({ name: clientCompanies.name }).from(clientCompanies).where(and(eq(clientCompanies.id, cid), eq(clientCompanies.workspaceId, user.workspaceId)));
      const [who] = await tx.select({ name: users.name, from: users.clientCompanyId }).from(users).where(and(eq(users.id, id), eq(users.workspaceId, user.workspaceId), eq(users.role, "guest"), isNull(users.removedAt))).for("update");
      if (!to || !who?.from) throw new AppError("NOT_FOUND", "That client isn't available.");
      await tx.update(users).set({ clientCompanyId: cid }).where(eq(users.id, id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.move", targetType: "user", targetId: id, targetLabel: who.name, detail: { from: who.from, to: cid } });
    });
  });
}
