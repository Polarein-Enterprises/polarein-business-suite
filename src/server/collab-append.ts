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

export type AppendBlock =
  | { type: "paragraph"; text: string; href?: string; children?: AppendBlock[] }
  | { type: "heading"; text: string; level?: 1 | 2 | 3; children?: AppendBlock[] }
  /** `suffix`: a linked clock time after the text (the notes link each point to the transcript). */
  | { type: "bulletListItem" | "quote" | "toggleListItem"; text: string; suffix?: { text: string; href: string }; children?: AppendBlock[] }
  | { type: "checkListItem"; text: string; checked?: boolean; children?: AppendBlock[] }
  | { type: "divider" }
  | { type: "image" | "audio" | "video" | "file"; url: string; name: string }
  /** An inline database block (components/editor/blocks/tableBlock.tsx); `id` is the block id the database remembers as its `block`. */
  | { type: "inlineTable"; id: string; databaseId: string; viewId: string };

/** One block as y-prosemirror writes it: blockContainer > content node (> blockGroup of children). */
function containerOf(b: AppendBlock): Y.XmlElement {
  const container = new Y.XmlElement("blockContainer");
  container.setAttribute("id", b.type === "inlineTable" ? b.id : randomUUID());
  const node = new Y.XmlElement(b.type);
  if (b.type === "inlineTable") {
    node.setAttribute("databaseId", b.databaseId);
    node.setAttribute("viewId", b.viewId);
    node.setAttribute("hostBlock", b.id);
  } else if ("text" in b) {
    const text = new Y.XmlText();
    text.insert(0, b.text, b.type === "paragraph" && b.href ? { link: { href: b.href } } : undefined);
    if ("suffix" in b && b.suffix) text.insert(b.text.length, ` ${b.suffix.text}`, { link: { href: b.suffix.href } });
    node.insert(0, [text]);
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
 * Connects to the collab server, waits for the page's doc, appends, and waits until the server has the
 * change. Throws if collab isn't reachable within 10 s (nothing is written then).
 */
export async function appendBlocks(pageId: string, blocks: AppendBlock[], replace = false) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url: process.env.NEXT_PUBLIC_COLLAB_URL ?? "ws://127.0.0.1:1234", name: pageId, document: doc, token: serviceToken(pageId, "capture") });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The page couldn't be reached for saving. Try again.")), Number(process.env.COLLAB_APPEND_TIMEOUT_MS ?? 10_000));
      const done = () => {
        if (provider.unsyncedChanges > 0) return;
        clearTimeout(timer);
        resolve();
      };
      let appended = false; // "synced" fires again after a reconnect: append once
      provider.on("synced", () => {
        if (appended) return;
        appended = true;
        appendToDoc(doc, blocks, replace);
        provider.on("unsyncedChanges", done);
        done();
      });
    });
  } finally {
    provider.destroy();
    doc.destroy();
  }
}
