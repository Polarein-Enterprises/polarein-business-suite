"use client";

/*
 * Editor menus (WS-5, WS-7): the "/" menu with PBS's blocks, the "@" picker, "Turn into" in the
 * formatting toolbar and the drag-handle menu, and markdown shortcuts for the blocks BlockNote lacks.
 */
import { createExtension, insertOrUpdateBlockForSlashMenu, type BlockNoteEditor } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import { SideMenuExtension } from "@blocknote/core/extensions";
import { isTypingTarget } from "@/lib/typing-target";
import { editorStep, inlineText } from "@/lib/select-all";
import { stripBlockIds } from "@/lib/synced-blocks";
import {
  BlockColorsItem,
  blockTypeSelectItems,
  getDefaultReactSlashMenuItems,
  RemoveBlockItem,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  ComponentsContext,
  useComponentsContext,
  useEditorState,
  useExtensionState,
  usePortalElement,
  type BlockTypeSelectItem,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import { useRouter } from "next/navigation";
import type { UserLocale } from "@/lib/format";
import { useTranslations } from "next-intl";
import { forwardRef, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { HostPageContext } from "./components/ComponentBlock";
import { fileStorage } from "@/server/file-move-actions";
import { inlineTableToPage, pageToInlineTable } from "@/server/linked-view-actions";
import { proofHref } from "@/lib/proof";
import { formatKeys, isMac } from "@/lib/shortcuts";
import { Kbd } from "@/components/ui/Kbd";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { driveSaveOn, KIND_LABEL, openNewGoogleFile, warmDriveSave, type NewKind } from "@/components/drive/NewGoogleFileDialog";
import { openSend } from "@/components/share/SendDialog";
import { openCopyToApp, openMoveToDrive } from "@/components/drive/FileMoveMenu";
import { setPreviewPictures, usePreviewPictures } from "@/components/drive/pictures";
import { useGoogleConnected } from "@/components/drive/google-connected";
import { ownFileId } from "./blocks/fileBlock";
import { CHANGE_FOLDER_EVENT } from "@/lib/drive";
import { CATALOGUE } from "@/lib/components";
import { COMMENT_BLOCK_EVENT } from "./CommentsButton";
import { OPEN_GALLERY_EVENT, SAVE_COMPONENT_EVENT } from "./components/Gallery";
import type { EditorDirectory } from "@/server/editor-actions";
import { dateLabel, todayISO, type PageEditor } from "./blocks";
import { reminderItems } from "./blocks/reminder"; // 4C
import { insertColumns } from "./columns";
import { DEFAULT_CALC, nextName, stringifyCalc } from "@/lib/calc";
import { DEFAULT_GRAPH } from "@/lib/calc/graph";
import { calcBlocksOf } from "./calc/store";
import { tableSeed, type SimpleTableContent } from "@/lib/simple-table";
import { uuid } from "@/lib/uuid";
import { useCopy } from "@/lib/use-copy";

/* Icons, drawn on Reckon's 20 × 20 grid with a 1.6 stroke ------------------------------------------- */

const Svg = ({ children, size = 18 }: { children: ReactNode; size?: number | string }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
export const icons = {
  board: (
    <Svg>
      <rect x="2.8" y="3.8" width="14.4" height="12.4" rx="1" />
      <path d="M5.6 6.6h4v3.2h-4zM11.6 11.4h3M5.6 13.2h3.6" />
    </Svg>
  ),
  callout: (
    <Svg>
      <rect x="2.8" y="4" width="14.4" height="12" rx="1.5" />
      <path d="M6.4 8.2v.01M9 8.2h4.8M9 11.6h3.4" />
    </Svg>
  ),
  columns2: (
    <Svg>
      <rect x="2.8" y="3.8" width="5.8" height="12.4" rx="1" />
      <rect x="11.4" y="3.8" width="5.8" height="12.4" rx="1" />
    </Svg>
  ),
  columns3: (
    <Svg>
      <rect x="2.6" y="3.8" width="3.9" height="12.4" rx="1" />
      <rect x="8.05" y="3.8" width="3.9" height="12.4" rx="1" />
      <rect x="13.5" y="3.8" width="3.9" height="12.4" rx="1" />
    </Svg>
  ),
  embed: (
    <Svg>
      <rect x="2.8" y="4" width="14.4" height="12" rx="1.5" />
      <path d="M8.4 8 6.2 10l2.2 2M11.6 8l2.2 2-2.2 2" />
    </Svg>
  ),
  person: (
    <Svg>
      <circle cx="10" cy="7" r="3" />
      <path d="M4.4 16.4c.8-2.8 3-4.2 5.6-4.2s4.8 1.4 5.6 4.2" />
    </Svg>
  ),
  page: (
    <Svg>
      <path d="M5.2 2.8h6.4l3.2 3.2v11.2H5.2z" />
      <path d="M11.6 2.8V6h3.2M7.6 10h4.8M7.6 13h3.2" />
    </Svg>
  ),
  date: (
    <Svg>
      <rect x="3" y="4.4" width="14" height="12.4" rx="1.5" />
      <path d="M3 8.2h14M7 2.8v3M13 2.8v3" />
    </Svg>
  ),
};
const CalloutIcon = ({ size }: { size?: number | string }) => <Svg size={size}>{icons.callout.props.children}</Svg>;

/* Markdown shortcuts for blocks BlockNote has no rule for ------------------------------------------- */

const LAST_COLOR = "pbs:last-highlight";
type Colors = { textColor?: string; backgroundColor?: string };
const rememberColor = (c: Colors) => {
  if (!c.textColor && !c.backgroundColor) return;
  try {
    localStorage.setItem(LAST_COLOR, JSON.stringify({ ...(c.textColor ? { textColor: c.textColor } : {}), ...(c.backgroundColor ? { backgroundColor: c.backgroundColor } : {}) }));
  } catch {}
};

/** Elements of this editor only: not those of a synced block's editor nested inside it. */
const own = <T extends Element>(root: Element, selector: string) => [...root.querySelectorAll<T>(selector)].filter((el) => el.closest(".ProseMirror") === root);

/** Duplicates the selected blocks (or the cursor's) right after them: Mod-D and the block menu's "Duplicate". */
export function duplicateBlocks(editor: BlockNoteEditor<any, any, any>, blocks?: { id: string }[]) {
  const sel = blocks ?? editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
  if (!sel.length) return false;
  editor.insertBlocks(stripBlockIds(sel as never[]) as never[], sel[sel.length - 1] as never, "after");
  return true;
}

/**
 * Mod-/ opens the block menu (the drag handle's menu) for the cursor's block, as if its handle were clicked: the side
 * menu is moved to the block, then its drag handle opens the menu. Nothing is typed, so no stray "/".
 */
export function openBlockMenu(editor: BlockNoteEditor<any, any, any>) {
  const root = editor.domElement;
  if (!root) return false;
  const block = editor.getTextCursorPosition().block;
  const el = own<HTMLElement>(root, `.bn-block-outer[data-id="${CSS.escape(block.id)}"]`)[0];
  const side = editor.getExtension(SideMenuExtension);
  if (!el || !side) return false;
  side.store.setState({ show: true, referencePos: el.getBoundingClientRect(), block });
  const container = root.closest(".bn-container");
  requestAnimationFrame(() => {
    const handle = [...document.querySelectorAll<HTMLElement>('.bn-side-menu [draggable="true"]')].find((h) => h.closest(".bn-container") === container);
    handle?.click();
  });
  return true;
}

/** Selects every block of the page (one multi-block selection: Delete, Cut, Copy, Mod-D and drag act on all of them). */
export function selectAllBlocks(editor: BlockNoteEditor<any, any, any>) {
  const ids: string[] = [];
  editor.forEachBlock((b) => (ids.push(b.id), true));
  if (!ids.length) return false;
  editor.focus();
  editor.setSelection(ids[0], ids[ids.length - 1]);
  return true;
}

/** Mod-A in the editor: the block's text, then every block (see src/lib/select-all.ts). Typing fields inside a block (a table cell input) keep their native select-all. */
function progressiveSelectAll(editor: BlockNoteEditor<any, any, any>) {
  const active = document.activeElement as HTMLElement | null;
  if (active && isTypingTarget(active) && !active.classList.contains("ProseMirror") && !active.closest(".bn-inline-content")) return false;
  const doc = editor.document;
  if (!doc.length) return false;
  const first = doc[0].id;
  const blocks = editor.getSelection()?.blocks ?? [];
  const ids: string[] = [];
  editor.forEachBlock((b) => (ids.push(b.id), true));
  const cursor = editor.getTextCursorPosition().block;
  const step = editorStep({
    blockText: inlineText(cursor.content),
    selectedText: editor.getSelectedText(),
    multiBlock: blocks.length > 1,
    allBlocks: blocks.some((b) => b.id === first) && blocks.some((b) => b.id === ids[ids.length - 1]),
  });
  if (step === "text") {
    // setSelection refuses one block as both ends; select the block's own inline content (its first, before any children's) through the DOM.
    const el = editor.domElement?.querySelector(`.bn-block-outer[data-id="${CSS.escape(cursor.id)}"] .bn-inline-content`);
    if (el) window.getSelection()?.selectAllChildren(el);
  }
  else if (step === "all") selectAllBlocks(editor);
  return true;
}

export const pbsShortcuts = createExtension(({ editor }) => ({
  key: "pbsShortcuts",
  // Mod-Shift-H re-applies the last colour, including one picked in the toolbar: every colour applied goes through addStyles.
  mount() {
    const add = editor.addStyles.bind(editor);
    editor.addStyles = ((styles: Colors) => (rememberColor(styles), add(styles as never))) as typeof editor.addStyles;
  },
  inputRules: [
    { find: /^>>\s$/, replace: () => ({ type: "toggleListItem", props: {} }) }, // "> " is BlockNote's quote
    { find: /^!>\s$/, replace: () => ({ type: "callout", props: {} }) },
  ],
  keyboardShortcuts: {
    "Mod-a": () => progressiveSelectAll(editor),
    // Esc clears a multi-block selection (select all), leaving the caret at its end.
    Escape: () => {
      const picked = editor.getSelection()?.blocks;
      if (!picked || picked.length < 2) return false;
      editor.setTextCursorPosition(picked[picked.length - 1], "end");
      return true;
    },
    "Mod-d": () => editor.isEditable && duplicateBlocks(editor),
    "Mod-Alt-/": () => editor.isEditable && openBlockMenu(editor),
    "Mod-Shift-h": () => {
      if (!editor.isEditable) return false;
      const active = editor.getActiveStyles() as Colors;
      if (active.textColor || active.backgroundColor) {
        rememberColor(active);
        if (active.textColor) editor.removeStyles({ textColor: active.textColor });
        if (active.backgroundColor) editor.removeStyles({ backgroundColor: active.backgroundColor });
        return true;
      }
      let saved: Colors | null = null;
      try {
        saved = JSON.parse(localStorage.getItem(LAST_COLOR) || "null") as Colors | null;
      } catch {}
      editor.addStyles((saved?.textColor || saved?.backgroundColor ? saved : { backgroundColor: "yellow" }) as never);
      return true;
    },
    // Only this editor's toggle arrows: not "Add block" in an empty toggle, nor a nested synced block's toggles.
    "Mod-Alt-t": () => {
      const root = editor.domElement;
      if (!root) return false;
      const buttons = own<HTMLButtonElement>(root, "button.bn-toggle-button");
      if (!buttons.length) return false;
      const anyClosed = buttons.some((b) => b.getAttribute("aria-expanded") === "false");
      for (const b of buttons) {
        const isOpen = b.getAttribute("aria-expanded") !== "false";
        if (anyClosed ? !isOpen : isOpen) b.click();
      }
      return true;
    },
    "Mod-Shift-m": () => {
      if (!editor.prosemirrorState.selection.empty) {
        editor.getExtension(CommentsExtension)?.startPendingComment();
        return true;
      }
      return false;
    },
  },
}));

/* "/" menu -------------------------------------------------------------------------------------------- */

type Say = ReturnType<typeof useTranslations>;
/** A "/" item drawn in the person's language; `en` and the English alias keep typing the English words finding it. */
type SlashItem = DefaultReactSuggestionItem & { en?: string };
const named = (t: Say, key: string, en: string, { aliases = [], ...rest }: Omit<DefaultReactSuggestionItem, "title">): SlashItem => ({ ...rest, title: t(key), en, aliases: [...aliases, en.toLowerCase()] });

/** `noDatabase`: a database's own description can't hold a new database (it would be its child); linked views are fine. */
export function slashItems(editor: PageEditor, { noDatabase = false, pageId }: { noDatabase?: boolean; pageId?: string | null }, t: Say, tc: Say): SlashItem[] {
  const items = getDefaultReactSlashMenuItems(editor);
  // Every table is a database table (typed columns, views, rows as pages): BlockNote's plain text grid is not offered.
  const at = items.findIndex((i) => (i as { key?: string }).key === "table");
  if (at >= 0) items.splice(at, 1);
  const tables: SlashItem[] = [
    named(t, "slash.table.title", "Table", {
      subtext: t("slash.table.subtext"),
      aliases: ["table", "database", "db", "grid", "inline table", "spreadsheet", "tracker", "simple table"],
      icon: icons4B.table,
      group: "Database",
      onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "inlineTable" }),
    }),
  ];
  const adv = items.findIndex((i) => i.group === "Advanced");
  if (!noDatabase) items.splice(adv < 0 ? items.length : adv, 0, ...tables);
  const add = (group: string, item: Omit<SlashItem, "group">) => {
    const at = items.findLastIndex((i) => i.group === group);
    items.splice(at < 0 ? items.length : at + 1, 0, { ...item, group });
  };
  add("Basic blocks", named(t, "slash.callout.title", "Callout", {
    subtext: t("slash.callout.subtext"),
    aliases: ["callout", "note", "info", "tip", "warning", "aside"],
    badge: "!>",
    icon: icons.callout,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout" }),
  }));
  // 4A: 2 to 5 columns (columns.tsx), resizable by dragging the line between them.
  for (const n of [2, 3, 4, 5])
    add("Basic blocks", {
      title: t("slash.columns.title", { count: n }),
      en: `${n} columns`,
      subtext: t("slash.columns.subtext", { number: t(`slash.columns.word${n}`) }),
      aliases: ["columns", "column", "layout", "split", "side", String(n), `${n} columns`],
      icon: n === 2 ? icons.columns2 : icons.columns3,
      onItemClick: () => insertColumns(editor, n),
    });
  add("Media", named(t, "slash.embed.title", "Embed", {
    subtext: t("slash.embed.subtext"),
    aliases: ["embed", "bookmark", "link", "youtube", "vimeo", "figma", "loom", "maps", "codepen", "tweet", "spotify", "iframe"],
    icon: icons.embed,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "embed" }),
  }));
  add("Media", named(t, "slash.board.title", "Board", {
    subtext: t("slash.board.subtext"),
    aliases: ["board", "canvas", "freeform", "whiteboard"],
    icon: icons.board,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "board" }),
  }));
  // Page components (docs/components-catalogue.md): the buildable ones, then the full gallery.
  for (const c of CATALOGUE)
    if (c.kind)
      add("Components", {
        title: tc(`${c.key}.name`),
        en: c.name,
        subtext: tc(`${c.key}.description`),
        aliases: ["component", ...c.keywords.split(" "), c.name.toLowerCase()],
        icon: icons.board,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "component", props: { kind: c.kind!, config: "{}" } }),
      });
  add("Components", named(t, "slash.browse.title", "Browse components…", {
    subtext: t("slash.browse.subtext"),
    aliases: ["component", "components", "gallery", "widget", "saved", "dashboard"],
    icon: icons.board,
    onItemClick: () => window.dispatchEvent(new Event(OPEN_GALLERY_EVENT)),
  }));
  // 4A: equation, link to page, breadcrumb. Heading 4 and toggle headings come with BlockNote's defaults.
  add("Basic blocks", named(t, "slash.equation.title", "Equation", {
    subtext: t("slash.equation.subtext"),
    aliases: ["equation", "math", "latex", "katex", "formula", "tex", "$$"],
    badge: "$$",
    icon: icons4A.equation,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "equation" }),
  }));
  add("Basic blocks", named(t, "slash.linkToPage.title", "Link to page", {
    subtext: t("slash.linkToPage.subtext"),
    aliases: ["link", "page", "link to page", "[[", "reference"],
    badge: "[[",
    icon: icons.page,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "linkToPage" }),
  }));
  add("Basic blocks", named(t, "slash.meeting.title", "Meeting", {
    subtext: t("slash.meeting.subtext"),
    aliases: ["meeting", "call", "transcript", "standup"],
    icon: icons4A.meetings,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "meetingLink" }),
  }));
  add("Basic blocks", named(t, "slash.driveFile.title", "Google Drive file", {
    subtext: t("slash.driveFile.subtext"),
    aliases: ["drive", "google drive", "gdrive", "google doc", "sheet", "slides"],
    icon: <ServiceLogo id="google_drive" size={16} decorative />,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "drive_file" }),
  }));
  add("Basic blocks", named(t, "slash.driveFolder.title", "Google Drive folder", {
    subtext: t("slash.driveFolder.subtext"),
    aliases: ["drive folder", "google drive folder", "gdrive folder", "folder"],
    icon: <ServiceLogo id="google_drive" size={16} decorative />,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "drive_folder" }),
  }));
  // GW-11: new Google files. Greyed (with the hint) while saving to Drive is off (GW-14).
  if (pageId) {
    warmDriveSave();
    const on = driveSaveOn();
    for (const k of Object.keys(KIND_LABEL) as NewKind[])
      add("Basic blocks", {
        title: t("slash.google.title", { kind: t(`slash.google.${k}`) }),
        en: `Google ${KIND_LABEL[k]}`,
        subtext: on ? t("slash.google.subtext", { kind: t(`slash.google.${k}`) }) : t("slash.google.saveOff"),
        aliases: [`google ${KIND_LABEL[k].toLowerCase()}`, k === "doc" ? "gdoc" : k === "sheet" ? "gsheet" : "gslides"],
        icon: <ServiceLogo id="google_drive" size={16} decorative className={on ? undefined : "opacity-40 grayscale"} />,
        onItemClick: () => {
          if (!on) return;
          const ref = editor.getTextCursorPosition().block;
          openNewGoogleFile({
            pageId,
            kind: k,
            onCreated: ({ linkId, card, display }) => {
              const block = { type: "drive_file", props: { linkId, name: card.name, display } } as never;
              const empty = ref.type === "paragraph" && Array.isArray(ref.content) && !ref.content.length;
              if (empty) editor.replaceBlocks([ref], [block]);
              else editor.insertBlocks([block], ref, "after");
            },
          });
        },
      });
  }
  add("Advanced", named(t, "slash.breadcrumb.title", "Breadcrumb", {
    subtext: t("slash.breadcrumb.subtext"),
    aliases: ["breadcrumb", "path", "location", "parent"],
    icon: icons4A.breadcrumb,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "breadcrumb" }),
  }));
  add("Advanced", named(t, "slash.meetingList.title", "Meeting list", {
    subtext: t("slash.meetingList.subtext"),
    aliases: ["meetings", "meeting list", "calls", "schedule"],
    icon: icons4A.meetings,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "meeting_list" }),
  }));
  // 4B: synced blocks, action buttons, inline tables and linked views.
  add("Advanced", named(t, "slash.synced.title", "Synced block", {
    subtext: t("slash.synced.subtext"),
    aliases: ["synced", "sync", "reuse", "mirror"],
    icon: icons4B.synced,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "synced" }),
  }));
  add("Advanced", named(t, "slash.button.title", "Button", {
    subtext: t("slash.button.subtext"),
    aliases: ["button", "action", "automate", "workflow"],
    icon: icons4B.button,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "button" }),
  }));
  add("Basic blocks", named(t, "slash.calc.title", "Calculation", {
    subtext: t("slash.calc.subtext"),
    aliases: ["calc", "math", "formula", "calculation", "calculate", "variable", "input", "slider", "number"],
    icon: icons4A.calc,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "calc", props: { config: stringifyCalc({ ...DEFAULT_CALC, name: nextName(calcBlocksOf(editor).map((b) => b.cfg.name)) }) } }),
  }));
  add("Basic blocks", named(t, "slash.graph.title", "Graph", {
    subtext: t("slash.graph.subtext"),
    aliases: ["graph", "plot", "chart", "function", "line chart", "bar chart", "scatter"],
    icon: icons4A.graph,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "graph", props: { config: JSON.stringify(DEFAULT_GRAPH) } }),
  }));
  add("Database", named(t, "slash.linkedView.title", "Linked view of database", {
    subtext: t("slash.linkedView.subtext"),
    aliases: ["linked", "linked view", "database", "embed table", "view"],
    icon: icons4B.table,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "linkedView" }),
  }));
  // One run per group (a group split in two renders two headings with the same React key, e.g. "Media").
  const order = [...new Set(items.map((i) => i.group))];
  // PBS's own two headings are drawn in the person's language; the others are BlockNote's.
  const heading: Record<string, string> = { Components: t("slash.group.components"), Database: t("slash.group.database") };
  return items.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group)).map((i) => (i.group && heading[i.group] ? { ...i, group: heading[i.group] } : i));
}

/** 4A & 4B slash-menu icons, on the same 20 × 20 grid. */
const icons4A = {
  equation: (
    <Svg>
      <path d="M13.8 4.2H6.2l4.4 5.8-4.4 5.8h7.6" />
    </Svg>
  ),
  calc: (
    <Svg>
      <rect x="4" y="3.2" width="12" height="13.6" rx="2" />
      <path d="M7 6.8h6M7.2 10.2h.01M10 10.2h.01M12.8 10.2h.01M7.2 13h.01M10 13h.01M12.8 13h.01" />
    </Svg>
  ),
  graph: (
    <Svg>
      <path d="M3.5 3.5v13h13" />
      <path d="M6 13l3-4 2.5 2 4-5.5" />
    </Svg>
  ),
  breadcrumb: (
    <Svg>
      <path d="M3 10h3.4M8.6 7.4 11 10l-2.4 2.6M13.4 10H17" />
    </Svg>
  ),
  meetings: (
    <Svg>
      <rect x="3" y="5" width="10" height="10" rx="2" />
      <path d="M13 8.4l4-2.2v7.6l-4-2.2" />
    </Svg>
  ),
};

const icons4B = {
  synced: (
    <Svg>
      <path d="M15.5 8.5A5.5 5.5 0 0 0 5.3 7M4.5 11.5A5.5 5.5 0 0 0 14.7 13" />
      <path d="M5 4v3h3M15 16v-3h-3" />
    </Svg>
  ),
  button: (
    <Svg>
      <rect x="3" y="6" width="14" height="8" rx="2" />
      <path d="M7.5 10h5" />
    </Svg>
  ),
  table: (
    <Svg>
      <rect x="3.2" y="4" width="13.6" height="12" rx="1.6" />
      <path d="M3.2 8h13.6M8.2 8v8" />
    </Svg>
  ),
};

/* "@" picker ------------------------------------------------------------------------------------------- */

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** People, pages and dates matching the text typed after "@". Inserts a chip with its own id (the notification key). */
/** `t` is the "editor" area. */
export function mentionItems(editor: PageEditor | BlockNoteEditor<any, any, any>, dir: EditorDirectory, query: string, t: Say, loc: UserLocale): DefaultReactSuggestionItem[] {
  const q = norm(query.trim());
  const hit = (...s: (string | null | undefined)[]) => !q || s.some((x) => x && norm(x).includes(q));
  const insert = (kind: "user" | "page" | "date", id: string, label: string) => () =>
    editor.insertInlineContent([{ type: "mention", props: { kind, id, label, mid: uuid(), by: dir.me.id } } as never, " "]);

  const people = dir.people
    .filter((p) => hit(p.name, p.email))
    .slice(0, 6)
    .map((p) => ({ title: p.name, subtext: p.id === dir.me.id ? t("mention.you") : p.email, group: t("mention.people"), icon: icons.person, onItemClick: insert("user", p.id, p.name) }));
  const pages = dir.pages
    .filter((p) => hit(p.title || "Untitled"))
    .slice(0, 6)
    .map((p) => ({ title: `${p.iconEmoji ? `${p.iconEmoji} ` : ""}${p.title || t("mention.untitled")}`, group: t("mention.pages"), icon: icons.page, onItemClick: insert("page", p.id, p.title) }));
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(query.trim()) ? query.trim() : null;
  const dates = [
    ...(iso ? [{ title: dateLabel(iso, t, loc), en: "", id: iso, words: "" }] : []),
    { title: t("mention.today"), en: "Today", id: todayISO(), words: "today now date" },
    { title: t("mention.tomorrow"), en: "Tomorrow", id: todayISO(1), words: "tomorrow date" },
    { title: t("mention.pickDateItem"), en: "Pick a date…", id: "", words: "date pick calendar day" },
  ]
    .filter((d) => d.id === iso || hit(d.title, d.en, d.words))
    .map((d) => ({ title: d.title, subtext: d.id ? dateLabel(d.id, t, loc) === d.title ? d.id : dateLabel(d.id, t, loc) : t("mention.opensPicker"), group: t("mention.dates"), icon: icons.date, onItemClick: insert("date", d.id, d.id) }));
  return [...people, ...pages, ...dates, ...reminderItems(editor, dir.me.id, query, t)]; // 4C: "@remind …"
}

/* Turn into ------------------------------------------------------------------------------------------- */

/** BlockNote's text block types plus Callout, for the toolbar's block-type select and the drag-handle menu. */
export const turnIntoItems = (editor: PageEditor, t: Say): BlockTypeSelectItem[] => [...blockTypeSelectItems(editor), { name: t("blockMenu.callout"), type: "callout", icon: CalloutIcon }];

function TurnIntoItem() {
  const t = useTranslations("editor");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const portal = usePortalElement();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block || !Array.isArray(block.content)) return null;
  return (
    <Components.Generic.Menu.Root position="right" sub portalElement={portal}>
      <Components.Generic.Menu.Trigger sub>
        <Components.Generic.Menu.Item className="bn-menu-item" subTrigger>
          {t("blockMenu.turnInto")}
        </Components.Generic.Menu.Item>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown sub className="bn-menu-dropdown">
        {turnIntoItems(editor, t).map((item) => {
          const active = block.type === item.type && Object.entries(item.props ?? {}).every(([k, v]) => (block.props as Record<string, unknown>)[k] === v);
          const Icon = item.icon;
          return (
            <Components.Generic.Menu.Item
              key={`${item.type}:${JSON.stringify(item.props ?? {})}`}
              className="bn-menu-item"
              icon={<Icon size={16} />}
              checked={active}
              onClick={() => editor.updateBlock(block, { type: item.type, props: item.props } as never)}
            >
              {item.name}
            </Components.Generic.Menu.Item>
          );
        })}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  );
}

/** Plain grid → full (database) table: first row names the columns, the rest become rows (createInlineTable's seed). */
export function turnIntoDatabase(editor: PageEditor, block: { id: string; content?: unknown }) {
  editor.replaceBlocks([block.id], [{ type: "inlineTable", props: { seed: JSON.stringify(tableSeed(block.content as SimpleTableContent)) } } as never]);
}

function TableToDatabaseItem() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (block?.type !== "table" || !editor.isEditable) return null;
  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => turnIntoDatabase(editor, block)}
    >
      {t("convert")}
    </Components.Generic.Menu.Item>
  );
}

/** Notion's "Turn into page" / back: an inline database and a link to the same database as a page under this one. Nothing is copied. */
function TablePageItem() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block }) as { id: string; type: string; props: Record<string, string> } | undefined;
  const hostPageId = useContext(HostPageContext);
  if (!block || !hostPageId || !editor.isEditable) return null;
  if (block.type === "inlineTable" && block.props.databaseId)
    return (
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        onClick={() =>
          void inlineTableToPage({ databaseId: block.props.databaseId, hostPageId }).then((r) => {
            if (r.ok) editor.updateBlock(block.id, { type: "linkToPage", props: { pageId: block.props.databaseId, title: r.data.title } } as never);
            else window.alert(r.error);
          })
        }
      >
        {t("turnIntoPage")}
      </Components.Generic.Menu.Item>
    );
  if (block.type === "linkToPage" && block.props.pageId)
    return (
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        onClick={() =>
          void pageToInlineTable({ databaseId: block.props.pageId, hostPageId, blockId: block.id }).then((r) => {
            if (r.ok) editor.updateBlock(block.id, { type: "inlineTable", props: { databaseId: r.data.databaseId, viewId: r.data.viewId, hostBlock: block.id } } as never);
            else window.alert(r.error);
          })
        }
      >
        {t("turnIntoTable")}
      </Components.Generic.Menu.Item>
    );
  return null;
}

const BLOCK_NAME: Record<string, string> = { image: "image", video: "video", audio: "audio", file: "file", table: "table", board: "board", embed: "embed", columnList: "columns", column: "column", divider: "divider" };

/**
 * Comment on this block (WS-8): blocks with text select it and open the floating composer; blocks without
 * (image, table, board, embed, columns, empty paragraphs) open the panel with a comment on the block itself.
 */
function CommentItem() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  if (!Array.isArray(block.content) || block.content.length === 0) {
    const name = (block.props as { name?: string; url?: string } | undefined)?.name;
    const label = `this ${BLOCK_NAME[block.type] ?? "block"}${name ? ` “${name}”` : ""}`;
    return (
      <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => window.dispatchEvent(new CustomEvent(COMMENT_BLOCK_EVENT, { detail: { blockId: block.id, label } }))}>
        {t("comment")}
      </Components.Generic.Menu.Item>
    );
  }
  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => {
        // setSelection wants two different blocks, so select this block's text by position.
        editor.setTextCursorPosition(block, "start");
        const from = editor.prosemirrorState.selection.from;
        editor.setTextCursorPosition(block, "end");
        editor._tiptapEditor.commands.setTextSelection({ from, to: editor.prosemirrorState.selection.from });
        editor.getExtension(CommentsExtension)?.startPendingComment();
      }}
    >
      {t("comment")}
    </Components.Generic.Menu.Item>
  );
}

/**
 * "Move to Drive" for an uploaded image, or "Copy to app" once its bytes are in Drive (GW-13). The block doesn't change either
 * way: the file route serves it from wherever it is.
 */
function MoveImageItem() {
  const t = useTranslations("drive.move");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  const pageId = useContext(HostPageContext);
  const connected = useGoogleConnected();
  const fileId = block?.type === "image" && connected && editor.isEditable ? ownFileId((block.props as { url?: string }).url ?? "") : null;
  const [where, setWhere] = useState<{ id: string; storage: "app" | "drive"; size: number } | null>(null);
  useEffect(() => {
    if (fileId) void fileStorage(fileId).then((r) => r.ok && setWhere({ id: fileId, ...r.data }));
  }, [fileId]);
  if (!fileId || where?.id !== fileId) return null;
  const inDrive = where.storage === "drive";
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => (inDrive ? openCopyToApp({ fileId, size: where.size }) : openMoveToDrive({ fileId, pageId }))}>
      {inDrive ? t("copyToApp") : t("moveToDrive")}
    </Components.Generic.Menu.Item>
  );
}

/** Save as component: the selected blocks when this one is among them, else just this block (the gallery opens the dialog). */
function SaveComponentItem() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block || !editor.isEditable) return null;
  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => {
        const sel = editor.getSelection()?.blocks ?? [];
        window.dispatchEvent(new CustomEvent(SAVE_COMPONENT_EVENT, { detail: sel.some((b: { id: string }) => b.id === block.id) ? sel : [block] }));
      }}
    >
      {t("saveComponent")}
    </Components.Generic.Menu.Item>
  );
}

/** "Send this block…" (the Send dialog, src/components/share/SendDialog.tsx) and "Copy link to block" (/p/<id>#<block>). */
function SendBlockItems() {
  const copy = useCopy();
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  const hint = Array.isArray(block.content) ? block.content.map((c: { text?: string; props?: { label?: string } }) => c.text ?? c.props?.label ?? "").join("").slice(0, 300) : "";
  const link = () => `${location.origin}${location.pathname}#${block.id}`;
  return (
    <>
      <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => openSend({ blockId: block.id, hint: hint || undefined })}>
        {t("send")}
      </Components.Generic.Menu.Item>
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        onClick={() => {
          void copy(link());
          history.replaceState(null, "", `#${block.id}`);
        }}
      >
        {t("copyLink")}
      </Components.Generic.Menu.Item>
    </>
  );
}

/** A menu item's label with its shortcut right-aligned (DESIGN.md "Module 7.1 & 7.2 consistency"). */
const WithKbd = ({ label, keys }: { label: string; keys: string }) => (
  <span className="flex w-full items-center justify-between gap-6">
    {label}
    <Kbd>{formatKeys(keys, isMac())}</Kbd>
  </span>
);

/** The Drive blocks' own toggles: a folder's toolbar (GW-8, saved on the block) and my previews as pictures (GW-9). */
function DriveItems() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  const pictures = usePreviewPictures();
  if (!block || !editor.isEditable || !(block.props as { linkId?: string }).linkId) return null;
  if (block.type === "drive_folder") {
    const shown = (block.props as { show_toolbar?: boolean }).show_toolbar !== false;
    return (
      <>
        <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => window.dispatchEvent(new CustomEvent(CHANGE_FOLDER_EVENT, { detail: block.id }))}>
          {t("changeFolder")}
        </Components.Generic.Menu.Item>
        <Components.Generic.Menu.Item className="bn-menu-item" checked={shown} onClick={() => editor.updateBlock(block, { props: { show_toolbar: !shown } })}>
          {t("showToolbar")}
        </Components.Generic.Menu.Item>
      </>
    );
  }
  if (block.type !== "drive_file" || (block.props as { display?: string }).display !== "preview") return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" checked={pictures} onClick={() => setPreviewPictures(!pictures)}>
      {t("previewPictures")}
    </Components.Generic.Menu.Item>
  );
}

function DuplicateItem() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block || !editor.isEditable) return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => duplicateBlocks(editor, [block])}>
      <WithKbd label={t("duplicate")} keys="Mod+D" />
    </Components.Generic.Menu.Item>
  );
}

/**
 * Touch screens can't drag a block (BlockNote drags with native HTML5 drag and drop), so the handle's menu moves
 * it a block at a time. Shown only where there is no hover (globals.css `.pbs-touch-only`).
 */
function MoveItems() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block || !editor.isEditable) return null;
  const move = (dir: "up" | "down") => {
    editor.setTextCursorPosition(block);
    if (dir === "up") editor.moveBlocksUp();
    else editor.moveBlocksDown();
  };
  return (
    <>
      <Components.Generic.Menu.Item className="bn-menu-item pbs-touch-only" onClick={() => move("up")}>
        {t("moveUp")}
      </Components.Generic.Menu.Item>
      <Components.Generic.Menu.Item className="bn-menu-item pbs-touch-only" onClick={() => move("down")}>
        {t("moveDown")}
      </Components.Generic.Menu.Item>
    </>
  );
}

/** The block menu's Colors list stays open after a pick, so a text colour and a background can both be set. */
function useKeepColorsOpen() {
  const base = useComponentsContext()!;
  return useMemo(() => {
    const Item = base.Generic.Menu.Item;
    const KeepOpen = forwardRef<HTMLElement, Record<string, unknown>>((p, ref) => {
      const props: Record<string, unknown> = { ...p, ref };
      if (/^(text|background)-color-/.test(String(p["data-test"]))) props.closeMenuOnClick = false;
      return <Item {...(props as object as React.ComponentProps<typeof Item>)} />;
    });
    KeepOpen.displayName = "KeepColorsOpen";
    return { ...base, Generic: { ...base.Generic, Menu: { ...base.Generic.Menu, Item: KeepOpen } } } as typeof base;
  }, [base]);
}

export function PbsDragHandleMenu() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const colors = useKeepColorsOpen();
  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-drag-handle-menu">
      <TurnIntoItem />
      <TableToDatabaseItem />
      <TablePageItem />
      <CommentItem />
      <DriveItems />
      <DuplicateItem />
      <MoveItems />
      <SendBlockItems />
      <MoveImageItem />
      <SaveComponentItem />
      <ComponentsContext.Provider value={colors}>
        <BlockColorsItem>{t("colors")}</BlockColorsItem>
      </ComponentsContext.Provider>
      <TableRowHeaderItem>{t("headerRow")}</TableRowHeaderItem>
      <TableColumnHeaderItem>{t("headerColumn")}</TableColumnHeaderItem>
      <RemoveBlockItem>{t("delete")}</RemoveBlockItem>
    </Components.Generic.Menu.Dropdown>
  );
}

/* Open proofing (WS-18) ------------------------------------------------------------------------------- */

/** The proofing view for the selected upload: images and videos, and file blocks that hold a PDF. */
export function ProofButton() {
  const t = useTranslations("editor.blockMenu");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const router = useRouter();
  const href = useEditorState({
    editor,
    selector: ({ editor }) => {
      const blocks = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
      if (blocks.length !== 1) return null;
      const b = blocks[0] as { type: string; props: { url?: string; name?: string } };
      // Blocks keep no mime; the name's extension says PDF (the proof view re-checks the stored mime).
      const ok = b.type === "image" || b.type === "video" || (b.type === "file" && /\.pdf$/i.test(b.props.name ?? ""));
      return ok ? proofHref(b.props.url) : null;
    },
  });
  if (!href) return null;
  return (
    <Components.FormattingToolbar.Button className="bn-button" label={t("proof")} mainTooltip={t("proof")} onClick={() => router.push(href)}>
      {t("proof")}
    </Components.FormattingToolbar.Button>
  );
}
