"use client";

/*
 * PBS's own blocks and inline content for the page editor (WS-4, WS-7, WS-14), next to BlockNote's
 * defaults. All MIT/MPL code: columns are BlockNote core layout blocks, not @blocknote/xl-multi-column.
 */
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from "@blocknote/core";
import { createReactBlockSpec, createReactInlineContentSpec } from "@blocknote/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useContext, useEffect, useRef, useState } from "react";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate, type UserLocale } from "@/lib/format";
import { IconPicker } from "@/components/ui/IconPicker";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { isAllowedEmbedSrc, toEmbed, videoRef } from "@/lib/embeds";
import { DirectoryContext } from "./directory";
import { useLivePage } from "./live-page";
import { boardBlock } from "../page/Board";
import { componentBlock } from "./components/ComponentBlock";
import { playProps, VideoEmbed, videoBlock } from "./VideoBlocks";
import { codeBlockOptions, syntaxHighlighter } from "@blocknote/code-block";
import { createCodeBlockSpec } from "@blocknote/core";
import { columnBlock, columnListBlock } from "./columns";
import { breadcrumbBlock } from "./blocks/breadcrumb";
import { meetingListBlock } from "./blocks/meetingList";
import { equationBlock, inlineEquationSpec } from "./blocks/equation";
import { linkToPageBlock } from "./blocks/linkToPage";
import { meetingLinkBlock } from "./blocks/meetingLink";
import { driveFileBlock } from "./blocks/driveFile";
import { driveFolderBlock } from "./blocks/driveFolder";
import { fileBlock } from "./blocks/fileBlock";
import { linkMentionSpec } from "./blocks/linkMention"; // 4C
import { reminderSpec } from "./blocks/reminder"; // 4C
import { buttonBlock } from "./blocks/button"; // 4B
import { syncedBlock } from "./blocks/synced"; // 4B
import { calcBlock } from "./calc/CalcBlock";
import { graphBlock } from "./calc/GraphBlock";
import { inlineTableBlock, linkedViewBlock } from "./blocks/tableBlock"; // 4B

import { reckonBlock } from "@/modules/reckon/ReckonBlock"; // Reckon: src/modules/reckon/README.md

export { DirectoryContext };

/* Callout ------------------------------------------------------------------------------------------- */

function CalloutIcon({ emoji, url, onChange }: { emoji: string; url: string; onChange: (v: { emoji?: string | null; url?: string | null }) => void }) {
  const t = useTranslations("editor.callout");
  return (
    <IconPicker
      value={{ emoji: emoji || null, url: url || null }}
      onChange={onChange}
      trigger={
        <button type="button" contentEditable={false} aria-label={t("changeIcon")} className="pbs-callout-icon">
          <TeamspaceIcon emoji={emoji} url={url} size={18} fallback={<span className="pbs-callout-dot" />} />
        </button>
      }
    />
  );
}

export const calloutBlock = createReactBlockSpec(
  // Icon: an emoji, a monochrome "icon:<name>" glyph (the default) or an uploaded image, as for teamspaces.
  { type: "callout", propSchema: { icon: { default: "icon:bulb" }, iconUrl: { default: "" } }, content: "inline" },
  {
    render: ({ block, editor, contentRef }) => (
      <div className="pbs-callout">
        <CalloutIcon emoji={block.props.icon} url={block.props.iconUrl} onChange={(v) => editor.updateBlock(block, { props: { icon: v.emoji ?? "", iconUrl: v.url ?? "" } })} />
        <div ref={contentRef} className="pbs-callout-text" />
      </div>
    ),
    toExternalHTML: ({ contentRef }) => (
      <blockquote data-callout>
        <span ref={contentRef} />
      </blockquote>
    ),
  },
);

/* Columns live in ./columns.tsx (4A); re-exported here for older imports. */
export { columnBlock, columnListBlock } from "./columns";

/* Embed and bookmark --------------------------------------------------------------------------------- */

type Card = { title: string; description: string; icon: string };

function EmbedView({ url, card, onUrl, onCard }: { url: string; card: Card; onUrl: (url: string) => void; onCard: (c: Card) => void }) {
  const t = useTranslations("editor.embed");
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const embed = url ? toEmbed(url) : null;
  const fetched = useRef(false);

  useEffect(() => {
    if (!url || embed || card.title || fetched.current) return;
    fetched.current = true;
    fetch(`/api/unfurl?url=${encodeURIComponent(url)}`)
      .then((r) => r.json())
      .then((d: Partial<Card> & { error?: string }) => (d.error ? setError(d.error) : onCard({ title: d.title || url, description: d.description ?? "", icon: d.icon ?? "" })))
      .catch(() => setError(t("previewFailed")));
  }, [url, embed, card.title, onCard]);

  if (!url)
    return (
      <form
        className="pbs-embed-empty"
        contentEditable={false}
        onSubmit={(e) => {
          e.preventDefault();
          const v = draft.trim();
          if (!/^https?:\/\//i.test(v)) return setError(t("needLink"));
          onUrl(v);
        }}
      >
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t("placeholder")} aria-label={t("field")} />
        <button type="submit">{t("submit")}</button>
        {error ? <p role="alert">{error}</p> : null}
      </form>
    );

  if (embed && isAllowedEmbedSrc(embed.src))
    return (
      <div className="pbs-embed" contentEditable={false}>
        <iframe
          src={embed.src}
          title={t("frameTitle", { provider: embed.provider })}
          style={embed.height === "video" ? { aspectRatio: "16 / 9" } : { height: embed.height }}
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation allow-forms"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          loading="lazy"
        />
        <a href={url} target="_blank" rel="noopener noreferrer" className="pbs-embed-source">
          {t("openOriginal", { provider: embed.provider })}
        </a>
      </div>
    );

  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {}
  return (
    <a className="pbs-bookmark" href={url} target="_blank" rel="noopener noreferrer" contentEditable={false}>
      <span className="pbs-bookmark-title">{card.title || (error ? url : t("loading"))}</span>
      {card.description ? <span className="pbs-bookmark-desc">{card.description}</span> : null}
      <span className="pbs-bookmark-url">
        {/^https:\/\//.test(card.icon) ? <img src={card.icon} alt="" width={14} height={14} referrerPolicy="no-referrer" /> : null}
        {host}
      </span>
    </a>
  );
}

export const embedBlock = createReactBlockSpec(
  // thumb, duration and the play options are for YouTube, Vimeo and Loom links (VideoBlocks.tsx).
  { type: "embed", propSchema: { url: { default: "" }, title: { default: "" }, description: { default: "" }, icon: { default: "" }, thumb: { default: "" }, duration: { default: 0 }, ...playProps }, content: "none" },
  {
    render: ({ block, editor }) =>
      videoRef(block.props.url) ? (
        <VideoEmbed block={block} editor={editor} />
      ) : (
      <EmbedView
        url={block.props.url}
        card={block.props}
        onUrl={(url) => editor.updateBlock(block, { props: { url, title: "", description: "", icon: "", thumb: "", duration: 0 } })}
        onCard={(c) => editor.updateBlock(block.id, { props: c })}
      />
      ),
    toExternalHTML: ({ block }) => <a href={block.props.url}>{block.props.title || block.props.url}</a>,
  },
);

/* Mentions: people, pages and dates ------------------------------------------------------------------ */

export const todayISO = (offsetDays = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** `t` is the "editor" area. Without `t` and `loc` it is English in the browser's locale: what copy and export write (the mention's toExternalHTML). */
export function dateLabel(iso: string, t?: ReturnType<typeof useTranslations>, loc?: UserLocale) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return t ? t("mention.pickDate") : "Pick a date";
  if (iso === todayISO()) return t ? t("mention.today") : "Today";
  if (iso === todayISO(1)) return t ? t("mention.tomorrow") : "Tomorrow";
  if (iso === todayISO(-1)) return t ? t("mention.yesterday") : "Yesterday";
  const [y, m, d] = iso.split("-").map(Number);
  const shape = { month: "short", day: "numeric", year: y === new Date().getFullYear() ? undefined : "numeric" } as const;
  return loc ? formatDate(iso, loc, browserToday(), shape) : new Date(y, m - 1, d).toLocaleDateString(undefined, shape);
}

function DateChip({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  const t = useTranslations("editor");
  const loc = useUserLocale();
  const input = useRef<HTMLInputElement>(null);
  const open = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus();
    }
  };
  useEffect(() => {
    if (!value) open(); // "Pick a date…" from the @ menu
  }, [value]);
  return (
    <span className="pbs-mention" data-kind="date" contentEditable={false}>
      <button type="button" onClick={open}>
        @{dateLabel(value, t, loc)}
      </button>
      <input ref={input} type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} tabIndex={-1} aria-label={t("mention.date")} className="pbs-mention-date" />
    </span>
  );
}

function PageChip({ id, label }: { id: string; label: string }) {
  const t = useTranslations("editor.mention");
  const page = useLivePage(id);
  // 7.6 AC-14: a page a client can't open arrives with no id and no title ("Not shared with you"): a grey chip, nothing to open.
  if (!id) return <span className="pbs-mention opacity-60" data-kind="page" contentEditable={false}>{label || t("notShared")}</span>;
  if (!page) return <span className="pbs-mention opacity-60" data-kind="page" contentEditable={false}>{page === null ? t("cantOpen") : "…"}</span>;
  return (
    <Link href={`/p/${id}`} className="pbs-mention" data-kind="page" contentEditable={false} draggable={false}>
      {page.iconEmoji ?? "📄"} {page.title || t("untitled")}
    </Link>
  );
}

function PersonChip({ id, label }: { id: string; label: string }) {
  const dir = useContext(DirectoryContext);
  return (
    <span className="pbs-mention" data-kind="user">
      @{dir?.people.find((p) => p.id === id)?.name ?? label}
    </span>
  );
}

export const mentionSpec = createReactInlineContentSpec(
  {
    type: "mention",
    propSchema: { kind: { default: "user", values: ["user", "page", "date"] as const }, id: { default: "" }, label: { default: "" }, mid: { default: "" }, by: { default: "" } },
    content: "none",
  },
  {
    render: ({ inlineContent: { props }, updateInlineContent }) =>
      props.kind === "date" ? (
        <DateChip value={props.id} onChange={(id) => updateInlineContent({ type: "mention", props: { ...props, id, label: id } })} />
      ) : props.kind === "page" ? (
        <PageChip id={props.id} label={props.label} />
      ) : (
        <PersonChip id={props.id} label={props.label} />
      ),
    toExternalHTML: ({ inlineContent: { props } }) => <span>@{props.kind === "date" ? dateLabel(props.id) : props.label}</span>,
  },
);

/* Schemas -------------------------------------------------------------------------------------------- */

export const pageSchema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    file: fileBlock(),
    video: videoBlock(),
    board: boardBlock(),
    callout: calloutBlock(),
    columnList: columnListBlock(),
    column: columnBlock(),
    embed: embedBlock(),
    component: componentBlock(),
    // 4A: code with a language picker and Shiki highlighting (@blocknote/code-block, MPL-2.0), equations, breadcrumb, link to page.
    codeBlock: { ...codeBlockSpec(), extensions: [syntaxHighlighter] },
    equation: equationBlock(),
    breadcrumb: breadcrumbBlock(),
    meeting_list: meetingListBlock(),
    linkToPage: linkToPageBlock(),
    meetingLink: meetingLinkBlock(),
    drive_file: driveFileBlock(), // 7.5: a linked Google Drive file
    drive_folder: driveFolderBlock(), // 7.5: a live Google Drive folder
    // 4B: synced blocks, interactive buttons, inline tables and linked database views.
    synced: syncedBlock(),
    button: buttonBlock(),
    inlineTable: inlineTableBlock(),
    linkedView: linkedViewBlock(),
    // Page calculations and graphs (src/lib/calc): named values that chain, and plots of them.
    calc: calcBlock(),
    graph: graphBlock(),
    reckon: reckonBlock(), // Reckon: src/modules/reckon/README.md
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention: mentionSpec, inlineEquation: inlineEquationSpec, reminder: reminderSpec, linkMention: linkMentionSpec },
});
export type PageEditor = typeof pageSchema.BlockNoteEditor;

/** Comment bodies: text with mentions, images and files (attachments). */
export const commentSchema = BlockNoteSchema.create({
  blockSpecs: { paragraph: defaultBlockSpecs.paragraph, image: defaultBlockSpecs.image, file: defaultBlockSpecs.file },
  inlineContentSpecs: { ...defaultInlineContentSpecs, mention: mentionSpec },
  styleSpecs: defaultStyleSpecs,
});

/**
 * Code block whose picker accepts only canonical language ids; a block saved or imported with an alias ("ts", "js", "py")
 * would throw "Language ts is not supported" and take the whole page down, so the alias is mapped (unknown ids fall back to text).
 */
function codeBlockSpec() {
  const langs = codeBlockOptions.supportedLanguages as Record<string, { aliases?: string[] }>;
  const canonical = (id: string) => (id in langs ? id : Object.keys(langs).find((k) => langs[k].aliases?.includes(id)) ?? "text");
  type Fn = (this: unknown, b: { props: { language: string } }, ...rest: unknown[]) => unknown;
  const spec = createCodeBlockSpec({ ...codeBlockOptions, defaultLanguage: "text" }) as unknown as { implementation: { render: Fn; toExternalHTML?: Fn } };
  // BlockNote calls these with `this` bound (blockContentDOMAttributes etc.), so wrap with regular functions and forward `this`.
  const wrap = (f: Fn): Fn => function (this: unknown, b, ...rest) { return f.call(this, { ...b, props: { ...b.props, language: canonical(b.props.language) } }, ...rest); };
  const { render, toExternalHTML } = spec.implementation;
  return { ...spec, implementation: { ...spec.implementation, render: wrap(render), ...(toExternalHTML && { toExternalHTML: wrap(toExternalHTML) }) } } as unknown as ReturnType<typeof createCodeBlockSpec>;
}
