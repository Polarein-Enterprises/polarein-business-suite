"use client";

/*
 * After a bare link is pasted (WS-14): a small menu under the block offering an embed for supported
 * sites, a bookmark card for the rest, or keeping the plain link. Esc or typing dismisses it.
 */
import { useTranslations } from "next-intl";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { parseGoogleUrl } from "@/lib/drive";
import { linkDriveFile } from "@/server/drive-actions";
import { HostPageContext } from "./components/ComponentBlock";
import { thumbSrc, toEmbed, videoRef } from "@/lib/embeds";
import type { PageEditor } from "./blocks";
import { useVideoMeta } from "./VideoBlocks";
import { mentionLink } from "./blocks/linkMention"; // 4C

export type Pasted = { url: string; blockId: string };

export function PastePrompt({ editor, pasted, onDone }: { editor: PageEditor; pasted: Pasted; onDone: () => void }) {
  const t = useTranslations("editor.paste");
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const embed = toEmbed(pasted.url);
  const pageId = useContext(HostPageContext);
  const google = parseGoogleUrl(pasted.url); // 7.5: a Docs, Sheets, Slides, Forms or Drive file address (never a network call)
  const [driveError, setDriveError] = useState<string | null>(null);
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

  const linkDrive = async () => {
    const block = editor.getBlock(pasted.blockId);
    if (!block || !google || !pageId) return onDone();
    const r = await linkDriveFile({ pageId, driveFileId: google.id });
    if (!r.ok) return setDriveError(r.error);
    const props = { linkId: r.data.linkId, name: r.data.card.name };
    const driveBlock = google.kind === "folder" ? { type: "drive_folder" as const, props } : { type: "drive_file" as const, props };
    const text = Array.isArray(block.content) ? block.content.map((c) => ("text" in c ? c.text : c.type === "link" ? c.content.map((t) => t.text).join("") : "")).join("").trim() : "";
    if (text === pasted.url) editor.replaceBlocks([block], [driveBlock]);
    else editor.insertBlocks([driveBlock], block, "after");
    onDone();
  };

  if (!pos) return null;
  return (
    <div role="menu" aria-label={t("label")} className="pbs-paste-menu" style={{ top: pos.top, left: pos.left }}>
      {video ? (
        <button type="button" role="menuitem" onClick={convert} className="pbs-paste-video">
          <span className="pbs-paste-thumb">{thumbSrc(meta.thumb) ? <img src={thumbSrc(meta.thumb)} alt="" /> : null}</span>
          <span className="flex min-w-0 flex-col">
            <span>{t("embedVideo")}</span>
            <span className="truncate text-xs text-ink-3">{meta.title || video.provider}</span>
          </span>
        </button>
      ) : (
        <button type="button" role="menuitem" onClick={convert}>
          {embed ? t("embed", { provider: embed.provider }) : t("bookmark")}
        </button>
      )}
      {google && pageId ? (
        <button type="button" role="menuitem" onClick={() => void linkDrive()}>
          {driveError ?? (google.kind === "folder" ? t("linkFolder") : t("linkFile"))}
        </button>
      ) : null}
      <button type="button" role="menuitem" onClick={() => (mentionLink(editor, pasted), onDone())}>
        {t("mention")}
      </button>
      <button type="button" role="menuitem" onClick={onDone}>
        {t("keep")}
      </button>
    </div>
  );
}
