"use server";
/*
 * 7.6 sharing (AC-3, AC-4, AC-5, AC-12, AC-17): the Share popover's reads and writes, collab tokens, comment
 * writes for people at Can comment, and comments from public-link visitors. Only Full access can share.
 * Every sharing change writes an audit_log row.
 */
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { atLeast, LEVELS, LINK_LEVELS, principalLevels, type Level } from "@/lib/access";
import { signCollabToken } from "@/lib/collab-token";
import type { TokenReply } from "@/lib/offline-cleanup";
import { db, schema } from "./db";
import { changeLiveDoc } from "./live-doc";
import { AppError, chainOf, pageAccess, requirePage, toNodes } from "./pages";
import { canShareWithClients } from "@/lib/org-security";
import { LINKS_OFF, orgSecurity } from "./org-security";
import { liveLink } from "./public-share";
import { getCurrentUser, type CurrentUser } from "./session";

const { pages, pageShares, shareLinks, users, teamspaces, teamspaceMembers, auditLog } = schema;
type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>, refresh = true): Promise<Result<T>> {
  try {
    const data = await fn();
    if (refresh) revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const level = z.enum(LEVELS);
const audit = (user: CurrentUser | null, workspaceId: string, pageId: string, action: string, detail: Record<string, unknown> = {}) =>
  db.insert(auditLog).values({ workspaceId, actorId: user?.id ?? null, pageId, action, detail });

/* Reads ------------------------------------------------------------------------------------------- */

export type ShareEntry = {
  key: string;
  kind: "user" | "teamspace" | "teamspace-role" | "owner";
  id: string;
  name: string;
  sub: string;
  level: Level;
  /** "direct", "teamspace", "owner", or the ancestor it comes from. */
  from: { kind: "direct" | "teamspace" | "owner" } | { kind: "inherited"; pageId: string; title: string };
  /** The share on this page itself, which can be changed or removed. */
  shareId: string | null;
};

/** Everything the Share popover shows. */
export async function getShareState(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(pageId);
    const a = await pageAccess(user, id);
    if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
    const { page } = a;
    const chain = await chainOf(id);
    const ids = chain.map((c) => c.id);
    const [shares, titles, people, spaces, link] = await Promise.all([
      db.select({ id: pageShares.id, pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level }).from(pageShares).where(inArray(pageShares.pageId, ids)),
      db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, ids)),
      db.select({ id: users.id, name: users.name, email: users.email, role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt))).orderBy(asc(users.name)),
      db
        .select({ id: teamspaces.id, name: teamspaces.name, members: sql<number>`(select count(*)::int from teamspace_members m where m.teamspace_id = ${teamspaces.id})` })
        .from(teamspaces)
        .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt)))
        .orderBy(asc(teamspaces.name)),
      liveLink(id),
    ]);
    const clients = canShareWithClients(await orgSecurity(user.workspaceId), user.role);
    const { grants, cut } = principalLevels(toNodes(chain, shares));
    const title = new Map(titles.map((t) => [t.id, t.title || "Untitled"]));
    const person = new Map(people.map((p) => [p.id, p]));
    const space = new Map(spaces.map((t) => [t.id, t]));
    const entries: ShareEntry[] = [];
    if (page.teamspaceId && !cut) {
      const ts = space.get(page.teamspaceId);
      entries.push({ key: "role", kind: "teamspace-role", id: page.teamspaceId, name: `Everyone in ${ts?.name ?? "the teamspace"}`, sub: "Owners: Full access · Members: Can edit · Viewers: Can view · Guests: only if invited", level: "edit", from: { kind: "teamspace" }, shareId: null });
    }
    if (!page.teamspaceId && page.ownerId) {
      const o = person.get(page.ownerId);
      entries.push({ key: `owner:${page.ownerId}`, kind: "owner", id: page.ownerId, name: o?.name ?? "Owner", sub: "My pages owner", level: "full", from: { kind: "owner" }, shareId: null });
    }
    for (const [principal, g] of grants) {
      const [kind, pid] = principal.split(":") as ["user" | "ts", string];
      const direct = shares.find((s) => s.pageId === id && (kind === "user" ? s.userId === pid : s.teamspaceId === pid));
      const from: ShareEntry["from"] = g.pageId === id ? { kind: "direct" } : { kind: "inherited", pageId: g.pageId, title: title.get(g.pageId) ?? "a parent page" };
      if (kind === "user") {
        const p = person.get(pid);
        entries.push({ key: principal, kind: "user", id: pid, name: p?.name ?? "Someone", sub: p?.email ?? "", level: g.level, from, shareId: direct?.id ?? null });
      } else {
        const t = space.get(pid);
        entries.push({ key: principal, kind: "teamspace", id: pid, name: `${t?.name ?? "A teamspace"} members`, sub: `${t?.members ?? 0} people`, level: g.level, from, shareId: direct?.id ?? null });
      }
    }
    return {
      pageId: id,
      canManage: a.level === "full",
      myLevel: a.level,
      restricted: page.accessRestricted,
      cut,
      isRow: chain[1]?.kind === "database",
      hasParent: Boolean(page.parentId),
      teamspaceId: page.teamspaceId,
      entries,
      link: link ? { token: link.token, level: link.level as "view" | "comment", expiresAt: link.expiresAt?.toISOString() ?? null } : null,
      // Guests (clients) are offered only where the organisation lets this person share with them; anyone who already has access stays listed above.
      people: people.filter((p) => p.role !== "guest" || clients).map((p) => ({ id: p.id, name: p.name, email: p.email, guest: p.role === "guest" })),
      teamspaces: spaces.map((t) => ({ id: t.id, name: t.name, members: t.members })),
    };
  }, false);
}
export type ShareState = Extract<Awaited<ReturnType<typeof getShareState>>, { ok: true }>["data"];

/* Sharing ---------------------------------------------------------------------------------------------- */

const principal = z.object({ kind: z.enum(["user", "teamspace"]), id: uuid });

/** Shares the page with people and teamspaces at one level; an existing share on this page changes to it. */
export async function invite(pageId: string, input: { principals: { kind: "user" | "teamspace"; id: string }[]; level: Level }) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "full");
    const v = z.object({ principals: z.array(principal).min(1, "Pick someone to invite.").max(50), level }).parse(input);
    const userIds = v.principals.filter((p) => p.kind === "user").map((p) => p.id);
    const tsIds = v.principals.filter((p) => p.kind === "teamspace").map((p) => p.id);
    const [okUsers, okTs] = await Promise.all([
      userIds.length ? db.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), eq(users.workspaceId, user.workspaceId), eq(users.active, true))) : [],
      tsIds.length ? db.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, tsIds), eq(teamspaces.workspaceId, user.workspaceId))) : [],
    ]);
    if (okUsers.length !== userIds.length || okTs.length !== tsIds.length) throw new AppError("VALIDATION", "Someone you picked isn't in this workspace.");
    await db.transaction(async (tx) => {
      for (const u of okUsers)
        await tx.insert(pageShares).values({ pageId: page.id, userId: u.id, level: v.level, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: v.level } });
      for (const t of okTs)
        await tx.insert(pageShares).values({ pageId: page.id, teamspaceId: t.id, level: v.level, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.teamspaceId], set: { level: v.level } });
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: page.id, action: "share.add", detail: { level: v.level, users: userIds, teamspaces: tsIds } });
    });
  });
}

/** Changes the level of a share on this page, or removes it (level null). */
export async function setShare(pageId: string, shareId: string, newLevel: Level | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "full");
    const lv = level.nullable().parse(newLevel);
    const [share] = await db.select().from(pageShares).where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, page.id)));
    if (!share) throw new AppError("NOT_FOUND", "That share is already gone.");
    if (lv) await db.update(pageShares).set({ level: lv }).where(eq(pageShares.id, share.id));
    else await db.delete(pageShares).where(eq(pageShares.id, share.id));
    await audit(user, user.workspaceId, page.id, lv ? "share.change" : "share.remove", { userId: share.userId, teamspaceId: share.teamspaceId, from: share.level, to: lv });
  });
}

/**
 * "Stop inheriting": parent shares and the teamspace role stop applying here. The person turning it on keeps
 * Full access through a direct share unless they'd keep it anyway (teamspace owner, My pages owner).
 */
export async function setRestricted(pageId: string, restricted: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
    if (a.level !== "full") throw new AppError("FORBIDDEN", "Only people with Full access can do this.");
    const { page } = a;
    const chain = await chainOf(page.id);
    if (chain[1]?.kind === "database") throw new AppError("VALIDATION", "A row follows its table's access. Add people to the row instead.");
    const keeps = (!page.teamspaceId && page.ownerId === user.id) || a.role === "owner";
    await db.transaction(async (tx) => {
      if (restricted && !keeps)
        await tx.insert(pageShares).values({ pageId: page.id, userId: user.id, level: "full", createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: "full" } });
      await tx.update(pages).set({ accessRestricted: Boolean(restricted) }).where(eq(pages.id, page.id));
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: page.id, action: restricted ? "access.restrict" : "access.inherit" });
    });
  });
}

/**
 * General access: null = only people invited (revokes the live link at once); otherwise anyone with the link
 * at view or comment, with an optional last day (YYYY-MM-DD, the link works through that day).
 */
export async function setGeneralAccess(pageId: string, input: { level: "view" | "comment"; expiresOn: string | null } | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const page = await requirePage(user, uuid.parse(pageId), "full");
    const v = z.object({ level: z.enum(LINK_LEVELS), expiresOn: z.iso.date("Use a valid date.").nullable() }).nullable().parse(input);
    const live = await liveLink(page.id);
    if (v && !(await orgSecurity(user.workspaceId)).publicLinks) throw new AppError("FORBIDDEN", LINKS_OFF);
    if (!v) {
      if (!live) return null;
      await db.update(shareLinks).set({ revokedAt: new Date() }).where(and(eq(shareLinks.pageId, page.id), isNull(shareLinks.revokedAt)));
      await audit(user, user.workspaceId, page.id, "link.revoke", { linkId: live.id });
      return null;
    }
    const expiresAt = v.expiresOn ? new Date(`${v.expiresOn}T23:59:59`) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick a day from today on.");
    if (live) {
      await db.update(shareLinks).set({ level: v.level, expiresAt }).where(eq(shareLinks.id, live.id));
      await audit(user, user.workspaceId, page.id, "link.change", { linkId: live.id, level: v.level, expiresAt });
      return live.token;
    }
    const token = randomBytes(18).toString("base64url"); // 144 bits
    const [row] = await db.insert(shareLinks).values({ token, pageId: page.id, level: v.level, expiresAt, createdBy: user.id }).returning({ id: shareLinks.id });
    await audit(user, user.workspaceId, page.id, "link.create", { linkId: row.id, level: v.level, expiresAt });
    return token;
  });
}

/* Collab -------------------------------------------------------------------------------------------------- */

/** A short-lived token for the collab server, carrying my level on the page (server/collab.ts checks it). */
/** A real denial is an answer, not a throw (H1): the editor deletes its offline copy only on `reason: "denied"`. */
export async function collabToken(pageId: string): Promise<TokenReply> {
  const user = await getCurrentUser();
  const id = uuid.safeParse(pageId);
  const a = id.success ? await pageAccess(user, id.data) : null;
  if (!a?.level || a.page.deletedAt) return { ok: false, reason: "denied" };
  return { ok: true, token: signCollabToken({ u: user.id, n: user.name, p: a.page.id, l: a.level }, process.env.COLLAB_SECRET ?? "") };
}

/* Comments by people at Can comment ----------------------------------------------------------------------- */

/*
 * Why a server action and not "let comment connections write only the threads map": a filtered Yjs update can't
 * say who wrote it or check the thread's contents, so any commenter could forge or delete anyone's thread.
 * Here the server runs BlockNote's own YjsThreadStore as the signed-in person, with their real id and its
 * comment/editor rules, and writes through collab as a service client (src/server/live-doc.ts).
 * Block comments from comment-level people anchor by block id in thread metadata (no text mark, since a mark
 * is a body edit).
 */
const body = z.array(z.any()).min(1).max(100).refine((b) => JSON.stringify(b).length <= 20_000, "That comment is too long.");
const meta = z.object({ page: z.literal(true).optional(), blockId: z.string().max(64).optional(), quote: z.string().max(200).optional() }).strict().optional();
const ids = { threadId: z.string().max(64), commentId: z.string().max(64) };
const op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("createThread"), body, metadata: meta }),
  z.object({ op: z.literal("anchor"), threadId: ids.threadId, blockId: z.string().max(64), quote: z.string().max(200) }),
  z.object({ op: z.literal("addComment"), threadId: ids.threadId, body }),
  z.object({ op: z.literal("updateComment"), ...ids, body }),
  z.object({ op: z.literal("deleteComment"), ...ids, softDelete: z.boolean().optional() }),
  z.object({ op: z.literal("deleteThread"), threadId: ids.threadId }),
  z.object({ op: z.literal("resolveThread"), threadId: ids.threadId }),
  z.object({ op: z.literal("unresolveThread"), threadId: ids.threadId }),
  z.object({ op: z.literal("addReaction"), ...ids, emoji: z.string().max(16) }),
  z.object({ op: z.literal("deleteReaction"), ...ids, emoji: z.string().max(16) }),
]);
export type CommentOp = z.input<typeof op>;

/** One thread-store write as me, checked against my level. Returns what BlockNote's store returns. */
export async function commentOp(pageId: string, input: CommentOp): Promise<Result<unknown>> {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level || !atLeast(a.level, "comment")) throw new AppError("FORBIDDEN", "You can view this page but not comment on it.");
    const v = op.parse(input);
    const role = atLeast(a.level, "edit") ? "editor" : "comment";
    const out = await changeLiveDoc(a.page.id, user.name, (doc) => settle(run1(doc)));
    if ("error" in out) throw out.error instanceof AppError ? out.error : new AppError("FORBIDDEN", out.error instanceof Error ? out.error.message : "Couldn't save the comment.");
    return JSON.parse(JSON.stringify(out.value ?? null));

    function run1(doc: import("yjs").Doc): Promise<unknown> {
      const threads = doc.getMap<any>("threads");
      const store = new YjsThreadStore(user.id, threads, new DefaultThreadStoreAuth(user.id, role));
      switch (v.op) {
        case "createThread":
          return store.createThread({ initialComment: { body: v.body }, metadata: v.metadata });
        case "anchor": {
          // Only the thread's author, and only once: it fills in where a new block comment sits.
          const t = threads.get(v.threadId);
          if (!t || t.get("metadata") || t.get("comments")?.get(0)?.get("userId") !== user.id) return Promise.reject(new AppError("FORBIDDEN", "You can't move this comment."));
          t.set("metadata", { blockId: v.blockId, quote: v.quote });
          return Promise.resolve(null);
        }
        case "addComment":
          return store.addComment({ threadId: v.threadId, comment: { body: v.body } });
        case "updateComment":
          return store.updateComment({ threadId: v.threadId, commentId: v.commentId, comment: { body: v.body } });
        default:
          return (store[v.op] as (o: unknown) => Promise<unknown>)(v);
      }
    }
  }, false);
}

/** A store call's outcome without a rejected promise left waiting while collab syncs (Node would call it unhandled). */
const settle = <T,>(p: Promise<T>): Promise<{ value: T } | { error: unknown }> => p.then((value) => ({ value }), (error) => ({ error }));

/* Public-link visitors ------------------------------------------------------------------------------------ */

/** Comment body blocks from plain text, one paragraph per line. */
const textBody = (text: string) =>
  text.split("\n").map((line) => ({ id: randomUUID(), type: "paragraph", props: { backgroundColor: "default", textColor: "default", textAlignment: "left" }, content: line ? [{ type: "text", text: line, styles: {} }] : [], children: [] }));

// ponytail: in-memory rate limit per process (lost on restart, not shared between instances); move to Redis or
// a table when PBS runs on more than one Node process.
const hits = new Map<string, number[]>();
function rateLimited(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60 * 60_000);
  if (recent.filter((t) => now - t < 60_000).length >= 5 || recent.length >= 30) return true;
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.delete(hits.keys().next().value!);
  return false;
}

/** A visitor's comment through a "Can comment" link, on the page or on one block. */
export async function visitorComment(token: string, input: { name: string; text: string; blockId?: string | null; quote?: string | null }) {
  return run(async () => {
    const v = z
      .object({
        name: z.string().trim().min(1, "Enter your name.").max(60, "Use a shorter name."),
        text: z.string().trim().min(1, "Write a comment.").max(2000, "Keep comments under 2,000 characters."),
        blockId: z.string().max(64).nullish(),
        quote: z.string().max(200).nullish(),
      })
      .parse(input);
    const link = await liveLink(null, z.string().max(64).parse(token));
    if (!link || link.level !== "comment") throw new AppError("FORBIDDEN", "This link no longer takes comments.");
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "local";
    if (rateLimited(`${ip}|${link.token}`)) throw new AppError("CONFLICT", "Too many comments. Try again in a minute.");
    const name = v.name.replace(/[\u0000-\u001f]/g, "");
    const visitorId = `visitor:${name}`;
    const out = await changeLiveDoc(link.pageId, `${name} (visitor)`, (doc) =>
      settle(
        new YjsThreadStore(visitorId, doc.getMap("threads"), new DefaultThreadStoreAuth(visitorId, "comment")).createThread({
          initialComment: { body: textBody(v.text) },
          metadata: v.blockId ? { blockId: v.blockId, quote: (v.quote ?? "").slice(0, 200) } : { page: true },
        }),
      ),
    );
    if ("error" in out) throw new AppError("CONFLICT", "Couldn't save the comment. Try again.");
    const t = out.value;
    await audit(null, link.workspaceId, link.pageId, "visitor.comment", { name, ip, threadId: t.id, linkId: link.id });
    return { id: t.id };
  }, false);
}
