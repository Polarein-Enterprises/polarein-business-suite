/*
 * Comment threads read straight from a page's stored Yjs state (the "threads" map BlockNote's YjsThreadStore
 * writes), without BlockNote: row comment counts in tables and the public link page's read-only threads.
 */
import * as Y from "yjs";

export type ThreadSummary = {
  id: string;
  resolved: boolean;
  createdAt: number;
  metadata: { page?: boolean; blockId?: string; quote?: string } | undefined;
  comments: { id: string; userId: string; createdAt: number; text: string }[];
};

/** A comment body (BlockNote blocks) as plain text: mentions as @name, attachments as [file]. */
export function commentText(body: unknown): string {
  if (!Array.isArray(body)) return "";
  const inline = (c: unknown): string => {
    if (typeof c === "string") return c;
    const x = c as { type?: string; text?: string; content?: unknown; props?: { label?: string } };
    if (x?.type === "text") return x.text ?? "";
    if (x?.type === "mention") return `@${x.props?.label ?? ""}`;
    if (x?.type === "link") return Array.isArray(x.content) ? x.content.map(inline).join("") : "";
    return "";
  };
  return body
    .map((b: { type?: string; content?: unknown; props?: { name?: string } }) =>
      Array.isArray(b?.content) ? b.content.map(inline).join("") : b?.type === "image" || b?.type === "file" ? `[${b.props?.name || b.type}]` : "",
    )
    .join("\n")
    .trim();
}

/** Live threads (not deleted), oldest first, with their live comments. */
export function threadsOf(state: Uint8Array | null | undefined): ThreadSummary[] {
  if (!state?.length) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const out: ThreadSummary[] = [];
    doc.getMap<unknown>("threads").forEach((t, id) => {
      if (!(t instanceof Y.Map) || t.get("deletedAt")) return;
      const comments = ((t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? [])
        .filter((c) => c instanceof Y.Map && !c.get("deletedAt"))
        .map((c) => ({ id: String(c.get("id")), userId: String(c.get("userId")), createdAt: Number(c.get("createdAt")), text: commentText(c.get("body")) }));
      if (comments.length) out.push({ id, resolved: Boolean(t.get("resolved")), createdAt: Number(t.get("createdAt")), metadata: t.get("metadata") as ThreadSummary["metadata"], comments });
    });
    return out.sort((a, b) => a.createdAt - b.createdAt);
  } finally {
    doc.destroy();
  }
}

/** Comment authors from public links are stored as "visitor:<name>". */
export const visitorName = (userId: string) => (userId.startsWith("visitor:") ? userId.slice(8) : null);
