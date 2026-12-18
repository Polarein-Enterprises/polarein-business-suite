/*
 * 7.3 the notes page's action item checkboxes: a checkListItem whose block id is the action item's id ("<id>~n" for the
 * copy under Next steps) is that item. Plain Yjs (no BlockNote schema) so the collab server can read and write it.
 * Used by server/meeting-actions-sync.ts (page to tab) and the Action items tab's server action (tab to page).
 */
import * as Y from "yjs";

const ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(~n)?$/;

/** Action item id -> the check boxes that stand for it (the Full notes line and, for the first few, the Next steps line). */
export function actionBoxes(doc: Y.Doc): Map<string, Y.XmlElement[]> {
  const out = new Map<string, Y.XmlElement[]>();
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const c of node.toArray()) {
      if (!(c instanceof Y.XmlElement)) continue;
      if (c.nodeName === "blockContainer") {
        const m = ID.exec(String(c.getAttribute("id") ?? ""));
        const box = c.get(0);
        if (m && box instanceof Y.XmlElement && box.nodeName === "checkListItem") out.set(m[1], [...(out.get(m[1]) ?? []), box]);
      }
      walk(c);
    }
  };
  walk(doc.getXmlFragment("document-store"));
  return out;
}

export const isChecked = (box: Y.XmlElement) => String(box.getAttribute("checked")) === "true";

/** Sets the boxes of the given items; boxes already right are left alone. */
export function setChecks(doc: Y.Doc, want: Map<string, boolean>) {
  const boxes = actionBoxes(doc);
  doc.transact(() => {
    for (const [id, on] of want) for (const b of boxes.get(id) ?? []) if (isChecked(b) !== on) b.setAttribute("checked", on as never);
  });
}
