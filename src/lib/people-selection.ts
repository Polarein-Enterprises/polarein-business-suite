/** Pure multi-select logic for lists of people: click, Shift range from the anchor, Cmd/Ctrl toggle. */
export type Selection = { selected: string[]; anchor: string | null };
export type SelectMode = "one" | "range" | "toggle";

export const emptySelection: Selection = { selected: [], anchor: null };

/** `ids` is the list in display order; the result keeps that order. */
export function select(ids: string[], sel: Selection, id: string, mode: SelectMode): Selection {
  if (mode === "toggle") {
    const on = sel.selected.includes(id);
    return { selected: ids.filter((x) => (x === id ? !on : sel.selected.includes(x))), anchor: id };
  }
  if (mode === "range" && sel.anchor && ids.includes(sel.anchor)) {
    const [a, b] = [ids.indexOf(sel.anchor), ids.indexOf(id)].sort((x, y) => x - y);
    return { selected: ids.slice(a, b + 1), anchor: sel.anchor };
  }
  return { selected: [id], anchor: id };
}

/** Status line after adding people to a teamspace. */
export function addedMessage(added: number, asked: number, teamspace: string): string {
  if (added === 0) return asked === 1 ? `Already a member of ${teamspace}` : `Already members of ${teamspace}`;
  const who = `${added} ${added === 1 ? "person" : "people"}`;
  return added < asked ? `Added ${who} to ${teamspace}, the rest were already members` : `Added ${who} to ${teamspace}`;
}
