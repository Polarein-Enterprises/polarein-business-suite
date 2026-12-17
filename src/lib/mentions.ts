/*
 * WS-7 mention notifications. The collab server (server/collab.ts) calls personMentions on every
 * store and inserts one notification per (person, mention id) with ON CONFLICT DO NOTHING, so the
 * "diff" is the unique key: a mention already notified is skipped, a new chip notifies once, undo and
 * redo bring back the same id and don't notify again.
 * Plain Yjs, no BlockNote schema, so the server can run it on the stored doc.
 */
import * as Y from "yjs";

/** `by` on a chip the notes generator writes: such a chip never notifies (a person typing @name has their own id there). */
export const SILENT_MENTION = "notes-generator";

export type PersonMention = { userId: string; mentionId: string; by: string; inComment: boolean; blockId: string; text: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ok = (m: { kind?: unknown; id?: unknown; mid?: unknown; by?: unknown }) => m.by !== SILENT_MENTION && m.kind === "user" && typeof m.id === "string" && UUID.test(m.id) && typeof m.mid === "string" && m.mid.length > 0 && m.mid.length <= 64;
const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** A block's inline text for the Inbox snippet; mention chips read as "@Label". */
const blockText = (el: Y.XmlElement) =>
  clip(
    el
      .toArray()
      .map((c) =>
        c instanceof Y.XmlText
          ? c.toDelta().map((d: { insert?: unknown }) => (typeof d.insert === "string" ? d.insert : "")).join("")
          : c instanceof Y.XmlElement && c.nodeName === "mention" && c.getAttribute("label")
            ? `@${c.getAttribute("label")}`
            : "",
      )
      .join(""),
  );

/** A comment body's text (BlockNote JSON), mentions as "@Label". */
const jsonText = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(jsonText).join(" ");
  if (!v || typeof v !== "object") return "";
  const o = v as Record<string, unknown>;
  if (o.type === "text" && typeof o.text === "string") return o.text;
  if (o.type === "mention" && o.props && typeof (o.props as Record<string, unknown>).label === "string") return `@${(o.props as Record<string, unknown>).label}`;
  return [jsonText(o.content), jsonText(o.children)].join(" ");
};

/**
 * Every person mention in the page body and in comment bodies, first occurrence of each mention id, with the block it
 * sits in (for comments, the block the thread is on) and that block's or comment's text for the Inbox snippet.
 */
export function personMentions(doc: Y.Doc): PersonMention[] {
  const out = new Map<string, PersonMention>();
  const add = (m: Record<string, unknown>, inComment: boolean, where: { blockId: string; text: string }, author?: unknown) => {
    if (!ok(m)) return;
    const key = `${m.id}:${m.mid}`;
    if (!out.has(key)) out.set(key, { userId: m.id as string, mentionId: m.mid as string, by: typeof m.by === "string" && m.by ? m.by : typeof author === "string" ? author : "", inComment, ...where });
  };

  const walk = (node: Y.XmlFragment | Y.XmlElement, blockId: string) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === "mention") add(child.getAttributes() as Record<string, unknown>, false, { blockId, text: node instanceof Y.XmlElement ? blockText(node) : "" });
        walk(child, child.nodeName === "blockContainer" ? String(child.getAttribute("id") ?? "") : blockId);
      }
    }
  };
  walk(doc.getXmlFragment("document-store"), "");

  // Comments (YjsThreadStore): threads -> comments -> body, a BlockNote document as plain JSON.
  const walkJson = (v: unknown, author: unknown, where: { blockId: string; text: string }) => {
    if (Array.isArray(v)) v.forEach((x) => walkJson(x, author, where));
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.type === "mention" && o.props && typeof o.props === "object") add(o.props as Record<string, unknown>, true, where, author);
      if (o.content) walkJson(o.content, author, where);
      if (o.children) walkJson(o.children, author, where);
    }
  };
  doc.getMap("threads").forEach((thread) => {
    if (!(thread instanceof Y.Map)) return;
    const comments = thread.get("comments");
    if (!(comments instanceof Y.Array)) return;
    const meta = thread.get("metadata");
    const at = meta instanceof Y.Map ? meta.get("blockId") : meta && typeof meta === "object" ? (meta as Record<string, unknown>).blockId : undefined;
    const blockId = typeof at === "string" && /^[\w-]{1,64}$/.test(at) ? at : "";
    for (const c of comments.toArray()) if (c instanceof Y.Map && !c.get("deletedAt")) walkJson(c.get("body"), c.get("userId"), { blockId, text: clip(jsonText(c.get("body"))) });
  });
  return [...out.values()];
}

/* 4C reminder kind ----------------------------------------------------------------------------------- */

export type ReminderMention = { mentionId: string; by: string; at: Date; blockId: string; text: string };

/**
 * Every "@remind" chip (inline content `reminder`, src/components/editor/blocks/reminder.tsx) in the page body:
 * its id, who set it (the person reminded), when, its block, and that block's text for the Inbox line.
 */
export function reminderMentions(doc: Y.Doc): ReminderMention[] {
  const out = new Map<string, ReminderMention>();
  const textOf = (el: Y.XmlElement) =>
    el
      .toArray()
      .map((c) => (c instanceof Y.XmlText ? c.toDelta().map((d: { insert?: unknown }) => (typeof d.insert === "string" ? d.insert : "")).join("") : ""))
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
  const walk = (node: Y.XmlFragment | Y.XmlElement, blockId: string) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "reminder") {
        const a = child.getAttributes() as Record<string, unknown>;
        const at = typeof a.at === "string" ? new Date(a.at) : null;
        if (at && !Number.isNaN(at.getTime()) && typeof a.by === "string" && UUID.test(a.by) && typeof a.mid === "string" && a.mid && a.mid.length <= 64 && !out.has(a.mid))
          out.set(a.mid, { mentionId: a.mid, by: a.by, at, blockId, text: node instanceof Y.XmlElement ? textOf(node) : "" });
      }
      walk(child, child.nodeName === "blockContainer" ? String(child.getAttribute("id") ?? "") : blockId);
    }
  };
  walk(doc.getXmlFragment("document-store"), "");
  return [...out.values()];
}
