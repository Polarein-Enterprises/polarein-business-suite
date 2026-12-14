import type { BlockNoteEditorOptions } from "@blocknote/core";
import { withCollaboration } from "@blocknote/core/yjs";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

/**
 * Editor options for a page body bound to a Yjs doc. Use withCollaboration, not a bare
 * CollaborationExtension: it starts the editor on BlockNote's fixed "initialBlockId" paragraph, which
 * y-prosemirror knows not to write. A random-id first paragraph gets written into the still-empty doc
 * before the server's state arrives, ends up as a second top-level blockGroup beside the real one,
 * and the next edit deletes one of them: the whole page (see collab-editor.test.ts).
 * `extra` (schema, uploadFile, …) is spread through withCollaboration, which keeps every other option.
 */
export function collabEditorOptions<O extends Partial<BlockNoteEditorOptions<any, any, any>>>(
  doc: Y.Doc,
  awareness: Awareness | undefined,
  userName: string,
  extra?: O,
) {
  return withCollaboration({ ...(extra as O), collaboration: { provider: { awareness }, fragment: doc.getXmlFragment("document-store"), user: { name: userName, color: "#b4b4b4" } } });
}
