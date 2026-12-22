/*
 * WS-12 Markdown export and import of a page tree, Notion-style layout:
 *   Page.md, Page/Child.md, Page/Child/Grandchild.md
 * Each file starts with "# Title". Import also reads Notion's "Title <32-hex id>.md" names. Pure.
 */

export type MdPage = { key: string; parent: string | null; title: string; markdown: string };

const UNSAFE = /[\\/:*?"<>|\u0000-\u001f]/g;
/** A file or folder name for a title: no path characters, at most 80 characters, never empty or dot-only. */
export function fileName(title: string): string {
  const s = title.replace(UNSAFE, "-").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return !s || /^\.+$/.test(s) ? "Untitled" : s;
}

/** Each page with its path in the archive, no extension ("Page", "Page/Child"), root first. Sibling names are made unique with " (2)", " (3)". */
export function treePaths<T extends { key: string; parent: string | null; title: string }>(pages: T[]): (T & { path: string })[] {
  const kids = new Map<string | null, T[]>();
  const keys = new Set(pages.map((p) => p.key));
  for (const p of pages) {
    const parent = p.parent && keys.has(p.parent) ? p.parent : null;
    kids.set(parent, [...(kids.get(parent) ?? []), p]);
  }
  const out: (T & { path: string })[] = [];
  const walk = (parent: string | null, dir: string) => {
    const used = new Set<string>();
    for (const p of kids.get(parent) ?? []) {
      let base = fileName(p.title);
      for (let n = 2; used.has(base.toLowerCase()); n++) base = `${fileName(p.title)} (${n})`;
      used.add(base.toLowerCase());
      out.push({ ...p, path: `${dir}${base}` });
      walk(p.key, `${dir}${base}/`);
    }
  };
  walk(null, "");
  return out;
}

/** Zip entries for a tree, root first. */
export const treeToFiles = (pages: MdPage[]) => treePaths(pages).map((p) => ({ name: `${p.path}.md`, text: pageMarkdown(p.title, p.markdown) }));

export const pageMarkdown = (title: string, body: string) => `# ${title.replace(/\s+/g, " ").trim() || "Untitled"}\n\n${body.trim()}\n`;

/** "Title" from "# Title" on the first line (then dropped from the body), else from the file name. */
export function splitTitle(fileBase: string, text: string): { title: string; markdown: string } {
  const src = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  // Not one regex for the whole title line: `(.+?)\s*#*\s*$` backtracks cubically over a long run of spaces.
  const m = /^\s*# +([^\n]*)(?:\n|$)/.exec(src);
  if (m) {
    const line = m[1].trim();
    let end = line.length;
    while (end > 1 && line[end - 1] === "#") end--;
    const title = line.slice(0, end).trim();
    if (title) return { title: title.slice(0, 500), markdown: src.slice(m[0].length).trim() };
  }
  return { title: fileBase.replace(/\s+[0-9a-f]{32}$/i, "").trim().slice(0, 500), markdown: src.trim() };
}

/**
 * Pages from the files of an archive (or one .md). "A/B.md" is a child of "A.md"; a folder without its
 * own .md hangs its pages off the nearest ancestor that has one. Hidden files and __MACOSX are skipped.
 */
export function filesToTree(files: { name: string; text: string }[]): MdPage[] {
  const md = files
    .map((f) => ({ ...f, name: f.name.replace(/\\/g, "/").replace(/^\/+/, "") }))
    .filter((f) => /\.(md|markdown)$/i.test(f.name) && !f.name.split("/").some((part) => part.startsWith(".") || part === "__MACOSX"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const keyOf = (name: string) => name.replace(/\.(md|markdown)$/i, "");
  const keys = new Set(md.map((f) => keyOf(f.name)));
  return md.map((f) => {
    const key = keyOf(f.name);
    let dir = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : null;
    while (dir && !keys.has(dir)) dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : null;
    return { key, parent: dir, ...splitTitle(key.slice(key.lastIndexOf("/") + 1), f.text) };
  });
}
