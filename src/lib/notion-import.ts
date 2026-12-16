/** Pure helpers for scripts/import-notion.ts: read Notion exports and turn Notion-flavoured markdown into plain markdown. */

export type ExportPage = { id: string; parent: string | null; kind: "page" | "database"; title: string; icon: string; body: string; position?: string };

const bare = (id: string) => id.replace(/-/g, "").toLowerCase();

/** Parses "---\nkey: value\n---\nbody". Returns null for files without an id. */
export function parseExportFile(text: string): ExportPage | null {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  if (!meta.id) return null;
  return {
    id: bare(meta.id),
    parent: meta.parent && meta.parent !== "root" ? bare(meta.parent) : null,
    kind: meta.kind === "database" ? "database" : "page",
    title: meta.title ?? "",
    icon: meta.icon ?? "",
    body: m[2],
  };
}

/**
 * Notion-flavoured markdown -> CommonMark that BlockNote's parser reads. Links to exported pages go
 * through `link` (notion id without dashes -> PBS path, or null: Notion links then become plain text).
 * ponytail: regex conversion of the tags Notion's export uses; anything unknown keeps its text and
 * loses the tag. Good enough for a test import, not a round trip.
 */
export function notionToMarkdown(src: string, link: (notionId: string) => string | null): string {
  const NOTION = "https?://(?:[\\w-]+\\.)*notion\\.(?:so|com|site)\\b[^\\s)<>\\]\"']*";
  /** Imported page -> PBS link; other Notion URL -> plain label (none if the label is an address or "link"); anything else stays a link. */
  const mk = (label: string, url: string, title = "") => {
    label = label.trim();
    const id = /([0-9a-f]{32})/i.exec(url.replace(/-/g, ""))?.[1];
    const path = id && link(id.toLowerCase());
    if (path) return `[${label || title || "link"}](${path})`;
    if (new RegExp(`^${NOTION}$`, "i").test(url)) return !label || /^(link|https?:\/\/\S*)$/i.test(label) ? title : label;
    return `[${label || title || "link"}](${url})`;
  };
  const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
  let s = src;
  // Child pages and databases: one link per line.
  s = s.replace(/<(page|database)\b([^>]*)>([\s\S]*?)<\/\1>/g, (_, kind, a, t) => `\n${kind === "database" ? "🗃️" : "📄"} ${mk(t.trim() || "Untitled", attr(a, "url"))}\n`);
  // Self-closing first, or the paired pattern would swallow text up to the next </mention>.
  s = s.replace(/<mention\b([^>]*)\/>/g, (_, a) => mk("", attr(a, "url"), attr(a, "title")));
  s = s.replace(/<mention\b([^>]*)>([\s\S]*?)<\/mention>/g, (_, a, t) => mk(t, attr(a, "url"), attr(a, "title")));
  // Callouts become quotes with their icon.
  s = s.replace(/<callout\b([^>]*)>([\s\S]*?)<\/callout>/g, (_, a, t) => {
    const lines = `${attr(a, "icon")} ${t.trim()}`.trim().split("\n");
    return `\n${lines.map((l) => `> ${l}`).join("\n")}\n`;
  });
  // Dates keep their value (the catch-all below would drop a self-closing tag with its date).
  s = s.replace(/<date\b([^>]*)\/>/g, (_, a) => [attr(a, "start"), attr(a, "end")].filter(Boolean).join(" → "));
  s = s.replace(/<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g, (_, sum, t) => `\n**${sum.trim()}**\n${t}\n`);
  // HTML tables -> markdown tables.
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/g, (_, t) => {
    const rows = [...t.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1].replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim()));
    if (!rows.length) return "";
    const w = Math.max(...rows.map((r) => r.length));
    const line = (r: string[]) => `| ${Array.from({ length: w }, (_, i) => r[i] ?? "").join(" | ")} |`;
    return `\n${[line(rows[0]), line(Array(w).fill("---")), ...rows.slice(1).map(line)].join("\n")}\n`;
  });
  // HTML lists -> markdown lists (one level; nested items flatten).
  s = s.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/g, (_, t) => `\n${[...t.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m, i) => `${i + 1}. ${m[1].trim()}`).join("\n")}\n`);
  s = s.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/g, (_, t) => `\n${[...t.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1].trim()).filter(Boolean).map((x) => `- ${x}`).join("\n")}\n`);
  s = s
    .replace(/<\/?(b|strong)>/g, "**")
    .replace(/<\/?(i|em)>/g, "*")
    .replace(/<\/?code>/g, "`")
    .replace(/<\/?(s|del)>/g, "~~")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<empty-block\s*\/>/g, "\n")
    .replace(/<\/?[a-z][a-z-]*\b[^>]*>/g, ""); // any tag left: keep its text
  // Markdown links to Notion URLs, then any bare Notion URL left in the text.
  s = s.replace(new RegExp(`\\[([^\\]]*)\\]\\((${NOTION})\\)`, "gi"), (_, t, u) => mk(t, u));
  s = s.replace(new RegExp(NOTION, "gi"), "");
  s = s.replace(/^\|.*\|[ \t]*\n\|[ \t:|-]*-[ \t:|-]*\|[ \t]*(?:\n\|.*\|[ \t]*)*$/gm, dropEmptyColumns);
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

/** A pipe table (header, delimiter, body rows) without the columns whose body cells are all empty. */
function dropEmptyColumns(table: string): string {
  const rows = table.split("\n").map((l) => l.trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
  const body = rows.slice(2);
  const keep = rows[0].map((_, i) => !body.length || body.some((r) => r[i]));
  if (!keep.includes(true) || !keep.includes(false)) return table;
  return rows.map((r) => `| ${r.filter((_, i) => keep[i]).join(" | ")} |`).join("\n");
}


/** RFC 4180 CSV (quotes, doubled quotes, CRLF), blank rows dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell), rows.push(row), (row = []), (cell = "");
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}
