"use client";

/*
 * Drive file block (7.5 GW-6/GW-7): a card for one Google Drive file. The page stores only the link id and the name it had when
 * linked (the name is the fallback for exports and for people who can't open it); what each viewer sees is decided per viewer by
 * the server (DriveCardView). Open in Google and Copy link are on the card; Change file is here.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useContext, useState } from "react";
import { DriveAddPicker, DriveCardView, DriveImage, DrivePreviewView, useDriveCard } from "@/components/drive/DriveCards";
import { CopyToAppButton } from "@/components/drive/FileMoveMenu";
import { Button } from "@/components/ui/Button";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import type { DriveDisplay } from "@/lib/drive";
import { HostPageContext } from "../components/ComponentBlock";

type Props = { linkId: string; editable: boolean; display: DriveDisplay; height: number; onCopied: (fileId: string, name: string, exported: boolean) => void; onLink: (l: { linkId: string; card: { name: string } }) => void; onDisplay: (d: DriveDisplay) => void; onHeight: (h: number) => void };

/** The card, or (when asked, and only for a viewer whose card is open) a live preview or the image itself. */
function Shown({ linkId, pageId, editable, display, height, onHeight }: Pick<Props, "linkId" | "editable" | "display" | "height" | "onHeight"> & { pageId: string | null }) {
  const { card } = useDriveCard(linkId, pageId, editable);
  const o = card?.state === "open" ? card.open : undefined;
  if (card && o && display !== "card") {
    if (o.previewKind === "image") return <DriveImage linkId={linkId} pageId={pageId} name={card.name} />;
    if (display === "preview" && o.previewKind !== "folder" && o.previewKind !== "form") return <DrivePreviewView card={card} pageId={pageId} height={height} onHeight={onHeight} />;
  }
  return <DriveCardView linkId={linkId} pageId={pageId} canEdit={editable} className="flex-1" />;
}

function DriveFileView({ linkId, editable, display, height, onCopied, onLink, onDisplay, onHeight }: Props) {
  const t = useTranslations("editor.driveFile");
  const pageId = useContext(HostPageContext);
  const { card } = useDriveCard(linkId, pageId);
  const isImage = card?.open?.previewKind === "image";
  const canShow = card?.state === "open" && card.open && card.open.previewKind !== "folder" && card.open.previewKind !== "form";
  const copyable = editable && !!pageId && card?.state === "open" && card.open?.kind === "file";
  const pk = card?.open?.previewKind;
  const exportKind = pk === "doc" || pk === "sheet" || pk === "slides" ? pk : undefined;
  const [picking, setPicking] = useState(false);
  const picker = pageId && editable ? <DriveAddPicker pageId={pageId} open={picking} onOpenChange={setPicking} onLinked={onLink} /> : null;
  return (
    <div className="group/drive w-full" contentEditable={false}>
      {linkId ? (
        <div className="flex items-center gap-1.5 max-sm:flex-col max-sm:items-stretch">
          <Shown linkId={linkId} pageId={pageId} editable={editable} display={display} height={height} onHeight={onHeight} />
          {editable && canShow ? (
            <Button size="sm" variant="ghost" className="max-[767px]:h-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/drive:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-focus-within/drive:opacity-100" onClick={() => onDisplay(display === "card" ? (isImage ? "inline" : "preview") : "card")}>
              {display === "card" ? (isImage ? t("showImage") : t("showPreview")) : t("card")}
            </Button>
          ) : null}
          {copyable ? <CopyToAppButton linkId={linkId} pageId={pageId!} size={card?.open?.sizeBytes} exportKind={exportKind} className="max-[767px]:h-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/drive:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-focus-within/drive:opacity-100" onDone={(v) => onCopied(v.fileId, card?.name ?? "", !!exportKind)} /> : null}
          {picker ? (
            <Button size="sm" variant="ghost" className="max-[767px]:h-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/drive:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-focus-within/drive:opacity-100" onClick={() => setPicking(true)}>
              {t("change")}
            </Button>
          ) : null}
        </div>
      ) : picker ? (
        <Button variant="secondary" className="max-[767px]:h-11" onClick={() => setPicking(true)}>
          <ServiceLogo id="google_drive" size={16} decorative /> {t("add")}
        </Button>
      ) : (
        <span className="text-sm text-ink-3">{t("none")}</span>
      )}
      {picker}
    </div>
  );
}

export const driveFileBlock = createReactBlockSpec(
  { type: "drive_file", propSchema: { linkId: { default: "" }, name: { default: "" }, display: { default: "card", values: ["card", "preview", "inline"] as const }, height: { default: 0 } }, content: "none" },
  {
    render: ({ block, editor }) => (
      <DriveFileView
        linkId={block.props.linkId}
        editable={editor.isEditable}
        display={block.props.display}
        height={block.props.height}
        onCopied={(fileId, name, exported) => {
          const props = { url: `/api/files/${fileId}`, name };
          // A binary file becomes the app file (same block id, so comments stay); an export lands under the card, which stays.
          if (exported) editor.insertBlocks([{ type: "file", props } as never], block, "after");
          else editor.updateBlock(block, { type: "file", props } as never);
        }}
        onLink={(l) => editor.updateBlock(block, { props: { linkId: l.linkId, name: l.card.name } })}
        onDisplay={(d) => editor.updateBlock(block, { props: { display: d } })}
        onHeight={(h) => editor.updateBlock(block, { props: { height: h } })}
      />
    ),
    toExternalHTML: ({ block }) => <p>{block.props.name || "Drive file"}</p>,
  },
);
