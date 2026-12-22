/*
 * Page history diff (WS-10, PBS-7.1.10): two versions as lists of top-level blocks (one HTML string per block,
 * from the version preview), lined up side by side with added, removed and changed blocks marked.
 * Pure, so the history panel and the tests share it.
 */

export type DiffRow = { kind: "same" | "added" | "removed" | "changed"; before?: string; after?: string };

/**
 * Longest common subsequence over whole blocks. Between two unchanged blocks, removed and added blocks pair up
 * in order as "changed" (an edited paragraph); the rest stay removed or added.
 * ponytail: O(n·m) table, fine for pages of a few thousand blocks; Myers' diff if pages grow past that.
 */
export function diffBlocks(before: string[], after: string[]): DiffRow[] {
  const n = before.length;
  const m = after.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const rows: DiffRow[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      if (k < removed.length && k < added.length) rows.push({ kind: "changed", before: removed[k], after: added[k] });
      else if (k < removed.length) rows.push({ kind: "removed", before: removed[k] });
      else rows.push({ kind: "added", after: added[k] });
    }
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === after[j]) {
      flush();
      rows.push({ kind: "same", before: before[i++], after: after[j++] });
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) added.push(after[j++]);
    else removed.push(before[i++]);
  }
  flush();
  return rows;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Side-by-side body for the preview frame: one grid row per DiffRow, older on the left. Status colours from globals.css. */
export function diffHTML(rows: DiffRow[], olderLabel: string, newerLabel: string, summary = (changes: number) => (changes ? `${changes} block${changes === 1 ? "" : "s"} changed. Removed on the left, added on the right.` : "No changes between these versions.")) {
  const cell = (html: string | undefined, mark: string) => `<div class="c ${html === undefined ? "empty" : mark}">${html ?? ""}</div>`;
  const marks = { same: ["", ""], added: ["", "add"], removed: ["del", ""], changed: ["del", "add"] } as const;
  const changes = rows.filter((r) => r.kind !== "same").length;
  return `<style>.g{display:grid;grid-template-columns:1fr 1fr;column-gap:16px}.h{font-size:13px;color:#888;padding-bottom:8px}.c{padding:0 8px;border-left:2px solid transparent;min-width:0}.c>*:first-child{margin-top:4px}.del{border-color:oklch(0.67 0.17 32);background:oklch(0.67 0.17 32/0.12)}.add{border-color:oklch(0.7 0.12 172);background:oklch(0.7 0.12 172/0.12)}.empty{background:repeating-linear-gradient(135deg,transparent 0 6px,#ffffff08 6px 12px)}</style>
<p class="h">${esc(summary(changes))}</p>
<div class="g"><div class="h">${esc(olderLabel)}</div><div class="h">${esc(newerLabel)}</div>${rows.map((r) => cell(r.before, marks[r.kind][0]) + cell(r.after, marks[r.kind][1])).join("")}</div>`;
}
