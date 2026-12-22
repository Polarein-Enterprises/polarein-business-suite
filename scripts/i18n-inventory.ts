/*
 * 7.8 phase 1: every visible literal string in the source today, per file (messages/inventory.json). The golden-text proof for the
 * language work (GP-14): English must read the same afterwards. Reads source files only, never a database.
 *   pnpm exec tsx scripts/i18n-inventory.ts          rewrite messages/inventory.json (before the sweep only)
 *   pnpm exec tsx scripts/i18n-inventory.ts --check  every listed string is still in its file or in messages/en (general-touchpoints.test.ts runs this)
 * "Visible" is a heuristic: JSX text, visible JSX attributes, and string literals that read like words. It errs towards listing
 * more. A template hole is written {}; an ICU message's {name} counts as the same.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { englishForms } from "./i18n-check";

const ROOTS = ["src/app", "src/components", "src/lib", "src/server", "server"];
const OUT = "messages/inventory.json";
const VISIBLE_ATTR = /^(title|label|placeholder|alt|aria-label|aria-description|aria-placeholder|aria-roledescription|description|hint|tooltip|content|heading|message|confirmLabel|emptyText|empty)$/i;
/** Never words: class names, keys, ids, paths and the like. */
const CODE_ATTR = /^(className|class|key|id|href|src|type|name|role|rel|target|d|viewBox|fill|stroke|variant|size|mode|kind|side|align|value|defaultValue|method|action|autoComplete|inputMode|data-.*)$/;
const CODE_CALL = /^(console\.\w+|sql|require|import|cx|clsx|cn|fetch|new URL|new URLSearchParams|querySelector(All)?|closest|matches|getElementById|addEventListener|removeEventListener|revalidatePath|redirect|set|get|getItem|setItem)$/;

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const words = (s: string) => /\p{L}{2,}/u.test(s);
/** A literal outside JSX that reads like something a person sees: two or more words starting with a capital, or one capitalised word. */
const sentence = (s: string) => (/^["“'(]?[\p{Lu}{]/u.test(s) && /\s/.test(s) && words(s)) || /^\p{Lu}\p{Ll}+[….?!:]?$/u.test(s) || /\p{Ll}{2,} \p{Ll}{2,}.*[.?!…]$/u.test(s);
const sql = (s: string) => /^(select|insert|update|delete|with|create|alter|drop) /i.test(s) && /\b(from|into|set|table|index)\b/i.test(s);

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".") || e.name.startsWith("zz-") || e.name === "test-support") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

export function visibleStrings(file: string, source: string): string[] {
  const found = new Set<string>();
  const add = (s: string) => {
    const t = tidy(s);
    if (t && words(t) && !sql(t)) found.add(t);
  };
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression)) return; // "use server", "use client"
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const name = (ts.isNewExpression(node) ? "new " : "") + node.expression.getText(sf);
      if (CODE_CALL.test(name) || /^console\./.test(name) || name.startsWith("z.enum")) return;
    }
    if (ts.isTaggedTemplateExpression(node)) return;
    if (ts.isJsxText(node)) return void add(node.text);
    if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sf);
      if (CODE_ATTR.test(name)) return;
      if (VISIBLE_ATTR.test(name) && node.initializer && ts.isStringLiteral(node.initializer)) return add(node.initializer.text);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      // A property key is not text.
      if (!(ts.isPropertyAssignment(node.parent) && node.parent.name === node) && sentence(tidy(node.text))) add(node.text);
      return;
    }
    if (ts.isTemplateExpression(node)) {
      const text = node.head.text + node.templateSpans.map((s) => `{}${s.literal.text}`).join("");
      if (sentence(tidy(text))) add(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found].sort();
}

export function inventory(root = process.cwd()): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const file of ROOTS.flatMap((r) => walk(join(root, r))).map((f) => relative(root, f)).sort()) {
    const list = visibleStrings(file, readFileSync(join(root, file), "utf8"));
    if (list.length) out[file] = list;
  }
  return out;
}

/** JSX entities the inventory holds as written. */
const ENTITY: Record<string, string> = { amp: "&", apos: "'", ldquo: "“", rdquo: "”", rsquo: "’" };
const holes = (s: string) => tidy(s.replace(/&(amp|apos|ldquo|rdquo|rsquo);/g, (_, e: string) => ENTITY[e])).replace(/\{[^{}]*\}/g, "{}");
function messages(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const leaves = (v: unknown): string[] => (typeof v === "string" ? [...englishForms(v)].map(holes) : v && typeof v === "object" ? Object.values(v).flatMap(leaves) : []);
  return readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith("_")).flatMap((f) => leaves(JSON.parse(readFileSync(join(dir, f), "utf8"))));
}

/** Strings whose sentence was rebuilt as whole messages; a test pins the wording of each. */
const REWORDED = new Set([
  "src/components/share/AudienceBanner.tsx: Public link on.", // share/audience.test.ts
  "src/components/share/AudienceBanner.tsx: {} A file in Drive keeps your Drive sharing, not PBS's.", // share/audience.test.ts
]);

/** "file: string" for every inventory string that is in neither its file today nor the English messages. */
export function missingStrings(root = process.cwd()): string[] {
  const before = JSON.parse(readFileSync(join(root, OUT), "utf8")) as Record<string, string[]>;
  const now = inventory(root);
  const english = new Set(messages(join(root, "messages/en")));
  return Object.entries(before).flatMap(([file, list]) => {
    const here = new Set((now[file] ?? []).map(holes));
    return list.filter((s) => !here.has(holes(s)) && !english.has(holes(s))).map((s) => `${file}: ${s}`).filter((s) => !REWORDED.has(s));
  });
}

if (process.argv[1]?.endsWith("i18n-inventory.ts")) {
  if (process.argv.includes("--check")) {
    const gone = missingStrings();
    console.log(gone.length ? gone.join("\n") : "every inventory string is still there");
    process.exitCode = gone.length ? 1 : 0;
  } else {
    const all = inventory();
    writeFileSync(OUT, `${JSON.stringify(all, null, 1)}\n`);
    console.log(`${OUT}: ${Object.keys(all).length} files, ${Object.values(all).reduce((n, l) => n + l.length, 0)} strings`);
  }
}
