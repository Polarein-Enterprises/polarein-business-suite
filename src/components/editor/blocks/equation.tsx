"use client";

/*
 * Equations (4A): a block ("/equation", or "$$ " on an empty line) and inline ("$x^2$" as you type), set
 * with KaTeX (MIT). The LaTeX source is the node's plain text, edited in BlockNote's source popup
 * (SourceBlockWithPreview), so co-editing and undo work as for any text. Markdown export writes $$…$$
 * and $…$ (server/blocknote-worker.mjs has the server-side copy).
 */
import "katex/dist/katex.min.css";
import { createExtension } from "@blocknote/core";
import { SourceBlockWithPreviewExtension } from "@blocknote/core/extensions";
import { createReactBlockSpec, createReactInlineContentSpec, SourceBlockWithPreview, SourceInlineContentWithPreview, useExtension } from "@blocknote/react";
import katex from "katex";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

/** KaTeX HTML for a source, or its error. trust stays off, so the HTML is safe to inject. */
function tex(source: string, displayMode: boolean, unreadable: string): { html?: string; error?: string } {
  if (!source.trim()) return {};
  try {
    return { html: katex.renderToString(source, { displayMode, throwOnError: true }) };
  } catch (e) {
    return { error: e instanceof Error ? e.message.replace(/^KaTeX parse error: /, "") : unreadable };
  }
}

/** The preview, keeping the last one that rendered while the source has an error (SourceWithPreview's contract). */
function usePreview(source: string, displayMode: boolean) {
  const t = useTranslations("editor.equation");
  const last = useRef<string | undefined>(undefined);
  const { html, error } = tex(source, displayMode, t("unreadable"));
  if (html) last.current = html;
  if (!source.trim()) last.current = undefined;
  const shown = html ?? last.current;
  const Tag = displayMode ? "div" : "span";
  return { preview: shown ? <Tag className="pbs-equation" dangerouslySetInnerHTML={{ __html: shown }} /> : undefined, error };
}

/* Shortcuts: "$$ " on an empty line makes an equation block; "$…$" becomes an inline equation ---------- */

const INLINE = /(?:^|[^$\\])\$([^\s$](?:[^$]*[^\s$])?)$/;

const mathShortcuts = createExtension({
  key: "pbsMathShortcuts",
  inputRules: [{ find: /^\$\$\s$/, replace: () => ({ type: "equation", props: {} }) }],
  keyboardShortcuts: {
    $: ({ editor }) => {
      const { selection, schema } = editor.prosemirrorState;
      const before = selection.$from.nodeBefore;
      if (!selection.empty || selection.$from.parent.type.spec.code || !before?.isText || !schema.nodes.inlineEquation) return false;
      const m = INLINE.exec(before.text ?? "");
      if (!m) return false;
      const to = selection.from;
      editor.transact((tr) => tr.replaceWith(to - m[1].length - 1, to, schema.nodes.inlineEquation.create(null, schema.text(m[1]))));
      return true;
    },
  },
});

const text = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((t: { text?: string }) => t.text ?? "").join("") : "");

/* Block ----------------------------------------------------------------------------------------------- */

function EquationBlockView(props: { block: any; editor: any; contentRef: (node: HTMLElement | null) => void }) {
  const t = useTranslations("editor.equation");
  const source = text(props.block.content);
  const { preview, error } = usePreview(source, true);
  // A new, empty equation where the cursor is ("/equation", "$$ ") opens its source, so typing shows.
  const { store } = useExtension(SourceBlockWithPreviewExtension, { editor: props.editor });
  useEffect(() => {
    const { editor, block } = props;
    if (editor.isEditable && !text(block.content) && editor.getTextCursorPosition().block.id === block.id) store.setState((s) => ({ ...s, popupOpen: block.id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <SourceBlockWithPreview
      {...props}
      source={source}
      preview={preview}
      error={error}
      emptySourcePlaceholder={t("add")}
      sourcePlaceholder={t("blockHint")}
    />
  );
}

export const equationBlock = createReactBlockSpec(
  { type: "equation", propSchema: {}, content: "plain" },
  {
    meta: { code: true, hasPreview: true },
    render: (props) => <EquationBlockView {...props} />,
    toExternalHTML: ({ block }) => <p>{`$$${text(block.content)}$$`}</p>,
  },
  [mathShortcuts],
);

/* Inline ---------------------------------------------------------------------------------------------- */

function InlineEquationView(props: { inlineContent: { content: unknown }; editor: any; node: any; getPos: any; contentRef: (node: HTMLElement | null) => void }) {
  const t = useTranslations("editor.equation");
  const source = text(props.inlineContent.content);
  const { preview, error } = usePreview(source, false);
  return (
    <SourceInlineContentWithPreview
      editor={props.editor}
      node={props.node}
      getPos={props.getPos}
      contentRef={props.contentRef}
      source={source}
      preview={preview}
      error={error}
      emptySourcePlaceholder={t("inline")}
      sourcePlaceholder={t("inlineHint")}
    />
  );
}

export const inlineEquationSpec = createReactInlineContentSpec(
  { type: "inlineEquation", propSchema: {}, content: "plain" },
  {
    meta: { code: true, hasPreview: true },
    render: (props) => <InlineEquationView {...props} />,
    toExternalHTML: ({ inlineContent }) => <span>{`$${text(inlineContent.content)}$`}</span>,
  },
);
