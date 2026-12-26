"use client";

/* "/" → Reckon: one click puts the report right after the page's task table. */
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import type { useTranslations } from "next-intl";
import { reckonParts } from "./engine/client";

type Block = { id: string; type: string; props: Record<string, unknown>; content?: unknown; children: Block[] };
type Editor = {
  document: unknown[];
  getTextCursorPosition(): { block: { id: string } };
  insertBlocks(blocks: never[], at: string, where: "after"): unknown;
  replaceBlocks(from: string[], to: never[]): unknown;
};

/** The body's blocks in reading order, the ones inside columns and toggles too. */
const flat = (blocks: Block[]): Block[] => blocks.flatMap((b) => [b, ...flat(b.children ?? [])]);

function tableOf(b: Block): string {
  if (b.type === "inlineTable" || b.type === "linkedView") return String(b.props.databaseId ?? "");
  if (b.type !== "component" || b.props.kind !== "table") return "";
  try {
    return String((JSON.parse(String(b.props.config)) as { tableId?: string }).tableId ?? "");
  } catch {
    return "";
  }
}

/** The nearest table above the cursor, else the first one below it. */
export function nearestTable(document: Block[], cursorId: string): { blockId: string; tableId: string } | null {
  const all = flat(document);
  const at = all.findIndex((b) => b.id === cursorId);
  const tables = all.flatMap((b, i) => (tableOf(b) ? [{ i, blockId: b.id, tableId: tableOf(b) }] : []));
  const hit = tables.findLast((t) => t.i <= at) ?? tables[0];
  return hit ? { blockId: hit.blockId, tableId: hit.tableId } : null;
}

/** `ownTable`: this body is a table page's description, so the report is about that table. */
function insert(editor: Editor, ownTable: string | null) {
  const document = editor.document as Block[];
  const cursor = flat(document).find((b) => b.id === editor.getTextCursorPosition().block.id);
  if (!cursor) return;
  const table = ownTable ? { blockId: cursor.id, tableId: ownTable } : nearestTable(document, cursor.id);
  const there = table && flat(document).find((b) => b.type === "reckon" && b.props.databaseId === table.tableId);
  if (there) return window.document.querySelector(`[data-reckon-report="${there.id}"]`)?.scrollIntoView({ block: "center" });
  const block = [{ type: "reckon", props: { databaseId: table?.tableId ?? "" } }] as never[];
  const empty = cursor.type === "paragraph" && Array.isArray(cursor.content) && !cursor.content.length && !cursor.children.length;
  // The line "/" was typed on becomes the report when it already stands right after the table (or there is no table).
  const all = flat(document);
  const before = all[all.indexOf(cursor) - 1];
  if (empty && (!table || table.blockId === cursor.id || before?.id === table.blockId)) editor.replaceBlocks([cursor.id], block);
  else editor.insertBlocks(block, table?.blockId ?? cursor.id, "after");
}

const icon = (
  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
    <circle cx="10" cy="10" r="6.6" opacity=".35" />
    <path d="M10 3.4a6.6 6.6 0 0 1 5.7 9.9" strokeWidth="2" />
  </svg>
);

/** Adds the item to the "/" menu's Database group. Unchanged for guests and while Reckon isn't in. */
export function withReckon<I extends DefaultReactSuggestionItem>(items: I[], editor: unknown, t: ReturnType<typeof useTranslations>, { ownTable, isClient }: { ownTable: string | null; isClient: boolean }): I[] {
  if (!reckonParts || isClient) return items;
  const item = {
    title: t("slash.title"),
    subtext: t("slash.subtext"),
    aliases: ["reckon", "forecast", "progress", "report", "burn-up", "finish date", "risks", "workload"],
    icon,
    group: items.find((i) => (i as { en?: string }).en === "Linked view of database")?.group,
    onItemClick: () => insert(editor as Editor, ownTable),
  } as unknown as I;
  const at = items.findLastIndex((i) => i.group === item.group);
  return [...items.slice(0, at + 1), item, ...items.slice(at + 1)];
}
