"use client";

/*
 * Editor menus (WS-5, WS-7): the "/" menu with PBS's blocks, the "@" picker, "Turn into" in the
 * formatting toolbar and the drag-handle menu, and markdown shortcuts for the blocks BlockNote lacks.
 */
import { createExtension, insertOrUpdateBlockForSlashMenu, type BlockNoteEditor } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import { SideMenuExtension } from "@blocknote/core/extensions";
import {
  BlockColorsItem,
  blockTypeSelectItems,
  getDefaultReactSlashMenuItems,
  RemoveBlockItem,
  TableColumnHeaderItem,
  TableRowHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  useExtensionState,
  usePortalElement,
  type BlockTypeSelectItem,
  type DefaultReactSuggestionItem,
} from "@blocknote/react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { proofHref } from "@/lib/proof";
import { COMMENT_BLOCK_EVENT } from "./CommentsButton";
import type { EditorDirectory } from "@/server/editor-actions";
import { dateLabel, todayISO, type PageEditor } from "./blocks";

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

export const pbsShortcuts = createExtension({
  key: "pbsShortcuts",
  inputRules: [
    { find: /^>>\s$/, replace: () => ({ type: "toggleListItem", props: {} }) }, // "> " is BlockNote's quote
    { find: /^!>\s$/, replace: () => ({ type: "callout", props: {} }) },
  ],
});

/* "/" menu -------------------------------------------------------------------------------------------- */

function insertColumns(editor: PageEditor, n: 2 | 3) {
  const cur = editor.getTextCursorPosition().block;
  const empty = Array.isArray(cur.content) && cur.content.length === 0 && cur.type === "paragraph";
  const [list] = editor.insertBlocks(
    [{ type: "columnList", children: Array.from({ length: n }, () => ({ type: "column" as const, children: [{ type: "paragraph" as const }] })) }],
    cur,
    "after",
  );
  if (empty) editor.removeBlocks([cur]);
  const first = list.children[0]?.children[0];
  if (first) editor.setTextCursorPosition(first, "start");
}

export function slashItems(editor: PageEditor): DefaultReactSuggestionItem[] {
  const items = getDefaultReactSlashMenuItems(editor);
  const add = (group: string, item: DefaultReactSuggestionItem) => {
    const at = items.findLastIndex((i) => i.group === group);
    items.splice(at < 0 ? items.length : at + 1, 0, { ...item, group });
  };
  add("Basic blocks", {
    title: "Callout",
    subtext: "Text with an icon, to make it stand out",
    aliases: ["callout", "note", "info", "tip", "warning", "aside"],
    badge: "!>",
    icon: icons.callout,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout" }),
  });
  add("Basic blocks", { title: "2 columns", subtext: "Two columns side by side", aliases: ["columns", "column", "layout", "split", "side"], icon: icons.columns2, onItemClick: () => insertColumns(editor, 2) });
  add("Basic blocks", { title: "3 columns", subtext: "Three columns side by side", aliases: ["columns", "column", "layout", "three"], icon: icons.columns3, onItemClick: () => insertColumns(editor, 3) });
  add("Media", {
    title: "Embed",
    subtext: "YouTube, Vimeo, Figma, Loom, Maps, CodePen, X… or a bookmark card for any link",
    aliases: ["embed", "bookmark", "link", "youtube", "vimeo", "figma", "loom", "maps", "codepen", "tweet", "spotify", "iframe"],
    icon: icons.embed,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "embed" }),
  });
  add("Media", {
    title: "Board",
    subtext: "Free-position images, files and text",
    aliases: ["board", "canvas", "freeform", "whiteboard"],
    icon: icons.board,
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "board" }),
  });
  return items;
}

/* "@" picker ------------------------------------------------------------------------------------------- */

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** People, pages and dates matching the text typed after "@". Inserts a chip with its own id (the notification key). */
export function mentionItems(editor: PageEditor | BlockNoteEditor<any, any, any>, dir: EditorDirectory, query: string): DefaultReactSuggestionItem[] {
  const q = norm(query.trim());
  const hit = (...s: (string | null | undefined)[]) => !q || s.some((x) => x && norm(x).includes(q));
  const insert = (kind: "user" | "page" | "date", id: string, label: string) => () =>
    editor.insertInlineContent([{ type: "mention", props: { kind, id, label, mid: crypto.randomUUID(), by: dir.me.id } } as never, " "]);

  const people = dir.people
    .filter((p) => hit(p.name, p.email))
    .slice(0, 6)
    .map((p) => ({ title: p.name, subtext: p.id === dir.me.id ? "You" : p.email, group: "People", icon: icons.person, onItemClick: insert("user", p.id, p.name) }));
  const pages = dir.pages
    .filter((p) => hit(p.title || "Untitled"))
    .slice(0, 6)
    .map((p) => ({ title: `${p.iconEmoji ? `${p.iconEmoji} ` : ""}${p.title || "Untitled"}`, group: "Pages", icon: icons.page, onItemClick: insert("page", p.id, p.title) }));
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(query.trim()) ? query.trim() : null;
  const dates = [
    ...(iso ? [{ title: dateLabel(iso), id: iso, words: "" }] : []),
    { title: "Today", id: todayISO(), words: "today now date" },
    { title: "Tomorrow", id: todayISO(1), words: "tomorrow date" },
    { title: "Pick a date…", id: "", words: "date pick calendar day" },
  ]
    .filter((d) => d.id === iso || hit(d.title, d.words))
    .map((d) => ({ title: d.title, subtext: d.id ? dateLabel(d.id) === d.title ? d.id : dateLabel(d.id) : "Opens a date picker", group: "Dates", icon: icons.date, onItemClick: insert("date", d.id, d.id) }));
  return [...people, ...pages, ...dates];
}

/* Turn into ------------------------------------------------------------------------------------------- */

/** BlockNote's text block types plus Callout, for the toolbar's block-type select and the drag-handle menu. */
export const turnIntoItems = (editor: PageEditor): BlockTypeSelectItem[] => [...blockTypeSelectItems(editor), { name: "Callout", type: "callout", icon: CalloutIcon }];

function TurnIntoItem() {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const portal = usePortalElement();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block || !Array.isArray(block.content)) return null;
  return (
    <Components.Generic.Menu.Root position="right" sub portalElement={portal}>
      <Components.Generic.Menu.Trigger sub>
        <Components.Generic.Menu.Item className="bn-menu-item" subTrigger>
          Turn into
        </Components.Generic.Menu.Item>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown sub className="bn-menu-dropdown">
        {turnIntoItems(editor).map((item) => {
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

const BLOCK_NAME: Record<string, string> = { image: "image", video: "video", audio: "audio", file: "file", table: "table", board: "board", embed: "embed", columnList: "columns", column: "column", divider: "divider" };

/**
 * Comment on this block (WS-8): blocks with text select it and open the floating composer; blocks without
 * (image, table, board, embed, columns, empty paragraphs) open the panel with a comment on the block itself.
 */
function CommentItem() {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  if (!Array.isArray(block.content) || block.content.length === 0) {
    const name = (block.props as { name?: string; url?: string } | undefined)?.name;
    const label = `this ${BLOCK_NAME[block.type] ?? "block"}${name ? ` “${name}”` : ""}`;
    return (
      <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => window.dispatchEvent(new CustomEvent(COMMENT_BLOCK_EVENT, { detail: { blockId: block.id, label } }))}>
        Comment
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
      Comment
    </Components.Generic.Menu.Item>
  );
}

export function PbsDragHandleMenu() {
  const Components = useComponentsContext()!;
  return (
    <Components.Generic.Menu.Dropdown className="bn-menu-dropdown bn-drag-handle-menu">
      <TurnIntoItem />
      <CommentItem />
      <BlockColorsItem>Colors</BlockColorsItem>
      <TableRowHeaderItem>Header row</TableRowHeaderItem>
      <TableColumnHeaderItem>Header column</TableColumnHeaderItem>
      <RemoveBlockItem>Delete</RemoveBlockItem>
    </Components.Generic.Menu.Dropdown>
  );
}

/* Open proofing (WS-18) ------------------------------------------------------------------------------- */

/** The proofing view for the selected upload: images and videos, and file blocks that hold a PDF. */
export function ProofButton() {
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
    <Components.FormattingToolbar.Button className="bn-button" label="Open proofing" mainTooltip="Open proofing" onClick={() => router.push(href)}>
      Open proofing
    </Components.FormattingToolbar.Button>
  );
}
