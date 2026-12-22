/*
 * How much Markdown one import may hold. The parser's time grows with the number of blocks and, for some shapes,
 * with the square of their size, so these are checked before it runs. Measured (4-core box under load): 300 pages
 * of ordinary text parse in under 4 s; each limit on its own stays within a few seconds. A linear pass, pure.
 */
export const MD_LIMITS = {
  chars: 700_000,
  lines: 6_000, // lines with text in them: about one per block
  cells: 10_000,
  depth: 32, // levels of quotes or lists
  marks: 5_000, // * _ ~ ` [ in one paragraph (their squares add up over the file)
  tags: 1_500, // the parser's cost per tag grows fast
  www: 20, // "www." in one unbroken word: cubic
  spaces: 1_000, // in a row: quadratic
  totalChars: 3_000_000,
  totalLines: 30_000,
} as const;

const n = (v: number) => v.toLocaleString("en-US");
const L = MD_LIMITS;
const textLines = (md: string) => md.split("\n").filter((l) => /\S/.test(l));

/** null when the file may be parsed, else one sentence that says which limit it is over. */
export function markdownRefusal(md: string): string | null {
  if (md.length > L.chars) return `This file is too long to import. The limit is ${n(L.chars)} characters; split it and import the parts.`;
  if (textLines(md).length > L.lines) return `This file has too many lines to import. The limit is ${n(L.lines)} lines with text; split it and import the parts.`;
  if (new RegExp(`[ \\t]{${L.spaces + 1}}`).test(md)) return `This file has a very long run of spaces. The limit is ${n(L.spaces)} spaces in a row.`;
  if ((md.match(/<[a-zA-Z/!]/g)?.length ?? 0) > L.tags) return `This file has too much HTML to import. The limit is ${n(L.tags)} HTML tags.`;
  for (const word of md.split(/\s+/)) {
    if (word.length > L.www * 4 && word.split(/www\./i).length - 1 > L.www) return `This file has a word made of many web addresses. The limit is ${L.www} web addresses with no space between them.`;
  }
  let cells = 0;
  let marks = 0;
  let squares = 0;
  const paragraphEnds = () => {
    const over = marks > L.marks;
    squares += marks * marks;
    marks = 0;
    return over || squares > 2 * L.marks * L.marks;
  };
  const tooMarked = `This file has too much formatting close together. The limit is ${n(L.marks)} formatting marks (* _ ~ \` [) in a paragraph.`;
  for (const line of md.split("\n")) {
    const lead = /^[ \t>]*/.exec(line)![0];
    const rest = line.slice(lead.length);
    const listed = /^([-*+]|\d{1,9}[.)])[ \t]/.test(rest);
    if (lead.split(">").length - 1 > L.depth || (listed && lead.replace(/\t/g, "    ").length > L.depth * 4)) return `This file nests too deeply to import. The limit is ${L.depth} levels of quotes or lists.`;
    if (rest.startsWith("|")) cells += rest.split("|").length - 1;
    // A blank line, a list item, a heading or a table row starts a new run of text for the parser.
    if ((!rest || listed || /^[#|]/.test(rest)) && paragraphEnds()) return tooMarked;
    marks += line.match(/[*_~`[]/g)?.length ?? 0;
  }
  if (paragraphEnds()) return tooMarked;
  if (cells > L.cells) return `This file's tables are too large to import. The limit is ${n(L.cells)} table cells; import a large table as CSV.`;
  return null;
}

/** The same per file, then a total for everything in one .zip. */
export function markdownZipRefusal(pages: { title: string; markdown: string }[]): string | null {
  let chars = 0;
  let lines = 0;
  for (const p of pages) {
    const why = markdownRefusal(p.markdown);
    if (why) return pages.length > 1 ? `“${p.title.slice(0, 80)}”: ${why}` : why;
    chars += p.markdown.length;
    lines += textLines(p.markdown).length;
  }
  if (chars > L.totalChars) return `This import is too large. The limit is ${n(L.totalChars)} characters in all; import it in parts.`;
  if (lines > L.totalLines) return `This import is too large. The limit is ${n(L.totalLines)} lines with text in all; import it in parts.`;
  return null;
}
