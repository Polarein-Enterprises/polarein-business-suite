/*
 * "Turn into database" on BlockNote's simple table: its cells as plain text, first row as column names.
 * The result is the `seed` of an inline table block (createInlineTable).
 */
type Inline = { type?: string; text?: string; content?: unknown };
type Cell = Inline[] | { type: "tableCell"; content?: Inline[] };
export type SimpleTableContent = { type?: string; rows?: { cells: Cell[] }[] };

const text = (items: unknown): string =>
  Array.isArray(items) ? items.map((i: Inline) => (typeof i.text === "string" ? i.text : text(i.content))).join("") : "";

export function tableSeed(content: SimpleTableContent): { columns: string[]; rows: string[][] } {
  const rows = (content.rows ?? []).map((r) => r.cells.map((c) => text(Array.isArray(c) ? c : c.content).trim()));
  const [columns = [""], ...rest] = rows;
  return { columns: columns.length ? columns : [""], rows: rest };
}
