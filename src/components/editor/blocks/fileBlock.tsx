"use client";

/*
 * File block with a preview: BlockNote's own file block shows only the name. This one draws a PDF in a frame and
 * images, video and audio inline (the file route serves only those inline; see src/app/api/files/[id]/route.ts);
 * anything else keeps the name and icon. Same type and props as BlockNote's, so existing pages are unchanged.
 */
import { createFileBlockConfig, fileParse } from "@blocknote/core";
import { createReactBlockSpec, FileBlockWrapper } from "@blocknote/react";

const kind = (name: string, url: string) => {
  const ext = /\.([a-z0-9]+)$/i.exec(name || url.split("?")[0])?.[1]?.toLowerCase() ?? "";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"].includes(ext)) return "image";
  if (["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "ogg", "m4a", "aac", "flac"].includes(ext)) return "audio";
  return null;
};

export const fileBlock = createReactBlockSpec(createFileBlockConfig(), {
  render: (props) => {
    const { url, name } = props.block.props;
    const k = url ? kind(name, url) : null;
    return (
      <FileBlockWrapper {...props}>
        {k === "pdf" ? <iframe title={name || "PDF"} src={url} className="h-[480px] w-full rounded-sm border border-line bg-surface" contentEditable={false} /> : null}
        {k === "image" ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt={name} className="max-h-[480px] max-w-full rounded-sm" contentEditable={false} draggable={false} /> : null}
        {k === "video" ? <video src={url} controls className="max-h-[480px] max-w-full rounded-sm" contentEditable={false} /> : null}
        {k === "audio" ? <audio src={url} controls contentEditable={false} /> : null}
      </FileBlockWrapper>
    );
  },
  parse: fileParse(),
  toExternalHTML: ({ block }) => (block.props.url ? <a href={block.props.url}>{block.props.name || block.props.url}</a> : <p>Add file</p>),
});
