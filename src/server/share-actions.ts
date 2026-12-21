"use server";
/*
 * 7.6 sharing (AC-3, AC-4, AC-5, AC-12, AC-17): the Share popover's reads and writes, collab tokens, comment
 * writes for people at Can comment, and comments from public-link visitors. Only Full access can share.
 * Every sharing change writes an audit_log row.
 */
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { atLeast, canExpire, expiryFor, isLive, LEVELS, LINK_LEVELS, principalLevels, rank, type Level, type LinkLevel } from "@/lib/access";
import { signCollabToken } from "@/lib/collab-token";
import type { TokenReply } from "@/lib/offline-cleanup";
import { db, schema } from "./db";
import { changeLiveDoc } from "./live-doc";
import { AppError, chainOf, emailFor, pageAccess, requireSharer, toNodes } from "./pages";
import { canShareWithClients } from "@/lib/org-security";
import { LINKS_OFF, orgSecurity } from "./org-security";
import { liveLink } from "./public-share";
import { grantableUsers } from "./share-policy";
import { readSettings } from "@/lib/appearance";
import { canManageOrg } from "@/lib/org";
import { oneLine, rateLimit, renderEmail } from "@/lib/send";
import { meetingAccess } from "./meetings/core";
import { deliver, emailConfig, emailReady, sentLastHour } from "./mailer";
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
  /** When this share ends (ISO), for Viewer and Commenter shares set to expire. */
  expiresAt: string | null;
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
    const [allShares, titles, people, spaces, link, requests] = await Promise.all([
      db.select({ id: pageShares.id, pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level, workspaceWide: pageShares.workspaceWide, expiresAt: pageShares.expiresAt }).from(pageShares).where(inArray(pageShares.pageId, ids)),
      db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, ids)),
      db.select({ id: users.id, name: users.name, email: emailFor(user), role: users.role }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt))).orderBy(asc(users.name)),
      db
        .select({ id: teamspaces.id, name: teamspaces.name, members: sql<number>`(select count(*)::int from teamspace_members m where m.teamspace_id = ${teamspaces.id})` })
        .from(teamspaces)
        .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt)))
        .orderBy(asc(teamspaces.name)),
      liveLink(id),
      a.canShare ? pendingRequests(id) : [],
    ]);
    const shares = allShares.filter(isLive); // an ended share no longer applies (and isn't listed)
    const clients = canShareWithClients(await orgSecurity(user.workspaceId), user.role);
    const { grants, cut } = principalLevels(toNodes(chain, shares));
    const title = new Map(titles.map((t) => [t.id, t.title || "Untitled"]));
    const person = new Map(people.map((p) => [p.id, p]));
    const space = new Map(spaces.map((t) => [t.id, t]));
    const entries: ShareEntry[] = [];
    const owner = a.ownerId ? person.get(a.ownerId) : undefined;
    // The owner's real level: always Full on My pages; on a teamspace page a demoted creator shows what they actually have.
    let ownerLevel: Level | null = "full";
    if (page.teamspaceId && a.ownerId) {
      const [ou] = await db.select().from(users).where(eq(users.id, a.ownerId));
      ownerLevel = ou ? ((await pageAccess(ou, id))?.level ?? null) : null;
    }
    if (a.ownerId) entries.push({ key: `owner:${a.ownerId}`, kind: "owner", id: a.ownerId, name: owner?.name ?? "Owner", sub: [owner?.email, ownerLevel ? "" : "No access"].filter(Boolean).join(" · "), level: ownerLevel ?? "view", from: { kind: "owner" }, shareId: null, expiresAt: null });
    if (page.teamspaceId && !cut) {
      const ts = space.get(page.teamspaceId);
      entries.push({ key: "role", kind: "teamspace-role", id: page.teamspaceId, name: `Everyone in ${ts?.name ?? "the teamspace"}`, sub: "Owners: Full access · Members: Can edit · Viewers: Can view · Guests: only if invited", level: "edit", from: { kind: "teamspace" }, shareId: null, expiresAt: null });
    }
    let workspace: { level: Level; shareId: string | null; from: string | null } | null = null;
    for (const [principal, g] of grants) {
      const [kind, pid] = principal.split(":") as ["user" | "ts" | "ws", string];
      const own = kind === "ws" ? shares.find((s) => s.pageId === id && s.workspaceWide) : shares.find((s) => s.pageId === id && (kind === "user" ? s.userId === pid : s.teamspaceId === pid));
      const from: ShareEntry["from"] = g.pageId === id ? { kind: "direct" } : { kind: "inherited", pageId: g.pageId, title: title.get(g.pageId) ?? "a parent page" };
      const base = { level: g.level, from, shareId: own?.id ?? null, expiresAt: own?.expiresAt?.toISOString() ?? null };
      if (kind === "ws") workspace = { level: g.level, shareId: base.shareId, from: g.pageId === id ? null : (title.get(g.pageId) ?? "a parent page") };
      else if (kind === "user") {
        if (pid === a.ownerId) continue; // listed once, as the owner
        const p = person.get(pid);
        entries.push({ key: principal, kind: "user", id: pid, name: p?.name ?? "Someone", sub: p?.email ?? "", ...base });
      } else {
        const t = space.get(pid);
        entries.push({ key: principal, kind: "teamspace", id: pid, name: `${t?.name ?? "A teamspace"} members`, sub: `${t?.members ?? 0} people`, ...base });
      }
    }
    const org = canManageOrg(user.role);
    return {
      pageId: id,
      title: page.title || "Untitled",
      kind: page.kind,
      canManage: a.canShare,
      /** Full access (or an owner/admin): may change the two settings and give or take Full access. */
      isFull: atLeast(a.level, "full"),
      isOwner: a.isOwner,
      canTransfer: atLeast(a.level, "full") && (a.isOwner || org || a.role === "owner"),
      canHistory: atLeast(a.level, "edit"),
      myLevel: a.level,
      settings: { editorsCanShare: a.editorsCanShare, viewersCanDownload: a.viewersCanDownload },
      restricted: page.accessRestricted,
      cut,
      isRow: chain[1]?.kind === "database",
      hasParent: Boolean(page.parentId),
      teamspaceId: page.teamspaceId,
      entries,
      workspace,
      link: link ? { token: link.token, level: link.level as LinkLevel, expiresAt: link.expiresAt?.toISOString() ?? null } : null,
      requests,
      // Guests (clients) are offered only where the organisation lets this person share with them; anyone who already has access stays listed above.
      // Only people who can share see who could be added (and, for guests, never other people's emails).
      people: (a.canShare ? people.filter((p) => p.role !== "guest" || clients) : []).map((p) => ({ id: p.id, name: p.name, email: p.email, guest: p.role === "guest" })),
      teamspaces: (a.canShare ? spaces : []).map((t) => ({ id: t.id, name: t.name, members: t.members })),
    };
  }, false);
}
export type ShareState = Extract<Awaited<ReturnType<typeof getShareState>>, { ok: true }>["data"];

/** The top-bar Share button's summary: how many people have access, and the general access. */
export async function getShareSummary(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level) return null;
    const chain = await chainOf(a.page.id);
    const [shares, link] = await Promise.all([
      db.select({ pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, level: pageShares.level, workspaceWide: pageShares.workspaceWide, expiresAt: pageShares.expiresAt }).from(pageShares).where(inArray(pageShares.pageId, chain.map((c) => c.id))),
      liveLink(a.page.id),
    ]);
    const { grants } = principalLevels(toNodes(chain, shares.filter(isLive)));
    const people = new Set([...grants.keys()].filter((k) => k.startsWith("user:")).map((k) => k.slice(5)));
    if (a.ownerId) people.add(a.ownerId);
    return { people: people.size, general: link ? ("link" as const) : grants.has("ws") ? ("workspace" as const) : ("restricted" as const), link: link ? (link.level as LinkLevel) : null };
  }, false);
}

/** Open requests for access to this page, newest first (shown to people who can share it). */
async function pendingRequests(pageId: string) {
  const r = schema.pageAccessRequests;
  const rows = await db
    .select({ id: r.id, userId: r.userId, name: users.name, email: users.email, message: r.message, createdAt: r.createdAt })
    .from(r)
    .innerJoin(users, eq(users.id, r.userId))
    .where(and(eq(r.pageId, pageId), eq(r.status, "pending")))
    .orderBy(desc(r.createdAt));
  return rows.map((x) => ({ ...x, createdAt: x.createdAt.toISOString() }));
}

/* Sharing ---------------------------------------------------------------------------------------------- */

const principal = z.object({ kind: z.enum(["user", "teamspace"]), id: uuid });
const day = z.iso.date("Use a valid date.");

/** Only Full access gives or changes Full access; an Editor who may share can't hand out more than that, or touch the owner. */
function guardFull(a: { level: Level | null }, ...levels: (Level | null | undefined)[]) {
  if (!atLeast(a.level, "full") && levels.some((l) => l === "full")) throw new AppError("FORBIDDEN", "Only people with Full access can give or change Full access.");
}

/** The end moment for a share at this level; only Viewer and Commenter may end. */
function expiryOf(lv: Level, expiresOn: string | null | undefined) {
  if (!expiresOn) return null;
  if (!canExpire(lv)) throw new AppError("VALIDATION", "Only Viewer and Commenter access can have an end date.");
  const at = expiryFor(day.parse(expiresOn))!;
  if (at.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick a day from today on.");
  return at;
}

/**
 * Shares the page with people and teamspaces at one role; an existing share on this page changes to it.
 * `expiresOn` ends a Viewer or Commenter share on that day. `notify` adds an Inbox notification for each person (and an
 * email only through the workspace's own opt-in mail setup, as the Send dialog does).
 */
export async function invite(pageId: string, input: { principals: { kind: "user" | "teamspace"; id: string }[]; level: Level; expiresOn?: string | null; notify?: { message: string } | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const page = a.page;
    const v = z
      .object({ principals: z.array(principal).min(1, "Pick someone to invite.").max(50), level, expiresOn: day.nullish(), notify: z.object({ message: z.string().max(2000, "Keep the message under 2,000 characters.") }).nullish() })
      .parse(input);
    guardFull(a, v.level);
    const expiresAt = expiryOf(v.level, v.expiresOn);
    const userIds = v.principals.filter((p) => p.kind === "user").map((p) => p.id);
    const tsIds = v.principals.filter((p) => p.kind === "teamspace").map((p) => p.id);
    if (!page.teamspaceId && a.ownerId && userIds.includes(a.ownerId)) throw new AppError("VALIDATION", "The owner already has full access.");
    const [okUsers, okTs] = await Promise.all([
      grantableUsers(user, userIds, v.level),
      tsIds.length ? db.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, tsIds), eq(teamspaces.workspaceId, user.workspaceId))) : [],
    ]);
    if (okTs.length !== tsIds.length) throw new AppError("VALIDATION", "A teamspace you picked isn't in this workspace.");
    // Taking Full access from someone is Full access's job too.
    const existing = await db.select({ level: pageShares.level }).from(pageShares).where(and(eq(pageShares.pageId, page.id), or(userIds.length ? inArray(pageShares.userId, userIds) : undefined, tsIds.length ? inArray(pageShares.teamspaceId, tsIds) : undefined)));
    guardFull(a, ...existing.map((e) => e.level));
    await db.transaction(async (tx) => {
      for (const u of okUsers)
        await tx.insert(pageShares).values({ pageId: page.id, userId: u.id, level: v.level, expiresAt, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: v.level, expiresAt } });
      for (const t of okTs)
        await tx.insert(pageShares).values({ pageId: page.id, teamspaceId: t.id, level: v.level, expiresAt, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.teamspaceId], set: { level: v.level, expiresAt } });
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: page.id, action: "share.add", detail: { level: v.level, users: userIds, teamspaces: tsIds, expiresAt, notified: Boolean(v.notify) } });
      // A pending request from someone just invited is answered by the invite.
      if (userIds.length) await tx.update(schema.pageAccessRequests).set({ status: "approved", level: v.level, resolvedBy: user.id, resolvedAt: new Date() }).where(and(eq(schema.pageAccessRequests.pageId, page.id), inArray(schema.pageAccessRequests.userId, userIds), eq(schema.pageAccessRequests.status, "pending")));
    });
    if (v.notify) await notifyShared(user, page, okUsers.filter((u) => u.id !== user.id), v.level, v.notify.message.trim());
  });
}

const ROLE = { full: "Full access", edit: "Editor", comment: "Commenter", view: "Viewer" } as const;

/** Inbox notification for each person (kind access_granted), plus an email when the workspace has email set up and they haven't turned it off. */
async function notifyShared(user: CurrentUser, page: typeof pages.$inferSelect, people: { id: string; name: string; email: string; settings: unknown }[], lv: Level, message: string) {
  if (!people.length) return;
  const title = page.title || "Untitled";
  const detail = { subject: `${user.name} shared ‘${title}’ with you`, message: message.slice(0, 2000), label: `${ROLE[lv]} access` };
  await db.insert(schema.notifications).values(people.map((p) => ({ workspaceId: user.workspaceId, userId: p.id, actorId: user.id, pageId: page.id, kind: "access_granted" as const, sourceId: `share:${randomUUID()}`, detail })));
  const cfg = await emailConfig(user.workspaceId);
  if (!emailReady(cfg)) return;
  const wanting = people.filter((p) => readSettings(p.settings)["notifications.emailSentToYou"] !== false);
  if (!wanting.length || !rateLimit(await sentLastHour(user.id), wanting.length).ok) return;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3100";
  const origin = (process.env.APP_URL ?? `${/^(localhost|127\.|\[::1\])/.test(host) ? "http" : "https"}://${host}`).replace(/\/+$/, "");
  const url = `${origin}/p/${page.id}`;
  const subject = oneLine(detail.subject);
  await deliver(
    cfg,
    wanting.map((p) => ({ to: p.email, subject, ...renderEmail({ senderName: user.name, workspaceName: "", subject, message, itemLabel: `‘${title}’`, url, accessLine: `You are a ${ROLE[lv].toLowerCase()}.`, snapshot: null }) })),
    { workspaceId: user.workspaceId, senderId: user.id, replyTo: { name: user.name, address: user.email }, pageId: page.id, itemRef: `share:${page.id}` },
  );
}

/** Changes the role of a share on this page, or removes it (level null). `expiresOn` (when given) sets or clears the end day. */
export async function setShare(pageId: string, shareId: string, newLevel: Level | null, expiresOn?: string | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const page = a.page;
    const lv = level.nullable().parse(newLevel);
    const [share] = await db.select().from(pageShares).where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, page.id)));
    if (!share) throw new AppError("NOT_FOUND", "That share is already gone.");
    guardFull(a, share.level, lv);
    if (lv) {
      const expiresAt = expiresOn === undefined ? (canExpire(lv) ? share.expiresAt : null) : expiryOf(lv, expiresOn);
      await db.update(pageShares).set({ level: lv, expiresAt }).where(eq(pageShares.id, share.id));
    } else await db.delete(pageShares).where(eq(pageShares.id, share.id));
    await audit(user, user.workspaceId, page.id, lv ? "share.change" : "share.remove", { userId: share.userId, teamspaceId: share.teamspaceId, workspaceWide: share.workspaceWide, from: share.level, to: lv });
  });
}

/**
 * "Stop inheriting": parent shares and the teamspace role stop applying here. The person turning it on keeps
 * Full access through a direct share unless they'd keep it anyway (teamspace owner, My pages owner).
 */
export async function setRestricted(pageId: string, restricted: boolean) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const { page } = a;
    const chain = await chainOf(page.id);
    if (chain[1]?.kind === "database") throw new AppError("VALIDATION", "A row follows its table's access. Add people to the row instead.");
    const keeps = (!page.teamspaceId && page.ownerId === user.id) || a.role === "owner";
    await db.transaction(async (tx) => {
      if (restricted && !keeps)
        await tx.insert(pageShares).values({ pageId: page.id, userId: user.id, level: a.level === "edit" ? "edit" : "full", createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: a.level === "edit" ? "edit" : "full" } });
      await tx.update(pages).set({ accessRestricted: Boolean(restricted) }).where(eq(pages.id, page.id));
      await tx.insert(auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, pageId: page.id, action: restricted ? "access.restrict" : "access.inherit" });
    });
  });
}

/** Ends this page's live link (if any). */
async function revokeLink(user: CurrentUser, pageId: string) {
  const live = await liveLink(pageId);
  if (!live) return;
  await db.update(shareLinks).set({ revokedAt: new Date() }).where(and(eq(shareLinks.pageId, pageId), isNull(shareLinks.revokedAt)));
  await audit(user, user.workspaceId, pageId, "link.revoke", { linkId: live.id });
}

/** Removes the "anyone in the workspace" share of this page, if any. */
async function dropWorkspace(user: CurrentUser, pageId: string) {
  const [gone] = await db.delete(pageShares).where(and(eq(pageShares.pageId, pageId), eq(pageShares.workspaceWide, true))).returning({ level: pageShares.level });
  if (gone) await audit(user, user.workspaceId, pageId, "share.remove", { workspaceWide: true, from: gone.level, to: null });
}

/** Creates or updates the live link; returns its token. */
async function applyLink(user: CurrentUser, pageId: string, v: { level: LinkLevel; expiresOn: string | null }) {
  if (!(await orgSecurity(user.workspaceId)).publicLinks) throw new AppError("FORBIDDEN", LINKS_OFF);
  const live = await liveLink(pageId);
  const expiresAt = v.expiresOn ? new Date(`${v.expiresOn}T23:59:59`) : null;
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick a day from today on.");
  if (live) {
    // Raising the level must not lift people who opened the link earlier: they re-open it to get the new level.
    if (rank(v.level) > rank(live.level as Level)) await db.delete(schema.shareLinkRedemptions).where(eq(schema.shareLinkRedemptions.linkId, live.id));
    await db.update(shareLinks).set({ level: v.level, expiresAt }).where(eq(shareLinks.id, live.id));
    await audit(user, user.workspaceId, pageId, "link.change", { linkId: live.id, level: v.level, expiresAt });
    return live.token;
  }
  const token = randomBytes(18).toString("base64url"); // 144 bits
  const [row] = await db.insert(shareLinks).values({ token, pageId, level: v.level, expiresAt, createdBy: user.id }).returning({ id: shareLinks.id });
  await audit(user, user.workspaceId, pageId, "link.create", { linkId: row.id, level: v.level, expiresAt });
  return token;
}

const linkInput = z.object({ level: z.enum(LINK_LEVELS), expiresOn: day.nullable() });

/**
 * "Anyone with the link": null = only people invited (revokes the live link at once); otherwise anyone with the link
 * at view, comment or edit, with an optional last day (YYYY-MM-DD, the link works through that day). Used by the Send dialog.
 */
export async function setGeneralAccess(pageId: string, input: { level: LinkLevel; expiresOn: string | null } | null) {
  return run(async () => {
    const user = await getCurrentUser();
    const { page } = await requireSharer(user, uuid.parse(pageId));
    const v = linkInput.nullable().parse(input);
    await dropWorkspace(user, page.id); // one general-access mode at a time
    if (!v) {
      await revokeLink(user, page.id);
      return null;
    }
    return applyLink(user, page.id, v);
  });
}

/**
 * General access, Google-style: restricted, anyone in the workspace (a share with no person, so it inherits like the
 * others) or anyone with the link, each at its own role. The three are one choice: picking one clears the others.
 */
export async function setGeneral(pageId: string, input: { mode: "restricted" } | { mode: "workspace"; level: Level } | { mode: "link"; level: LinkLevel; expiresOn?: string | null }) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const { page } = a;
    const v = z
      .discriminatedUnion("mode", [z.object({ mode: z.literal("restricted") }), z.object({ mode: z.literal("workspace"), level: z.enum(LINK_LEVELS) }), z.object({ mode: z.literal("link"), level: z.enum(LINK_LEVELS), expiresOn: day.nullish() })])
      .parse(input);
    if (v.mode === "restricted") {
      await revokeLink(user, page.id);
      await dropWorkspace(user, page.id);
      return null;
    }
    if (v.mode === "link") {
      await dropWorkspace(user, page.id);
      return applyLink(user, page.id, { level: v.level, expiresOn: v.expiresOn ?? null });
    }
    await revokeLink(user, page.id);
    await db.insert(pageShares).values({ pageId: page.id, workspaceWide: true, level: v.level, createdBy: user.id }).onConflictDoUpdate({ target: pageShares.pageId, targetWhere: sql`workspace_wide`, set: { level: v.level } });
    await audit(user, user.workspaceId, page.id, "share.add", { workspaceWide: true, level: v.level });
    return null;
  });
}

/* Collab -------------------------------------------------------------------------------------------------- */

/** A short-lived token for the collab server, carrying my level on the page (server/collab.ts checks it). */
/** A real denial is an answer, not a throw (H1): the editor deletes its offline copy only on `reason: "denied"`. */
export async function collabToken(pageId: string): Promise<TokenReply> {
  const user = await getCurrentUser();
  const id = uuid.safeParse(pageId);
  const a = id.success ? await pageAccess(user, id.data) : null;
  // 7.3: a meeting's page body holds its notes; who may open it follows the meeting's rules (attendees, scope), not page shares.
  const meeting = id.success ? await meetingAccess(user, id.data) : null;
  if (meeting) {
    if (!meeting.scope.summary || meeting.deletedAt) return { ok: false, reason: "denied" };
    return { ok: true, token: signCollabToken({ u: user.id, n: user.name, p: meeting.meeting.id, l: meeting.level }, process.env.COLLAB_SECRET ?? "") };
  }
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
    if (!link || link.level === "view") throw new AppError("FORBIDDEN", "This link no longer takes comments.");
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
