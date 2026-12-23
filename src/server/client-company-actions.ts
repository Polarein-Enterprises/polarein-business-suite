"use server";
/*
 * 7.6 AC-23 client companies: a guest's firm (optional: a guest is a client with or without one). Owners and admins only
 * (requireAdmin). A company with guests in it can't be deleted.
 * Every change writes an audit line in its own transaction. Emails are returned to owners and admins only.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { accessNow, openPagesOf } from "./access-sql";
import { writeAudit } from "./audit";
import { listClientNav } from "./client-shell";
import { plainName, runClient } from "./client-run";
import { requireAdmin } from "./org-run";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

const { clientCompanies, databaseViews, pages, users, viewShares } = schema;
const uuid = z.uuid();
const name = plainName(80, "Give the company a name.");
const GONE = "That company isn't available.";

const label = (user: CurrentUser) => user.name;

/** The companies of this organisation with how many active clients each has. */
export async function listClientCompanies() {
  return runClient(async () => {
    const user = await requireAdmin();
    return db
      .select({ id: clientCompanies.id, name: clientCompanies.name, clients: sql<number>`(select count(*)::int from users u where u.client_company_id = client_companies.id and u.removed_at is null)` })
      .from(clientCompanies)
      .where(eq(clientCompanies.workspaceId, user.workspaceId))
      .orderBy(asc(clientCompanies.name));
  });
}

/** Every guest, with the company's name when they have one. */
export async function listClients() {
  return runClient(async () => {
    const user = await requireAdmin();
    const rows = await db
      .select({ id: users.id, name: users.name, email: users.email, active: users.active, companyId: clientCompanies.id, company: clientCompanies.name })
      .from(users)
      .leftJoin(clientCompanies, eq(clientCompanies.id, users.clientCompanyId))
      .where(and(eq(users.workspaceId, user.workspaceId), eq(users.role, "guest"), isNull(users.removedAt)))
      .orderBy(asc(sql`coalesce(${clientCompanies.name}, '')`), asc(users.name));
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
      const [still] = await tx.select({ id: users.id }).from(users).where(eq(users.clientCompanyId, id)).limit(1); // removed guests count too
      if (still) throw new AppError("VALIDATION", "This company still has clients, including removed ones. Move them first.");
      await tx.delete(clientCompanies).where(eq(clientCompanies.id, id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.delete", targetType: "client_company", targetId: id, targetLabel: c.name });
    });
  });
}

/** Moves a guest to another company, or out of companies with `null`. */
export async function moveClient(userId: string, companyId: string | null) {
  return runClient(async () => {
    const user = await requireAdmin();
    const id = uuid.parse(userId);
    const cid = companyId === null ? null : uuid.parse(companyId);
    await db.transaction(async (tx) => {
      const [to] = cid ? await tx.select({ name: clientCompanies.name }).from(clientCompanies).where(and(eq(clientCompanies.id, cid), eq(clientCompanies.workspaceId, user.workspaceId))) : [null];
      const [who] = await tx.select({ name: users.name, from: users.clientCompanyId }).from(users).where(and(eq(users.id, id), eq(users.workspaceId, user.workspaceId), eq(users.role, "guest"), isNull(users.removedAt))).for("update");
      if (to === undefined || !who) throw new AppError("NOT_FOUND", "That client isn't available.");
      await tx.update(users).set({ clientCompanyId: cid }).where(eq(users.id, id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: label(user), action: "client.company.move", targetType: "user", targetId: id, targetLabel: who.name, detail: { from: who.from, to: cid } });
    });
  });
}

/**
 * 7.6 "What this client can see": every page, meeting and table view shared with them, directly or through their clients
 * groups. The same rules a client is held to (openPagesOf, listClientNav), so it lists nothing they couldn't open.
 */
export async function getClientAccessReport(userId: string) {
  return runClient(async () => {
    const admin = await requireAdmin();
    const [client] = await db.select().from(users).where(and(eq(users.id, uuid.parse(userId)), eq(users.workspaceId, admin.workspaceId), eq(users.role, "guest"), isNull(users.removedAt)));
    if (!client) throw new AppError("NOT_FOUND", "That guest isn't available.");
    const shared = await db.execute<{ id: string }>(sql`
      select distinct s.page_id as id from page_shares s where s.user_id = ${client.id} or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id and t.kind = 'clients' where tm.user_id = ${client.id})`);
    const open = [...(await openPagesOf(db.$client, client.id, [...shared].map((r) => r.id)))];
    const rows = open.length ? await db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, open)).orderBy(asc(pages.title)) : [];
    const { views } = await listClientNav(client);
    const tables = views.length
      ? await db.select({ share: viewShares.id, table: databaseViews.databasePageId }).from(viewShares).innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId)).where(inArray(viewShares.id, views.map((v) => v.id)))
      : [];
    // An admin is told a share exists, never the title of something they can't open themselves.
    const mine = async (id: string) => (await accessNow(db.$client, admin.id, id)).level !== null;
    return {
      pages: await Promise.all(rows.map(async (r) => ((await mine(r.id)) ? { id: r.id, title: r.title || "Untitled", private: false } : { id: r.id, title: "", private: true }))),
      views: await Promise.all(views.map(async (v) => ((await mine(tables.find((x) => x.share === v.id)?.table ?? "")) ? { ...v, private: false } : { ...v, label: "", private: true }))),
    };
  });
}
