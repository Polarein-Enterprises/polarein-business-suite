import "server-only";
/*
 * 7.6.8 public links: what /s/[token] shows. No signed-in person here: the token is the only key, so every
 * read checks the link is live (not revoked, not expired) and the page is not in Trash.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { textOf } from "@/lib/db-props";
import { readPageOptions } from "@/lib/page-options";
import { threadsOf, visitorName } from "@/lib/threads";
import { stateToBlocksHTML } from "./blocknote";
import { getProps } from "./databases";
import { hiddenForAudience, withoutHidden } from "./hidden-props";
import { headers } from "next/headers";
import { clientIp } from "@/lib/forms";
import { db, schema } from "./db";
import { dailyIpHash } from "./form-submit";
import { live, liveLink } from "./org-security";
import { hit, sweep } from "./rate-limit";

const { shareLinks, pages, pageDocs, users } = schema;

/** By token it resolves only while Settings ▸ Security "Allow public share links" is on (src/server/org-security.ts). */
export { liveLink };

/**
 * AC-12: per-address and per-link caps on public requests, in the shared fixed-window limiter (rate-limit.ts). The
 * address is hashed with the daily salt, as forms do; without TRUST_PROXY it is unknown and only the per-link cap
 * holds. False = over the cap (the caller shows the same failure page, and the view is not counted).
 */
export const PUBLIC_RATE = { perIp: 120, perLink: 1200, windowMs: 60_000, fileFactor: 5 };
const windowStart = () => new Date(Math.floor(Date.now() / PUBLIC_RATE.windowMs) * PUBLIC_RATE.windowMs);
/** First, before any lookup, so guessing tokens is capped too. */
export async function ipAllowed(kind: "page" | "file") {
  const ip = clientIp(await headers());
  if (!ip) return true;
  if (Math.random() < 0.01) void sweep(); // old windows: the form route and sign-in sweep too, but this keeps pub: buckets from piling up
  return (await hit(`pub:${kind}:${dailyIpHash(ip, process.env.APP_SECRET ?? "")}`, windowStart())) <= PUBLIC_RATE.perIp * (kind === "file" ? PUBLIC_RATE.fileFactor : 1);
}
/** After the link is known to be live, so unknown tokens never make a bucket. */
export async function linkAllowed(linkId: string, kind: "page" | "file") {
  return (await hit(`publink:${kind}:${linkId}`, windowStart())) <= PUBLIC_RATE.perLink * (kind === "file" ? PUBLIC_RATE.fileFactor : 1);
}

/** One more view on a link that served a page (not on failures or rate-limited requests). */
export const countView = (linkId: string) =>
  db.update(shareLinks).set({ viewCount: sql`${shareLinks.viewCount} + 1`, lastViewedAt: new Date() }).where(eq(shareLinks.id, linkId));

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
  // Every failure takes the same one lookup, a malformed token included, so timing doesn't tell the cases apart.
  const link = await liveLink(null, /^[A-Za-z0-9_-]{16,64}$/.test(token) ? token : "");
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
    // 7.6 AC-25: a public link is read by someone signed out: columns hidden from guests never reach it.
    const hidden = await hiddenForAudience("guest", link.workspaceId, page.id);
    const [allProps, rows, people] = await Promise.all([
      getProps(page.id),
      db.select({ title: pages.title, props: pages.props }).from(pages).where(and(eq(pages.parentId, page.id), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C"`),
      db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, link.workspaceId)),
    ]);
    const props = withoutHidden(allProps, hidden);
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
    // Signed-out visitors never edit: an Editor link gives them Commenter (signed-in members edit in the app).
    level: (link.level === "view" ? "view" : "comment") as "view" | "comment",
    page: { title: page.title, iconEmoji: page.iconEmoji, coverUrl: page.coverUrl?.startsWith("/api/files/") ? `/s/${link.token}/f/${page.coverUrl.slice(11)}` : page.coverUrl, coverPosition: page.coverPosition, heroPos: readPageOptions(page.pageOptions).heroPos ?? null, kind: page.kind },
    blocks,
    table,
    threads: threads.map((t) => ({ id: t.id, blockId: t.metadata?.blockId ?? null, quote: t.metadata?.quote ?? null, onPage: Boolean(t.metadata?.page), comments: t.comments.map((c) => ({ id: c.id, author: author(c.userId), at: c.createdAt, text: c.text })) })),
  };
}
export type PublicPage = NonNullable<Awaited<ReturnType<typeof loadPublicPage>>>;
