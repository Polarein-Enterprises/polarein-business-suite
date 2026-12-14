import "server-only";
/*
 * 7.6.8 public links: what /s/[token] shows. No signed-in person here: the token is the only key, so every
 * read checks the link is live (not revoked, not expired) and the page is not in Trash.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { textOf } from "@/lib/db-props";
import { readPageOptions } from "@/lib/page-options";
import { threadsOf, visitorName } from "@/lib/threads";
import { stateToBlocksHTML } from "./blocknote";
import { getProps } from "./databases";
import { db, schema } from "./db";

const { shareLinks, pages, pageDocs, users } = schema;
const live = () => and(isNull(shareLinks.revokedAt), or(isNull(shareLinks.expiresAt), sql`${shareLinks.expiresAt} > now()`));

/** The live link of a page, or the live link with this token (and a live page). */
export async function liveLink(pageId: string | null, token?: string) {
  const [link] = await db
    .select({ id: shareLinks.id, token: shareLinks.token, pageId: shareLinks.pageId, level: shareLinks.level, expiresAt: shareLinks.expiresAt, workspaceId: pages.workspaceId })
    .from(shareLinks)
    .innerJoin(pages, eq(pages.id, shareLinks.pageId))
    .where(and(pageId ? eq(shareLinks.pageId, pageId) : eq(shareLinks.token, token ?? ""), live(), isNull(pages.deletedAt)))
    .limit(1);
  return link ?? null;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * Links in shared HTML: another page opens through its own live link or not at all, and uploaded files go
 * through this link's file route (src/app/s/[token]/f/[id]/route.ts).
 */
async function rewriteLinks(html: string, token: string) {
  const ids = [...new Set([...html.matchAll(new RegExp(`/p/(${UUID})`, "g"))].map((m) => m[1]))];
  const shared = ids.length
    ? new Map((await db.select({ pageId: shareLinks.pageId, token: shareLinks.token }).from(shareLinks).innerJoin(pages, eq(pages.id, shareLinks.pageId)).where(and(inArray(shareLinks.pageId, ids), live(), isNull(pages.deletedAt)))).map((r) => [r.pageId, r.token]))
    : new Map<string, string>();
  return html
    .replace(new RegExp(`href="(?:https?://[^"/]+)?/p/(${UUID})[^"]*"`, "g"), (_, id: string) => (shared.has(id) ? `href="/s/${shared.get(id)}"` : `data-unshared="true"`))
    .replace(new RegExp(`(src|href)="(?:https?://[^"/]+)?/api/files/(${UUID})"`, "g"), (_, attr: string, id: string) => `${attr}="/s/${token}/f/${id}"`);
}

/** Everything the public page renders, or null when the link doesn't work (revoked, expired, unknown, page in Trash). */
export async function loadPublicPage(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const link = await liveLink(null, token);
  if (!link) return null;
  const [page] = await db
    .select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, coverUrl: pages.coverUrl, coverPosition: pages.coverPosition, pageOptions: pages.pageOptions, kind: pages.kind, state: pageDocs.state })
    .from(pages)
    .leftJoin(pageDocs, eq(pageDocs.pageId, pages.id))
    .where(eq(pages.id, link.pageId));
  if (!page) return null;
  const threads = threadsOf(page.state).filter((t) => !t.resolved);
  const ids = [...new Set(threads.flatMap((t) => t.comments.map((c) => c.userId)).filter((u) => /^[0-9a-f-]{36}$/.test(u)))];
  const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  const author = (u: string) => (visitorName(u) ? `${visitorName(u)} (visitor)` : (names.get(u) ?? "Someone"));

  let table: { columns: string[]; rows: string[][] } | null = null;
  let blocks: { id: string; type: string; html: string }[] = [];
  if (page.kind === "database") {
    // A row's person cells hold user ids; show names.
    const [props, rows, people] = await Promise.all([
      getProps(page.id),
      db.select({ title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`),
      db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, link.workspaceId)),
    ]);
    const person = new Map(people.map((p) => [p.id, p.name]));
    table = {
      columns: props.map((p) => p.name),
      rows: rows.map((r) =>
        props.map((p) => {
          const v = (r.props ?? {})[p.id];
          if (p.type === "title") return r.title || "Untitled";
          if (p.type === "person") return (Array.isArray(v) ? v : v ? [v] : []).map((id) => person.get(String(id)) ?? "").filter(Boolean).join(", ");
          return textOf(p, v);
        }),
      ),
    };
  } else {
    blocks = await Promise.all((await stateToBlocksHTML(page.state)).map(async (b) => ({ ...b, html: await rewriteLinks(b.html, link.token) })));
  }
  return {
    token: link.token,
    level: link.level as "view" | "comment",
    page: { title: page.title, iconEmoji: page.iconEmoji, coverUrl: page.coverUrl?.startsWith("/api/files/") ? `/s/${link.token}/f/${page.coverUrl.slice(11)}` : page.coverUrl, coverPosition: page.coverPosition, heroPos: readPageOptions(page.pageOptions).heroPos ?? null, kind: page.kind },
    blocks,
    table,
    threads: threads.map((t) => ({ id: t.id, blockId: t.metadata?.blockId ?? null, quote: t.metadata?.quote ?? null, onPage: Boolean(t.metadata?.page), comments: t.comments.map((c) => ({ id: c.id, author: author(c.userId), at: c.createdAt, text: c.text })) })),
  };
}
export type PublicPage = NonNullable<Awaited<ReturnType<typeof loadPublicPage>>>;
