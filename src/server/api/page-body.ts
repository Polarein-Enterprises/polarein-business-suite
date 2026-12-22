/*
 * 7.7 SN-11: a page body through the API. GET /pages/{id} returns it as JSON blocks, and PUT /pages/{id}/blocks replaces it.
 * A body has no version column, so its version is a hash of the body itself (ids, text, styles, attributes; comments live
 * elsewhere in the doc and don't move it). Read from the live doc in collab, so nothing unsaved is missed.
 * A replace never drops what the API can't write: it is refused, naming what is there.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as Y from "yjs";
import { appendToDoc, refuseLocked, withDoc, type AppendBlock } from "../collab-append";
import { db, schema } from "../db";
import { viewableRowIds } from "../relations";
import type { CurrentUser } from "../session";

export const versionOf = (doc: Y.Doc) => createHash("sha256").update(doc.getXmlFragment("document-store").toString()).digest("hex").slice(0, 16);

/** The block types a write can express (services.ts blockSchema). */
const WRITABLE = new Set(["paragraph", "bulletListItem", "quote", "toggleListItem", "checkListItem", "heading", "divider"]);

export type ReadBlock = { id?: string; type: string; text?: string; level?: number; checked?: boolean; children?: ReadBlock[] };

const elements = (el: Y.XmlElement | Y.XmlFragment) => el.toArray().filter((x): x is Y.XmlElement => x instanceof Y.XmlElement);
const topGroups = (doc: Y.Doc) => elements(doc.getXmlFragment("document-store")).filter((g) => g.nodeName === "blockGroup");

/** Everything a container holds: its content node (or a column list and the like) and its child group. */
function partsOf(c: Y.XmlElement) {
  const kids = elements(c);
  return { node: kids.find((k) => k.nodeName !== "blockGroup"), group: kids.find((k) => k.nodeName === "blockGroup") };
}

/** The ids of pages named by page chips: a chip stores the page's title, which the reader may not be allowed to see. */
function pageMentionIds(el: Y.XmlElement | Y.XmlFragment, out: Set<string>) {
  for (const c of elements(el)) {
    if (c.nodeName === "mention" && c.getAttribute("kind") === "page") out.add(String(c.getAttribute("id") ?? ""));
    else pageMentionIds(c, out);
  }
}

function textOf(node: Y.XmlElement, titles: Map<string, string>): string {
  let s = "";
  for (const c of node.toArray()) {
    if (c instanceof Y.XmlText) for (const op of c.toDelta() as { insert: unknown }[]) s += typeof op.insert === "string" ? op.insert : "";
    else if (c instanceof Y.XmlElement && c.nodeName === "mention")
      s += c.getAttribute("kind") === "page" ? `@${titles.get(String(c.getAttribute("id"))) ?? "page"}` : `@${c.getAttribute("label") ?? ""}`;
  }
  return s;
}

/** Only type, text, level and checked leave the server: no attribute that could name a file, table or page. */
function blocksOf(group: Y.XmlElement, titles: Map<string, string>): ReadBlock[] {
  return elements(group).flatMap((c) => {
    if (c.nodeName !== "blockContainer") return [{ type: c.nodeName }];
    const { node, group: sub } = partsOf(c);
    if (!node) return [];
    const type = node.nodeName;
    const out: ReadBlock = { id: String(c.getAttribute("id") ?? ""), type };
    const text = textOf(node, titles);
    if (type !== "divider" && (text || WRITABLE.has(type))) out.text = text;
    if (type === "heading") out.level = Number(node.getAttribute("level") ?? 1);
    if (type === "checkListItem") out.checked = String(node.getAttribute("checked")) === "true";
    if (sub) out.children = blocksOf(sub, titles);
    return [out];
  });
}

/** Is this stored attribute one a written block has anyway? */
function plain(type: string, name: string, v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (name === "textColor" || name === "backgroundColor") return v === "default";
  if (name === "textAlignment") return v === "left";
  if (name === "isToggleable") return String(v) === "false";
  if (name === "level") return type === "heading" && [1, 2, 3].includes(Number(v));
  if (name === "checked") return type === "checkListItem";
  return false;
}
const WORDS: Record<string, string> = { textColor: "text color", backgroundColor: "background color", textAlignment: "text alignment", isToggleable: "toggle heading", level: "small heading" };

/** What the body holds that a write through the API would lose, in words. Empty: safe to replace. */
export function unsupportedIn(doc: Y.Doc): string[] {
  const found = new Set<string>();
  const attrs = (type: string, el: Y.XmlElement) => {
    for (const [k, v] of Object.entries(el.getAttributes() as Record<string, unknown>)) if (k !== "id" && !plain(type, k, v)) found.add(WORDS[k] ?? k);
  };
  const walk = (group: Y.XmlElement) => {
    for (const c of elements(group)) {
      if (c.nodeName !== "blockContainer") {
        found.add(c.nodeName);
        continue;
      }
      const { node, group: sub } = partsOf(c);
      if (sub) walk(sub);
      if (!node) continue;
      attrs(node.nodeName, c);
      if (!WRITABLE.has(node.nodeName)) {
        found.add(node.nodeName);
        continue;
      }
      attrs(node.nodeName, node);
      for (const x of node.toArray()) {
        if (x instanceof Y.XmlElement) found.add(x.nodeName);
        else if (x instanceof Y.XmlText) for (const op of x.toDelta() as { attributes?: Record<string, unknown> }[]) Object.keys(op.attributes ?? {}).forEach((m) => found.add(m.split("--")[0]));
      }
    }
  };
  topGroups(doc).forEach(walk);
  return [...found].sort();
}

/** The body as blocks, with its version. With collab unreachable, the stored copy's: an older version only makes a later replace answer CONFLICT. */
export async function readBody(actor: CurrentUser, pageId: string): Promise<{ version: string; blocks: ReadBlock[] }> {
  let copy: Uint8Array | null = null;
  let version = "";
  const take = (doc: Y.Doc) => {
    version = versionOf(doc);
    copy = Y.encodeStateAsUpdate(doc);
  };
  const doc = new Y.Doc();
  try {
    await withDoc(pageId, take);
    Y.applyUpdate(doc, copy!);
  } catch {
    const [row] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, pageId));
    if (row?.state) Y.applyUpdate(doc, new Uint8Array(row.state));
    version = versionOf(doc);
  }
  const ids = new Set<string>();
  pageMentionIds(doc.getXmlFragment("document-store"), ids);
  const wanted = [...ids].filter((i) => /^[0-9a-f-]{36}$/.test(i));
  const titles = new Map<string, string>();
  if (wanted.length) {
    const p = schema.pages;
    const rows = await db.select({ id: p.id, title: p.title }).from(p).where(and(eq(p.workspaceId, actor.workspaceId), inArray(p.id, wanted), isNull(p.deletedAt)));
    const ok = await viewableRowIds(actor, rows.map((r) => ({ id: r.id, parentId: null, accessRestricted: false })));
    for (const r of rows) if (ok.has(r.id)) titles.set(r.id, r.title);
  }
  const blocks = topGroups(doc).flatMap((g) => blocksOf(g, titles));
  doc.destroy();
  return { version, blocks };
}

export type Replaced = { ok: true; version: string } | { ok: false; version: string; unsupported: string[] };

/**
 * Replaces the body if it is still at `baseVersion` and holds nothing the API can't write. Checked and written in one step on the
 * synced doc.
 * ponytail: an edit still in flight from an open editor merges in beside the new blocks (CRDT); a server-side lock in collab if that matters.
 */
export async function replaceBlocks(pageId: string, blocks: AppendBlock[], baseVersion: string): Promise<Replaced> {
  await refuseLocked(pageId);
  let out: Replaced = { ok: false, version: "", unsupported: [] };
  await withDoc(pageId, (doc) => {
    const version = versionOf(doc);
    const unsupported = version === baseVersion ? unsupportedIn(doc) : [];
    if (version !== baseVersion || unsupported.length) return void (out = { ok: false, version, unsupported });
    appendToDoc(doc, blocks, true);
    out = { ok: true, version: versionOf(doc) };
  });
  return out;
}
