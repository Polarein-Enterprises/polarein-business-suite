/** Pure helpers for scripts/import-notion.ts: read an exported page file and turn Notion-flavoured markdown into plain markdown. */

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
 * through `link` (notion id without dashes -> PBS path, or null to keep the Notion URL).
 * ponytail: regex conversion of the tags Notion's export uses; anything unknown keeps its text and
 * loses the tag. Good enough for a test import, not a round trip.
 */
export function notionToMarkdown(src: string, link: (notionId: string) => string | null): string {
  const href = (url: string) => {
    const id = /([0-9a-f]{32})/i.exec(url.replace(/-/g, ""))?.[1];
    return (id && link(id.toLowerCase())) ?? url;
  };
  const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
  let s = src;
  // Child pages and databases: one link per line.
  s = s.replace(/<(page|database)\b([^>]*)>([\s\S]*?)<\/\1>/g, (_, kind, a, t) => `\n${kind === "database" ? "🗃️" : "📄"} [${t.trim() || "Untitled"}](${href(attr(a, "url"))})\n`);
  s = s.replace(/<mention\b([^>]*)>([\s\S]*?)<\/mention>/g, (_, a, t) => `[${t.trim() || "link"}](${href(attr(a, "url"))})`);
  s = s.replace(/<mention\b([^>]*)\/>/g, (_, a) => `[link](${href(attr(a, "url"))})`);
  // Callouts become quotes with their icon.
  s = s.replace(/<callout\b([^>]*)>([\s\S]*?)<\/callout>/g, (_, a, t) => {
    const lines = `${attr(a, "icon")} ${t.trim()}`.trim().split("\n");
    return `\n${lines.map((l) => `> ${l}`).join("\n")}\n`;
  });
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
  // Bare Notion links in markdown links.
  s = s.replace(/\]\((https:\/\/[^)\s]*notion\.(?:so|com)[^)\s]*)\)/g, (_, u) => `](${href(u)})`);
  return s.replace(/\n{3,}/g, "\n\n").trim();
}
