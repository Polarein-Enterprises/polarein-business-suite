"use client";

/*
 * Drive file block (7.5 GW-6/GW-7): a card for one Google Drive file. The page stores only the link id and the name it had when
 * linked (the name is the fallback for exports and for people who can't open it); what each viewer sees is decided per viewer by
 * the server (DriveCardView). Open in Google and Copy link are on the card; Change file is here.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useContext, useState } from "react";
import { DriveAddPicker, DriveCardView } from "@/components/drive/DriveCards";
import { Button } from "@/components/ui/Button";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { HostPageContext } from "../components/ComponentBlock";

function DriveFileView({ linkId, editable, onLink }: { linkId: string; editable: boolean; onLink: (l: { linkId: string; card: { name: string } }) => void }) {
  const pageId = useContext(HostPageContext);
  const [picking, setPicking] = useState(false);
  const picker = pageId && editable ? <DriveAddPicker pageId={pageId} open={picking} onOpenChange={setPicking} onLinked={onLink} /> : null;
  return (
    <div className="group/drive w-full" contentEditable={false}>
      {linkId ? (
        <div className="flex items-center gap-1.5 max-sm:flex-col max-sm:items-stretch">
          <DriveCardView linkId={linkId} pageId={pageId} className="flex-1" />
          {picker ? (
            <Button size="sm" variant="ghost" className="max-[767px]:h-11 sm:opacity-0 sm:group-hover/drive:opacity-100 sm:focus-visible:opacity-100" onClick={() => setPicking(true)}>
              Change file
            </Button>
          ) : null}
        </div>
      ) : picker ? (
        <Button variant="secondary" className="max-[767px]:h-11" onClick={() => setPicking(true)}>
          <ServiceLogo id="google_drive" size={16} decorative /> Add a file from Drive
        </Button>
      ) : (
        <span className="text-sm text-ink-3">No Drive file</span>
      )}
      {picker}
    </div>
  );
}

export const driveFileBlock = createReactBlockSpec(
  { type: "drive_file", propSchema: { linkId: { default: "" }, name: { default: "" } }, content: "none" },
  {
    render: ({ block, editor }) => <DriveFileView linkId={block.props.linkId} editable={editor.isEditable} onLink={(l) => editor.updateBlock(block, { props: { linkId: l.linkId, name: l.card.name } })} />,
    toExternalHTML: ({ block }) => <p>{block.props.name || "Drive file"}</p>,
  },
);
