"use client";

/*
 * After a bare link is pasted (WS-14): a small menu under the block offering an embed for supported
 * sites, a bookmark card for the rest, or keeping the plain link. Esc or typing dismisses it.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { thumbSrc, toEmbed, videoRef } from "@/lib/embeds";
import type { PageEditor } from "./blocks";
import { useVideoMeta } from "./VideoBlocks";
import { mentionLink } from "./blocks/linkMention"; // 4C

export type Pasted = { url: string; blockId: string };

export function PastePrompt({ editor, pasted, onDone }: { editor: PageEditor; pasted: Pasted; onDone: () => void }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const embed = toEmbed(pasted.url);
  const video = videoRef(pasted.url);
  const meta = useVideoMeta(video ? pasted.url : "", {}); // YouTube, Vimeo, Loom: thumbnail and title for the preview

  useLayoutEffect(() => {
    const el = document.querySelector(`.pbs-editor [data-node-type="blockContainer"][data-id="${CSS.escape(pasted.blockId)}"]`);
    const host = el?.closest(".bn-container");
    if (!el || !host) return onDone();
    const r = el.getBoundingClientRect(), h = host.getBoundingClientRect();
    setPos({ top: r.bottom - h.top + 4, left: r.left - h.left });
  }, [pasted, onDone]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onDone();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onDone]);

  const convert = () => {
    const block = editor.getBlock(pasted.blockId);
    if (!block) return onDone();
    const text = Array.isArray(block.content) ? block.content.map((c) => ("text" in c ? c.text : c.type === "link" ? c.content.map((t) => t.text).join("") : "")).join("").trim() : "";
    const embedBlock = { type: "embed" as const, props: video ? { url: pasted.url, ...meta } : { url: pasted.url } };
    // The block holds only the link: it becomes the embed. Otherwise the embed goes right after it.
    if (text === pasted.url || text === pasted.url.replace(/\/$/, "")) editor.replaceBlocks([block], [embedBlock]);
    else editor.insertBlocks([embedBlock], block, "after");
    onDone();
  };

  if (!pos) return null;
  return (
    <div role="menu" aria-label="Pasted link" className="pbs-paste-menu" style={{ top: pos.top, left: pos.left }}>
      {video ? (
        <button type="button" role="menuitem" onClick={convert} className="pbs-paste-video">
          <span className="pbs-paste-thumb">{thumbSrc(meta.thumb) ? <img src={thumbSrc(meta.thumb)} alt="" /> : null}</span>
          <span className="flex min-w-0 flex-col">
            <span>Embed video</span>
            <span className="truncate text-xs text-ink-3">{meta.title || video.provider}</span>
          </span>
        </button>
      ) : (
        <button type="button" role="menuitem" onClick={convert}>
          {embed ? `Embed ${embed.provider}` : "Create bookmark"}
        </button>
      )}
      <button type="button" role="menuitem" onClick={() => (mentionLink(editor, pasted), onDone())}>
        Mention
      </button>
      <button type="button" role="menuitem" onClick={onDone}>
        Keep as link
      </button>
    </div>
  );
}
