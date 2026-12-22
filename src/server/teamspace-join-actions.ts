"use server";
/*
 * 7.6 AC-2 and AC-3: Browse, Join and Ask for teamspaces, and the default level for members.
 * Open teamspaces: Join. Closed: Ask, and the owners answer from the Inbox. Private: not listed and not joinable. Guests
 * and clients get nothing. Every refusal that could reveal whether a teamspace exists has the same words (UNAVAILABLE).
 * Each join, request, answer and level change writes an audit line in the same transaction (writeAudit).
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { LEVELS } from "@/lib/access";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { hit } from "./rate-limit";
import { getCurrentUser, type CurrentUser } from "./session";
import { manageTeamspaceError } from "./teamspace-access";
import { translator } from "@/i18n/translator";
import { localesFor, perLanguage } from "./recipient-words";

const { teamspaces, teamspaceMembers, teamspaceJoinRequests, notifications, pages, users } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const UNAVAILABLE = "That teamspace isn't available to join.";
const hour = () => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
const uuid = z.uuid();

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await fn();
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

/** Guests (so clients) never browse, join or ask. */
const refuseGuest = (user: CurrentUser) => {
  if (user.role === "guest") throw new AppError("FORBIDDEN", UNAVAILABLE);
};

/** A live teamspace of the person's organisation with this visibility, else null (the same for missing, private, archived or another organisation's). */
async function reachable(q: Pick<typeof db, "select">, user: CurrentUser, id: string, visibility: "open" | "closed") {
  const [t] = await q
    .select({ id: teamspaces.id, name: teamspaces.name })
    .from(teamspaces)
    .where(and(eq(teamspaces.id, id), eq(teamspaces.workspaceId, user.workspaceId), eq(teamspaces.visibility, visibility), isNull(teamspaces.archivedAt)));
  return t ?? null;
}

/** Puts the person in the teamspace at the end of their sidebar, as a Member. Returns false if they were already in. */
async function addMember(tx: Tx, teamspaceId: string, userId: string) {
  const [last] = await tx.select({ p: teamspaceMembers.sidebarPosition }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, userId)).orderBy(sql`${teamspaceMembers.sidebarPosition} collate "C" desc`).limit(1);
  const r = await tx.insert(teamspaceMembers).values({ teamspaceId, userId, sidebarPosition: generateKeyBetween(last?.p ?? null, null) }).onConflictDoNothing().returning({ u: teamspaceMembers.userId });
  return r.length > 0;
}

/** Open and closed teamspaces the person isn't in: name, description and member count only. Private ones are never listed; guests get an empty list. */
export async function browseTeamspaces() {
  const user = await getCurrentUser();
  if (user.role === "guest") return [];
  const rows = await db
    .select({
      id: teamspaces.id,
      name: teamspaces.name,
      iconEmoji: teamspaces.iconEmoji,
      iconUrl: teamspaces.iconUrl,
      description: teamspaces.description,
      visibility: teamspaces.visibility,
      members: sql<number>`(select count(*)::int from teamspace_members m where m.teamspace_id = ${teamspaces.id})`,
      // ${teamspaces}.id: a bare "id" would bind to the request's own id.
      asked: sql<boolean>`exists (select 1 from teamspace_join_requests r where r.teamspace_id = ${teamspaces}.id and r.user_id = ${user.id} and r.status = 'pending')`,
    })
    .from(teamspaces)
    .where(
      and(
        eq(teamspaces.workspaceId, user.workspaceId),
        isNull(teamspaces.archivedAt),
        inArray(teamspaces.visibility, ["open", "closed"]),
        sql`not exists (select 1 from teamspace_members m where m.teamspace_id = ${teamspaces.id} and m.user_id = ${user.id})`,
      ),
    )
    .orderBy(asc(teamspaces.name));
  return rows.map((r) => ({ ...r, visibility: r.visibility as "open" | "closed" }));
}

/** Join an open teamspace in one click, as a Member. */
export async function joinTeamspace(teamspaceId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    refuseGuest(user);
    const id = uuid.safeParse(teamspaceId);
    if ((await hit(`ts-join:${user.id}`, hour())) > 30) throw new AppError("CONFLICT", "Too many tries this hour. Try again later.");
    if (!id.success) throw new AppError("NOT_FOUND", UNAVAILABLE);
    await db.transaction(async (tx) => {
      const t = await reachable(tx, user, id.data, "open");
      if (!t) throw new AppError("NOT_FOUND", UNAVAILABLE);
      if (!(await addMember(tx, t.id, user.id))) throw new AppError("CONFLICT", "You're already in this teamspace.");
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "teamspace.join", targetType: "teamspace", targetId: t.id, targetLabel: t.name });
    });
  });
}

/** Ask the owners of a closed teamspace to let you in. They get an Inbox notice with Grant and Dismiss. */
export async function requestTeamspaceAccess(teamspaceId: string, message = "") {
  return run(async () => {
    const user = await getCurrentUser();
    refuseGuest(user);
    const id = uuid.safeParse(teamspaceId);
    const text = z.string().trim().max(500, "Keep the message under 500 characters.").parse(message ?? "");
    if ((await hit(`ts-request:${user.id}`, hour())) > 20) throw new AppError("CONFLICT", "Too many requests this hour. Try again later.");
    if (!id.success) throw new AppError("NOT_FOUND", UNAVAILABLE);
    return db.transaction(async (tx) => {
      const t = await reachable(tx, user, id.data, "closed");
      if (!t) throw new AppError("NOT_FOUND", UNAVAILABLE);
      const [mine] = await tx.select({ u: teamspaceMembers.userId }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, t.id), eq(teamspaceMembers.userId, user.id)));
      if (mine) throw new AppError("CONFLICT", "You're already in this teamspace.");
      const [req] = await tx.insert(teamspaceJoinRequests).values({ teamspaceId: t.id, userId: user.id, message: text }).onConflictDoNothing().returning({ id: teamspaceJoinRequests.id });
      if (!req) throw new AppError("CONFLICT", "You've already asked. You'll be told when an owner answers.");
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "teamspace.request", targetType: "teamspace", targetId: t.id, targetLabel: t.name, detail: { requestId: req.id } });
      // The owners; with none, the organisation's owners and admins. Aman 22 Dec: the notice needs no page (notifications.page_id may be null), so a teamspace with no pages still reaches its owners.
      const owners = await tx.select({ id: users.id }).from(teamspaceMembers).innerJoin(users, eq(users.id, teamspaceMembers.userId)).where(and(eq(teamspaceMembers.teamspaceId, t.id), eq(teamspaceMembers.role, "owner"), eq(users.active, true), isNull(users.removedAt)));
      const to = owners.length ? owners : await tx.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, user.workspaceId), inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt)));
      if (to.length) {
        const locale = await localesFor(tx, to.map((o) => o.id));
        const words = perLanguage((language) => {
          const t = translator(language, "server.teamspace");
          return t;
        });
        const detail = (userId: string) => {
          const say = words(locale(userId).language);
          return { subject: say("asking", { name: user.name, teamspace: t.name }), message: text, label: say("request"), requestId: req.id, href: `/t/${t.id}` };
        };
        await tx.insert(notifications).values(to.map((o) => ({ workspaceId: user.workspaceId, userId: o.id, actorId: user.id, pageId: null, kind: "teamspace_request" as const, sourceId: `tsreq:${req.id}`, detail: detail(o.id) as never })));
      }
      return { asked: to.length };
    });
  });
}

/** A teamspace owner (or organisation owner or admin) grants or dismisses a request. Granting adds the person as a Member. */
export async function resolveTeamspaceRequest(requestId: string, grant: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const rid = uuid.parse(requestId);
    const g = z.boolean().parse(grant);
    await db.transaction(async (tx) => {
      const [req] = await tx
        .select({ id: teamspaceJoinRequests.id, teamspaceId: teamspaceJoinRequests.teamspaceId, userId: teamspaceJoinRequests.userId, status: teamspaceJoinRequests.status, name: teamspaces.name })
        .from(teamspaceJoinRequests)
        .innerJoin(teamspaces, eq(teamspaces.id, teamspaceJoinRequests.teamspaceId))
        .where(and(eq(teamspaceJoinRequests.id, rid), eq(teamspaces.workspaceId, user.workspaceId)))
        .for("update", { of: teamspaceJoinRequests });
      if (!req || (await manageTeamspaceError(user, req.teamspaceId, tx, true))) throw new AppError("NOT_FOUND", "That request is gone.");
      if (req.status !== "pending") throw new AppError("CONFLICT", "That request was already answered.");
      if (g) {
        const [p] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, req.userId), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt), sql`${users.role} <> 'guest'`));
        if (!p) throw new AppError("VALIDATION", "That person can't join this teamspace any more. Dismiss the request.");
        await addMember(tx, req.teamspaceId, p.id);
      }
      await tx.update(teamspaceJoinRequests).set({ status: g ? "granted" : "dismissed", handledBy: user.id, handledAt: new Date() }).where(eq(teamspaceJoinRequests.id, req.id));
      // Clears the notice from every owner's Inbox, and tells the person on a grant (a notice with no requestId, so no buttons).
      const cleared = await tx.update(notifications).set({ readAt: sql`coalesce(${notifications.readAt}, now())`, archivedAt: sql`coalesce(${notifications.archivedAt}, now())` }).where(and(eq(notifications.kind, "teamspace_request"), eq(notifications.sourceId, `tsreq:${req.id}`))).returning({ pageId: notifications.pageId });
      if (g && cleared[0]) {
        const locale = await localesFor(tx, [req.userId]);
        const t = translator(locale(req.userId).language, "server.teamspace");
        await tx.insert(notifications).values({ workspaceId: user.workspaceId, userId: req.userId, actorId: user.id, pageId: cleared[0].pageId ?? null, kind: "teamspace_request", sourceId: `tsgrant:${req.id}`, detail: { subject: t("added", { name: user.name, teamspace: req.name }), label: t("teamspace"), href: `/t/${req.teamspaceId}` } as never }).onConflictDoNothing();
      }
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: g ? "teamspace.request.grant" : "teamspace.request.dismiss", targetType: "teamspace", targetId: req.teamspaceId, targetLabel: req.name, detail: { requestId: req.id, userId: req.userId } });
    });
  });
}

/** "Default access for members": caps what every Member of the teamspace gets from it (null = today's roles only). Owners and Viewers are unchanged. Managers only. */
export async function setTeamspaceMemberLevel(teamspaceId: string, level: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const v = z.object({ id: uuid, level: z.enum(LEVELS).nullable() }).strict().parse({ id: teamspaceId, level });
    const err = await manageTeamspaceError(user, v.id);
    if (err) throw new AppError("FORBIDDEN", err);
    await db.transaction(async (tx) => {
      const [before] = await tx.select({ l: teamspaces.memberLevel, name: teamspaces.name }).from(teamspaces).where(and(eq(teamspaces.id, v.id), eq(teamspaces.workspaceId, user.workspaceId))).for("update");
      if (!before) throw new AppError("NOT_FOUND", "That teamspace doesn't exist.");
      if (before.l === v.level) return;
      await tx.update(teamspaces).set({ memberLevel: v.level, updatedAt: new Date() }).where(eq(teamspaces.id, v.id));
      await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "teamspace.member_level", targetType: "teamspace", targetId: v.id, targetLabel: before.name, detail: { from: before.l, to: v.level } });
    });
  });
}
