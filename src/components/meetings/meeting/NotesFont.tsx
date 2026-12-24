/* 7.3: the look of meeting notes in the person's font (setting "meetings.notesFont", chosen in Settings ▸ Meetings), the same on every meeting. */
import type { CSSProperties } from "react";
import { HANDWRITTEN, notesFaces } from "@/lib/page-fonts";

/** The wrapper of a meeting's notes: the text through the editor's own font variable, the headings through .pbs-notes. */
export function notesProps(font: string) {
  const f = notesFaces(font);
  return {
    className: "pbs-notes",
    "data-hand": font === HANDWRITTEN.id ? "" : undefined,
    style: { ...(f.text ? { "--font-editor": f.text } : null), "--font-notes-heading": f.heading, "--font-notes-subheading": f.subheading } as CSSProperties,
  };
}
