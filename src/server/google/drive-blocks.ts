/*
 * 7.5 GW-13: after a move or copy the page's blocks follow, on the server, so it happens even when the person has left the page.
 * The edit goes through `withDoc` (collab-append.ts), so open tabs get it live; the block keeps its id, so comments stay. Each
 * edit looks at the block first and does nothing if it is gone or has changed, so running it twice changes nothing.
 */
import * as Y from "yjs";

const isFileBlockOf = (el: Y.XmlElement, fileId: string) => el.nodeName === "file" && String(el.getAttribute("url") ?? "").split("?")[0].endsWith(`/api/files/${fileId}`);

function* containers(el: Y.XmlFragment): Generator<{ box: Y.XmlElement; parent: Y.XmlFragment }> {
  for (const c of el.toArray()) {
    if (!(c instanceof Y.XmlElement)) continue;
    if (c.nodeName === "blockContainer") yield { box: c, parent: el };
    yield* containers(c);
  }
}
const blocks = (doc: Y.Doc) => [...containers(doc.getXmlFragment("document-store"))];

function element(name: string, attrs: Record<string, string>) {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
const replace = (box: Y.XmlElement, next: Y.XmlElement) => {
  box.delete(0, 1);
  box.insert(0, [next]);
};

/** Moved to Drive: every file block showing this file becomes its Drive card. (Image blocks stay: the file route serves them.) */
export function fileBlocksToDriveCard(doc: Y.Doc, o: { fileId: string; linkId: string; name: string }) {
  for (const { box } of blocks(doc)) {
    const node = box.get(0);
    if (node instanceof Y.XmlElement && isFileBlockOf(node, o.fileId)) replace(box, element("drive_file", { linkId: o.linkId, name: String(node.getAttribute("name") || o.name) }));
  }
}

/** Copied to the app from a Drive card: the card becomes the file block; an export (Docs, Sheets, Slides) goes under the card. */
export function driveCardToFile(doc: Y.Doc, o: { blockId: string; linkId: string; fileId: string; name: string; exported: boolean }) {
  const all = blocks(doc);
  if (all.some(({ box }) => box.get(0) instanceof Y.XmlElement && isFileBlockOf(box.get(0) as Y.XmlElement, o.fileId))) return;
  const hit = all.find(({ box }) => box.getAttribute("id") === o.blockId);
  const node = hit?.box.get(0);
  if (!hit || !(node instanceof Y.XmlElement) || node.nodeName !== "drive_file" || node.getAttribute("linkId") !== o.linkId) return;
  const file = element("file", { url: `/api/files/${o.fileId}`, name: o.name });
  if (!o.exported) return replace(hit.box, file);
  const box = element("blockContainer", { id: crypto.randomUUID() });
  box.insert(0, [file]);
  hit.parent.insert(hit.parent.toArray().indexOf(hit.box) + 1, [box]);
}
