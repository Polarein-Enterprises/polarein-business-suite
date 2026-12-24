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

/* What must not be written into a screen (scripts/i18n-check.ts): the same visible attributes, held to JSX. */
const KEPT_ELEMENTS = new Set(["code", "kbd", "pre", "style", "script"]);
/** Brands, key names and units read the same in every language. */
const SAME_IN_EVERY_LANGUAGE =
  /(https?:\/\/\S*)|\b(\d*(rem|em|px|ms)|STARTTLS|TLS|PBS|Polarein|Business Suite|Google( (Meet|Drive|Docs|Sheets|Slides|Calendar|Workspace))?|Gmail|Zoom|Microsoft( Teams)?|Jitsi|Webex|Slack|Notion|Claude|Anthropic|GitHub|Markdown|LaTeX|Enter|Esc|Escape|Tab|Shift|Ctrl|Alt|Cmd|Space|Backspace|Delete|AM|PM|px|r?em|[kKMG]B|ms|CSV|PDF|HTML|URL|API|ID|AI|QR|MCP)\b/g;

/** Literal words written as JSX text or as a visible attribute, including either side of a condition. */
export function fixedText(file: string, source: string): string[] {
  const found = new Set<string>();
  const add = (s: string) => {
    const t = tidy(s);
    if (words(t.replace(/&#?\w+;/g, " ").replace(SAME_IN_EVERY_LANGUAGE, " ").replace(/\{\}/g, " "))) found.add(t);
  };
  /** The strings an expression can put on the screen; not what it compares, looks up or passes to a function. */
  const shown = (e: ts.Expression) => {
    if (ts.isStringLiteralLike(e)) add(e.text);
    else if (ts.isTemplateExpression(e)) {
      add(e.head.text + e.templateSpans.map((s) => `{}${s.literal.text}`).join(""));
      e.templateSpans.forEach((s) => shown(s.expression));
    } else if (ts.isConditionalExpression(e)) [e.whenTrue, e.whenFalse].forEach(shown);
    else if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) shown(e.expression);
    else if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.PlusToken) shown(e.left);
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.AmpersandAmpersandToken) shown(e.right);
    }
  };
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && KEPT_ELEMENTS.has(node.openingElement.tagName.getText(sf))) return void visit(node.openingElement);
    if (ts.isJsxText(node)) add(node.text);
    else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) shown(node.expression);
    else if (ts.isJsxAttribute(node) && VISIBLE_ATTR.test(node.name.getText(sf)) && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) add(node.initializer.text);
      else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) shown(node.initializer.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found];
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
  "src/server/actions.ts: The sidebar changed. Refresh and try again.", // the drop works now, also between two teamspaces in the same place (positions.db.test.ts)
  "src/server/meetings/jobs.ts: The speech service couldn't transcribe this file: {}", // it showed people the server's own error, with paths; now "The recording couldn't be transcribed." (r37.db.test.ts)
  "src/server/meetings/summary.ts: Created from the meeting {}, {}", // PRD 7.3: both ways make the same task now, with "From meeting: …" (meetings/tasks.ts)
  "src/components/share/ViewAsClient.tsx: No clients yet", // 7.6 AC-13: a client with nothing shared can be previewed too, so the list is never empty
  "src/components/meetings/meeting/MeetingShare.tsx: Clients are guests of the organisation: at most {}; they see the summary and action items, agenda, join link and attendee names until you change it. Groups and teamspaces reach members only, never clients.", // 7.6: clients groups do reach guests
  "src/components/share/AudienceBanner.tsx: Public link on.", // share/audience.test.ts
  "src/components/database/DatabaseView.tsx: Temporary · Reset", // 7.2 TB-3 logic 11: the "Unsaved changes" bar (Save, Reset); server/view-save.db.test.ts
  "src/components/database/DatabaseView.tsx: Clear temporary view filters and sorts",
  "src/components/share/AudienceBanner.tsx: {} A file in Drive keeps your Drive sharing, not PBS's.", // share/audience.test.ts
  "src/components/settings/api/ApiScreen.tsx: Expires in (days)", // PRD 7.7: an "Expires" list now (30 days, 90 days, 1 year, Never)
  "src/server/api/openapi.ts: A table's rows", // now says how to filter and sort
  "src/server/api/services.ts: That field doesn't exist in this table.", // same words, now in api/row-input.ts (api/api-gaps.db.test.ts)
  "src/components/database/ImportSpreadsheetDialog.tsx: Up to 10 MB, 5,000 rows per sheet. For .xls, save as .xlsx or CSV first.", // PRD 7.2 TB-12: 50,000 rows
  "src/components/database/ImportSpreadsheetDialog.tsx: couldn’t be read and", // TB-12 logic 6: the line is skipped now; server/table-writes.db.test.ts
  "src/components/database/ImportSpreadsheetDialog.tsx: left empty",
  "src/components/meetings/live/RecoverRecording.tsx: {} arrived after the recording was finished and were not kept.", // no longer true: lib/meetings/capture-rules.test.ts
  "src/components/meetings/meeting/MeetingPage.tsx: Reschedule…", // the ••• item is gone: the pencil beside the time is the one Reschedule
  "src/components/workspace/hub.tsx: Open Meetings", // the empty meetings widget's link is gone: its "All meetings" header link is always there
  "src/server/actions.ts: A page can't move inside itself.", // same words, the check is now in server/page-tree.ts
  "src/lib/meetings/notes-page.ts: Detailed notes", // meeting-notes-7: the notes page has Decisions, Open questions and Discussion (lib/meetings/notes.test.ts)
  "src/lib/meetings/notes-page.ts: Key facts",
  "src/lib/meetings/parts.ts: Key facts",
  "src/server/meetings/summary.ts: Follow-up: {}", // now the topic "Follow-ups"
  "src/server/mailer.ts: Couldn't set up SMTP.", // the transport is built at the first send, so each mail records the real error instead
  "src/components/settings/meetings/MeetingSettings.tsx: Claude writes the summary, decisions, action items and enhanced notes.", // Claude now tidies the transcript first, and the hint says so
  // 23 Dec (Aman): Share follows Claude's dialog, with one field and "Email the notes"; the notes page is an outline.
  "src/components/meetings/meeting/MeetingShare.tsx: (owner) has full access.",
  "src/components/meetings/meeting/MeetingShare.tsx: Add people, groups, teamspaces",
  "src/components/meetings/meeting/MeetingShare.tsx: Everyone you add sees the summary. You choose what else. Nothing is emailed.",
  "src/components/meetings/meeting/MeetingShare.tsx: Not shared with anyone yet. Attendees have access through the attendee list.",
  "src/components/meetings/meeting/MeetingShare.tsx: Opens only for people who already have access.",
  "src/components/meetings/meeting/MeetingShare.tsx: Search people, groups and teamspaces",
  "src/components/meetings/meeting/MeetingShare.tsx: The owner",
  "src/lib/meetings/notes-page.ts: Full notes",
  "src/lib/meetings/notes-page.ts: {}Meeting Notes - {}",
  // 24 Dec (Aman): our own notetaker also says in the chat that it records.
  "src/lib/meetings/notetaker.ts: {} joined the call as a visible participant. Its name in the participant list told everyone who was there that the meeting is being recorded and transcribed.",
  // 24 Dec (Aman): formulas, rollups, totals, groups and page calculations in plainer words; every choice is still there.
  "src/components/database/FormulaEditor.tsx: Returns",
  "src/components/database/FormulaEditor.tsx: {Hours} * 2",
  "src/components/database/FormulaEditor.tsx: {Name} & \" - \" & toText({Hours})",
  "src/components/database/FormulaEditor.tsx: {} field",
  "src/components/database/cell-registry.tsx: Allow several rows on the target table",
  "src/components/database/cell-registry.tsx: Name on target",
  "src/components/database/cell-registry.tsx: Show on target table (two-way)",
  "src/components/database/toolbar/GroupEditor.tsx: Relative",
  "src/components/editor/calc/CalcBlock.tsx: Toggle (true / false)",
  "src/components/editor/calc/GraphBlock.tsx: {Price} * {Qty}",
  "src/lib/calc/graph.ts: No operation",
  "src/lib/formula/check.ts: Both results of ? : should be the same type, but one is {} and the other {}.",
  "src/lib/formula/check.ts: Both results of if() should be the same type, but one is {} and the other {}.",
  "src/lib/formula/check.ts: The condition before ? should be true/false, but this is {}.",
  "src/lib/formula/check.ts: There is nothing called \"{}\".{}",
  "src/lib/formula/check.ts: You can't add {} to text with +: {} is {}. Use & to join text, with toText({}) for a {}.",
  "src/lib/formula/check.ts: ifs() needs a true/false condition here, but this is {}.",
  "src/lib/formula/check.ts: not needs a true/false value, but this is {}.",
  "src/lib/formula/check.ts: {} needs true/false values, but this is {}.",
  "src/lib/formula/functions.ts: dateAdd(date, amount, unit): moves a date forward, as in dateAdd(prop(\"Due\"), 1, \"months\").",
  "src/lib/formula/functions.ts: dateBetween(a, b, unit): a − b in whole units, as in dateBetween(prop(\"End\"), prop(\"Start\"), \"days\").",
  "src/lib/formula/functions.ts: dateSubtract(date, amount, unit): moves a date back.",
  "src/lib/formula/functions.ts: if(condition, then, else): picks a value by a condition.",
  "src/lib/formula/lexer.ts: This {property} is missing its closing }.",
  "src/lib/formula/parser.ts: \"{}\" can't start an expression.",
  "src/lib/formula/parser.ts: Expected , or ) here.",
  "src/lib/formula/parser.ts: Expected an operator or the end of the formula here.",
  "src/lib/formula/parser.ts: Expected {} here.",
  "src/lib/formula/parser.ts: The formula ends early.",
  "src/lib/formula/parser.ts: The formula ends early: expected {}.",
]);
/** Instructions to the model (not screen text) that changed on purpose, matched by how they start. */
const PROMPTS = [
  "src/lib/meetings/prompt.ts: ", // meeting-notes-7: the notes template (docs/meetings/NOTES-TEMPLATE.md)
  "src/lib/meetings/ask.ts: You answer questions about a firm's past meetings.", // 24 Dec: the passages carry a kind and a date now
];

/** "file: string" for every inventory string that is in neither its file today nor the English messages. */
export function missingStrings(root = process.cwd()): string[] {
  const before = JSON.parse(readFileSync(join(root, OUT), "utf8")) as Record<string, string[]>;
  const now = inventory(root);
  const english = new Set(messages(join(root, "messages/en")));
  return Object.entries(before).flatMap(([file, list]) => {
    const here = new Set((now[file] ?? []).map(holes));
    return list.filter((s) => !here.has(holes(s)) && !english.has(holes(s))).map((s) => `${file}: ${s}`).filter((s) => !REWORDED.has(s) && !PROMPTS.some((p) => s.startsWith(p)));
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
