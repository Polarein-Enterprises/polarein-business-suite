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
import { EmptyDriveBlock } from "@/components/drive/EmptyDriveBlock";
import type { DriveDisplay } from "@/lib/drive";
import { HostPageContext } from "../components/ComponentBlock";

type Props = { linkId: string; editable: boolean; display: DriveDisplay; height: number; blockId: string; onLink: (l: { linkId: string; card: { name: string } }) => void; onDisplay: (d: DriveDisplay) => void; onHeight: (h: number) => void };

/** The card, or (when asked, and only for a viewer whose card is open) a live preview or the image itself. */
function Shown({ linkId, pageId, editable, display, height, onHeight, actions }: Pick<Props, "linkId" | "editable" | "display" | "height" | "onHeight"> & { pageId: string | null; actions: React.ReactNode }) {
  const { card } = useDriveCard(linkId, pageId, editable);
  const o = card?.state === "open" ? card.open : undefined;
  if (card && o && display !== "card") {
    if (o.previewKind === "image")
      return (
        <div className="flex min-w-0 flex-col items-start gap-1">
          <DriveImage linkId={linkId} pageId={pageId} name={card.name} />
          {actions ? <div className="flex flex-wrap items-center gap-0.5">{actions}</div> : null}
        </div>
      );
    if (display === "preview" && o.previewKind !== "folder" && o.previewKind !== "form") return <DrivePreviewView card={card} pageId={pageId} height={height} onHeight={onHeight} canEdit={editable} actions={actions} />;
  }
  return <DriveCardView linkId={linkId} pageId={pageId} canEdit={editable} actions={actions} />;
}

function DriveFileView({ linkId, editable, display, height, blockId, onLink, onDisplay, onHeight }: Props) {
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
  // The block's own buttons sit in the card (or under the preview), always visible: no hover needed, so touch and keyboard reach them.
  const act = "text-ink-2 max-[767px]:h-11";
  const actions = editable ? (
    <>
      {canShow ? (
        <Button size="sm" variant="ghost" className={act} onClick={() => onDisplay(display === "card" ? (isImage ? "inline" : "preview") : "card")}>
          {display === "card" ? (isImage ? t("showImage") : t("showPreview")) : t("card")}
        </Button>
      ) : null}
      {copyable ? <CopyToAppButton linkId={linkId} pageId={pageId!} size={card?.open?.sizeBytes} exportKind={exportKind} blockId={blockId} className={act} /> : null}
      {picker ? (
        <Button size="sm" variant="ghost" className={act} onClick={() => setPicking(true)}>
          {t("change")}
        </Button>
      ) : null}
    </>
  ) : null;
  return (
    <div className="pbs-drive w-full" contentEditable={false}>
      {linkId ? (
        <Shown linkId={linkId} pageId={pageId} editable={editable} display={display} height={height} onHeight={onHeight} actions={actions} />
      ) : picker ? (
        <EmptyDriveBlock label={t("add")} onClick={() => setPicking(true)} />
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
        blockId={block.id}
        onLink={(l) => editor.updateBlock(block, { props: { linkId: l.linkId, name: l.card.name } })}
        onDisplay={(d) => editor.updateBlock(block, { props: { display: d } })}
        onHeight={(h) => editor.updateBlock(block, { props: { height: h } })}
      />
    ),
    toExternalHTML: ({ block }) => <p>{block.props.name || "Drive file"}</p>,
  },
);
