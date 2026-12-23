"use server";
/*
 * 7.1 Google-style sharing, the parts beside the Share popover's own reads and writes (share-actions.ts): the two
 * settings, Transfer ownership, and Request access with its approval. Every change writes an audit_log row.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atLeast, isClient, LEVELS, type Level } from "@/lib/access";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "./db";
import { homeUnder, rehome } from "./page-tree";
import { lockRows } from "./table-engine";
import { AppError, chainOf, pageAccess, requireSharer } from "./pages";
import { hit } from "./rate-limit";
import { grantableUsers } from "./share-policy";
import { getCurrentUser } from "./session";
import { translator } from "@/i18n/translator";
import { localesFor, perLanguage } from "./recipient-words";

const { pages, pageShares, pageAccessRequests, notifications, users, teamspaceMembers, auditLog } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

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

const uuid = z.uuid();

/** The gear: "Editors can change permissions and share" (Full access or the owner) and "Viewers and commenters can see the option to download, print, and copy". */
export async function setShareSettings(pageId: string, input: { editorsCanShare?: boolean; viewersCanDownload?: boolean }) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const v = z.object({ editorsCanShare: z.boolean().optional(), viewersCanDownload: z.boolean().optional() }).strict().parse(input);
    if (!Object.keys(v).length) return;
    if (v.editorsCanShare !== undefined && (await chainOf(a.page.id))[1]?.kind === "database") throw new AppError("VALIDATION", "A row follows its table's sharing rule. Change it on the table.");
    if (v.editorsCanShare !== undefined && !atLeast(a.level, "full")) throw new AppError("FORBIDDEN", "Only people with Full access can change whether editors can share.");
    await db.update(pages).set(v).where(eq(pages.id, a.page.id));
    await db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: a.page.id, action: "share.settings", detail: v });
  });
}

/**
 * Transfer ownership: the owner (or a teamspace owner or organisation admin, so a leaver's page isn't stuck) makes
 * someone else the owner. The new owner gets Full access; the old owner stays on as Editor. On My pages the page and its
 * subpages move to the new owner's My pages; on a teamspace page the owner is recorded on the page.
 */
export async function transferOwnership(pageId: string, toUserId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
    // Being listed as the owner isn't enough: whoever transfers must still have Full access (a demoted creator doesn't).
    if (!atLeast(a.level, "full") || !(a.isOwner || canManageOrg(user.role) || a.role === "owner")) throw new AppError("FORBIDDEN", "Only the owner can transfer ownership.");
    const { page } = a;
    const to = uuid.parse(toUserId);
    if (to === a.ownerId) throw new AppError("VALIDATION", "They already own this page.");
    const chain = await chainOf(page.id);
    if (chain[1]?.kind === "database") throw new AppError("VALIDATION", "A row belongs to its table. Transfer the table instead.");
    if (page.deletedAt) throw new AppError("CONFLICT", "Restore this page from Trash first.");
    const [next] = await db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.id, to), eq(users.workspaceId, user.workspaceId), eq(users.active, true)));
    if (!next) throw new AppError("VALIDATION", "Pick someone in this workspace.");
    if (next.role === "guest") throw new AppError("VALIDATION", "A guest can't own a page. Pick a member.");
    const prev = a.ownerId;
    await db.transaction(async (tx) => {
      // Before the tree is read, so nothing can be added under the old owner meanwhile.
      await lockRows(tx, user.workspaceId);
      await homeUnder(tx, page.id, page);
      if (!page.teamspaceId) {
        // The page and its subpages (and rows) move to the new owner's My pages; a meeting among them stays its owner's.
        await rehome(tx, { workspaceId: user.workspaceId, pageId: page.id, home: { ownerId: to } });
        await tx.delete(pageShares).where(and(eq(pageShares.pageId, page.id), eq(pageShares.userId, to)));
      } else {
        await tx.update(pages).set({ pageOwnerId: to }).where(eq(pages.id, page.id));
        await tx.insert(pageShares).values({ pageId: page.id, userId: to, level: "full", createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: "full", expiresAt: null } });
      }
      // My pages: the old owner loses their implicit Full access and stays as Editor. A teamspace page's old owner keeps whatever they had (no upgrade).
      if (!page.teamspaceId && prev && prev !== to) await tx.insert(pageShares).values({ pageId: page.id, userId: prev, level: "edit", createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: "edit", expiresAt: null } });
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: page.id, action: "owner.transfer", detail: { from: prev, to } });
      if (to !== user.id)
        await tx.insert(notifications).values({ workspaceId: user.workspaceId, userId: to, actorId: user.id, pageId: page.id, kind: "access_granted", sourceId: `owner:${randomUUID()}`, detail: await ownerNotice(tx, to, user.name, page.title) });
    });
  });
}

/** The owner notice, in the new owner's words. */
async function ownerNotice(q: Parameters<typeof localesFor>[0], to: string, name: string, title: string) {
  const locale = await localesFor(q, [to]);
  const t = translator(locale(to).language, "server.access");
  return { subject: t("madeOwner", { name, title: title || t("untitled") }), label: t("owner") };
}

/* Request access ---------------------------------------------------------------------------------------------- */

/** Who gets asked: the owner, people with Full access on the page or above it, and the teamspace's owners (plus editors when editors may share). */
async function approvers(pageId: string, ownerId: string | null, teamspaceId: string | null, editorsCanShare: boolean) {
  const chain = await chainOf(pageId);
  const s = pageShares;
  const levels: Level[] = editorsCanShare ? ["full", "edit"] : ["full"];
  const [direct, owners] = await Promise.all([
    db.select({ userId: s.userId }).from(s).where(and(inArray(s.pageId, chain.map((c) => c.id)), inArray(s.level, levels), sql`${s.userId} is not null`, sql`(${s.expiresAt} is null or ${s.expiresAt} > now())`)),
    teamspaceId ? db.select({ userId: teamspaceMembers.userId }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.role, "owner"))) : [],
  ]);
  const candidates = [...new Set([ownerId, ...direct.map((d) => d.userId), ...owners.map((o) => o.userId)].filter((x): x is string => Boolean(x)))];
  // Only people who can really share the page are told it exists (a demoted creator or a lapsed share isn't one).
  const people = candidates.length ? await db.select().from(users).where(and(inArray(users.id, candidates), eq(users.active, true))) : [];
  const ok = await Promise.all(people.map(async (u) => ((await pageAccess(u, pageId))?.canShare ? u.id : null)));
  return ok.filter((x): x is string => Boolean(x));
}

/** Someone without access asks for it: an Inbox notification to the people who can grant it. */
export async function requestAccess(pageId: string, message: string) {
  return run(async () => {
    const user = await getCurrentUser();
    if (isClient(user)) throw new AppError("NOT_FOUND", "This page doesn't exist."); // 7.6 AC-6/14: clients can't ask, and learn nothing about pages not shared with them
    const id = uuid.parse(pageId);
    const text = z.string().trim().max(1000, "Keep the message under 1,000 characters.").parse(message ?? "");
    const a = await pageAccess(user, id);
    if (a?.level) throw new AppError("CONFLICT", "You already have access to this page.");
    const [page] = await db.select().from(pages).where(and(eq(pages.id, id), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)));
    if (!page) throw new AppError("NOT_FOUND", "This page doesn't exist.");
    if ((await hit(`access-request:${user.id}`, new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000))) > 20) throw new AppError("CONFLICT", "Too many requests this hour. Try again later.");
    const [req] = await db.insert(pageAccessRequests).values({ pageId: id, userId: user.id, message: text }).onConflictDoNothing().returning({ id: pageAccessRequests.id });
    if (!req) throw new AppError("CONFLICT", "You've already asked for access. You'll be told when someone answers.");
    const owner = page.teamspaceId ? (page.pageOwnerId ?? page.createdBy) : page.ownerId;
    const to = (await approvers(id, owner, page.teamspaceId, page.editorsCanShare)).filter((u) => u !== user.id);
    const locale = await localesFor(db, to);
    const words = perLanguage((language) => {
      const t = translator(language, "server.access");
      return t;
    });
    const detail = (userId: string) => {
      const t = words(locale(userId).language);
      return { subject: t("asking", { name: user.name, title: page.title || t("untitled") }), message: text, label: t("request"), requestId: req.id };
    };
    if (to.length) await db.insert(notifications).values(to.map((userId) => ({ workspaceId: user.workspaceId, userId, actorId: user.id, pageId: id, kind: "access_request" as const, sourceId: `access:${req.id}`, detail: detail(userId) })));
    await db.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: id, action: "access.request", detail: { requestId: req.id, to: to.length } });
    return { asked: to.length };
  });
}

/** An owner or sharer answers a request: a role approves (creates the share), null denies. Clears the request from everyone's Inbox. */
export async function resolveRequest(requestId: string, level: Level | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const lv = z.enum(LEVELS).nullable().parse(level);
    const [req] = await db.select().from(pageAccessRequests).where(eq(pageAccessRequests.id, uuid.parse(requestId)));
    if (!req) throw new AppError("NOT_FOUND", "That request is gone.");
    const a = await requireSharer(user, req.pageId);
    if (req.status !== "pending") throw new AppError("CONFLICT", "That request was already answered.");
    if (lv === "full" && !atLeast(a.level, "full")) throw new AppError("FORBIDDEN", "Only people with Full access can give Full access.");
    if (lv) await grantableUsers(user, [req.userId], lv); // still active; guests only where the organisation allows, within its client maximum
    await db.transaction(async (tx) => {
      if (lv) {
        await tx.insert(pageShares).values({ pageId: req.pageId, userId: req.userId, level: lv, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: lv, expiresAt: null } });
        const locale = await localesFor(tx, [req.userId]);
        const t = translator(locale(req.userId).language, "server.access");
        await tx.insert(notifications).values({ workspaceId: user.workspaceId, userId: req.userId, actorId: user.id, pageId: req.pageId, kind: "access_granted", sourceId: `granted:${randomUUID()}`, detail: { subject: t("gave", { name: user.name, title: a.page.title || t("untitled") }), label: t("level", { level: lv }) } });
      }
      await tx.update(pageAccessRequests).set({ status: lv ? "approved" : "denied", level: lv, resolvedBy: user.id, resolvedAt: new Date() }).where(eq(pageAccessRequests.id, req.id));
      await tx.update(notifications).set({ readAt: sql`coalesce(${notifications.readAt}, now())`, archivedAt: sql`coalesce(${notifications.archivedAt}, now())` }).where(and(eq(notifications.kind, "access_request"), eq(notifications.sourceId, `access:${req.id}`)));
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: req.pageId, action: lv ? "access.approve" : "access.deny", detail: { requestId: req.id, userId: req.userId, level: lv } });
    });
  });
}
