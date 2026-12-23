"use client";

/*
 * Link to page (4A): a block that opens another page, with its live icon and title from the editor's
 * directory. "/link to page" inserts it with a page search; "[[" opens the "@" picker to link a page inline.
 * `title` is the name at link time: the fallback for people who can't open the page, and for exports.
 */
import { createExtension } from "@blocknote/core";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { createReactBlockSpec } from "@blocknote/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useContext, useState } from "react";
import { DirectoryContext } from "../directory";
import { useLivePage } from "../live-page";

const linkShortcut = createExtension({
  key: "pbsLinkShortcut",
  keyboardShortcuts: {
    "[": ({ editor }) => {
      const { selection } = editor.prosemirrorState;
      const before = selection.$from.nodeBefore;
      if (!selection.empty || selection.$from.parent.type.spec.code || !before?.isText || !before.text?.endsWith("[")) return false;
      editor.transact((tr) => tr.delete(selection.from - 1, selection.from));
      editor.getExtension(SuggestionMenu)?.openSuggestionMenu("@", { deleteTriggerCharacter: true });
      return true;
    },
  },
});

function PagePicker({ onPick, disabled }: { onPick: (id: string, title: string) => void; disabled: boolean }) {
  const t = useTranslations("editor.linkToPage");
  const dir = useContext(DirectoryContext);
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const hits = (dir?.pages ?? []).filter((p) => !query || (p.title || "Untitled").toLowerCase().includes(query)).slice(0, 8);
  if (disabled) return <span className="pbs-link-to-page text-ink-3">{t("label")}</span>;
  return (
    <div className="pbs-page-picker" contentEditable={false}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("field")} />
      <ul role="listbox" aria-label={t("pages")}>
        {hits.map((p) => (
          <li key={p.id}>
            <button type="button" role="option" aria-selected={false} onClick={() => onPick(p.id, p.title)}>
              {p.iconEmoji ?? "📄"} {p.title || t("untitled")}
            </button>
          </li>
        ))}
        {hits.length === 0 ? <li className="text-ink-3">{t("noMatch")}</li> : null}
      </ul>
    </div>
  );
}

function LinkToPageView({ pageId, title, editable, onPick }: { pageId: string; title: string; editable: boolean; onPick: (id: string, title: string) => void }) {
  const t = useTranslations("editor.linkToPage");
  const page = useLivePage(pageId);
  if (!pageId && title) return <span className="pbs-link-to-page text-ink-3" contentEditable={false}>{title}</span>; // 7.6 AC-14: "Not shared with you" for a client
  if (!pageId) return <PagePicker onPick={onPick} disabled={!editable} />;
  if (!page) return <span className="pbs-link-to-page text-ink-3" contentEditable={false}>{page === null ? t("cantOpen") : "…"}</span>;
  return (
    <Link href={`/p/${pageId}`} className="pbs-link-to-page" contentEditable={false} draggable={false}>
      <span aria-hidden>{page.iconEmoji ?? "📄"}</span>
      <span>{page.title || t("untitled")}</span>
    </Link>
  );
}

export const linkToPageBlock = createReactBlockSpec(
  { type: "linkToPage", propSchema: { pageId: { default: "" }, title: { default: "" } }, content: "none" },
  {
    render: ({ block, editor }) => (
      <LinkToPageView pageId={block.props.pageId} title={block.props.title} editable={editor.isEditable} onPick={(pageId, title) => editor.updateBlock(block, { props: { pageId, title } })} />
    ),
    toExternalHTML: ({ block }) => (
      <p>
        <a href={`/p/${block.props.pageId}`}>{block.props.title || "Untitled"}</a>
      </p>
    ),
  },
  [linkShortcut],
);
