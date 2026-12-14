import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { columnBlock, columnCount, columnListBlock, insertColumns, MAX_COLUMNS, resizePair } from "./columns";

test("columns: 2 to 5, never more", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(columnCount), [2, 2, 3, 4, 5, 5, 5]);
  const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, columnList: columnListBlock(), column: columnBlock() } });
  const lists = [5, 8].map((n) => {
    const editor = BlockNoteEditor.create({ schema });
    insertColumns(editor, n);
    return editor.document.find((b) => b.type === "columnList")!;
  });
  assert.deepEqual(lists.map((l) => l.children.length), [MAX_COLUMNS, MAX_COLUMNS]);
  assert.equal((lists[0].children[0].props as { width?: number }).width, 1);
});

test("resizing two columns keeps their share of the row and a minimum width", () => {
  assert.deepEqual(resizePair({ ratio: 1, px: 300 }, { ratio: 1, px: 300 }, 150), [1.5, 0.5]);
  assert.deepEqual(resizePair({ ratio: 1, px: 300 }, { ratio: 1, px: 300 }, -1000), [0.267, 1.733]); // 80px floor
  assert.deepEqual(resizePair({ ratio: 2, px: 400 }, { ratio: 1, px: 200 }, 0), [2, 1]);
});
