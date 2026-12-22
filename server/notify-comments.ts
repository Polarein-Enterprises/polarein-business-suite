/*
 * 7.7 SN-8: comment, resolve and reopen alerts, read from the page's stored document (comment threads live in the Yjs doc under
 * "threads"). Called by the collab store hook beside notifyMentions (phase 11a registers it). Idempotent: every alert is keyed by
 * the comment (or the resolve moment), so storing again never alerts twice; only events from the last RECENT_MS count, so the first
 * run over old pages is silent. Client-safe: a client is only told about a thread that is in their derived copy of the document
 * (src/lib/client-doc.ts), so an internal thread never reaches them, and clients never follow.
 * ponytail: a comment's author id is what the editing client wrote (the same trust as notifyMentions); take it from the
 * authenticated connection once collab keeps it per change. A reopen records no actor, so it reads "Someone reopened your thread".
 */
import type postgres from "postgres";
import * as Y from "yjs";
import { translator } from "../src/i18n/translator";
import { deriveClientState, needsOf } from "../src/lib/client-doc";
import { resolveUserLocale } from "../src/lib/format";
import { groupKeys } from "../src/lib/notify/folding";
import { commentReceivers } from "../src/lib/notify/routing";
import { autoFollow, notify, type NotifyInput } from "../src/server/notify";
import { perLanguage } from "../src/server/recipient-words";
import { openPagesOf } from "./client-docs";

type Sql = ReturnType<typeof postgres>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Events older than this are history, not news. */
export const RECENT_MS = 15 * 60_000;

type Comment = { id: string; userId: string; createdAt: number; deleted: boolean; mentioned: string[] };
type Thread = { id: string; comments: Comment[]; resolved: boolean; resolvedAt: number | null; resolvedBy: string | null };

/** Person ids a comment body mentions (BlockNote JSON: mention chips with props.kind "user"). */
function mentionedIn(v: unknown, out: Set<string>) {
  if (Array.isArray(v)) return v.forEach((x) => mentionedIn(x, out));
  if (!v || typeof v !== "object") return;
  const o = v as { type?: unknown; props?: { kind?: unknown; id?: unknown }; content?: unknown; children?: unknown };
  if (o.type === "mention" && o.props?.kind === "user" && typeof o.props.id === "string" && UUID.test(o.props.id)) out.add(o.props.id);
  mentionedIn(o.content, out);
  mentionedIn(o.children, out);
}

export function readThreads(doc: Y.Doc): Thread[] {
  const out: Thread[] = [];
  doc.getMap<unknown>("threads").forEach((t, id) => {
    if (!(t instanceof Y.Map) || t.get("deletedAt")) return;
    const list = (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? [];
    const comments = list.filter((c) => c instanceof Y.Map).map((c) => {
      const m = new Set<string>();
      mentionedIn(c.get("body"), m);
      return { id: String(c.get("id") ?? ""), userId: String(c.get("userId") ?? ""), createdAt: Number(c.get("createdAt")) || 0, deleted: Boolean(c.get("deletedAt")), mentioned: [...m] };
    });
    const at = t.get("resolvedUpdatedAt");
    out.push({ id, comments, resolved: t.get("resolved") === true, resolvedAt: typeof at === "number" ? at : null, resolvedBy: typeof t.get("resolvedBy") === "string" ? (t.get("resolvedBy") as string) : null });
  });
  return out;
}

/** Thread ids a client can read: the keys of their derived copy of the document. */
async function clientThreads(sql: Sql, doc: Y.Doc, clientId: string, clientIds: Set<string>): Promise<Set<string>> {
  const state = Y.encodeStateAsUpdate(doc);
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, deriveClientState(state, { viewerId: clientId, clientIds, openPages: await openPagesOf(sql, clientId, [...needsOf(state).pageRefs]) }));
    return new Set(copy.getMap<unknown>("threads").keys());
  } finally {
    copy.destroy();
  }
}

/** Returns how many alerts were made or folded. Never throws for one bad receiver. */
export async function notifyComments(sql: Sql, pageId: string, doc: Y.Doc, o: { now?: Date } = {}): Promise<number> {
  const now = o.now ?? new Date();
  const fresh = (ms: number | null) => ms !== null && ms > 0 && now.getTime() - ms <= RECENT_MS && ms <= now.getTime() + 60_000;
  const threads = readThreads(doc).filter((t) => t.comments.some((c) => !c.deleted));
  const news = threads.filter((t) => t.comments.some((c) => !c.deleted && fresh(c.createdAt)) || fresh(t.resolvedAt));
  if (!news.length) return 0;

  const [page] = await sql<{ workspace_id: string; title: string }[]>`select workspace_id, title from pages where id = ${pageId} and deleted_at is null`;
  if (!page) return 0;
  const ws = page.workspace_id;
  const ids = [...new Set(threads.flatMap((t) => [...t.comments.map((c) => c.userId), ...t.comments.flatMap((c) => c.mentioned), ...(t.resolvedBy ? [t.resolvedBy] : [])]))].filter((x) => UUID.test(x));
  const people = new Map((await sql<{ id: string; name: string; role: string; settings: unknown; ws_settings: unknown }[]>`
    select u.id, u.name, u.role, u.settings, w.settings as ws_settings from users u join workspaces w on w.id = u.workspace_id
    where u.id = any(${ids}::uuid[]) and u.workspace_id = ${ws}`).map((p) => [p.id, p]));
  // A follower hears comments written after they started following, so a store that repeats an old comment never tells someone who joined since.
  const followedAt = new Map((await sql<{ user_id: string; created_at: Date | string }[]>`select user_id, created_at from follows where workspace_id = ${ws} and page_id = ${pageId} and mode = 'following'`).map((f) => [f.user_id, new Date(f.created_at).getTime()]));
  // As in server/client-docs.ts: a comment by someone who is not a person (a public-link visitor) counts as a client's.
  const clientIds = new Set<string>([...people.values()].filter((p) => p.role === "guest").map((p) => p.id));
  for (const t of threads) for (const c of t.comments) if (!UUID.test(c.userId)) clientIds.add(c.userId);
  const seen = new Map<string, Set<string>>();
  const visibleTo = async (clientId: string, threadId: string) => {
    if (!seen.has(clientId)) seen.set(clientId, await clientThreads(sql, doc, clientId, clientIds));
    return seen.get(clientId)!.has(threadId);
  };

  const visitor = perLanguage((language) => {
    const t = translator(language, "server.event");
    return t("visitor");
  });
  let made = 0;
  const send = async (i: Omit<NotifyInput, "workspaceId" | "pageId" | "title">) => {
    const r = await notify(sql, { ...i, workspaceId: ws, pageId, title: page.title }).catch((e) => (console.error("[notify-comments]", (e as Error).message), null));
    if (r?.ok) made++;
  };
  // The receiver's language: the label is stored on their row.
  const actor = (id: string | null, to: string) =>
    id && people.has(id) ? { actorId: id, actorLabel: null } : { actorId: null, actorLabel: id ? visitor(resolveUserLocale(people.get(to)?.settings, people.get(to)?.ws_settings).language) : null };

  for (const t of news) {
    const live = t.comments.filter((c) => !c.deleted);
    for (const [idx, c] of live.entries()) {
      if (!fresh(c.createdAt)) continue;
      const inThread = [...new Set(live.slice(0, idx).map((x) => x.userId))].filter((x) => people.has(x));
      const receivers = commentReceivers({ inThread, followers: [...followedAt].filter(([, since]) => since <= c.createdAt).map(([u]) => u), mentioned: c.mentioned, author: c.userId });
      for (const r of receivers) {
        const p = people.get(r);
        if (!p) continue;
        if (p.role === "guest" && clientIds.has(c.userId)) continue; // another client's words are not in this client's copy of the thread: never name them
        await send({
          userId: r, event: "comment.created", sourceId: `comment:${c.id || `${t.id}:${c.createdAt}`}`, ...actor(c.userId, r), targetId: c.id || null,
          groupKey: groupKeys.comment(t.id, c.userId), params: { thread_id: t.id, comment_id: c.id },
          inOwnClientThread: p.role === "guest" ? await visibleTo(r, t.id) : undefined,
        });
      }
      if (people.has(c.userId)) await autoFollow(sql, { workspaceId: ws, userId: c.userId, pageId, reason: "commenter" }).catch(() => {});
    }
    // Resolve and reopen tell the thread's starter. A reopen has resolved = false but a resolvedUpdatedAt from the earlier resolve.
    const starter = live[0]?.userId;
    if (starter && people.has(starter) && fresh(t.resolvedAt)) {
      const event = t.resolved ? "comment.resolved" : "comment.reopened";
      await send({
        userId: starter, event, sourceId: `${t.resolved ? "resolve" : "reopen"}:${t.id}:${t.resolvedAt}`, ...(t.resolved ? actor(t.resolvedBy, starter) : { actorId: null, actorLabel: null }),
        params: { thread_id: t.id }, inOwnClientThread: people.get(starter)!.role === "guest" ? await visibleTo(starter, t.id) : undefined,
      });
    }
  }
  return made;
}
