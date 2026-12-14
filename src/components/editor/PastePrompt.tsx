"use client";

/*
 * After a bare link is pasted (WS-14): a small menu under the block offering an embed for supported
 * sites, a bookmark card for the rest, or keeping the plain link. Esc or typing dismisses it.
 */
import { useEffect, useLayoutEffect, useState } from "react";
import { toEmbed } from "@/lib/embeds";
import type { PageEditor } from "./blocks";

export type Pasted = { url: string; blockId: string };

export function PastePrompt({ editor, pasted, onDone }: { editor: PageEditor; pasted: Pasted; onDone: () => void }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const embed = toEmbed(pasted.url);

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
    const embedBlock = { type: "embed" as const, props: { url: pasted.url } };
    // The block holds only the link: it becomes the embed. Otherwise the embed goes right after it.
    if (text === pasted.url || text === pasted.url.replace(/\/$/, "")) editor.replaceBlocks([block], [embedBlock]);
    else editor.insertBlocks([embedBlock], block, "after");
    onDone();
  };

  if (!pos) return null;
  return (
    <div role="menu" aria-label="Pasted link" className="pbs-paste-menu" style={{ top: pos.top, left: pos.left }}>
      <button type="button" role="menuitem" onClick={convert}>
        {embed ? `Embed ${embed.provider}` : "Create bookmark"}
      </button>
      <button type="button" role="menuitem" onClick={onDone}>
        Keep as link
      </button>
    </div>
  );
}
