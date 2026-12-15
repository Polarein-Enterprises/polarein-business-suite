/** Pure helpers for scripts/import-notion.ts and the in-app import: read Notion exports and turn Notion-flavoured markdown into plain markdown. */
import { splitTitle } from "./md-tree";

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

/* 5B: Notion export zip, imported in the app (page ⋯ ▸ Import from Notion, POST /api/pages/import) ------------- */

/**
 * Takes Notion's "Markdown & CSV" export (Page <32-hex>.md, Page <hex>/Child <hex>.md, images beside them,
 * Table <hex>.csv / _all.csv with its rows in Table <hex>/) and the front-matter export scripts/import-notion.ts
 * reads. Plans the pages without touching the database: the route then saves the files (uploads pipeline) and
 * swaps the tokens below for /p/<id> and /api/files/<id>.
 * Tables become a page holding their rows as a Markdown table, with the row pages under it.
 * Tables that look like personal data (applicants, enquiries, contacts…) are left out unless ticked in `include`.
 */
export type ZipFile = { name: string; data: Uint8Array };
export type NotionTable = { key: string; title: string; rows: number; personal: boolean; reason: string | null };
export type NotionPlan = {
  /** Siblings in order (instantiatePages nests them); `ref` is the number in this page's token. */
  pages: { key: string; ref: number; parent: string | null; title: string; icon: string | null; markdown: string }[];
  /** Zip paths of the files the pages show; the index is the file token's number. */
  files: string[];
  tables: NotionTable[];
  /** Titles of tables left out. */
  skipped: string[];
};
export const PAGE_TOKEN = "pbs-import://page/";
export const FILE_TOKEN = "pbs-import://file/";

const PERSONAL_NAME = /\b(job\s*applications?|applicants?|candidates?|enquir(y|ies)|inquir(y|ies)|leads?|contacts?|customers?|clients?|form\s*responses?|responses|submissions?|recruit\w*|hiring|employees?|payroll|salar(y|ies)|crm)\b/i;
const PERSONAL_COLUMN = /^(e-?mail( address)?|phone( number)?|mobile( number)?|contact( number)?|whatsapp|address|date of birth|dob|aadhaa?r|pan( number)?|resume|cv)$/i;

/** Why a table looks like personal data, or null. */
export function personalReason(title: string, header: string[] = []): string | null {
  if (PERSONAL_NAME.test(title)) return "its name suggests people's personal details";
  const cols = header.filter((h) => PERSONAL_COLUMN.test(h.trim()));
  return cols.length ? `it has ${cols.join(", ")} columns` : null;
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

const MAX_TABLE_ROWS = 500;
function csvToMarkdown(rows: string[][]): string {
  if (!rows.length) return "";
  const w = Math.max(...rows.map((r) => r.length));
  const cell = (s = "") => s.replace(/\s*\r?\n\s*/g, " ").replace(/\|/g, "\\|").trim();
  const line = (r: string[]) => `| ${Array.from({ length: w }, (_, i) => cell(r[i])).join(" | ")} |`;
  const body = rows.slice(1, MAX_TABLE_ROWS + 1);
  const more = rows.length - 1 - body.length;
  return [line(rows[0]), line(Array(w).fill("---")), ...body.map(line)].join("\n") + (more > 0 ? `\n\n${more} more rows are in the original export.` : "");
}

const isNotionName = (n: string) => /\s[0-9a-f]{32}(_all)?\.(md|csv)$/i.test(n);
const hasFrontMatterId = (t: string) => /^---\r?\n(?:.*\r?\n)*?id:\s*\S/.test(t);
const textOf = (d: Uint8Array) => new TextDecoder().decode(d);
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const hexOf = (key: string) => /\s([0-9a-f]{32})$/i.exec(base(key))?.[1].toLowerCase() ?? null;
const titleOf = (key: string) => base(key).replace(/\s+[0-9a-f]{32}$/i, "").trim() || "Untitled";
const normPath = (p: string) => {
  const out: string[] = [];
  for (const s of p.split("/")) {
    if (s === "..") out.pop();
    else if (s && s !== ".") out.push(s);
  }
  return out.join("/");
};

/** Whether the archive is a Notion export (rather than plain Markdown files). */
export function isNotionExport(files: ZipFile[]): boolean {
  return files.some((f) => isNotionName(f.name) || (/\.md$/i.test(f.name) && hasFrontMatterId(textOf(f.data.subarray(0, 512)))));
}

type Candidate = { key: string; parent: string | null; title: string; icon: string | null; raw: string; dir: string; table?: NotionTable };

/** `include`: the table keys ticked in; null means the defaults (every table that doesn't look personal). */
export function planNotionImport(input: ZipFile[], include: string[] | null): NotionPlan {
  const files = input
    .map((f) => ({ ...f, name: f.name.replace(/\\/g, "/").replace(/^\/+/, "") }))
    .filter((f) => !f.name.split("/").some((part) => part.startsWith(".") || part === "__MACOSX"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const byName = new Map(files.map((f) => [f.name, f]));
  const cands: Candidate[] = [];
  const front = files.filter((f) => /\.md$/i.test(f.name)).map((f) => parseExportFile(textOf(f.data))).filter((p): p is ExportPage => Boolean(p));
  if (front.length) {
    for (const p of front) {
      const reason = p.kind === "database" ? personalReason(p.title) : null;
      cands.push({ key: p.id, parent: p.parent, title: p.title || "Untitled", icon: p.icon || null, raw: p.body, dir: "", table: p.kind === "database" ? { key: p.id, title: p.title, rows: 0, personal: !!reason, reason } : undefined });
    }
  } else {
    const keys = new Set<string>();
    for (const f of files) {
      if (/\.md$/i.test(f.name)) {
        const key = f.name.replace(/\.md$/i, "");
        const { title, markdown } = splitTitle(base(key), textOf(f.data));
        cands.push({ key, parent: null, title: title.replace(/\s+[0-9a-f]{32}$/i, "") || "Untitled", icon: null, raw: markdown, dir: dirOf(f.name) });
        keys.add(key);
      } else if (/\.csv$/i.test(f.name)) {
        const key = f.name.replace(/(_all)?\.csv$/i, "");
        if (keys.has(key) || (!/_all\.csv$/i.test(f.name) && byName.has(`${key}_all.csv`))) continue; // the _all file has every row
        const rows = parseCsv(textOf(f.data));
        const reason = personalReason(titleOf(key), rows[0]);
        const table = { key, title: titleOf(key), rows: Math.max(0, rows.length - 1), personal: !!reason, reason };
        cands.push({ key, parent: null, title: table.title, icon: "🗃️", raw: csvToMarkdown(rows), dir: dirOf(f.name), table });
        keys.add(key);
      }
    }
    for (const c of cands) {
      let d: string | null = dirOf(c.key);
      while (d && !keys.has(d)) d = d ? dirOf(d) || null : null;
      c.parent = d || null;
    }
  }

  // Tables left out, then everything under them.
  const tables = cands.flatMap((c) => (c.table ? [c.table] : []));
  const out = new Set(tables.filter((t) => (include ? !include.includes(t.key) : t.personal)).map((t) => t.key));
  const known = new Set(cands.map((c) => c.key));
  const parentOf = new Map(cands.map((c) => [c.key, c.parent && known.has(c.parent) ? c.parent : null]));
  const dropped = (key: string) => {
    for (let k: string | null = key, n = 0; k && n < 100; k = parentOf.get(k) ?? null, n++) if (out.has(k)) return true;
    return false;
  };
  const kept = cands.filter((c) => !dropped(c.key));

  // Tokens for links to kept pages (by path or Notion id) and to files in the zip.
  const ref = new Map(kept.map((c, i) => [c.key, i]));
  const byHex = new Map(kept.flatMap((c) => [[hexOf(c.key) ?? c.key.replace(/-/g, "").toLowerCase(), c.key] as const]));
  const fileRefs: string[] = [];
  const fileRef = (path: string) => {
    let i = fileRefs.indexOf(path);
    if (i < 0) i = fileRefs.push(path) - 1;
    return `${FILE_TOKEN}${i}/`;
  };
  const pageToken = (key: string) => `${PAGE_TOKEN}${ref.get(key)}/`;
  const pages = kept.map((c) => {
    // Relative links and images: ![x](Page%20<hex>/image.png), [Child](Page%20<hex>/Child%20<hex>.md), [Table](Table%20<hex>.csv).
    let md = c.raw.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (m, bang: string, label: string, url: string, title: string) => {
      if (/^[a-z][a-z0-9+.-]*:|^[/#]/i.test(url)) return m;
      let path: string;
      try {
        path = normPath(`${c.dir}/${decodeURIComponent(url)}`);
      } catch {
        return m;
      }
      const key = path.replace(/(_all)?\.(md|csv)$/i, "");
      if (/\.(md|csv)$/i.test(path)) return ref.has(key) ? `${bang}[${label}](${pageToken(key)}${title})` : label;
      return byName.has(path) ? `${bang}[${label}](${fileRef(path)}${title})` : label;
    });
    md = notionToMarkdown(md, (hex) => (byHex.has(hex) ? pageToken(byHex.get(hex)!) : null));
    return { key: c.key, ref: ref.get(c.key)!, parent: parentOf.get(c.key) && ref.has(parentOf.get(c.key)!) ? parentOf.get(c.key)! : null, title: c.title, icon: c.icon, markdown: md };
  });
  // Siblings in the order their parent links to them, else by title.
  const at = new Map(pages.map((p) => [p.key, p]));
  const pos = (p: (typeof pages)[number]) => {
    if (!p.parent) return -1;
    const i = at.get(p.parent)!.markdown.indexOf(pageToken(p.key));
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  pages.sort((a, b) => pos(a) - pos(b) || a.title.localeCompare(b.title));
  return { pages, files: fileRefs, tables, skipped: tables.filter((t) => out.has(t.key)).map((t) => t.title) };
}
