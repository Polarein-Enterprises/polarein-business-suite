/*
 * 7.7 SN-1/SN-2: builds the search copy of one page, row or file. Pure: no database, no server-only import, so the collab
 * process (server/search-index.ts) and the tests load it. Text of properties hidden from any audience goes to the "hidden"
 * half (only owners and admins ever query it, Q12). Only the page BODY is read from the Yjs document: comment threads live
 * in other roots of that document and are never indexed (comment search is Later), so a guest can never find internal
 * comment text. Mentions and links are not indexed either, because a guest's copy blanks the ones they may not open.
 */
import * as Y from "yjs";
import { normalizeSearchText } from "../../lib/search/normalize";
import { buildTsvLiteral } from "../../lib/search/tsv";
import { textOf } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";

const FRAGMENT = "document-store";
const MAX_BODY_CHARS = 500_000;
const MAX_HEADINGS = 30;
/** Types whose value is an id or a blob, not words a person would type. */
const SKIP_TYPES = new Set(["title", "person", "relation", "created_by", "edited_by", "files", "button", "subtable", "signature", "status_history", "barcode"]);

export type SearchDoc = {
  entityType: "page" | "row" | "file";
  entityId: string;
  workspaceId: string;
  pageId: string | null;
  teamspaceId: string | null;
  tableId: string | null;
  title: string;
  titleNorm: string;
  bodyText: string;
  bodyHiddenText: string;
  sections: { text: string }[];
  /** tsvector literals: pass each as ONE parameter cast with ::tsvector. The stored tsv is `tsvTitle || tsvBody`, so body positions follow the title's. */
  tsvTitle: string;
  tsvBody: string;
  tsvHidden: string;
  sourceUpdatedAt: Date | null;
  sourceEditorId: string | null;
};

/** The words in a page's body (one line per block) and its heading texts. Never throws on a bad or empty state. */
export function bodyOf(state: Uint8Array | null | undefined): { text: string; headings: string[] } {
  if (!state?.length) return { text: "", headings: [] };
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const lines: string[] = [];
    const headings: string[] = [];
    let size = 0;
    const visit = (el: Y.XmlElement | Y.XmlFragment): string => {
      let own = "";
      let hasText = false;
      for (const c of el.toArray()) {
        if (c instanceof Y.XmlText) {
          hasText = true;
          for (const op of c.toDelta() as { insert: unknown }[]) if (typeof op.insert === "string") own += op.insert;
        } else if (c instanceof Y.XmlElement) {
          visit(c);
        }
      }
      if (hasText && own.trim() && size < MAX_BODY_CHARS) {
        lines.push(own);
        size += own.length + 1;
        if (el instanceof Y.XmlElement && el.nodeName === "heading" && headings.length < MAX_HEADINGS) headings.push(own.trim());
      }
      return own;
    };
    visit(doc.getXmlFragment(FRAGMENT));
    return { text: lines.join("\n"), headings };
  } catch {
    return { text: "", headings: [] };
  } finally {
    doc.destroy();
  }
}

const cellText = (p: Prop, v: unknown): string => {
  try {
    return textOf(p, v);
  } catch {
    return "";
  }
};

export type PageSearchInput = {
  id: string;
  workspaceId: string;
  teamspaceId: string | null;
  parentId: string | null;
  kind: string;
  title: string;
  props: Record<string, unknown> | null;
  computed: Record<string, unknown> | null;
  lastEditedAt: Date | null;
  lastEditedBy: string | null;
  /** The parent table's columns when this page is a row. */
  table: Prop[] | null;
  state: Uint8Array | null;
};

/** One page, database or row. `hidden` is the property ids hidden from ANY audience (guest or member), formulas included. */
export function buildPageSearchDoc(p: PageSearchInput, hidden: ReadonlySet<string> = new Set()): SearchDoc {
  const isRow = p.table !== null;
  const body = bodyOf(p.state);
  const open: string[] = [body.text];
  const secret: string[] = [];
  for (const prop of p.table ?? []) {
    if (SKIP_TYPES.has(prop.type)) continue;
    const raw = prop.type === "formula" || prop.type === "rollup" ? p.computed?.[prop.id] : p.props?.[prop.id];
    const t = cellText(prop, raw).trim();
    if (t) (hidden.has(prop.id) ? secret : open).push(t);
  }
  const bodyText = open.filter(Boolean).join("\n").slice(0, MAX_BODY_CHARS);
  const bodyHiddenText = secret.join("\n").slice(0, MAX_BODY_CHARS);
  return {
    entityType: isRow ? "row" : "page",
    entityId: p.id,
    workspaceId: p.workspaceId,
    pageId: p.id,
    teamspaceId: p.teamspaceId,
    tableId: isRow ? p.parentId : p.kind === "database" ? p.id : null,
    title: p.title,
    titleNorm: normalizeSearchText(p.title),
    bodyText,
    bodyHiddenText,
    sections: body.headings.map((text) => ({ text })),
    tsvTitle: buildTsvLiteral(p.title, "A"),
    tsvBody: buildTsvLiteral(bodyText),
    tsvHidden: buildTsvLiteral(bodyHiddenText),
    sourceUpdatedAt: p.lastEditedAt,
    sourceEditorId: p.lastEditedBy,
  };
}

export type FileSearchInput = { id: string; workspaceId: string; name: string; pageId: string | null; teamspaceId: string | null; createdAt: Date; createdBy: string; /** In a Files column hidden from some audience: the name is findable by owners and admins only. */ hidden?: boolean };

export function buildFileSearchDoc(f: FileSearchInput): SearchDoc {
  const hide = f.hidden === true;
  return {
    entityType: "file",
    entityId: f.id,
    workspaceId: f.workspaceId,
    pageId: f.pageId,
    teamspaceId: f.teamspaceId,
    tableId: null,
    title: f.name,
    titleNorm: hide ? "" : normalizeSearchText(f.name), // the "similar spelling" pass reads title_norm for everyone
    bodyText: "",
    bodyHiddenText: hide ? f.name : "",
    sections: [],
    tsvTitle: hide ? "" : buildTsvLiteral(f.name, "A"),
    tsvBody: "",
    tsvHidden: hide ? buildTsvLiteral(f.name) : "",
    sourceUpdatedAt: f.createdAt,
    sourceEditorId: f.createdBy,
  };
}

/** A uuid[] parameter: drizzle spreads a JS array into a row list, so ids travel as one comma string. Only ever call with uuids. */
import { sql } from "drizzle-orm";
export const uuids = (ids: string[]) => sql`string_to_array(${ids.join(",")}, ',')::uuid[]`;
