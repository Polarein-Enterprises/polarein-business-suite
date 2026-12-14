/*
 * BlockNote conversions for the Next server (src/server/blocknote.ts), in a worker thread.
 * ServerBlockNoteEditor installs window/document globals and pulls in React's client build; neither may
 * leak into the Next process, and a worker has its own globals and module graph. Plain JS so Node loads it
 * without a bundler or loader.
 * ponytail: the default BlockNote schema. Custom blocks (board, and whatever Editor.tsx adds) aren't in it,
 * so y-prosemirror drops them from these copies; stored pages are never touched by this. Share the editor's
 * schema once it lives in a server-safe module.
 */
import { parentPort } from "node:worker_threads";
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { getDocument } from "@blocknote/server-util/dom";
import * as Y from "yjs";

const FRAGMENT = "document-store";
const editor = ServerBlockNoteEditor.create(undefined, getDocument());

function toBlocks(state) {
  if (!state?.length) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  try {
    return editor.yDocToBlocks(doc, FRAGMENT);
  } catch (e) {
    // A body not in BlockNote's shape (e.g. written by a script) reads as empty rather than failing a whole export.
    console.warn("[blocknote] unreadable page body:", e instanceof Error ? e.message : e);
    return [];
  }
}
const toState = (blocks) => (blocks.length ? Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks, FRAGMENT)) : null);

const ops = {
  // Empty blocks come out holding U+FFFC (an object placeholder) from the server DOM; drop it.
  stateToMarkdown: async (state) => (await editor.blocksToMarkdownLossy(toBlocks(state))).replaceAll("\uFFFC", ""),
  stateToHTML: async (state) => (await editor.blocksToHTMLLossy(toBlocks(state))).replaceAll("\uFFFC", ""),
  // Each top-level block's HTML with its id, for the public link page's block comments (/s/[token]).
  stateToBlocksHTML: async (state) =>
    Promise.all(toBlocks(state).map(async (b) => ({ id: b.id, type: b.type, html: (await editor.blocksToHTMLLossy([b])).replaceAll("\uFFFC", "") }))),
  markdownToState: async (md) => toState(await editor.tryParseMarkdownToBlocks(md)),
  blocksToState: (blocks) => toState(blocks),
};

parentPort.on("message", async ({ id, op, arg }) => {
  try {
    parentPort.postMessage({ id, result: await ops[op](arg) });
  } catch (e) {
    parentPort.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
