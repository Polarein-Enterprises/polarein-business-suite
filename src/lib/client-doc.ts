/*
 * 7.6 AC-11 / AC-14: the derived, read-only document a client's collab connection is served instead of the page's own.
 * Comment threads live inside the page's Yjs document, so filtering an API is not enough: a client must never receive the
 * member document. This builds the client's copy from the stored state: the same body, minus every thread the client may not
 * read, minus the comment highlights of those threads, with links and mentions to pages the client can't open blanked
 * ("Not shared with you"). It works by deleting inside a copy of the document, so item ids stay the page's own and a
 * client's browser can merge a later copy with an earlier one. Deleted items carry no content on the wire.
 * Plain Yjs, no server-only imports: server/collab.ts and the node tests load it.
 */
import * as Y from "yjs";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const FRAGMENT = "document-store";
/** The text that replaces a page title a client may not see. */
export const NOT_SHARED = "Not shared with you";

/** The collab document name of one client's copy of a page. */
export const clientDocName = (pageId: string, userId: string) => `${pageId}:c:${userId}`;
const NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):c:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export function parseClientDocName(name: string): { pageId: string; userId: string } | null {
  const m = NAME.exec(name);
  return m ? { pageId: m[1], userId: m[2] } : null;
}

type Nodes = Iterable<Y.XmlElement | Y.XmlText | Y.XmlHook | Y.XmlFragment>;
const walk = (doc: Y.Doc): Nodes => doc.getXmlFragment(FRAGMENT).createTreeWalker(() => true) as unknown as Nodes;

/** Page ids the body points at, and the authors of comments: what the server must look up before deriving. */
export function needsOf(state: Uint8Array | null | undefined): { pageRefs: Set<string>; authors: Set<string> } {
  const pageRefs = new Set<string>();
  const authors = new Set<string>();
  if (!state?.length) return { pageRefs, authors };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    for (const n of walk(doc)) if (n instanceof Y.XmlElement) for (const id of refsOf(n)) pageRefs.add(id);
    doc.getMap<unknown>("threads").forEach((t) => {
      if (!(t instanceof Y.Map)) return;
      for (const c of (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? []) if (c instanceof Y.Map) authors.add(String(c.get("userId")));
    });
  } finally {
    doc.destroy();
  }
  return { pageRefs, authors };
}

/** Page ids one node points at (a page mention, a link-to-page block, a link to a meeting, a pasted internal link). */
function refsOf(n: Y.XmlElement): string[] {
  const out: string[] = [];
  const a = (k: string) => n.getAttribute(k);
  if (n.nodeName === "mention" && a("kind") === "page" && typeof a("id") === "string") out.push(a("id") as string);
  else if (n.nodeName === "linkToPage" && typeof a("pageId") === "string") out.push(a("pageId") as string);
  else if (n.nodeName === "meetingLink" && typeof a("meetingId") === "string") out.push(a("meetingId") as string);
  else if (n.nodeName === "linkMention" && typeof a("url") === "string") {
    const m = /\/p\/([0-9a-f-]{36})/.exec(a("url") as string);
    if (m) out.push(m[1]);
  }
  return out.filter((x) => UUID_RE.test(x));
}

export type DeriveInput = {
  viewerId: string;
  /** Everyone who is a client (from users), so other clients' words can be told from members'. */
  clientIds: ReadonlySet<string>;
  /** Pages the client can open (exact shares). Every other page a link points at is blanked. */
  openPages: ReadonlySet<string>;
};

const commentThreadId = (v: unknown): string | null => (v && typeof v === "object" && typeof (v as { threadId?: unknown }).threadId === "string" ? (v as { threadId: string }).threadId : null);

/** The client's copy of a stored page state, encoded as one Yjs update. Never throws on a page with no state. */
export function deriveClientState(state: Uint8Array | null | undefined, o: DeriveInput): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (state?.length) Y.applyUpdate(doc, state);
    const hidden = new Set<string>();
    doc.transact(() => {
      const mine = (u: string) => u === o.viewerId || !o.clientIds.has(u);
      const threads = doc.getMap<unknown>("threads");
      for (const [id, t] of [...threads.entries()]) {
        const comments = t instanceof Y.Map ? (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined) : undefined;
        const meta = t instanceof Y.Map ? (t.get("metadata") as { client?: unknown } | undefined) : undefined;
        const starter = comments?.get(0);
        const visible = Boolean(t instanceof Y.Map && comments && meta?.client === true && starter instanceof Y.Map && mine(String(starter.get("userId"))));
        if (!visible) {
          hidden.add(id);
          threads.delete(id);
          continue;
        }
        // Inside a visible thread: members' comments and the viewer's own, nothing from other clients.
        for (let i = comments!.length - 1; i >= 0; i--) {
          const c = comments!.get(i);
          if (!(c instanceof Y.Map) || !mine(String(c.get("userId")))) comments!.delete(i, 1);
        }
      }
      for (const n of walk(doc)) {
        if (n instanceof Y.XmlText) {
          let at = 0;
          for (const op of n.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
            const len = typeof op.insert === "string" ? op.insert.length : 1;
            const tid = op.attributes ? commentThreadId(op.attributes.comment) : null;
            if (op.attributes && "comment" in op.attributes && (tid === null || hidden.has(tid) || !threads.has(tid))) n.format(at, len, { comment: null });
            at += len;
          }
        } else if (n instanceof Y.XmlElement) {
          const gone = refsOf(n).find((id) => !o.openPages.has(id));
          if (!gone) continue;
          if (n.nodeName === "mention") (n.setAttribute("label", NOT_SHARED), n.setAttribute("id", ""), n.setAttribute("mid", ""), n.setAttribute("by", ""));
          else if (n.nodeName === "linkToPage") (n.setAttribute("title", NOT_SHARED), n.setAttribute("pageId", ""));
          else if (n.nodeName === "meetingLink") (n.setAttribute("title", NOT_SHARED), n.setAttribute("meetingId", ""), n.setAttribute("heldAt", ""));
          else if (n.nodeName === "linkMention") (n.setAttribute("title", NOT_SHARED), n.setAttribute("url", ""), n.setAttribute("icon", ""));
        }
      }
      // Any root this code doesn't know stays out of a client's copy (today there are only the body, threads and the title map).
      for (const key of [...doc.share.keys()]) if (key !== FRAGMENT && key !== "threads" && key !== "pbs") doc.getMap(key).clear();
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
