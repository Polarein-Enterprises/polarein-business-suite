/*
 * 7.8 GP-14: `tsx scripts/i18n-check.ts` fails on invalid message syntax, HTML in a message, missing or unused keys, and
 * languages whose keys or placeholders differ from English. Reads files only. Rules for writers: src/i18n/config.ts.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createTranslator } from "next-intl";
import ts from "typescript";
import { AREA_NAME, DEFAULT_LOCALE, RICH_TAG } from "../src/i18n/config";
import { fixedText } from "./i18n-inventory";

type Node = string | { arg: string; kind: string; branches?: Node[][] } | { tag: string; children: Node[] };

/** The part of ICU MessageFormat PBS uses (next-intl's own parser isn't a direct dependency). Throws on a syntax error. */
export function parseMessage(message: string): Node[] {
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`${what} at position ${i}`);
  };
  const match = (re: RegExp) => {
    re.lastIndex = i;
    const m = re.exec(message);
    if (m) i = re.lastIndex;
    return m;
  };
  function nodes(plural: boolean, tag?: string): Node[] {
    const out: Node[] = [];
    let text = "";
    const push = (node?: Node) => {
      if (text) out.push(text);
      text = "";
      if (node !== undefined) out.push(node);
    };
    while (i < message.length) {
      const c = message[i]!;
      const next = message[i + 1] ?? "";
      if (c === "'") {
        if (next === "'") {
          text += "'";
          i += 2;
        } else if (/[{}<>]/.test(next) || (plural && next === "#")) {
          // Quoted literal: up to the next single apostrophe.
          for (i++; i < message.length; i++) {
            if (message[i] === "'") {
              if (message[i + 1] !== "'") break;
              i++;
            }
            text += message[i];
          }
          i++;
        } else {
          text += c;
          i++;
        }
      } else if (c === "{") {
        push(argument(plural));
      } else if (c === "}") {
        if (tag !== undefined) fail(`"<${tag}>" is not closed`);
        break;
      } else if (c === "<" && /[a-zA-Z!/]/.test(next)) {
        const close = match(/<\/([a-zA-Z][\w-]*)>/y);
        if (close) {
          if (close[1] !== tag) fail(`HTML or unmatched tag "${close[0]}"`);
          push();
          return out;
        }
        const open = match(/<([a-zA-Z][\w-]*)>/y) ?? fail("HTML in the message");
        if (!RICH_TAG.test(open[1]!)) fail(`HTML tag "${open[0]}"`);
        push({ tag: open[1]!, children: nodes(plural, open[1]) });
      } else if (c === "&" && match(/&(#\d+|#x[\da-fA-F]+|[a-zA-Z]{2,});/y)) {
        fail("HTML entity");
      } else {
        text += c === "#" && plural ? "{#}" : c;
        i++;
      }
    }
    if (tag !== undefined) fail(`"<${tag}>" is not closed`);
    push();
    return out;
  }
  function argument(inPlural: boolean): Node {
    const head = match(/\{\s*(\w+)\s*(?:,\s*(\w+)\s*)?/y) ?? fail("Bad placeholder");
    const [, arg, kind = ""] = head;
    if (!kind) {
      if (message[i++] !== "}") fail("Unclosed placeholder");
      return { arg: arg!, kind };
    }
    if (!["plural", "select", "selectordinal"].includes(kind)) fail(`"{${arg}, ${kind}}": format the value in code instead`);
    if (!match(/,\s*/y)) fail("Missing branches");
    const names: string[] = [];
    const branches: Node[][] = [];
    for (let m; (m = match(/\s*(=\d+|\w+)\s*\{/y)); ) {
      names.push(m[1]!);
      branches.push(nodes(inPlural || kind !== "select"));
      if (message[i++] !== "}") fail("Unclosed branch");
    }
    if (!names.includes("other")) fail(`"{${arg}, ${kind}}" needs an "other" branch`);
    if (!match(/\s*\}/y)) fail("Unclosed placeholder");
    return { arg: arg!, kind, branches };
  }
  const out = nodes(false);
  if (i < message.length) fail('Stray "}"');
  return out;
}

/** Argument and tag names: what every language must share. */
function placeholders(list: Node[], into = new Map<string, string>()) {
  for (const n of list) {
    if (typeof n === "string") continue;
    if ("tag" in n) {
      into.set(`<${n.tag}>`, "");
      placeholders(n.children, into);
    } else {
      if (n.kind || !into.has(n.arg)) into.set(n.arg, n.kind);
      n.branches?.forEach((b) => placeholders(b, into));
    }
  }
  return into;
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/** How code wrote a plural before it was a message: `row${n === 1 ? "" : "s"}` and `${n === 1 ? "row" : "rows"}`. */
function pluralHoles(forms: string[]): string[] {
  const [a, ...rest] = forms;
  return rest.flatMap((b) => {
    let from = 0;
    while (from < a.length && a[from] === b[from]) from++;
    let end = 0;
    while (end < Math.min(a.length, b.length) - from && a.at(-1 - end) === b.at(-1 - end)) end++;
    const [head, tail] = [a.slice(0, from), end ? a.slice(-end) : ""];
    return [`${head}{}${tail}`, `${head.replace(/\S+$/, "")}{}${tail.replace(/^\S+/, "")}`];
  });
}

/** Every literal form of a message, as messages/inventory.json writes strings: {} for a value, plus the pieces around values and tags. */
export function englishForms(message: string): Set<string> {
  const pieces = new Set<string>();
  const whole = (list: Node[]): string[] => {
    let out = [""];
    let run = [""];
    const cut = () => {
      run.forEach((r) => pieces.add(tidy(r)));
      run = [""];
    };
    for (const n of list) {
      let part: string[];
      if (typeof n === "string") {
        part = [n.replaceAll("{#}", "{}")];
        n.split("{#}").forEach((p) => pieces.add(tidy(p)));
        run = run.map((r) => r + part[0]);
      } else {
        cut();
        part = "tag" in n ? whole(n.children) : n.branches ? n.branches.flatMap(whole) : ["{}"];
        if (!("tag" in n) && n.branches) part.push(...pluralHoles(part));
      }
      out = out.flatMap((o) => part.map((p) => o + p));
    }
    cut();
    return out;
  };
  for (const s of whole(parseMessage(message))) pieces.add(tidy(s));
  pieces.delete("");
  return pieces;
}

/** key → message of one language folder, keys starting with the area. */
function flatten(dir: string, problems: string[], name: string): Map<string, string> {
  const out = new Map<string, string>();
  const add = (prefix: string, value: unknown) => {
    if (typeof value === "string") out.set(prefix, value);
    else if (value && typeof value === "object" && !Array.isArray(value))
      for (const [k, v] of Object.entries(value)) {
        if (k.includes(".")) problems.push(`${name}: ${prefix}: the key "${k}" has a dot`);
        add(`${prefix}.${k}`, v);
      }
    else problems.push(`${name}: ${prefix} is not text`);
  };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "_meta.json").sort()) {
    const area = file.slice(0, -5);
    if (!AREA_NAME.test(area)) problems.push(`${name}/${file}: bad area name`);
    try {
      add(area, JSON.parse(readFileSync(join(dir, file), "utf8")));
    } catch (e) {
      problems.push(`${name}/${file}: ${(e as Error).message}`);
    }
  }
  return out;
}

/** The installed engine's own verdict, so nothing passes here that would fail on screen. */
function engineError(locale: string, message: string, args: Map<string, string>): string | undefined {
  let error: string | undefined;
  const t = createTranslator<Record<string, any>, never>({ locale, messages: { m: message }, onError: (e) => (error = e.message) });
  const values = Object.fromEntries([...args].map(([k, kind]) => (k.startsWith("<") ? [k.slice(1, -1), (c: unknown) => c] : [k, /plural|ordinal/.test(kind) ? 1 : "x"])));
  t.rich("m" as never, values as never);
  return error;
}

function sources(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".") || e.name.startsWith("zz-")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const MAKERS = new Set(["useTranslations", "getTranslations", "translator"]);
const METHODS = new Set(["rich", "markup", "raw", "has"]);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Follows `const t = useTranslations("ns")` and its calls. A translator passed on, or a key held in a variable, uses all of its namespace. */
function scan(file: string, source: string, used: (pattern: RegExp, missing?: string) => void) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  type Scope = Map<string, string | null>;
  const scopes: Scope[] = [new Map()];
  const lookup = (name: string) => scopes.findLast((s) => s.has(name))?.get(name);
  const literal = (n?: ts.Node) => (n && ts.isStringLiteralLike(n) ? n.text : undefined);
  const under = (ns: string) => new RegExp(ns ? `^${escapeRe(ns)}(\\.|$)` : "");

  /** The namespace a `useTranslations(…)` style call binds, or undefined when it is not one. */
  function namespaceOf(init: ts.Expression | undefined): string | undefined {
    const call = init && ts.isAwaitExpression(init) ? init.expression : init;
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !MAKERS.has(call.expression.text)) return;
    const arg = call.arguments[call.expression.text === "translator" ? 1 : 0];
    if (arg && ts.isObjectLiteralExpression(arg)) {
      const p = arg.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && x.name.getText(sf) === "namespace");
      return literal(p?.initializer) ?? "";
    }
    return literal(arg) ?? "";
  }

  function key(ns: string, arg: ts.Expression | undefined, method: string) {
    const full = (k: string) => (ns ? `${ns}.${k}` : k);
    if (arg && ts.isConditionalExpression(arg)) return void [arg.whenTrue, arg.whenFalse].forEach((a) => key(ns, a, method));
    const text = literal(arg);
    if (text !== undefined) return used(method === "raw" || method === "has" ? under(full(text)) : new RegExp(`^${escapeRe(full(text))}$`), method === "has" ? undefined : full(text));
    if (arg && ts.isTemplateExpression(arg)) {
      const parts = [arg.head.text, ...arg.templateSpans.map((s) => s.literal.text)];
      return used(new RegExp(`^${escapeRe(full(""))}${parts.map(escapeRe).join(".*")}$`), full(parts.join("*")));
    }
    used(under(ns));
  }

  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node)) return;
    const opens = ts.isFunctionLike(node) || ts.isBlock(node);
    if (opens) scopes.push(new Map());
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name)) {
      // Any other declaration of the name shadows an outer translator.
      scopes.at(-1)!.set(node.name.text, namespaceOf(node.initializer) ?? null);
    } else if (ts.isIdentifier(node)) {
      const ns = lookup(node.text);
      const p = node.parent;
      const isName = (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node) || ts.isJsxAttribute(p);
      if (typeof ns === "string" && !isName) {
        if (ts.isCallExpression(p) && p.expression === node) key(ns, p.arguments[0], "t");
        else if (ts.isPropertyAccessExpression(p) && METHODS.has(p.name.text) && ts.isCallExpression(p.parent)) key(ns, p.parent.arguments[0], p.name.text);
        else used(under(ns));
      }
    }
    ts.forEachChild(node, visit);
    if (opens) scopes.pop();
  };
  visit(sf);
}

/** Stays in English on purpose: a file or a folder (ending in "/"), all of it or one string. An entry that matches nothing is an error. */
export type Allowed = { file: string; text?: string; reason: string };
const ALLOWED: Allowed[] = [
  { file: "src/app/global-error.tsx", text: "Something went wrong.", reason: "the root error screen renders without the language provider" },
  { file: "src/app/global-error.tsx", text: "Reload", reason: "the root error screen renders without the language provider" },
  { file: "src/components/database/FormulaEditor.tsx", text: "{Hours} * 2", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/CalcBlock.tsx", text: "Price * Qty", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/GraphBlock.tsx", text: "{Price} * {Qty}", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/GraphBlock.tsx", text: "sequence(1, 10)", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/GraphBlock.tsx", text: "A * sin(x)", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/GraphBlock.tsx", text: "map(x, current ^ 2)", reason: "an example in the formula language" },
  { file: "src/components/editor/calc/GraphBlock.tsx", text: "Graph{} ({})", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/database/cell-registry.tsx", text: "TASK", reason: "an example ID prefix" },
  { file: "src/components/database/cells.tsx", text: "hh:mm", reason: "the duration format to type" },
  { file: "src/components/editor/VideoBlocks.tsx", text: "Video", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/VideoBlocks.tsx", text: "Add video", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/driveFile.tsx", text: "Drive file", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/driveFolder.tsx", text: "Drive folder", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/fileBlock.tsx", text: "Add file", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/linkToPage.tsx", text: "Untitled", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/meetingLink.tsx", text: "Untitled meeting", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/reminder.tsx", text: "(reminder)", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/tableBlock.tsx", text: "Inline table (open in PBS to view)", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/tableBlock.tsx", text: "Linked database view (open in PBS to view)", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/components/ComponentBlock.tsx", text: "Component", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/components/ComponentBlock.tsx", text: "(open the page in PBS to see it live)", reason: "readable HTML written into exports, search and copy, which stays English" },
  { file: "src/components/editor/blocks/synced.tsx", text: "#pbs-synced:…", reason: "the shape of a synced block reference" },
  { file: "src/components/page-tools/PageMenu.tsx", text: "Ag", reason: "a type sample" },
  { file: "src/components/page/PageView.tsx", text: "Page title", reason: "code and CSS select on this label" },
  { file: "src/components/page/PageView.tsx", text: "Breadcrumb", reason: "code and CSS select on this label" },
  { file: "src/components/setup/SetupWizard.tsx", text: "example.com", reason: "an example domain" },
  { file: "src/components/settings/GeneralDefaults.tsx", text: "example.com", reason: "an example domain" },
  { file: "src/components/settings/SettingsEditor.tsx", text: '"Fira Code", Menlo, monospace', reason: "an example font list" },
  { file: "src/components/settings/org/OrgBillingForm.tsx", text: "29ABCDE1234F1Z5", reason: "an example GSTIN" },
  // unfinished: another part of the language sweep still owns these. Remove each once it is moved.
  { file: "src/components/auth/", reason: "unfinished" },
  { file: "src/app/login/page.tsx", reason: "unfinished" },
];

/** Words written straight into a screen instead of messages/en (7.8 GP-14). */
function fixedTextProblems(root: string, allowed: Allowed[]): string[] {
  const used = new Set<Allowed>();
  const problems = ["src/components", "src/app"]
    .flatMap((r) => sources(join(root, r)))
    .filter((f) => f.endsWith(".tsx"))
    .sort()
    .flatMap((path) => {
      const file = relative(root, path);
      return fixedText(file, readFileSync(path, "utf8")).flatMap((text) => {
        const matches = allowed.filter((a) => (a.file.endsWith("/") ? file.startsWith(a.file) : a.file === file) && (a.text === undefined || a.text === text));
        matches.forEach((a) => used.add(a));
        return matches.length ? [] : [`${file}: fixed text "${text}": move it to messages/${DEFAULT_LOCALE}`];
      });
    });
  return [...problems, ...allowed.filter((a) => !used.has(a)).map((a) => `allowlist: ${a.file}${a.text === undefined ? "" : ` "${a.text}"`} matches nothing: remove it`)];
}

/** `allowed` is the list for this repository; a test project passes its own. */
export function check(root = process.cwd(), allowed: Allowed[] = root === process.cwd() ? ALLOWED : []): string[] {
  const problems: string[] = [];
  const dir = join(root, "messages");
  const languages = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const english = flatten(join(dir, DEFAULT_LOCALE), problems, DEFAULT_LOCALE);
  const shapes = new Map<string, Map<string, string>>();

  for (const lang of [DEFAULT_LOCALE, ...languages.filter((l) => l !== DEFAULT_LOCALE)]) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, lang, "_meta.json"), "utf8"));
      if (!meta.name || !meta.nativeName || !["ltr", "rtl"].includes(meta.dir)) throw new Error("needs name, nativeName and dir (ltr or rtl)");
    } catch (e) {
      problems.push(`${lang}/_meta.json: ${(e as Error).message}`);
    }
    const messages = lang === DEFAULT_LOCALE ? english : flatten(join(dir, lang), problems, lang);
    for (const [k, message] of messages) {
      let shape: Map<string, string>;
      try {
        shape = placeholders(parseMessage(message));
        const error = engineError(lang, message, shape);
        if (error) throw new Error(error);
      } catch (e) {
        problems.push(`${lang}: ${k}: ${(e as Error).message}`);
        continue;
      }
      if (lang === DEFAULT_LOCALE) {
        shapes.set(k, shape);
        continue;
      }
      const base = shapes.get(k);
      const print = (m: Map<string, string>) => [...m].map(([a, kind]) => (kind ? `${a}:${kind}` : a)).sort().join(" ");
      if (base && print(base) !== print(shape)) problems.push(`${lang}: ${k}: placeholders differ from English (${print(base) || "none"} / ${print(shape) || "none"})`);
      if (!english.has(k)) problems.push(`${lang}: ${k} is not in English`);
    }
    if (lang !== DEFAULT_LOCALE) for (const k of english.keys()) if (!messages.has(k)) problems.push(`${lang}: ${k} is missing`);
  }

  const unused = new Set(english.keys());
  for (const file of ["src", "server", "scripts"].flatMap((r) => sources(join(root, r))).sort()) {
    const source = readFileSync(file, "utf8");
    if (!/useTranslations|getTranslations|translator\(/.test(source)) continue;
    scan(file, source, (pattern, missing) => {
      let found = false;
      for (const k of english.keys())
        if (pattern.test(k)) {
          unused.delete(k);
          found = true;
        }
      if (!found && missing !== undefined) problems.push(`${relative(root, file)}: the key "${missing}" is missing from messages/${DEFAULT_LOCALE}`);
    });
  }
  for (const k of unused) problems.push(`${DEFAULT_LOCALE}: ${k} is not used anywhere`);
  return [...problems, ...fixedTextProblems(root, allowed)];
}

if (process.argv[1]?.endsWith("i18n-check.ts")) {
  const problems = check();
  console.log(problems.length ? problems.join("\n") : "messages are in order");
  process.exitCode = problems.length ? 1 : 0;
}
