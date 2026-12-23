"use server";
/*
 * 7.6 AC-11: comments for clients. A client's collab connection is a read-only derived copy of the page (src/lib/client-doc.ts,
 * server/client-docs.ts) that holds only the threads marked "For client". So a client writes comments through here, never into a
 * document: the server runs BlockNote's own thread store as them on the page's live document, after checking they have Can
 * comment on exactly this page and that the thread is one they may read. Their threads are born client-visible. Members mark a
 * thread "For client" (or take it back) with setThreadVisibility, which needs Can edit or being the thread's starter.
 * Members' own comment writes (commentOp in share-actions.ts) are untouched.
 */
import { hasUnsafeLink } from "@/lib/safe-url";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import * as Y from "yjs";
import { atLeast, isClient } from "@/lib/access";
import { clientDocName } from "@/lib/client-doc";
import { signCollabToken } from "@/lib/collab-token";
import type { TokenReply } from "@/lib/offline-cleanup";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { changeLiveDoc } from "./live-doc";
import { AppError, pageAccess } from "./pages";
import { getSignedInUser, getCurrentUser, type CurrentUser } from "./session";
import { currentSessionId } from "./auth";

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the values and try again." };
    throw e;
  }
}

const uuid = z.uuid();
const NOT_AVAILABLE = "This conversation isn't available.";

/** A token for a client's own copy of the page ("<page>:c:<me>"). A denial is an answer, as for members (collabToken). */
export async function clientCollabToken(pageId: string): Promise<TokenReply & { name?: string }> {
  const user = await getSignedInUser();
  if (!user) return { ok: false, reason: "signed_out" };
  const id = uuid.safeParse(pageId);
  if (!id.success || !isClient(user)) return { ok: false, reason: "denied" };
  const a = await pageAccess(user, id.data);
  if (!a?.level || a.page.deletedAt) return { ok: false, reason: "denied" };
  return { ok: true, token: signCollabToken({ u: user.id, n: user.name, p: a.page.id, l: a.level, c: true, s: await currentSessionId() }, process.env.COLLAB_SECRET ?? ""), name: clientDocName(a.page.id, user.id) };
}

/* A client's writes ----------------------------------------------------------------------------------------- */

const body = z.array(z.any()).min(1).max(100).refine((b) => JSON.stringify(b).length <= 20_000, "That comment is too long.").refine((b) => !hasUnsafeLink(b), "That comment has a link that isn't allowed.").refine((b) => !JSON.stringify(b).includes('"type":"mention"'), "Clients can't mention people.");
const meta = z.object({ page: z.literal(true).optional(), blockId: z.string().max(64).optional(), quote: z.string().max(200).optional() }).strict().optional();
const ids = { threadId: z.string().max(64), commentId: z.string().max(64) };
const op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("createThread"), body, metadata: meta }).strict(),
  z.object({ op: z.literal("anchor"), threadId: ids.threadId, blockId: z.string().max(64), quote: z.string().max(200) }).strict(),
  z.object({ op: z.literal("addComment"), threadId: ids.threadId, body }).strict(),
  z.object({ op: z.literal("updateComment"), ...ids, body }).strict(),
  z.object({ op: z.literal("deleteComment"), ...ids, softDelete: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("deleteThread"), threadId: ids.threadId }).strict(),
  z.object({ op: z.literal("resolveThread"), threadId: ids.threadId }).strict(),
  z.object({ op: z.literal("unresolveThread"), threadId: ids.threadId }).strict(),
  z.object({ op: z.literal("addReaction"), ...ids, emoji: z.string().max(16) }).strict(),
  z.object({ op: z.literal("deleteReaction"), ...ids, emoji: z.string().max(16) }).strict(),
]);
export type ClientCommentOp = z.input<typeof op>;

/** The ids of everyone in the organisation who is a client (small: used to tell a thread another client started). */
async function clientIdsOf(workspaceId: string): Promise<Set<string>> {
  const rows = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.workspaceId, workspaceId), eq(schema.users.role, "guest")));
  return new Set(rows.map((r) => r.id));
}

/** One thread-store write as the client, on a thread they may read. */
export async function clientCommentOp(pageId: string, input: ClientCommentOp): Promise<Result<unknown>> {
  return run(async () => {
    const user = await getCurrentUser();
    if (!isClient(user)) throw new AppError("FORBIDDEN", "This is for clients.");
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level || a.page.deletedAt || !atLeast(a.level, "comment")) throw new AppError("FORBIDDEN", "You can view this page but not comment on it.");
    const v = op.parse(input);
    const clients = await clientIdsOf(user.workspaceId);
    const out = await changeLiveDoc(a.page.id, user.name, (doc) => {
      const threads = doc.getMap<any>("threads");
      const store = new YjsThreadStore(user.id, threads, new DefaultThreadStoreAuth(user.id, "comment"));
      const mine = (u: string) => u === user.id || !clients.has(u);
      const readable = (threadId: string) => {
        const t = threads.get(threadId);
        const starter = t instanceof Y.Map ? (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.get(0) : undefined;
        if (!(t instanceof Y.Map) || t.get("deletedAt") || t.get("metadata")?.client !== true || !(starter instanceof Y.Map) || !mine(String(starter.get("userId")))) throw new AppError("FORBIDDEN", NOT_AVAILABLE);
        return t;
      };
      const settle = <T,>(p: Promise<T>) => p.then((value) => ({ value }), (error) => ({ error }));
      if (v.op === "createThread") return settle(store.createThread({ initialComment: { body: v.body }, metadata: { ...v.metadata, client: true } }));
      const t = readable(v.threadId);
      switch (v.op) {
        case "anchor": {
          const m = t.get("metadata") as Record<string, unknown>;
          if (m.blockId || (t.get("comments") as Y.Array<Y.Map<unknown>>).get(0).get("userId") !== user.id) return Promise.resolve({ error: new AppError("FORBIDDEN", "You can't move this comment.") });
          t.set("metadata", { ...m, blockId: v.blockId, quote: v.quote });
          return Promise.resolve({ value: null });
        }
        case "addComment":
          return settle(store.addComment({ threadId: v.threadId, comment: { body: v.body } }));
        case "updateComment":
          return settle(store.updateComment({ threadId: v.threadId, commentId: v.commentId, comment: { body: v.body } }));
        default:
          return settle((store[v.op] as (o: unknown) => Promise<unknown>)(v));
      }
    });
    const res = await out;
    if ("error" in res) throw res.error instanceof AppError ? res.error : new AppError("FORBIDDEN", "Couldn't save the comment.");
    return JSON.parse(JSON.stringify(res.value ?? null));
  });
}

/* Members: "For client" ---------------------------------------------------------------------------------------- */

/** Marks a thread "For client" (or takes it back). Needs Can edit on the page, or being the thread's starter. Audited when it becomes client-visible. */
export async function setThreadVisibility(pageId: string, threadId: string, visible: boolean): Promise<Result<null>> {
  return run(async () => {
    const user: CurrentUser = await getCurrentUser();
    if (isClient(user)) throw new AppError("FORBIDDEN", "Clients can't change who sees a thread.");
    const a = await pageAccess(user, uuid.parse(pageId));
    if (!a?.level || a.page.deletedAt || !atLeast(a.level, "comment")) throw new AppError("FORBIDDEN", "You can't change this comment.");
    const tid = z.string().max(64).parse(threadId);
    const on = z.boolean().parse(visible);
    const out = await changeLiveDoc(a.page.id, user.name, (doc): { error?: AppError } => {
      const t = doc.getMap<any>("threads").get(tid);
      const starter = t instanceof Y.Map ? (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.get(0) : undefined;
      if (!(t instanceof Y.Map) || t.get("deletedAt")) return { error: new AppError("NOT_FOUND", "That comment is gone.") };
      if (!atLeast(a.level, "edit") && !(starter instanceof Y.Map && starter.get("userId") === user.id)) return { error: new AppError("FORBIDDEN", "Only people who can edit the page, or the person who started the comment, can do this.") };
      const { client: _c, ...rest } = (t.get("metadata") ?? {}) as Record<string, unknown>;
      t.set("metadata", on ? { ...rest, client: true } : rest);
      return {};
    });
    if (out.error) throw out.error;
    if (on) await writeAudit(db, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: "thread.shown_to_client", pageId: a.page.id, targetType: "thread", targetId: tid, targetLabel: a.page.title || "Untitled", detail: {} });
    return null;
  });
}
