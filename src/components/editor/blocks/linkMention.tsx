"use client";

/*
 * 4C link mentions: a pasted URL shown as an inline chip with the site's favicon and page title, read once
 * through /api/unfurl (src/server/unfurl.ts, SSRF-guarded) and kept in the chip's props. Offered by the
 * paste menu (PastePrompt.tsx ▸ "Mention").
 */
import { createReactInlineContentSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import type { PageEditor } from "../blocks";
import { useLivePage } from "../live-page";

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function LinkChip({ url, title, icon, onCard }: { url: string; title: string; icon: string; onCard: (c: { title: string; icon: string }) => void }) {
  useEffect(() => {
    if (title || !/^https?:\/\//i.test(url)) return;
    let live = true;
    fetch(`/api/unfurl?url=${encodeURIComponent(url)}`)
      .then((r) => r.json())
      .then((d: { title?: string; icon?: string; error?: string }) => live && onCard({ title: d.title || hostOf(url), icon: d.icon ?? "" }))
      .catch(() => live && onCard({ title: hostOf(url), icon: "" }));
    return () => {
      live = false;
    };
    // onCard is a fresh closure each render: fetch once per link
  }, [url, title]);
  // A link to a page of ours says only what I may see of it now.
  const own = /^https?:\/\/[^/]+\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(url)?.[1];
  const sameSite = Boolean(own) && typeof window !== "undefined" && url.startsWith(`${window.location.origin}/`);
  const page = useLivePage(sameSite ? own! : "");
  const t = useTranslations("editor.mention");
  if (sameSite) title = page ? page.title || t("untitled") : page === null ? t("cantOpen") : "…";
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="pbs-mention" data-kind="link" contentEditable={false} draggable={false} title={url}>
      {/^https:\/\//.test(icon) ? <img src={icon} alt="" width={14} height={14} referrerPolicy="no-referrer" className="self-center" /> : null}
      {title || hostOf(url)}
    </a>
  );
}

export const linkMentionSpec = createReactInlineContentSpec(
  { type: "linkMention", propSchema: { url: { default: "" }, title: { default: "" }, icon: { default: "" } }, content: "none" },
  {
    render: ({ inlineContent: { props }, updateInlineContent }) => (
      <LinkChip url={props.url} title={props.title} icon={props.icon} onCard={(c) => updateInlineContent({ type: "linkMention", props: { ...props, ...c } })} />
    ),
    toExternalHTML: ({ inlineContent: { props } }) => <a href={props.url}>{props.title || props.url}</a>,
  },
);

type Inline = { type: string; text?: string; href?: string; styles?: Record<string, unknown>; content?: Inline[] };

/** Turns the pasted link (its last occurrence in the block, linked or plain text) into a link mention chip. */
export function mentionLink(editor: PageEditor, pasted: { url: string; blockId: string }) {
  const block = editor.getBlock(pasted.blockId);
  if (!block || !Array.isArray(block.content)) return;
  const chip = { type: "linkMention", props: { url: pasted.url, title: "", icon: "" } };
  const content = [...(block.content as unknown as Inline[])];
  for (let i = content.length - 1; i >= 0; i--) {
    const c = content[i];
    if (c.type === "link" && (c.href === pasted.url || c.href === pasted.url.replace(/\/$/, ""))) {
      content.splice(i, 1, chip as never);
      break;
    }
    const at = c.type === "text" && c.text ? c.text.lastIndexOf(pasted.url) : -1;
    if (at >= 0) {
      const before = { ...c, text: c.text!.slice(0, at) };
      const after = { ...c, text: c.text!.slice(at + pasted.url.length) };
      content.splice(i, 1, ...[before, chip as never, after].filter((x) => x.type !== "text" || x.text));
      break;
    }
  }
  editor.updateBlock(block, { content: content as never });
}
