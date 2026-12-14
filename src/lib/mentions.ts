/*
 * WS-7 mention notifications. The collab server (server/collab.ts) calls personMentions on every
 * store and inserts one notification per (person, mention id) with ON CONFLICT DO NOTHING, so the
 * "diff" is the unique key: a mention already notified is skipped, a new chip notifies once, undo and
 * redo bring back the same id and don't notify again.
 * Plain Yjs, no BlockNote schema, so the server can run it on the stored doc.
 */
import * as Y from "yjs";

export type PersonMention = { userId: string; mentionId: string; by: string; inComment: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ok = (m: { kind?: unknown; id?: unknown; mid?: unknown }) => m.kind === "user" && typeof m.id === "string" && UUID.test(m.id) && typeof m.mid === "string" && m.mid.length > 0 && m.mid.length <= 64;

/** Every person mention in the page body and in comment bodies, first occurrence of each mention id. */
export function personMentions(doc: Y.Doc): PersonMention[] {
  const out = new Map<string, PersonMention>();
  const add = (m: Record<string, unknown>, inComment: boolean, author?: unknown) => {
    if (!ok(m)) return;
    const key = `${m.id}:${m.mid}`;
    if (!out.has(key)) out.set(key, { userId: m.id as string, mentionId: m.mid as string, by: typeof m.by === "string" && m.by ? m.by : typeof author === "string" ? author : "", inComment });
  };

  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === "mention") add(child.getAttributes() as Record<string, unknown>, false);
        walk(child);
      }
    }
  };
  walk(doc.getXmlFragment("document-store"));

  // Comments (YjsThreadStore): threads -> comments -> body, a BlockNote document as plain JSON.
  const walkJson = (v: unknown, author: unknown) => {
    if (Array.isArray(v)) v.forEach((x) => walkJson(x, author));
    else if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (o.type === "mention" && o.props && typeof o.props === "object") add(o.props as Record<string, unknown>, true, author);
      if (o.content) walkJson(o.content, author);
      if (o.children) walkJson(o.children, author);
    }
  };
  doc.getMap("threads").forEach((thread) => {
    if (!(thread instanceof Y.Map)) return;
    const comments = thread.get("comments");
    if (!(comments instanceof Y.Array)) return;
    for (const c of comments.toArray()) if (c instanceof Y.Map && !c.get("deletedAt")) walkJson(c.get("body"), c.get("userId"));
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
