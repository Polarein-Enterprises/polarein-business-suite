/*
 * WS-9 page templates. A template is a list of pages: [0] is the page itself, then its subpages, each
 * pointing at its parent by key. Bodies are copies of the Yjs state (base64), so a page made from a
 * template owns its body and later template edits leave it alone. Built-in templates are BlockNote
 * blocks, turned into Yjs state on the server (src/server/blocknote.ts). Pure data and helpers.
 */
import type { PartialBlock } from "@blocknote/core";
import type { PageOptions } from "./page-options";
import { uuid } from "./uuid";

export type TemplatePage = {
  key: string;
  parent: string | null;
  title: string;
  iconEmoji: string | null;
  coverUrl: string | null;
  coverPosition: number;
  options: PageOptions;
  /** Ids of the uploaded files this page held and showed when the template was saved: a new page gets its own rows. */
  files?: string[];
  /** Base64 Yjs update of the body, or null for an empty page. */
  state: string | null;
};

export type BuiltinPageTemplate = { key: string; name: string; description: string; icon: string; blocks: PartialBlock[] };

const h = (text: string): PartialBlock => ({ type: "heading", props: { level: 2 }, content: text });
const p = (text = ""): PartialBlock => ({ type: "paragraph", content: text });
const li = (text = ""): PartialBlock => ({ type: "bulletListItem", content: text });
const todo = (text = ""): PartialBlock => ({ type: "checkListItem", content: text });
const num = (text = ""): PartialBlock => ({ type: "numberedListItem", content: text });

/** Headings and empty slots only, no example content. */
export const BUILTIN_PAGE_TEMPLATES: BuiltinPageTemplate[] = [
  {
    key: "meeting-notes",
    name: "Meeting notes",
    description: "Agenda, notes, decisions and action items",
    icon: "🗓️",
    blocks: [p("Date: "), p("Attendees: "), h("Agenda"), li(), h("Notes"), p(), h("Decisions"), li(), h("Action items"), todo()],
  },
  {
    key: "project-brief",
    name: "Project brief",
    description: "Goals, scope, timeline, team and risks",
    icon: "🚀",
    blocks: [h("Summary"), p(), h("Goals"), li(), h("In scope"), li(), h("Out of scope"), li(), h("Timeline"), li(), h("Team"), li(), h("Risks"), li(), h("Open questions"), li()],
  },
  {
    key: "weekly-update",
    name: "Weekly update",
    description: "Highlights, progress, blockers and next week",
    icon: "📈",
    blocks: [p("Week of: "), h("Highlights"), li(), h("Progress"), li(), h("Blockers"), li(), h("Next week"), todo()],
  },
  {
    key: "decision-record",
    name: "Decision record",
    description: "Context, options, decision and consequences",
    icon: "🧭",
    blocks: [p("Status: Proposed"), p("Deciders: "), h("Context"), p(), h("Options considered"), num(), h("Decision"), p(), h("Consequences"), li(), h("Follow-ups"), todo()],
  },
];

/**
 * Nodes in parent-before-child order with fresh ids, ready to insert. A node whose parent isn't in the list
 * is a top-level page; nodes caught in a parent cycle are dropped. Used for templates and Markdown import.
 */
export function instantiatePages<T extends { key: string; parent: string | null }>(nodes: T[], newId: () => string = () => uuid()) {
  const ids = new Map(nodes.map((n) => [n.key, newId()]));
  const kids = new Map<string | null, T[]>();
  for (const n of nodes) {
    const parent = n.parent && n.parent !== n.key && ids.has(n.parent) ? n.parent : null;
    kids.set(parent, [...(kids.get(parent) ?? []), n]);
  }
  const out: (T & { id: string; parentId: string | null })[] = [];
  const walk = (key: string | null) => {
    for (const n of kids.get(key) ?? []) {
      out.push({ ...n, id: ids.get(n.key)!, parentId: key ? ids.get(key)! : null });
      walk(n.key);
    }
  };
  walk(null);
  return out;
}
