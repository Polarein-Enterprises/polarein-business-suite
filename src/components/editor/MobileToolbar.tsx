"use client";

/*
 * The phone editing toolbar: on a touch screen (coarse pointer) the page editor shows one bar at the bottom while it
 * has focus, so blocks can be added, turned into another type, formatted, moved and deleted without a hardware
 * keyboard. Every button calls what the desktop UI already calls (BlockNote's toolbar buttons and editor API, the
 * "/" and "@" lists, the block menu); nothing is reimplemented here.
 *
 * Position: BlockNote's own mechanism. `useVirtualKeyboard` publishes the visual viewport as `--bn-vv-*` on <html>
 * and `.bn-mobile-formatting-toolbar` pins the bar to the bottom of that rectangle: the bottom of the screen (plus
 * the safe area) with no keyboard, the top of the keyboard with one. BlockNote's MobileFormattingToolbarController
 * only renders while it detects a keyboard, so this bar replaces it and shows on focus instead.
 * Known limits, none of which is fought here:
 *  - iOS does not resize the layout viewport for the keyboard, so everything rides on VisualViewport;
 *  - VisualViewport events arrive a few frames late: the bar trails the keyboard while it slides and while the page
 *    rubber-bands;
 *  - iOS keeps its own accessory bar (arrows, Done) above the keyboard; this bar sits above that;
 *  - floating and split keyboards (iPad) do not change the visual viewport, so the bar stays at the screen bottom.
 */
import { CommentsExtension } from "@blocknote/core/comments";
import { SuggestionMenu } from "@blocknote/core/extensions";
import {
  BlockTypeSelect,
  ColorStyleButton,
  CreateLinkButton,
  FileCaptionButton,
  FileDeleteButton,
  FileDownloadButton,
  FilePreviewButton,
  FileRenameButton,
  FileReplaceButton,
  RenderInPortalElement,
  TableCellMergeButton,
  UIModeContext,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorFocus,
  useEditorState,
  useVirtualKeyboard,
} from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { IconChevronDown, IconChevronUp, IconComments, IconCopy, IconMore, IconPlus, IconTrash, IconUndo } from "@/components/ui/icons";
import { inlineText } from "@/lib/select-all";
import type { PageEditor } from "./blocks";
import { COMMENT_BLOCK_EVENT } from "./CommentsButton";
import { duplicateBlocks, openBlockMenu, ProofButton, slashItems, turnIntoItems } from "./menus";

const COARSE = "(pointer: coarse)";
const onCoarse = (cb: () => void) => {
  const m = window.matchMedia(COARSE);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};
/** A touch screen is the main pointer (phones, tablets). A laptop with a touch screen and a trackpad is not. */
export const useCoarsePointer = () => useSyncExternalStore(onCoarse, () => window.matchMedia(COARSE).matches, () => false);

const Svg = ({ children }: { children: ReactNode }) => (
  <svg width={20} height={20} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
const ALIGN_ICON: Record<string, string> = { left: "M3.5 5h13M3.5 10h8M3.5 15h11", center: "M3.5 5h13M6 10h8M4.5 15h11", right: "M3.5 5h13M8.5 10h8M5.5 15h11" };
const NEXT_ALIGN: Record<string, string> = { left: "center", center: "right", right: "left" };

/** `panel`: this editor owns the page's comments panel, so a block without selected text can be commented on. */
export function MobileToolbar({ panel }: { panel: boolean }) {
  useVirtualKeyboard(); // publishes --bn-vv-*; mounted with the editor so the bar is placed on its first frame
  const coarse = useCoarsePointer();
  const focused = useEditorFocus({ includeEditorUI: true });
  if (!coarse || !focused) return null;
  return (
    <RenderInPortalElement target={document.body}>
      <UIModeContext.Provider value="mobile">
        <Bar panel={panel} />
      </UIModeContext.Provider>
    </RenderInPortalElement>
  );
}

function Bar({ panel }: { panel: boolean }) {
  const t = useTranslations("editor");
  const tc = useTranslations("labels.component");
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor<any, any, any>() as PageEditor;
  const picked = () => editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
  const s = useEditorState({
    editor,
    selector: ({ editor }) => {
      const blocks = editor.getSelection()?.blocks ?? [editor.getTextCursorPosition().block];
      const doc = editor.document;
      const styles = editor.getActiveStyles() as Record<string, unknown>;
      return {
        text: blocks.some((b) => b.content !== undefined), // BlockNote's own test for its style buttons
        bold: !!styles.bold,
        italic: !!styles.italic,
        underline: !!styles.underline,
        strike: !!styles.strike,
        selection: !editor.prosemirrorState.selection.empty,
        align: (blocks[0].props as { textAlignment?: string }).textAlignment,
        nest: editor.canNestBlock(),
        unnest: editor.canUnnestBlock(),
        first: doc[0]?.id === blocks[0].id,
        last: doc[doc.length - 1]?.id === blocks[blocks.length - 1].id,
      };
    },
  });
  const turnInto = useMemo(() => turnIntoItems(editor, t), [editor, t]);
  const image = useMemo(() => slashItems(editor, {}, t, tc).find((i) => (i as { key?: string }).key === "image"), [editor, t, tc]);

  const Btn = ({ label, icon, on, off, onClick }: { label: string; icon: ReactNode; on?: boolean; off?: boolean; onClick: () => void }) => (
    <Components.FormattingToolbar.Button className="bn-button" label={label} icon={icon} isSelected={on} isDisabled={off} onClick={onClick} />
  );
  /** A BlockNote control that renders nothing when it does not apply: its disabled twin shows then (globals.css). */
  const slot = (label: string, icon: ReactNode, control: ReactNode) => (
    <>
      <span className="pbs-mt-slot">{control}</span>
      <Btn label={label} icon={icon} off onClick={() => {}} />
    </>
  );
  const open = (trigger: "/" | "@") => {
    editor.focus();
    editor.getExtension(SuggestionMenu)?.openSuggestionMenu(trigger);
  };
  const style = (name: "bold" | "italic" | "underline" | "strike") => editor.toggleStyles({ [name]: true } as never);
  const comment = () => {
    if (s.selection) return void editor.getExtension(CommentsExtension)?.startPendingComment();
    const block = editor.getTextCursorPosition().block;
    const text = (inlineText(block.content) ?? "").trim();
    window.dispatchEvent(new CustomEvent(COMMENT_BLOCK_EVENT, { detail: { blockId: block.id, label: text ? `“${text.slice(0, 60)}”` : `this ${block.type}` } }));
  };
  const align = () => {
    const next = NEXT_ALIGN[s.align ?? "left"] ?? "left";
    for (const b of picked()) if ("textAlignment" in (b.props as object)) editor.updateBlock(b, { props: { textAlignment: next } } as never);
  };

  return (
    <div className="bn-mobile-formatting-toolbar pbs-mobile-toolbar" role="toolbar" aria-label={t("toolbar.label")}>
      <Btn label={t("toolbar.add")} icon={<IconPlus size={20} />} onClick={() => open("/")} />
      <div className="pbs-mobile-toolbar-scroll pbs-scroll-fade">
        {slot(t("toolbar.turnInto"), <Svg><path d="M4 7.5h9.5a3 3 0 0 1 0 6H12M6.5 5 4 7.5 6.5 10M9 13.5H4" /></Svg>, <BlockTypeSelect items={turnInto} />)}
        <Btn label={t("toolbar.mention")} icon={<span aria-hidden>@</span>} onClick={() => open("@")} />
        <Btn label={t("toolbar.comment")} icon={<IconComments size={20} />} off={!panel && !s.selection} onClick={comment} />
        <Btn label={t("toolbar.image")} icon={<Svg><rect x="3" y="4" width="14" height="12" rx="1.5" /><circle cx="7.2" cy="8" r="1.2" /><path d="m3.4 14 4-3.6 3 2.6 2.4-2 3.8 3.2" /></Svg>} off={!image} onClick={() => image?.onItemClick()} />
        <Btn label={t("toolbar.bold")} icon={<b aria-hidden>B</b>} on={s.bold} off={!s.text} onClick={() => style("bold")} />
        <Btn label={t("toolbar.italic")} icon={<i aria-hidden className="font-serif">I</i>} on={s.italic} off={!s.text} onClick={() => style("italic")} />
        <Btn label={t("toolbar.underline")} icon={<u aria-hidden>U</u>} on={s.underline} off={!s.text} onClick={() => style("underline")} />
        <Btn label={t("toolbar.strike")} icon={<s aria-hidden>S</s>} on={s.strike} off={!s.text} onClick={() => style("strike")} />
        {slot(t("toolbar.link"), <Svg><path d="M8.6 11.4a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9M11.4 8.6a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" /></Svg>, <CreateLinkButton />)}
        {slot(t("toolbar.colors"), <span aria-hidden>A</span>, <ColorStyleButton />)}
        <Btn label={t("toolbar.align")} icon={<Svg><path d={ALIGN_ICON[s.align ?? "left"] ?? ALIGN_ICON.left} /></Svg>} off={!s.align} onClick={align} />
        <Btn label={t("toolbar.outdent")} icon={<Svg><path d="M9 5h7.5M9 10h7.5M3.5 15h13M6 7.2 3.5 9.5 6 11.8" /></Svg>} off={!s.unnest} onClick={() => editor.unnestBlock()} />
        <Btn label={t("toolbar.indent")} icon={<Svg><path d="M9 5h7.5M9 10h7.5M3.5 15h13M3.5 7.2 6 9.5l-2.5 2.3" /></Svg>} off={!s.nest} onClick={() => editor.nestBlock()} />
        <Btn label={t("toolbar.moveUp")} icon={<IconChevronUp size={20} />} off={s.first} onClick={() => editor.moveBlocksUp()} />
        <Btn label={t("toolbar.moveDown")} icon={<IconChevronDown size={20} />} off={s.last} onClick={() => editor.moveBlocksDown()} />
        <Btn label={t("toolbar.duplicate")} icon={<IconCopy size={20} />} onClick={() => duplicateBlocks(editor)} />
        <Btn label={t("toolbar.delete")} icon={<IconTrash size={20} />} onClick={() => editor.removeBlocks(picked())} />
        <Btn label={t("toolbar.undo")} icon={<IconUndo size={20} />} onClick={() => editor.undo()} />
        <Btn label={t("toolbar.blockMenu")} icon={<IconMore size={20} />} onClick={() => openBlockMenu(editor)} />
        {/* The rest of the desktop selection toolbar, which touch screens no longer get: each shows only for the block it applies to. */}
        <TableCellMergeButton />
        <FileCaptionButton />
        <FileReplaceButton />
        <FileRenameButton />
        <FileDeleteButton />
        <FileDownloadButton />
        <FilePreviewButton />
        <ProofButton />
      </div>
      <Btn
        label={t("toolbar.hide")}
        icon={<Svg><rect x="2.8" y="3.6" width="14.4" height="9" rx="1.5" /><path d="M6 6.8h.01M9 6.8h.01M12 6.8h.01M14.6 6.8h.01M7 9.6h6M7.6 15l2.4 2 2.4-2" /></Svg>}
        onClick={() => (document.activeElement as HTMLElement | null)?.blur()}
      />
    </div>
  );
}
