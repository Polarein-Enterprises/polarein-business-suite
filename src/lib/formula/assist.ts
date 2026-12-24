/*
 * What the formula editor needs besides compile(): suggestions at the caret, the function the caret is in,
 * examples made from the table's own columns, and colours for the text. Pure, and tolerant of half-typed text.
 */
import { check, propType, type Prop } from "./check";
import { canon, FUNCS } from "./funcs";
import { KEYWORDS } from "./functions";
import { scan } from "./lexer";
import { parse } from "./parser";

export type Suggestion = {
  kind: "property" | "function";
  label: string;
  /** property type */
  type?: string;
  /** function: "round(number, places)" */
  signature?: string;
  /** function: what it does */
  help?: string;
  insert: string;
  /** caret offset inside insert after inserting */
  caret: number;
};

const MAX_ITEMS = 8;
const helpOf = (name: string): string | undefined => (Object.hasOwn(FUNCS, name) ? FUNCS[name].help : Object.hasOwn(KEYWORDS, name) ? KEYWORDS[name] : undefined);
/** Names offered while typing: every table function, let and lets, and the two list variables. */
const TABLE_NAMES = [...Object.keys(FUNCS).filter((n) => !FUNCS[n].pageOnly), "let", "lets", "current", "index"];
const PAGE_NAMES = [...TABLE_NAMES, ...Object.keys(FUNCS).filter((n) => FUNCS[n].pageOnly)];

/** "round(number, places): rounds…" → the form and what it does. */
export function splitHelp(help: string): { signature: string; help: string } {
  const close = help.indexOf("): ");
  const at = close >= 0 ? close + 1 : help.indexOf(": ");
  return at < 0 ? { signature: help, help: "" } : { signature: help.slice(0, at), help: help.slice(at + 2) };
}

/** "round()" with the caret between the brackets; a function that takes nothing gets the caret after them. */
export function functionInsert(name: string): { insert: string; caret: number } {
  if (name === "current" || name === "index") return { insert: name, caret: name.length };
  const empty = Object.hasOwn(FUNCS, name) && FUNCS[name].params.length === 0;
  return { insert: `${name}()`, caret: name.length + (empty ? 2 : 1) };
}

const fnItem = (name: string, bracketFollows: boolean): Suggestion => {
  const h = splitHelp(helpOf(name) ?? name);
  return { kind: "function", label: name, signature: h.signature, help: h.help, ...(bracketFollows ? { insert: name, caret: name.length } : functionInsert(name)) };
};
/** Columns whose name starts with the typed words, then those that contain them. */
function columns(among: Prop[], typed: string, insert: (name: string) => string): Suggestion[] {
  const q = typed.toLowerCase();
  const rank = (p: Prop) => {
    const at = p.name.toLowerCase().indexOf(q);
    return at === 0 ? 0 : at > 0 && q.length > 1 ? 1 : 2;
  };
  return among
    .filter((p) => rank(p) < 2)
    .sort((a, b) => rank(a) - rank(b))
    .map((p) => ({ kind: "property" as const, label: p.name, type: p.type, insert: insert(p.name), caret: insert(p.name).length }));
}

/** `page`: a page calculation, where column() and rowCount() work too. */
export function suggest(text: string, caret: number, props: Prop[], related?: Record<string, Prop[]>, selfId?: string, page = false): { from: number; to: number; items: Suggestion[] } | null {
  const NAMES = page ? PAGE_NAMES : TABLE_NAMES;
  const before = text.slice(0, caret), rest = text.slice(caret);
  const cols = props.filter((p) => p.id !== selfId);
  const out = (from: number, to: number, items: Suggestion[]) => (items.length ? { from, to, items: items.slice(0, MAX_ITEMS) } : null);
  const relationOf = (name: string) => props.find((p) => p.type === "relation" && p.name.toLowerCase() === name.trim().toLowerCase());
  const last = scan(before).at(-1);

  if (last?.open && last.kind === "brace") {
    const pulled = /\{([^{}]+)\}\s*\.\s*$/.exec(before.slice(0, last.start));
    const rel = pulled ? relationOf(pulled[1]) : undefined;
    const among = (rel ? (related?.[rel.id] ?? []) : cols).filter((p) => !/[{}]/.test(p.name));
    return out(last.start + 1, caret + (rest[0] === "}" ? 1 : 0), columns(among, before.slice(last.start + 1).trimStart(), (n) => `${n}}`));
  }
  if (last?.open) {
    // Inside a quoted text nothing is offered, except the column name of prop("…
    if (!/\bprop\(\s*$/i.test(before.slice(0, last.start)) || !/["“]/.test(before[last.start])) return null;
    return out(last.start + 1, caret + /^["”]?\)?/.exec(rest)![0].length, columns(cols, before.slice(last.start + 1), (n) => `${JSON.stringify(n).slice(1)})`));
  }

  const word = /[\p{L}\p{N}_]*$/u.exec(before)![0];
  const wordAt = caret - word.length;
  const pulled = /\{([^{}]+)\}\.$/.exec(before.slice(0, wordAt));
  const rel = pulled ? relationOf(pulled[1]) : undefined;
  if (rel) {
    const items = columns((related?.[rel.id] ?? []).filter((p) => !/[{}]/.test(p.name)), word, (n) => `{${n}}`);
    if (items.length) return out(wordAt, caret, items);
  }
  // The longest run of words before the caret that begins a column name wins, so "unit pr" finds {Unit price}.
  const run = /(?:[\p{L}\p{N}_]+ )*[\p{L}\p{N}_]*$/u.exec(before)![0];
  const runAt = caret - run.length;
  const afterDot = before[wordAt - 1] === ".";
  let from = wordAt, found: Suggestion[] = [];
  if (!afterDot)
    for (const m of run.matchAll(/[\p{L}\p{N}_]+/gu)) {
      const typed = run.slice(m.index);
      if (/^[\d\s]*$/.test(typed)) continue;
      found = columns(cols.filter((p) => !/[{}]/.test(p.name)), typed, (n) => `{${n}}`);
      if (found.length) {
        from = runAt + m.index;
        break;
      }
    }
  if (from < wordAt) return out(from, caret, found);
  if (!/^[\p{L}_]/u.test(word)) return out(from, caret, found);
  const w = word.toLowerCase();
  const bracket = /^\s*\(/.test(rest);
  const written = bracket && NAMES.some((n) => n.toLowerCase() === w); // round( is already there: offer nothing
  let fns = written ? [] : NAMES.filter((n) => n.toLowerCase().startsWith(w)).sort((a, b) => a.length - b.length);
  if (!found.length && !fns.length && !written && w.length >= 3) fns = NAMES.filter((n) => splitHelp(helpOf(n) ?? "").help.toLowerCase().includes(w));
  return out(wordAt, caret, [...found, ...fns.map((n) => fnItem(n, bracket))]);
}

/** The innermost known function around the caret, and which of its values the caret is in. */
export function callAt(text: string, caret: number): { name: string; signature: string; help: string; arg: number; params: string[] } | null {
  const src = text.slice(0, caret);
  const segs = scan(src);
  const stack: { name?: string; method: boolean; commas: number }[] = [];
  segs.forEach((g, i) => {
    if (g.kind !== "other") return;
    const c = src[g.start];
    if (c === "(" || c === "[") {
      const prev = segs[i - 1];
      const named = c === "(" && prev?.kind === "word";
      stack.push({ name: named ? src.slice(prev.start, prev.end) : undefined, method: named && src[prev.start - 1] === ".", commas: 0 });
    } else if (c === ")" || c === "]") stack.pop();
    else if ((c === "," || c === ";") && stack.length) stack[stack.length - 1].commas++;
  });
  for (let i = stack.length - 1; i >= 0; i--) {
    const f = stack[i];
    const name = f.name ? canon(f.name) : "";
    const full = name && name !== "prop" ? helpOf(name) : undefined;
    if (!full) continue;
    const { signature, help } = splitHelp(full);
    const params = signature.slice(signature.indexOf("(") + 1, signature.lastIndexOf(")")).split(",").map((s) => s.trim()).filter(Boolean);
    const arg = f.commas + (f.method ? 1 : 0);
    return { name, signature, help, arg: FUNCS[name]?.variadic || params.at(-1) === "…" ? Math.min(arg, Math.max(params.length - 1, 0)) : arg, params };
  }
  return null;
}

/** Examples written with this table's own columns; only those that compile here. */
export function examplesFor(props: Prop[], related?: Record<string, Prop[]>, selfId?: string): { key: "math" | "daysLeft" | "joinText" | "ifElse" | "pulled"; text: string }[] {
  const cols = props.filter((p) => p.id !== selfId);
  const ref = (p: Prop) => (/[{}]/.test(p.name) || p.name.trim() !== p.name ? `prop(${JSON.stringify(p.name)})` : `{${p.name}}`);
  const of = (kind: string, among = cols) => among.filter((p) => propType(p).k === kind);
  const nums = [...cols.filter((p) => p.type === "number"), ...of("number").filter((p) => p.type !== "number")];
  const date = cols.find((p) => p.type === "date") ?? of("date")[0];
  const title = cols.find((p) => p.type === "title");
  const other = cols.find((p) => p.type === "text") ?? of("text").find((p) => p !== title) ?? cols.find((p) => p !== title && p.type !== "button");
  const check0 = cols.find((p) => p.type === "checkbox");
  const rel = cols.find((p) => p.type === "relation" && related?.[p.id]);
  const relNum = rel && related![rel.id].find((p) => p.type === "number");
  const all: [ReturnType<typeof examplesFor>[number]["key"], string | false | undefined][] = [
    ["math", nums.length > 1 ? `round(${ref(nums[0])} * ${ref(nums[1])}, 2)` : nums.length === 1 && `${ref(nums[0])} * 2`],
    ["daysLeft", date && `dateBetween(${ref(date)}, today(), "days")`],
    ["joinText", title && other && `${ref(title)} & " - " & ${ref(other)}`],
    ["ifElse", check0 ? `if(${ref(check0)}, "Yes", "No")` : nums.length > 0 && `if(${ref(nums[0])} > 0, "Yes", "No")`],
    ["pulled", rel ? (relNum ? `sum(${ref(rel)}.${ref(relNum)})` : `count(${ref(rel)})`) : cols.find((p) => p.type === "relation") && `count(${ref(cols.find((p) => p.type === "relation")!)})`],
  ];
  const works = (text: string) => {
    try {
      return !check(parse(text), props, { selfId, related }).errors.length;
    } catch {
      return false;
    }
  };
  return all.flatMap(([key, text]) => (text && works(text) ? [{ key, text }] : []));
}

/** The text in coloured pieces: covers all of it, in order. */
export function paint(text: string): { start: number; end: number; kind: "column" | "function" | "text" | "number" | "plain" }[] {
  const out: ReturnType<typeof paint> = [];
  scan(text).forEach((g) => {
    const called = g.kind === "word" && /^\s*\(/.test(text.slice(g.end));
    const kind = g.kind === "brace" ? "column" : g.kind === "text" || g.kind === "number" ? g.kind : called && helpOf(canon(text.slice(g.start, g.end))) ? "function" : "plain";
    const prev = out.at(-1);
    if (prev && prev.kind === "plain" && kind === "plain") prev.end = g.end;
    else out.push({ start: g.start, end: g.end, kind });
  });
  return out;
}
