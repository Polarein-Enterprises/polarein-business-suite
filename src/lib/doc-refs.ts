/*
 * M3: block props that point at other records (a linked view's viewId, an inline table's databaseId, a synced block's
 * syncedId, a component's config.viewId/tableId). A duplicated page body gets them remapped onto the copies.
 */
import * as Y from "yjs";

const REF_ATTRS = ["viewId", "databaseId", "syncedId"] as const;

/** Rewrites every ref attribute found in `map` (old id -> new id) in a page body's Yjs state. Unchanged state comes back as is. */
export function remapDocRefs(state: Uint8Array, map: Map<string, string>): Uint8Array {
  if (!map.size) return state;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    let changed = false;
    doc.transact(() => {
      for (const node of doc.getXmlFragment("document-store").createTreeWalker(() => true)) {
        if (!(node instanceof Y.XmlElement)) continue;
        for (const attr of REF_ATTRS) {
          const v = node.getAttribute(attr);
          if (typeof v === "string" && map.has(v)) (node.setAttribute(attr, map.get(v)!), (changed = true));
        }
        const corrected = node.getAttribute("overrides"); // a Reckon block's corrected columns (src/modules/reckon)
        const moved = typeof corrected === "string" ? corrected.replace(/[0-9a-f-]{36}/g, (id) => map.get(id) ?? id) : corrected;
        if (typeof moved === "string" && moved !== corrected) (node.setAttribute("overrides", moved), (changed = true));
        const config = node.getAttribute("config");
        if (typeof config === "string" && config.startsWith("{")) {
          try {
            const c = JSON.parse(config) as Record<string, unknown>;
            let hit = false;
            for (const k of ["viewId", "tableId"]) if (typeof c[k] === "string" && map.has(c[k] as string)) ((c[k] = map.get(c[k] as string)), (hit = true));
            if (hit) (node.setAttribute("config", JSON.stringify(c)), (changed = true));
          } catch {}
        }
      }
    });
    return changed ? Y.encodeStateAsUpdate(doc) : state;
  } finally {
    doc.destroy();
  }
}

/**
 * "Make a copy" without comments: empties the threads map and removes the comment highlight from the body's text, so
 * the copy shows no orphaned comment marks. Unchanged state comes back as is.
 */
export function stripComments(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    let changed = false;
    doc.transact(() => {
      const threads = doc.getMap("threads");
      if (threads.size) {
        for (const k of [...threads.keys()]) threads.delete(k);
        changed = true;
      }
      for (const node of doc.getXmlFragment("document-store").createTreeWalker(() => true)) {
        if (!(node instanceof Y.XmlText)) continue;
        let at = 0;
        for (const op of node.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
          const len = typeof op.insert === "string" ? op.insert.length : 1;
          if (op.attributes && "comment" in op.attributes) (node.format(at, len, { comment: null }), (changed = true));
          at += len;
        }
      }
    });
    return changed ? Y.encodeStateAsUpdate(doc) : state;
  } finally {
    doc.destroy();
  }
}
