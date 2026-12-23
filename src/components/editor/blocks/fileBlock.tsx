"use client";

/*
 * File block with a preview: BlockNote's own file block shows only the name. This one draws a PDF in a frame and
 * images, video and audio inline (the file route serves only those inline; see src/app/api/files/[id]/route.ts);
 * anything else keeps the name and icon. Same type and props as BlockNote's, so existing pages are unchanged.
 * The url is page content a co-editor controls: only our own file routes or https load in a tag, and only our own
 * files go in the PDF frame; a stored "javascript:" url shows nothing but the name.
 */
import { createFileBlockConfig, fileParse } from "@blocknote/core";
import { createReactBlockSpec, FileBlockWrapper } from "@blocknote/react";
import { useContext, useEffect } from "react";
import { MoveToDriveButton } from "@/components/drive/FileMoveMenu";
import { useGoogleConnected } from "@/components/drive/google-connected";
import { isOwnFileUrl, safeHref, safeMediaUrl } from "@/lib/safe-url";
import { driveSaved } from "@/lib/upload-client";
import { HostPageContext } from "../components/ComponentBlock";

// The PDF frame has no sandbox attribute on purpose: any sandbox flag (checked in Chromium) disables its PDF viewer.
// It is safe because only our own file route is framed, and that route serves inline only content-checked PDFs
// (application/pdf, nosniff), never HTML.
const kind = (name: string, url: string) => {
  const ext = /\.([a-z0-9]+)$/i.exec(name || url.split("?")[0])?.[1]?.toLowerCase() ?? "";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"].includes(ext)) return "image";
  if (["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "m4a", "aac", "flac"].includes(ext)) return "audio";
  return null;
};

export const ownFileId = (url: string) => (isOwnFileUrl(url) ? /^\/api\/files\/([0-9a-f-]{36})(?:\?|$)/i.exec(url.trim())?.[1] ?? null : null);

/** A file just saved to Drive (GW-3) becomes the Drive card on this same block, so its comments stay. */
function SwapToDrive({ fileId, swap }: { fileId: string | null; swap: (linkId: string, name: string) => void }) {
  useEffect(() => {
    const d = fileId ? driveSaved.get(fileId) : undefined;
    if (!d) return;
    driveSaved.delete(fileId!);
    swap(d.linkId, d.name);
  }, [fileId, swap]);
  return null;
}

/** "Move to Drive" only for people who connected Google; everyone else sees the file block exactly as before. */
function MoveToDriveIfConnected(props: Omit<Parameters<typeof MoveToDriveButton>[0], "pageId">) {
  const pageId = useContext(HostPageContext); // the picker starts at this page's folder
  return useGoogleConnected() ? <MoveToDriveButton {...props} pageId={pageId} /> : null;
}

export const fileBlock = createReactBlockSpec(createFileBlockConfig(), {
  render: (props) => {
    const { name } = props.block.props;
    const url = safeMediaUrl(props.block.props.url);
    const k = url ? kind(name, url) : null;
    // Nothing to preview must mean no children at all: BlockNote then shows the file's name and icon. (An array of
    // empty slots counts as a preview, and the block came out blank.)
    const preview =
      k === "pdf" && isOwnFileUrl(url) ? <iframe title={name || "PDF"} src={url} className="h-[480px] w-full rounded-sm border border-line bg-surface" contentEditable={false} />
      : k === "image" ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt={name} className="max-h-[480px] max-w-full rounded-sm" contentEditable={false} draggable={false} />
      : k === "video" ? <video src={url} controls className="max-h-[480px] max-w-full rounded-sm" contentEditable={false} />
      : k === "audio" ? <audio src={url} controls contentEditable={false} />
      : null;
    return (
      <>
        {props.editor.isEditable ? <SwapToDrive fileId={ownFileId(url ?? "")} swap={(linkId, n) => props.editor.updateBlock(props.block, { type: "drive_file", props: { linkId, name: n } } as never)} /> : null}
        <FileBlockWrapper {...props}>{preview}</FileBlockWrapper>
        {props.editor.isEditable && ownFileId(url ?? "") ? (
          <div contentEditable={false}>
            <MoveToDriveIfConnected
              fileId={ownFileId(url ?? "")!}
            />
          </div>
        ) : null}
      </>
    );
  },
  parse: fileParse(),
  toExternalHTML: ({ block }) => (safeHref(block.props.url) ? <a href={safeHref(block.props.url)}>{block.props.name || block.props.url}</a> : <p>Add file</p>),
});
