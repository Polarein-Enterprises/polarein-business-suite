import "server-only";
/*
 * 7.6 AC-13 "View as client": a static, read-only server render of what a client sees. It calls the functions a real client
 * uses (listClientNav, deriveClientState, readClientView) with the client as the subject, so there is no second copy of the
 * rules. Three guards come before it:
 *   1. WHO: an owner or admin, or someone with Full access to the page. Never a client. Nothing is shown without a gate.
 *   2. SUBJECT: a real client of this organisation, or a draft (a client company plus pages about to be shared).
 *   3. NEVER MORE THAN THE PREVIEWER: every page and table is also checked against the previewer's own access, and what the
 *      previewer cannot open is dropped from the result.
 * It writes nothing for the client, never mints a collab token and never swaps the session: the page is rendered from the
 * stored document and sent as text. Every preview is logged (client.previewed).
 */
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import * as Y from "yjs";
import { atLeast, isClient } from "@/lib/access";
import { deriveClientState, needsOf } from "@/lib/client-doc";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "./audit";
import { listClientNav, type ClientNav } from "./client-shell";
import { previewTellsHidden, readClientView, resolveClientViewScope } from "./client-views";
import { db, schema } from "./db";
import { AppError, pageAccess } from "./pages";
import type { CurrentUser } from "./session";

const { pages, users, pageDocs, clientCompanies, pageShares, teamMembers } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NIL = "00000000-0000-0000-0000-000000000000";
/** One answer for "no such client", "not yours to preview" and "not shared": nothing says which. */
const GONE = () => new AppError("NOT_FOUND", "There's nothing to preview here.");

/**
 * A real client (with `draftPage`: as if that page were already shared with them), or a draft: a company, or with a null
 * company "a client with nothing else shared", and the pages about to be shared (at most 20).
 */
export type Subject = { userId: string; draftPage?: string } | { companyId: string | null; pageIds: string[] };

const isAdmin = (u: CurrentUser) => canManageOrg(u.role);

/** A page the previewer may preview from: Full access to it, or an owner/admin who can open it. Always at least view on their own. */
async function mayPreviewPage(previewer: CurrentUser, pageId: string): Promise<boolean> {
  if (isClient(previewer) || !UUID.test(pageId)) return false;
  const a = await pageAccess(previewer, pageId);
  return Boolean(a?.level && !a.page.deletedAt && (isAdmin(previewer) || atLeast(a.level, "full")));
}

/** Can the previewer see this page at all? Used to intersect what the client would see with what the previewer can. */
async function previewerSees(previewer: CurrentUser, pageId: string): Promise<boolean> {
  const a = await pageAccess(previewer, pageId);
  return Boolean(a?.level);
}

async function loadSubject(previewer: CurrentUser, s: Subject) {
  if (isClient(previewer)) throw GONE();
  if ("userId" in s) {
    if (!UUID.test(s.userId)) throw GONE();
    const [u] = await db.select().from(users).where(and(eq(users.id, s.userId), eq(users.workspaceId, previewer.workspaceId), eq(users.active, true), isNull(users.removedAt)));
    if (!u || !isClient(u)) throw GONE();
    // A draft share is only previewed by someone who may share that page.
    const draftPage = s.draftPage && (await mayPreviewPage(previewer, s.draftPage)) ? s.draftPage : null;
    return { kind: "user" as const, user: u, label: draftPage ? `${u.name} (draft)` : u.name, draftPage };
  }
  if ((s.companyId !== null && !UUID.test(s.companyId)) || s.pageIds.length > 20 || !s.pageIds.every((p) => UUID.test(p))) throw GONE();
  const [c] = s.companyId === null ? [{ name: "A client with nothing else shared" }] : await db.select({ name: clientCompanies.name }).from(clientCompanies).where(and(eq(clientCompanies.id, s.companyId), eq(clientCompanies.workspaceId, previewer.workspaceId)));
  if (!c) throw GONE();
  return { kind: "draft" as const, pageIds: [...new Set(s.pageIds)], label: `${c.name} (draft)` };
}

async function audit(previewer: CurrentUser, label: string, pageId: string | null, what: string) {
  await db.transaction((tx) => writeAudit(tx, { workspaceId: previewer.workspaceId, actorId: previewer.id, actorLabel: previewer.name, action: "client.previewed", pageId, targetType: "client", targetLabel: label, detail: { what } }));
}

/** The nav list a real client gets, minus anything the previewer cannot open. Owners and admins only (it names every share). */
export async function previewNav(previewer: CurrentUser, s: Subject): Promise<ClientNav & { as: string }> {
  if (isClient(previewer) || !isAdmin(previewer)) throw GONE();
  const sub = await loadSubject(previewer, s);
  let nav: ClientNav;
  if (sub.kind === "user") {
    nav = await listClientNav(sub.user);
    const draft = sub.draftPage;
    if (draft && !nav.pages.some((p) => p.id === draft)) {
      const [r] = await db.select({ title: pages.title, iconEmoji: pages.iconEmoji }).from(pages).where(eq(pages.id, draft));
      if (r) nav = { ...nav, pages: [...nav.pages, { id: draft, title: r.title || "Untitled", iconEmoji: r.iconEmoji, sharedBy: null, sharedAt: new Date(0).toISOString() }] };
    }
  } else {
    const rows = sub.pageIds.length ? await db.select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji }).from(pages).where(and(inArray(pages.id, sub.pageIds), eq(pages.workspaceId, previewer.workspaceId), isNull(pages.deletedAt), eq(pages.kind, "page"))) : [];
    nav = { pages: rows.map((r) => ({ id: r.id, title: r.title || "Untitled", iconEmoji: r.iconEmoji, sharedBy: null, sharedAt: new Date(0).toISOString() })), views: [] };
  }
  const seen = await Promise.all(nav.pages.map((p) => previewerSees(previewer, p.id)));
  await audit(previewer, sub.label, null, "nav");
  return { as: sub.label, pages: nav.pages.filter((_, i) => seen[i]), views: nav.views };
}

export type PreviewPage = { as: string; title: string; iconEmoji: string | null; blocks: string[]; threads: { id: string; comments: { by: string; text: string }[] }[]; shared: true };

const textOf = (n: unknown): string => {
  if (n instanceof Y.XmlText) return (n.toDelta() as { insert: unknown }[]).map((o) => (typeof o.insert === "string" ? o.insert : "")).join("");
  if (n instanceof Y.XmlElement) {
    const own = n.nodeName === "mention" || n.nodeName === "linkToPage" || n.nodeName === "linkMention" ? String(n.getAttribute("label") ?? n.getAttribute("title") ?? "") : "";
    return own + n.toArray().map(textOf).join("");
  }
  return "";
};

/**
 * The client's own copy of a page, as the collab path derives it, as plain blocks and threads. null = "Not shared with you":
 * the page is not shared with the subject (or the previewer cannot open it).
 */
export async function previewPage(previewer: CurrentUser, s: Subject, pageId: string): Promise<PreviewPage | null> {
  if (!(await mayPreviewPage(previewer, pageId))) throw GONE();
  const sub = await loadSubject(previewer, s);
  const nav = sub.kind === "user" ? await listClientNav(sub.user) : { pages: sub.pageIds.map((id) => ({ id })) };
  const open = new Set(nav.pages.map((p) => p.id));
  const draft = sub.kind === "user" && sub.draftPage === pageId;
  if (draft) open.add(pageId);
  // Only an exact share opens a page; the member's level on it is checked by the real resolver for a real client.
  if (!open.has(pageId)) return null;
  if (sub.kind === "user" && !draft && !(await pageAccess(sub.user, pageId))?.level) return null;
  const [page] = await db.select({ title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind, parentId: pages.parentId }).from(pages).where(and(eq(pages.id, pageId), eq(pages.workspaceId, previewer.workspaceId), isNull(pages.deletedAt)));
  if (!page || page.kind !== "page") return null;
  const [row] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId));
  const state = row?.state?.length ? row.state : null;
  const need = needsOf(state);
  const authors = [...need.authors].filter((a) => UUID.test(a));
  const clients = authors.length ? await db.select({ id: users.id, clientCompanyId: users.clientCompanyId, role: users.role }).from(users).where(inArray(users.id, authors)) : [];
  const clientIds = new Set<string>([...clients.filter((c) => c.role === "guest").map((c) => c.id), ...[...need.authors].filter((a) => !UUID.test(a))]);
  // Links only open for pages the previewer can also open, so the preview never teaches them a title they cannot see.
  const refsOpen = new Set<string>();
  for (const id of need.pageRefs) if (open.has(id) && (await previewerSees(previewer, id))) refsOpen.add(id);
  const names = new Map((authors.length ? await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, authors), eq(users.workspaceId, previewer.workspaceId))) : []).map((u) => [u.id, u.name]));
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, deriveClientState(state, { viewerId: sub.kind === "user" ? sub.user.id : NIL, clientIds, openPages: refsOpen }));
    const blocks = doc.getXmlFragment("document-store").toArray().map(textOf).filter((t) => t.trim());
    const threads: PreviewPage["threads"] = [];
    doc.getMap<unknown>("threads").forEach((t, id) => {
      if (!(t instanceof Y.Map)) return;
      const comments = (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? [];
      threads.push({ id, comments: comments.map((c) => ({ by: names.get(String(c.get("userId"))) ?? "Visitor", text: ((c.get("body") as { content?: { text?: string }[] }[] | undefined) ?? []).map((b) => (b.content ?? []).map((x) => x.text ?? "").join("")).join(" ") })) });
    });
    await audit(previewer, sub.label, pageId, "page");
    return { as: sub.label, title: page.title || "Untitled", iconEmoji: page.iconEmoji, blocks, threads, shared: true };
  } finally {
    doc.destroy();
  }
}

/** A table view as the real client's view page reads it (same function), for a real client only, when the previewer may open the table. */
export async function previewView(previewer: CurrentUser, s: Subject, viewShareId: string) {
  if (isClient(previewer) || !UUID.test(viewShareId) || !("userId" in s)) throw GONE();
  const sub = await loadSubject(previewer, s);
  if (sub.kind !== "user") throw GONE();
  const r = await resolveClientViewScope(sub.user, viewShareId).catch(() => null);
  if (!r || !(await mayPreviewPage(previewer, r.database.id))) throw GONE();
  const out = await readClientView(sub.user, viewShareId);
  // 7.6 AC-25: the client may see more than the previewer.
  if (await previewTellsHidden(previewer, r, out.fields.map((f) => f.id))) throw new AppError("FORBIDDEN", "You can't preview this view: it uses a column that is hidden from you.");
  await audit(previewer, sub.label, r.database.id, "view");
  return { as: sub.label, ...out };
}

type Target = { id: string; name: string; company: string | null };

/** The people the Share dialog's "View as client" can pick for this page: clients with a live share, and client companies for a draft. */
export async function previewTargets(previewer: CurrentUser, pageId: string): Promise<{ clients: Target[]; companies: { id: string; name: string }[]; others?: Target[] }> {
  if (!(await mayPreviewPage(previewer, pageId))) return { clients: [], companies: [] };
  const shares = await db.select({ userId: pageShares.userId, teamId: pageShares.teamId }).from(pageShares).where(and(eq(pageShares.pageId, pageId), or(isNull(pageShares.expiresAt), gt(pageShares.expiresAt, new Date()))));
  const teamIds = shares.map((x) => x.teamId).filter((x): x is string => Boolean(x));
  const viaTeam = teamIds.length ? await db.select({ userId: teamMembers.userId }).from(teamMembers).innerJoin(schema.teams, eq(schema.teams.id, teamMembers.teamId)).where(and(inArray(teamMembers.teamId, teamIds), eq(schema.teams.kind, "clients"))) : [];
  const ids = [...new Set([...shares.map((x) => x.userId).filter((x): x is string => Boolean(x)), ...viaTeam.map((x) => x.userId)])];
  const person = () => db.select({ id: users.id, name: users.name, company: clientCompanies.name }).from(users).leftJoin(clientCompanies, eq(clientCompanies.id, users.clientCompanyId));
  const active = and(eq(users.workspaceId, previewer.workspaceId), eq(users.active, true), isNull(users.removedAt), eq(users.role, "guest"));
  // Before sharing: any client with an account can be picked too.
  const others = (await person().where(active).orderBy(users.name)).filter((c) => !ids.includes(c.id));
  const [clients, companies] = await Promise.all([
    ids.length
      ? db.select({ id: users.id, name: users.name, company: clientCompanies.name }).from(users).leftJoin(clientCompanies, eq(clientCompanies.id, users.clientCompanyId)).where(and(inArray(users.id, ids), eq(users.workspaceId, previewer.workspaceId), eq(users.active, true), isNull(users.removedAt), eq(users.role, "guest"))).orderBy(users.name)
      : [],
    db.select({ id: clientCompanies.id, name: clientCompanies.name }).from(clientCompanies).where(eq(clientCompanies.workspaceId, previewer.workspaceId)).orderBy(clientCompanies.name),
  ]);
  return { clients, companies, others };
}
