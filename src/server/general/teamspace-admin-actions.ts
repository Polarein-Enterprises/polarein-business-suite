"use server";
/*
 * 7.8 GP-9: the cross-teamspace view in Settings ▸ Teamspaces, for organisation owners and admins only. Real changes go
 * through the existing actions, so today's rules apply. The one new write is joining oneself ("Add me", "Make me owner"),
 * which inserts and writes its audit line in one transaction. Counts and names only, never page titles or content.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addTeamspaceMember, addTeamspaceMembers } from "../actions";
import { writeAudit } from "../audit";
import { db, schema } from "../db";
import { setTeamspaceMember } from "../member-actions";
import { updateOrgTeamspace } from "../org-actions";
import { outsiders } from "../outsiders";
import { audit, requireAdmin } from "../org-run";
import { AppError } from "../pages";
import type { CurrentUser } from "../session";

const { teamspaces, teamspaceMembers, users, pages } = schema;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };

const MAX_PEOPLE = 50;
const MAX_SPACES = 20;
const uuid = z.uuid();
const spaceIds = z.array(uuid).min(1, "Pick at least one teamspace.").max(MAX_SPACES, `Pick up to ${MAX_SPACES} teamspaces at a time.`);

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** Live pages as the sidebar counts them: no trash, table rows, synced blocks, meetings or inline tables. */
const countedPage = sql`p.deleted_at is null and p.kind not in ('synced', 'meeting') and not (p.kind = 'database' and coalesce(p.props->>'inline', '') = 'true') and not exists (select 1 from pages d where d.id = p.parent_id and d.kind = 'database')`;

async function ownTeamspace(user: CurrentUser, id: string, q: Pick<typeof db, "select"> = db) {
  const [t] = await q.select().from(teamspaces).where(and(eq(teamspaces.id, id), eq(teamspaces.workspaceId, user.workspaceId)));
  if (!t) throw new AppError("NOT_FOUND", "That teamspace doesn't exist.");
  return t;
}

/** Every teamspace of the organisation. `pages` is null for a private one the admin isn't in; `ownerless` counts the active ones with no active owner. */
export async function listAllTeamspaces(filter: { state?: "active" | "archived"; visibility?: "open" | "closed" | "private"; q?: string } = {}) {
  return run(async () => {
    const user = await requireAdmin();
    const f = z.object({ state: z.enum(["active", "archived"]).default("active"), visibility: z.enum(["open", "closed", "private"]).optional(), q: z.string().trim().max(80).optional() }).strict().parse(filter);
    // Spelled with its table: drizzle prints a bare "id" in a one-table select, which would bind to the subquery's own id.
    const tsId = sql`${teamspaces}.id`;
    const rows = await db
      .select({
        id: teamspaces.id,
        name: teamspaces.name,
        iconEmoji: teamspaces.iconEmoji,
        iconUrl: teamspaces.iconUrl,
        visibility: teamspaces.visibility,
        isDefault: teamspaces.isDefault,
        archivedAt: teamspaces.archivedAt,
        isMember: sql<boolean>`exists (select 1 from teamspace_members m where m.teamspace_id = ${tsId} and m.user_id = ${user.id})`,
        members: sql<number>`(select count(*)::int from teamspace_members m where m.teamspace_id = ${tsId})`,
        owners: sql<string[]>`array(select u.name from teamspace_members m join users u on u.id = m.user_id where m.teamspace_id = ${tsId} and m.role = 'owner' and u.active and u.removed_at is null order by u.name)`,
        pages: sql<number>`(select count(*)::int from pages p where p.teamspace_id = ${tsId} and ${countedPage})`,
      })
      .from(teamspaces)
      .where(eq(teamspaces.workspaceId, user.workspaceId))
      .orderBy(asc(teamspaces.name));
    const all = rows.map(({ archivedAt, ...r }) => ({ ...r, archived: archivedAt != null, noOwner: r.owners.length === 0, pages: r.visibility === "private" && !r.isMember ? null : r.pages }));
    const needle = f.q?.toLowerCase();
    return {
      teamspaces: all.filter((t) => t.archived === (f.state === "archived") && (!f.visibility || t.visibility === f.visibility) && (!needle || t.name.toLowerCase().includes(needle))),
      ownerless: all.filter((t) => !t.archived && t.noOwner).length,
    };
  });
}

/** The Manage drawer: settings, members and counts. A private teamspace the admin isn't in stays closed until "Add me". */
export async function getTeamspaceAdminDetail(teamspaceId: string) {
  return run(async () => {
    const user = await requireAdmin();
    const t = await ownTeamspace(user, uuid.parse(teamspaceId));
    const members = await db
      .select({ userId: users.id, name: users.name, email: users.email, role: teamspaceMembers.role, active: users.active })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, t.id))
      .orderBy(asc(users.name));
    if (t.visibility === "private" && !members.some((m) => m.userId === user.id)) throw new AppError("FORBIDDEN", "Add yourself to see this teamspace.");
    const [n] = await db.execute<{ pages: number; last: string | null }>(sql`select count(*)::int as pages, max(p.last_edited_at) as last from pages p where p.teamspace_id = ${t.id} and ${countedPage}`);
    const { id, name, iconEmoji, iconUrl, visibility, description, isDefault, memberLevel, createdAt } = t;
    return { id, name, iconEmoji, iconUrl, visibility, description, isDefault, memberLevel, createdAt, archived: t.archivedAt != null, members, pages: n.pages, lastEditedAt: n.last ? new Date(n.last) : null };
  });
}

/** Puts the admin in (or makes them owner of an ownerless teamspace), with the audit line in the same transaction. */
async function joinSelf(user: CurrentUser, teamspaceId: string, role: "member" | "owner") {
  await db.transaction(async (tx) => {
    const t = await ownTeamspace(user, teamspaceId, tx);
    const rows = await tx
      .select({ userId: teamspaceMembers.userId, role: teamspaceMembers.role, active: users.active, removedAt: users.removedAt })
      .from(teamspaceMembers)
      .innerJoin(users, eq(users.id, teamspaceMembers.userId))
      .where(eq(teamspaceMembers.teamspaceId, t.id));
    const mine = rows.find((r) => r.userId === user.id);
    if (mine && (role === "member" || mine.role === "owner")) throw new AppError("CONFLICT", "You're already in this teamspace.");
    if (role === "owner" && rows.some((r) => r.role === "owner" && r.active && !r.removedAt)) throw new AppError("CONFLICT", "This teamspace already has an owner. You can join it as a member.");
    if (mine) await tx.update(teamspaceMembers).set({ role }).where(and(eq(teamspaceMembers.teamspaceId, t.id), eq(teamspaceMembers.userId, user.id)));
    else {
      const [last] = await tx.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, user.id)).orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C" desc`).limit(1);
      await tx.insert(teamspaceMembers).values({ teamspaceId: t.id, userId: user.id, role, sidebarPosition: generateKeyBetween(last?.p ?? null, null) });
    }
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "teamspace.admin_joined", targetType: "teamspace", targetId: t.id, targetLabel: t.name, detail: { userId: user.id, person: user.name, role, from: mine?.role ?? null } });
  });
}

/** "Add me" (member) and "Make me owner" (only when the teamspace has no active owner). */
export async function addMeToTeamspace(teamspaceId: string, role: "member" | "owner" = "member") {
  return run(async () => {
    const user = await requireAdmin();
    await joinSelf(user, uuid.parse(teamspaceId), z.enum(["member", "owner"]).parse(role));
    revalidatePath("/", "layout");
    return null;
  });
}

export type BulkRow = { teamspaceId: string; teamspace: string | null; userId: string; person: string | null; status: "added" | "already" | "refused"; note?: string };

/**
 * "Add people to selected": adds only what is missing and reports every person in every teamspace. The adding is today's
 * addTeamspaceMembers (guests only where sharing with them is allowed); each teamspace is its own transaction.
 */
export async function addPeopleToTeamspaces(userIds: string[], teamspaceIds: string[], role: "member" | "owner" = "member") {
  return run(async () => {
    const user = await requireAdmin();
    const v = z
      .object({ userIds: z.array(uuid).min(1, "Pick at least one person.").max(MAX_PEOPLE, `Pick up to ${MAX_PEOPLE} people at a time.`), teamspaceIds: spaceIds, role: z.enum(["member", "owner"]) })
      .parse({ userIds, teamspaceIds, role });
    const ids = [...new Set(v.userIds)];
    const tsIds = [...new Set(v.teamspaceIds)];
    const [spaces, people, existing] = await Promise.all([
      db.select({ id: teamspaces.id, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.workspaceId, user.workspaceId), inArray(teamspaces.id, tsIds))),
      db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), inArray(users.id, ids), isNull(users.removedAt))),
      db.select({ t: teamspaceMembers.teamspaceId, u: teamspaceMembers.userId }).from(teamspaceMembers).where(and(inArray(teamspaceMembers.teamspaceId, tsIds), inArray(teamspaceMembers.userId, ids))),
    ]);
    const rows: BulkRow[] = [];
    for (const teamspaceId of tsIds) {
      const space = spaces.find((s) => s.id === teamspaceId);
      const row = (userId: string, status: BulkRow["status"], note?: string) => rows.push({ teamspaceId, teamspace: space?.name ?? null, userId, person: people.find((p) => p.id === userId)?.name ?? null, status, ...(note ? { note } : {}) });
      const has = new Set(existing.filter((m) => m.t === teamspaceId).map((m) => m.u));
      const missing: string[] = [];
      for (const id of ids) {
        if (!space) row(id, "refused", "That teamspace doesn't exist.");
        else if (has.has(id)) row(id, "already");
        else if (v.role === "owner" && people.find((p) => p.id === id)?.role === "guest") row(id, "refused", "Guests can't be teamspace owners.");
        else missing.push(id);
      }
      const added: string[] = [];
      // Adding yourself this way is still "Add me", with its audit line.
      if (missing.includes(user.id)) {
        await joinSelf(user, teamspaceId, "member");
        added.push(user.id);
      }
      const others = missing.filter((id) => id !== user.id);
      if (others.length) {
        // Written before the change (the existing action has its own transaction), so no addition is ever without its line.
        const foreign = await outsiders(user.workspaceId, others);
        await audit(user, "org.teamspace", { teamspaceId, addPeople: others.filter((id) => !foreign.has(id.toLowerCase())), role: v.role });
        if ((await addTeamspaceMembers(teamspaceId, others)).ok) added.push(...others);
        else {
          // The action is all or nothing, so go one by one to say who was refused and why.
          for (const id of others) {
            const r = await addTeamspaceMember(teamspaceId, id);
            if (r.ok) added.push(id);
            else row(id, "refused", r.error);
          }
        }
      }
      for (const id of added) {
        const owner = v.role === "owner" ? await setTeamspaceMember(teamspaceId, id, { role: "owner" }) : null;
        row(id, "added", owner && !owner.ok ? `Added as a member, not as owner: ${owner.error}` : undefined);
      }
    }
    revalidatePath("/", "layout");
    return { rows, added: rows.filter((r) => r.status === "added").length, already: rows.filter((r) => r.status === "already").length, refused: rows.filter((r) => r.status === "refused").length };
  });
}

/** "Archive" on ticked rows: today's archive for each. All ids are checked first; the first failure stops and names it. */
export async function archiveTeamspaces(teamspaceIds: string[]) {
  return run(async () => {
    const user = await requireAdmin();
    const ids = [...new Set(spaceIds.parse(teamspaceIds))];
    const spaces = [];
    for (const id of ids) spaces.push(await ownTeamspace(user, id));
    let archived = 0;
    for (const t of spaces) {
      if (t.archivedAt) continue;
      const r = await updateOrgTeamspace(t.id, { archived: true });
      if (!r.ok) throw new AppError("CONFLICT", `${t.name}: ${r.error}${archived ? ` (${archived} archived before it)` : ""}`);
      archived++;
    }
    return { archived, already: spaces.length - archived };
  });
}
