/*
 * Appends blocks to a page body from the server (WS-17 quick capture). The body is a Yjs doc owned by
 * the collab server (server/collab.ts), so this connects to it as one more client: open editors get the
 * new blocks live and collab stores them, exactly as if someone had typed them. Writing page_docs
 * directly would be overwritten by the copy collab holds in memory while the page is open.
 * No "server-only" import so the node:test can load it; callers check access (requirePage) first.
 */
import { HocuspocusProvider } from "@hocuspocus/provider";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { serviceToken } from "../lib/collab-token";
import { SILENT_MENTION } from "../lib/mentions";
import { currentActor } from "./api/actor";
import { AppError } from "./app-error";

/** Inline content: plain or styled text, or a person chip (`by` is the notes marker, so nobody is notified; see lib/mentions.ts). */
export type Inline = string | { text: string; bold?: boolean; muted?: boolean } | { mention: { id: string; label: string } };

export type AppendBlock =
  | { type: "paragraph"; text: string; href?: string; inline?: Inline[]; children?: AppendBlock[] }
  | { type: "heading"; text: string; level?: 1 | 2 | 3; children?: AppendBlock[] }
  /** `suffix`: a linked clock time after the text (the notes link each point to the transcript). */
  | { type: "bulletListItem" | "quote" | "toggleListItem"; text: string; inline?: Inline[]; suffix?: { text: string; href: string }; children?: AppendBlock[] }
  /** `id`: the block id (the notes use the action item's id, so the checkbox and the item stay linked). */
  | { type: "checkListItem"; text: string; id?: string; inline?: Inline[]; suffix?: { text: string; href: string }; checked?: boolean; children?: AppendBlock[] }
  | { type: "divider" }
  | { type: "image" | "audio" | "video" | "file"; url: string; name: string }
  /** An inline database block (components/editor/blocks/tableBlock.tsx); `id` is the block id the database remembers as its `block`. */
  | { type: "inlineTable"; id: string; databaseId: string; viewId: string };

/** One block as y-prosemirror writes it: blockContainer > content node (> blockGroup of children). */
function containerOf(b: AppendBlock): Y.XmlElement {
  const container = new Y.XmlElement("blockContainer");
  // An id the caller gave is kept: a notes checkbox, an inline table, or a block replaced through the API.
  container.setAttribute("id", (b as { id?: string }).id || randomUUID());
  const node = new Y.XmlElement(b.type);
  if (b.type === "inlineTable") {
    node.setAttribute("databaseId", b.databaseId);
    node.setAttribute("viewId", b.viewId);
    node.setAttribute("hostBlock", b.id);
  } else if ("text" in b) {
    const parts: (Y.XmlText | Y.XmlElement)[] = [];
    const run = (t: string, marks?: Record<string, object>) => {
      const x = new Y.XmlText();
      x.insert(0, t, marks);
      parts.push(x);
    };
    for (const i of "inline" in b && b.inline ? b.inline : [b.text]) {
      if (typeof i === "string") run(i, b.type === "paragraph" && b.href ? { link: { href: b.href } } : undefined);
      else if ("text" in i) run(i.text, { ...(i.bold ? { bold: {} } : {}), ...(i.muted ? { textColor: { stringValue: "gray" } } : {}) });
      else {
        const m = new Y.XmlElement("mention");
        for (const [k, v] of Object.entries({ kind: "user", id: i.mention.id, label: i.mention.label, mid: randomUUID(), by: SILENT_MENTION })) m.setAttribute(k, v);
        parts.push(m);
      }
    }
    if ("suffix" in b && b.suffix) run(` ${b.suffix.text}`, { link: { href: b.suffix.href } });
    node.insert(0, parts);
    // ProseMirror attrs keep their JS types (level is a number, checked a boolean).
    if (b.type === "heading") node.setAttribute("level", (b.level ?? 2) as never);
    if (b.type === "checkListItem") node.setAttribute("checked", Boolean(b.checked) as never);
  } else if (b.type !== "divider") {
    node.setAttribute("url", b.url);
    node.setAttribute("name", b.name);
  }
  container.insert(0, [node]);
  if ("children" in b && b.children?.length) {
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, b.children.map(containerOf));
    container.insert(1, [group]);
  }
  return container;
}

/**
 * Adds the blocks at the end of BlockNote's single top-level blockGroup (`replace`: instead of what is there),
 * as y-prosemirror would write them (attributes left out take the schema default).
 */
export function appendToDoc(doc: Y.Doc, blocks: AppendBlock[], replace = false) {
  const fragment = doc.getXmlFragment("document-store");
  doc.transact(() => {
    let group = fragment.get(0);
    if (!(group instanceof Y.XmlElement) || group.nodeName !== "blockGroup") {
      group = new Y.XmlElement("blockGroup");
      fragment.insert(0, [group]);
    }
    const g = group as Y.XmlElement;
    if (replace && g.length) g.delete(0, g.length);
    g.insert(g.length, blocks.map(containerOf));
  });
}

/**
 * Connects to the collab server, waits for the page's doc, runs `edit` on it once, and waits until the server has the
 * change. Throws if collab isn't reachable within 10 s (nothing is written then).
 */
export async function withDoc(pageId: string, edit: (doc: Y.Doc) => void) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: process.env.COLLAB_INTERNAL_URL ?? process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234", name: pageId, document: doc, token: serviceToken(pageId, "capture") });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The page couldn't be reached for saving. Try again.")), Number(process.env.COLLAB_APPEND_TIMEOUT_MS ?? 10_000));
      const done = () => {
        if (provider.unsyncedChanges > 0) return;
        clearTimeout(timer);
        resolve();
      };
      let edited = false; // "synced" fires again after a reconnect: edit once
      provider.on("synced", () => {
        if (edited) return;
        edited = true;
        edit(doc);
        provider.on("unsyncedChanges", done);
        done();
      });
    });
  } finally {
    provider.destroy();
    doc.destroy();
  }
}

/**
 * A locked page's body is read-only on screen, so a REST API or MCP request may not write it either. Every body write of theirs
 * comes through here (appendBlocks, and page-body.ts replaceBlocks). The app's own writes (no actor) check for themselves.
 */
export async function refuseLocked(pageId: string) {
  if (!currentActor()) return;
  const [{ db, schema }, { eq }] = await Promise.all([import("./db"), import("drizzle-orm")]);
  const [p] = await db.select({ options: schema.pages.pageOptions }).from(schema.pages).where(eq(schema.pages.id, pageId));
  if (p?.options?.locked) throw new AppError("FORBIDDEN", "This page is locked.");
}

export async function appendBlocks(pageId: string, blocks: AppendBlock[], replace = false) {
  await refuseLocked(pageId);
  await withDoc(pageId, (doc) => appendToDoc(doc, blocks, replace));
}
