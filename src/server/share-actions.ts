"use server";
/*
 * 7.6 sharing (AC-3, AC-4, AC-5, AC-12, AC-17): the Share popover's reads and writes, collab tokens, comment
 * writes for people at Can comment, and comments from public-link visitors. Only Full access can share.
 * Every sharing change writes an audit_log row.
 */
import { hasUnsafeLink } from "@/lib/safe-url";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { atLeast, canExpire, isClient, isLive, LEVELS, LINK_LEVELS, principalLevels, rank, expiryDay, keepExpiry, type Level, type LinkLevel } from "@/lib/access";
import { clientIp } from "@/lib/forms";
import { signCollabToken } from "@/lib/collab-token";
import type { TokenReply } from "@/lib/offline-cleanup";
import { db, schema } from "./db";
import { changeLiveDoc } from "./live-doc";
import { AppError, chainOf, emailFor, pageAccess, requireNotTrashed, requireSharer, toNodes, openPageIds } from "./pages";
import { withoutOutsideMentions } from "./outsiders";
import { canShareWithClients } from "@/lib/org-security";
import { LINKS_OFF, orgSecurity } from "./org-security";
import { liveLink } from "./public-share";
import { grantableTeams, grantableUsers, MAX_SHARES_PER_PAGE, MAX_SUBPAGES, subpageIds } from "./share-policy";
import { writeAudit } from "./audit";
import { appOrigin } from "./app-url";
import { readSettings } from "@/lib/appearance";
import { canManageOrg } from "@/lib/org";
import { oneLine, rateLimit, renderEmail } from "@/lib/send";
import { deliver, emailConfig, emailReady, sentLastHour } from "./mailer";
import { getSignedInUser, getCurrentUser, type CurrentUser } from "./session";
import { currentSessionId } from "./auth";
import { translator } from "@/i18n/translator";
import { localesFor, perLanguage } from "./recipient-words";
import { workspaceTimeZone } from "./views";

const { pages, pageShares, shareLinks, users, teamspaces, teamspaceMembers, teams, auditLog } = schema;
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
type Writer = Pick<typeof db, "insert" | "update" | "delete" | "select">;
/** 7.6 AC-17: pass the change's own transaction, so neither the change nor its log line can happen alone. */
const audit = (user: CurrentUser | null, workspaceId: string, pageId: string, action: string, detail: Record<string, unknown> = {}, tx: Writer = db) =>
  tx.insert(auditLog).values({ workspaceId, actorId: user?.id ?? null, pageId, action, detail });

/* Reads ------------------------------------------------------------------------------------------- */

export type ShareEntry = {
  key: string;
  kind: "user" | "teamspace" | "team" | "teamspace-role" | "owner";
  id: string;
  name: string;
  sub: string;
  level: Level;
  /** "direct", "teamspace", "owner", or the ancestor it comes from. */
  from: { kind: "direct" | "teamspace" | "owner" } | { kind: "inherited"; pageId: string; title: string };
  /** The share on this page itself, which can be changed or removed. */
  shareId: string | null;
  /** When this share ends (ISO), for Viewer and Commenter shares set to expire. */
  /** The last day, in the organisation's zone (YYYY-MM-DD). */
  expiresOn: string | null;
  /** What a guest or clients team may do on this share (empty for everyone else). */
  clientActions: ClientAction[];
};

/** Everything the Share popover shows. */
export async function getShareState(pageId: string) {
  return run(async () => {
    const user = await getCurrentUser();
    const id = uuid.parse(pageId);
    const a = await pageAccess(user, id);
    if (!a?.level) throw new AppError("NOT_FOUND", "This page doesn't exist or you can't open it.");
    const { page } = a;
    const zone = await workspaceTimeZone(user.workspaceId);
    const chain = await chainOf(id);
    const t = translator((await localesFor(db, [user.id]))(user.id).language, "server.share");
    const ids = chain.map((c) => c.id);
    const client = isClient(user); // 7.6 AC-6: a client sees the page, never who else has it or its link
    const [allShares, titles, people, spaces, link, requests, orgTeams, subs] = await Promise.all([
      db.select({ id: pageShares.id, pageId: pageShares.pageId, userId: pageShares.userId, teamspaceId: pageShares.teamspaceId, teamId: pageShares.teamId, level: pageShares.level, workspaceWide: pageShares.workspaceWide, expiresAt: pageShares.expiresAt, clientActions: pageShares.clientActions }).from(pageShares).where(inArray(pageShares.pageId, ids)),
      db.select({ id: pages.id, title: pages.title }).from(pages).where(inArray(pages.id, ids)),
      db.select({ id: users.id, name: users.name, email: emailFor(user), role: users.role, company: sql<string | null>`(select c.name from client_companies c where c.id = ${users.clientCompanyId})` }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt))).orderBy(asc(users.name)),
      db
        .select({ id: teamspaces.id, name: teamspaces.name, members: sql<number>`(select count(*)::int from teamspace_members m where m.teamspace_id = ${teamspaces.id})` })
        .from(teamspaces)
        // A private teamspace the person isn't in is neither named nor offered.
        .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), sql`(${teamspaces.visibility} <> 'private' or exists (select 1 from teamspace_members me where me.teamspace_id = ${teamspaces.id} and me.user_id = ${user.id}))`))
        .orderBy(asc(teamspaces.name)),
      client ? null : liveLink(id),
      a.canShare ? pendingRequests(id) : [],
      a.canShare
        ? db
            .select({ id: teams.id, name: teams.name, kind: teams.kind, members: sql<number>`(select count(*)::int from team_members m where m.team_id = ${teams.id})` })
            .from(teams)
            .where(eq(teams.workspaceId, user.workspaceId))
            .orderBy(asc(teams.name))
        : [],
      a.canShare ? subpageIds(user.workspaceId, id) : [],
    ]);
    const shares = allShares.filter(isLive); // an ended share no longer applies (and isn't listed)
    const clients = canShareWithClients(await orgSecurity(user.workspaceId), user.role);
    const { grants, cut } = principalLevels(toNodes(chain, shares));
    // A page above that they can't open is called "a parent page", never by its title.
    const openAbove = await openPageIds(user, ids);
    const title = new Map(titles.filter((p) => openAbove.has(p.id)).map((p) => [p.id, p.title || t("untitled")]));
    const person = new Map(people.map((p) => [p.id, p]));
    const space = new Map(spaces.map((t) => [t.id, t]));
    const teamById = new Map(orgTeams.map((t) => [t.id, t]));
    const entries: ShareEntry[] = [];
    const owner = a.ownerId ? person.get(a.ownerId) : undefined;
    // The owner's real level: always Full on My pages; on a teamspace page a demoted creator shows what they actually have.
    let ownerLevel: Level | null = "full";
    if (page.teamspaceId && a.ownerId) {
      const [ou] = await db.select().from(users).where(eq(users.id, a.ownerId));
      ownerLevel = ou ? ((await pageAccess(ou, id))?.level ?? null) : null;
    }
    if (a.ownerId && !client) entries.push({ key: `owner:${a.ownerId}`, kind: "owner", id: a.ownerId, name: owner?.name ?? t("owner"), sub: [owner?.email, ownerLevel ? "" : t("noAccess")].filter(Boolean).join(" · "), level: ownerLevel ?? "view", from: { kind: "owner" }, shareId: null, expiresOn: null, clientActions: [] });
    if (page.teamspaceId && !cut && !client) {
      const ts = space.get(page.teamspaceId);
      entries.push({ key: "role", kind: "teamspace-role", id: page.teamspaceId, name: t("everyoneIn", { name: ts?.name ?? t("theTeamspace") }), sub: t("roleSummary"), level: "edit", from: { kind: "teamspace" }, shareId: null, expiresOn: null, clientActions: [] });
    }
    let workspace: { level: Level; shareId: string | null; from: string | null } | null = null;
    for (const [principal, g] of grants) {
      const [kind, pid] = principal.split(":") as ["user" | "ts" | "team" | "ws", string];
      if (client) continue;
      const own = kind === "ws" ? shares.find((s) => s.pageId === id && s.workspaceWide) : shares.find((s) => s.pageId === id && (kind === "user" ? s.userId === pid : kind === "team" ? s.teamId === pid : s.teamspaceId === pid));
      const from: ShareEntry["from"] = g.pageId === id ? { kind: "direct" } : { kind: "inherited", pageId: g.pageId, title: title.get(g.pageId) ?? t("parentPage") };
      const base = { level: g.level, from, shareId: own?.id ?? null, expiresOn: own?.expiresAt ? expiryDay(own.expiresAt, zone) : null, clientActions: own?.clientActions ?? [] };
      if (kind === "ws") workspace = { level: g.level, shareId: base.shareId, from: g.pageId === id ? null : (title.get(g.pageId) ?? t("parentPage")) };
      else if (kind === "user") {
        if (pid === a.ownerId) continue; // listed once, as the owner
        const p = person.get(pid);
        entries.push({ key: principal, kind: "user", id: pid, name: p?.name ?? t("someone"), sub: [p?.company, p?.email].filter(Boolean).join(" · "), ...base });
      } else if (kind === "team") {
        const team = teamById.get(pid);
        entries.push({ key: principal, kind: "team", id: pid, name: team?.name ?? t("aTeam"), sub: team ? `${t("teamPeople", { count: team.members })}${team.kind === "clients" ? ` · ${t("clients")}` : ""}` : t("team"), ...base });
      } else {
        const ts = space.get(pid);
        entries.push({ key: principal, kind: "teamspace", id: pid, name: t("teamspaceMembers", { name: ts?.name ?? t("aTeamspace") }), sub: t("memberCount", { count: ts?.members ?? 0 }), ...base });
      }
    }
    const org = canManageOrg(user.role);
    return {
      pageId: id,
      /** Today in the organisation's zone: the earliest end day the date pickers offer. */
      today: new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date()),
      title: page.title || t("untitled"),
      kind: page.kind,
      canManage: a.canShare,
      /** Full access (or an owner/admin): may change the two settings and give or take Full access. */
      isFull: atLeast(a.level, "full"),
      isOwner: a.isOwner,
      canTransfer: atLeast(a.level, "full") && (a.isOwner || org || a.role === "owner"),
      canHistory: atLeast(a.level, "view") && !isClient(user),
      myLevel: a.level,
      settings: { editorsCanShare: a.editorsCanShare, viewersCanDownload: a.viewersCanDownload },
      restricted: page.accessRestricted,
      cut,
      isRow: chain[1]?.kind === "database",
      hasParent: Boolean(page.parentId),
      teamspaceId: page.teamspaceId,
      entries,
      workspace,
      link: link ? { token: link.token, level: link.level as LinkLevel, expiresOn: link.expiresAt ? expiryDay(link.expiresAt, zone) : null } : null,
      requests,
      // Guests (clients) are offered only where the organisation lets this person share with them; anyone who already has access stays listed above.
      // Only people who can share see who could be added (and, for guests, never other people's emails).
      people: (a.canShare ? people.filter((p) => p.role !== "guest" || clients) : []).map((p) => ({ id: p.id, name: p.name, email: p.email, guest: p.role === "guest", company: p.company })),
      teamspaces: (a.canShare ? spaces : []).map((t) => ({ id: t.id, name: t.name, members: t.members })),
      // 7.6 AC-4: teams as groups; a clients team only where the organisation lets this person share with clients.
      teams: orgTeams.filter((t) => t.kind !== "clients" || clients).map((t) => ({ id: t.id, name: t.name, members: t.members, clients: t.kind === "clients" })),
      /** Pages under this one that "Include subpages" would share (plain pages and meetings that exist now). */
      subpages: Math.min(subs.length, MAX_SUBPAGES),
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

const principal = z.object({ kind: z.enum(["user", "teamspace", "team"]), id: uuid });
const CLIENT_ACTIONS = ["comment", "approve", "forms"] as const;
type ClientAction = (typeof CLIENT_ACTIONS)[number];
const day = z.iso.date("Use a valid date.");

/** Only Full access gives or changes Full access; an Editor who may share can't hand out more than that, or touch the owner. */
function guardFull(a: { level: Level | null }, ...levels: (Level | null | undefined)[]) {
  if (!atLeast(a.level, "full") && levels.some((l) => l === "full")) throw new AppError("FORBIDDEN", "Only people with Full access can give or change Full access.");
}

/** The end moment for a share at this level; only Viewer and Commenter may end. The day is one in the organisation's zone;
 *  sending the day a share already has leaves its stored moment alone (`current`). */
function expiryOf(lv: Level, expiresOn: string | null | undefined, timeZone: string, current: Date | null = null) {
  if (!expiresOn) return null;
  if (!canExpire(lv)) throw new AppError("VALIDATION", "Only Viewer and Commenter access can have an end date.");
  const at = keepExpiry(current, day.parse(expiresOn), timeZone)!;
  if (at.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick a day from today on.");
  return at;
}

/**
 * Shares the page with people and teamspaces at one role; an existing share on this page changes to it.
 * `expiresOn` ends a Viewer or Commenter share on that day. `notify` adds an Inbox notification for each person (and an
 * email only through the workspace's own opt-in mail setup, as the Send dialog does).
 */
export async function invite(
  pageId: string,
  input: { principals: { kind: "user" | "teamspace" | "team"; id: string }[]; level: Level; expiresOn?: string | null; notify?: { message: string } | null; includeSubpages?: boolean; clientActions?: ("comment" | "approve" | "forms")[] },
) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const page = a.page;
    notAMeeting(page);
    const v = z
      .object({
        principals: z.array(principal).min(1, "Pick someone to invite.").max(50),
        level,
        expiresOn: day.nullish(),
        notify: z.object({ message: z.string().max(2000, "Keep the message under 2,000 characters.") }).nullish(),
        includeSubpages: z.boolean().default(false),
        clientActions: z.array(z.enum(CLIENT_ACTIONS)).max(CLIENT_ACTIONS.length).default([]),
      })
      .parse(input);
    guardFull(a, v.level);
    // AC-4: never more access than the person giving it has.
    if (!atLeast(a.level, v.level)) throw new AppError("FORBIDDEN", "You can't give more access than you have.");
    const expiresAt = expiryOf(v.level, v.expiresOn, await workspaceTimeZone(user.workspaceId));
    const userIds = [...new Set(v.principals.filter((p) => p.kind === "user").map((p) => p.id))];
    const tsIds = [...new Set(v.principals.filter((p) => p.kind === "teamspace").map((p) => p.id))];
    const teamIds = [...new Set(v.principals.filter((p) => p.kind === "team").map((p) => p.id))];
    if (!page.teamspaceId && a.ownerId && userIds.includes(a.ownerId)) throw new AppError("VALIDATION", "The owner already has full access.");
    const [okUsers, okTs, okTeams] = await Promise.all([
      grantableUsers(user, userIds, v.level),
      tsIds.length ? db.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, tsIds), eq(teamspaces.workspaceId, user.workspaceId))) : [],
      grantableTeams(user, teamIds, v.level),
    ]);
    if (okTs.length !== tsIds.length) throw new AppError("VALIDATION", "A teamspace you picked isn't in this workspace.");
    // Taking Full access from someone is Full access's job too; and a page holds at most 200 shares.
    const existing = await db
      .select({ level: pageShares.level })
      .from(pageShares)
      .where(and(eq(pageShares.pageId, page.id), or(userIds.length ? inArray(pageShares.userId, userIds) : undefined, tsIds.length ? inArray(pageShares.teamspaceId, tsIds) : undefined, teamIds.length ? inArray(pageShares.teamId, teamIds) : undefined)));
    guardFull(a, ...existing.map((e) => e.level));
    const [{ n: shareCount }] = await db.select({ n: sql<number>`count(*)::int` }).from(pageShares).where(eq(pageShares.pageId, page.id));
    const fresh = userIds.length + tsIds.length + teamIds.length - existing.length;
    if (shareCount + fresh > MAX_SHARES_PER_PAGE) throw new AppError("LIMIT", `A page can be shared with at most ${MAX_SHARES_PER_PAGE} people and groups.`);

    // Client shares: the people (a guest with a company) and clients teams that get the client actions and, if asked, the subpages.
    const clientUsers = okUsers.filter((u) => u.role === "guest");
    const clientTeams = okTeams.filter((t) => t.kind === "clients");
    const hasClient = clientUsers.length + clientTeams.length > 0;
    const actions = hasClient ? [...new Set(v.clientActions)] : [];
    const batchId = v.includeSubpages && hasClient ? randomUUID() : null;
    // Subpages are shared only where this person could share them too, at no more than their own level there.
    const subs: string[] = [];
    if (batchId) {
      const ids = await subpageIds(user.workspaceId, page.id);
      if (ids.length > MAX_SUBPAGES) throw new AppError("LIMIT", `This page has more than ${MAX_SUBPAGES} subpages. Share them in smaller groups.`);
      for (const sid of ids) {
        const sa = await pageAccess(user, sid);
        if (!sa?.canShare || !atLeast(sa.level, v.level)) continue;
        const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(pageShares).where(eq(pageShares.pageId, sid));
        if (n + clientUsers.length + clientTeams.length > MAX_SHARES_PER_PAGE) throw new AppError("LIMIT", `A subpage already has ${MAX_SHARES_PER_PAGE} shares.`);
        subs.push(sid);
      }
    }
    await db.transaction(async (tx) => {
      for (const u of okUsers) {
        const isC = clientUsers.includes(u);
        const acts = isC ? actions : [];
        const batch = isC ? batchId : null;
        await tx.insert(pageShares).values({ pageId: page.id, userId: u.id, level: v.level, expiresAt, createdBy: user.id, clientActions: acts, batchId: batch }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: v.level, expiresAt, clientActions: acts, batchId: batch } });
      }
      for (const t of okTs)
        await tx.insert(pageShares).values({ pageId: page.id, teamspaceId: t.id, level: v.level, expiresAt, createdBy: user.id }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.teamspaceId], set: { level: v.level, expiresAt } });
      for (const t of okTeams) {
        const isC = t.kind === "clients";
        const acts = isC ? actions : [];
        const batch = isC ? batchId : null;
        await tx.insert(pageShares).values({ pageId: page.id, teamId: t.id, level: v.level, expiresAt, createdBy: user.id, clientActions: acts, batchId: batch }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.teamId], set: { level: v.level, expiresAt, clientActions: acts, batchId: batch } });
      }
      for (const sid of subs) {
        for (const u of clientUsers)
          await tx.insert(pageShares).values({ pageId: sid, userId: u.id, level: v.level, expiresAt, createdBy: user.id, clientActions: actions, batchId }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.userId], set: { level: v.level, expiresAt, clientActions: actions, batchId } });
        for (const t of clientTeams)
          await tx.insert(pageShares).values({ pageId: sid, teamId: t.id, level: v.level, expiresAt, createdBy: user.id, clientActions: actions, batchId }).onConflictDoUpdate({ target: [pageShares.pageId, pageShares.teamId], set: { level: v.level, expiresAt, clientActions: actions, batchId } });
      }
      await writeAudit(tx, {
        workspaceId: user.workspaceId,
        actorId: user.id,
        actorLabel: user.name,
        action: "share.add",
        pageId: page.id,
        targetType: "page",
        targetId: page.id,
        targetLabel: page.title || "Untitled",
        detail: { level: v.level, users: userIds, teamspaces: tsIds, teams: teamIds, expiresAt, notified: Boolean(v.notify), ...(hasClient ? { clientActions: actions } : {}), ...(batchId ? { batchId, subpages: subs } : {}) },
      });
      // A pending request from someone just invited is answered by the invite.
      if (userIds.length) await tx.update(schema.pageAccessRequests).set({ status: "approved", level: v.level, resolvedBy: user.id, resolvedAt: new Date() }).where(and(eq(schema.pageAccessRequests.pageId, page.id), inArray(schema.pageAccessRequests.userId, userIds), eq(schema.pageAccessRequests.status, "pending")));
    });
    if (v.notify) await notifyShared(user, page, okUsers.filter((u) => u.id !== user.id), v.level, v.notify.message.trim());
    return { subpages: subs.length };
  });
}


/** Inbox notification for each person (kind access_granted), plus an email when the workspace has email set up and they haven't turned it off. */
async function notifyShared(user: CurrentUser, page: typeof pages.$inferSelect, people: { id: string; name: string; email: string; settings: unknown }[], lv: Level, message: string) {
  if (!people.length) return;
  const locale = await localesFor(db, people.map((p) => p.id));
  const words = perLanguage((language) => {
    const t = translator(language, "server.share");
    const mail = translator(language, "mail.send");
    return { t, mail };
  });
  const said = (userId: string) => {
    const { t, mail } = words(locale(userId).language);
    const title = page.title || t("untitled");
    return { t, mail, title, detail: { subject: t("sharedWithYou", { name: user.name, title }), message: message.slice(0, 2000), label: t("level", { level: lv }) } };
  };
  await db.insert(schema.notifications).values(people.map((p) => ({ workspaceId: user.workspaceId, userId: p.id, actorId: user.id, pageId: page.id, kind: "access_granted" as const, sourceId: `share:${randomUUID()}`, detail: said(p.id).detail })));
  const cfg = await emailConfig(user.workspaceId);
  if (!emailReady(cfg)) return;
  const wanting = people.filter((p) => readSettings(p.settings)["notifications.emailSentToYou"] !== false);
  if (!wanting.length || !rateLimit(await sentLastHour(user.id), wanting.length).ok) return;
  const origin = await appOrigin();
  if (!origin) return; // no trusted address for the link (APP_URL unset): the inbox notice above still went out
  const url = `${origin}/p/${page.id}`;
  await deliver(
    cfg,
    wanting.map((p) => {
      const { mail, title, detail } = said(p.id);
      const subject = oneLine(detail.subject);
      return { to: p.email, subject, ...renderEmail({ senderName: user.name, workspaceName: "", subject, message, itemLabel: mail("item", { title }), url, accessLine: mail("youAreA", { level: lv }), snapshot: null }, mail) };
    }),
    { workspaceId: user.workspaceId, senderId: user.id, replyTo: { name: user.name, address: user.email }, pageId: page.id, itemRef: `share:${page.id}` },
  );
}

/** A meeting keeps its share settings beside the page share: changed from here, the two would disagree. */
function notAMeeting(page: { kind: string }) {
  if (page.kind === "meeting") throw new AppError("VALIDATION", "This is a meeting. Share it with the Share button on the meeting.");
}

/** Changes the role of a share on this page, or removes it (level null). `expiresOn` (when given) sets or clears the end day. */
export async function setShare(pageId: string, shareId: string, newLevel: Level | null, expiresOn?: string | null, clientActions?: ClientAction[]) {
  return run(async () => {
    const user = await getCurrentUser();
    const a = await requireSharer(user, uuid.parse(pageId));
    const page = a.page;
    const lv = level.nullable().parse(newLevel);
    if (lv) notAMeeting(page); // taking access away stays possible
    const [share] = await db.select().from(pageShares).where(and(eq(pageShares.id, uuid.parse(shareId)), eq(pageShares.pageId, page.id)));
    if (!share) throw new AppError("NOT_FOUND", "That share is already gone.");
    guardFull(a, share.level, lv);
    if (lv && !atLeast(a.level, lv)) throw new AppError("FORBIDDEN", "You can't give more access than you have."); // AC-4
    if (lv && !atLeast("comment", lv) && (await isClientShare(share))) throw new AppError("VALIDATION", "Clients can have at most Commenter access.");
    let actions: ClientAction[] | undefined;
    if (clientActions !== undefined) {
      if (!(await isClientShare(share))) throw new AppError("VALIDATION", "Only a guest or a clients team has client actions.");
      actions = [...new Set(z.array(z.enum(CLIENT_ACTIONS)).max(CLIENT_ACTIONS.length).parse(clientActions))];
    }
    const expiresAt = !lv ? null : expiresOn === undefined ? (canExpire(lv) ? share.expiresAt : null) : expiryOf(lv, expiresOn, await workspaceTimeZone(user.workspaceId), share.expiresAt);
    await db.transaction(async (tx) => {
      if (lv) await tx.update(pageShares).set({ level: lv, expiresAt, ...(actions ? { clientActions: actions } : {}) }).where(eq(pageShares.id, share.id));
      else await tx.delete(pageShares).where(eq(pageShares.id, share.id));
      await audit(user, user.workspaceId, page.id, lv ? "share.change" : "share.remove", { userId: share.userId, teamspaceId: share.teamspaceId, teamId: share.teamId, workspaceWide: share.workspaceWide, from: share.level, to: lv, ...(actions ? { clientActions: actions, fromClientActions: share.clientActions } : {}) }, tx);
    });
  });
}

/** A share to a client (a guest with a client company) or to a clients team. */
async function isClientShare(share: { userId: string | null; teamId: string | null }) {
  if (share.userId) {
    const [u] = await db.select({ r: users.role }).from(users).where(eq(users.id, share.userId));
    return u?.r === "guest";
  }
  if (share.teamId) {
    const [t] = await db.select({ k: teams.kind }).from(teams).where(eq(teams.id, share.teamId));
    return t?.k === "clients";
  }
  return false;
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
async function revokeLink(user: CurrentUser, pageId: string, tx: Writer) {
  const live = await liveLink(pageId, undefined, tx as typeof db);
  if (!live) return;
  await tx.update(shareLinks).set({ revokedAt: new Date() }).where(and(eq(shareLinks.pageId, pageId), isNull(shareLinks.revokedAt)));
  await audit(user, user.workspaceId, pageId, "link.revoke", { linkId: live.id }, tx);
}

/** Removes the "anyone in the workspace" share of this page, if any. */
async function dropWorkspace(user: CurrentUser, pageId: string, tx: Writer) {
  const [gone] = await tx.delete(pageShares).where(and(eq(pageShares.pageId, pageId), eq(pageShares.workspaceWide, true))).returning({ level: pageShares.level });
  if (gone) await audit(user, user.workspaceId, pageId, "share.remove", { workspaceWide: true, from: gone.level, to: null }, tx);
}

/** 7.6 AC-12: a public link is for a page, never a table or a table row. Checked before anything changes. */
async function requireLinkable(user: CurrentUser, page: typeof pages.$inferSelect) {
  if (!(await orgSecurity(user.workspaceId)).publicLinks) throw new AppError("FORBIDDEN", LINKS_OFF);
  const [parent] = page.parentId ? await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, page.parentId)) : [];
  if (page.kind === "database" || parent?.kind === "database") throw new AppError("VALIDATION", "Tables and rows can't have a public link.");
}

/** Creates or updates the live link; returns its token. */
async function applyLink(user: CurrentUser, pageId: string, v: { level: LinkLevel; expiresOn: string | null }, tx: Writer) {
  const live = await liveLink(pageId, undefined, tx as typeof db);
  const expiresAt = keepExpiry(live?.expiresAt ?? null, v.expiresOn, await workspaceTimeZone(user.workspaceId));
  if (expiresAt && expiresAt.getTime() <= Date.now()) throw new AppError("VALIDATION", "Pick a day from today on.");
  if (live) {
    // Raising the level must not lift people who opened the link earlier: they re-open it to get the new level.
    if (rank(v.level) > rank(live.level as Level)) await tx.delete(schema.shareLinkRedemptions).where(eq(schema.shareLinkRedemptions.linkId, live.id));
    await tx.update(shareLinks).set({ level: v.level, expiresAt }).where(eq(shareLinks.id, live.id));
    await audit(user, user.workspaceId, pageId, "link.change", { linkId: live.id, level: v.level, expiresAt }, tx);
    return live.token;
  }
  const token = randomBytes(32).toString("base64url"); // 256 bits (links made before 7.6 keep their shorter tokens)
  const [row] = await tx.insert(shareLinks).values({ token, pageId, level: v.level, expiresAt, createdBy: user.id }).returning({ id: shareLinks.id });
  await audit(user, user.workspaceId, pageId, "link.create", { linkId: row.id, level: v.level, expiresAt }, tx);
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
    if (v) await requireLinkable(user, page);
    return db.transaction(async (tx) => {
      await dropWorkspace(user, page.id, tx); // one general-access mode at a time
      if (v) return applyLink(user, page.id, v, tx);
      await revokeLink(user, page.id, tx);
      return null;
    });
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
    if (v.mode === "link") await requireLinkable(user, page);
    return db.transaction(async (tx) => {
      if (v.mode === "link") {
        await dropWorkspace(user, page.id, tx);
        return applyLink(user, page.id, { level: v.level, expiresOn: v.expiresOn ?? null }, tx);
      }
      await revokeLink(user, page.id, tx);
      if (v.mode === "restricted") await dropWorkspace(user, page.id, tx);
      else {
        await tx.insert(pageShares).values({ pageId: page.id, workspaceWide: true, level: v.level, createdBy: user.id }).onConflictDoUpdate({ target: pageShares.pageId, targetWhere: sql`workspace_wide`, set: { level: v.level } });
        await audit(user, user.workspaceId, page.id, "share.add", { workspaceWide: true, level: v.level }, tx);
      }
      return null;
    });
  });
}

/* Collab -------------------------------------------------------------------------------------------------- */

/** A short-lived token for the collab server, carrying my level on the page (server/collab.ts checks it). */
/** A real denial is an answer, not a throw (H1): the editor deletes its offline copy only on `reason: "denied"`. */
export async function collabToken(pageId: string): Promise<TokenReply> {
  // R33-2: no redirect to /login from a background reconnect: it would pull the person off a page that is still recording.
  const user = await getSignedInUser();
  if (!user) return { ok: false, reason: "signed_out" };
  const id = uuid.safeParse(pageId);
  const a = id.success ? await pageAccess(user, id.data) : null;
  // 7.3: for a meeting's page, pageAccess takes the meeting's own rule (ended and partial shares open nothing).
  if (!a?.level || a.page.deletedAt) return { ok: false, reason: "denied" };
  return { ok: true, token: signCollabToken({ u: user.id, n: user.name, p: a.page.id, l: a.level, s: await currentSessionId() }, process.env.COLLAB_SECRET ?? "") };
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
const body = z.array(z.any()).min(1).max(100).refine((b) => JSON.stringify(b).length <= 20_000, "That comment is too long.").refine((b) => !hasUnsafeLink(b), "That comment has a link that isn't allowed.");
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
    // 7.6 AC-11: clients comment only through clientCommentOp (client-comments.ts), which keeps internal threads out of reach.
    if (isClient(user)) throw new AppError("FORBIDDEN", "You can view this page but not comment on it.");
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level || !atLeast(a.level, "comment")) throw new AppError("FORBIDDEN", "You can view this page but not comment on it.");
    requireNotTrashed(a.page);
    const v = op.parse(input);
    // Mentions of people outside the workspace are dropped; the comment itself still saves.
    if ("body" in v) v.body = (await withoutOutsideMentions(user.workspaceId, v.body)) as typeof v.body;
    const role = atLeast(a.level, "edit") ? "editor" : "comment";
    const out = await changeLiveDoc(a.page.id, user.name, (doc) => settle(run1(doc)));
    if ("error" in out) throw out.error instanceof AppError ? out.error : new AppError("FORBIDDEN", "Couldn't save the comment.");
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

/** PRD AC-12 (Aman 22 Dec): a public link is view only, so visitors cannot comment. */
const PUBLIC_VIEW_ONLY = true as boolean;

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
    if (!link || link.level === "view" || PUBLIC_VIEW_ONLY) throw new AppError("FORBIDDEN", "This link no longer takes comments."); // PRD AC-12 (Aman 22 Dec): a public link is view only
    const h = await headers();
    const ip = clientIp(h) ?? "local"; // a forged X-Forwarded-For counts only behind our own proxy (TRUST_PROXY)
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
