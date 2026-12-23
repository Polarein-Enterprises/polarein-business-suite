import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { AppError } from "../server/app-error";
import { errorText, ownSentence, refusalDigest } from "./refusal";

/** What reaches the browser in production: React keeps the digest Next returns, and drops the message. */
const inProduction = (digest: string) => Object.assign(new Error("An error occurred in the Server Components render."), { digest: JSON.parse(JSON.stringify(digest)) as string });

test("Next keeps a digest that is already set, so a refusal's sentence reaches the person", () => {
  // The real handler of the installed Next: an update that stops respecting the digest fails here.
  createRequire(import.meta.url)("next/dist/server/node-environment-baseline"); // what its server sets up first
  const { createReactServerErrorHandler } = createRequire(import.meta.url)("next/dist/server/app-render/create-error-handler") as {
    createReactServerErrorHandler: (...args: unknown[]) => (e: unknown) => string | undefined;
  };
  const handle = createReactServerErrorHandler(false, false, new Map(), () => {}, undefined);
  const said = 'आपको यह "पेज" खोलने की अनुमति नहीं है।\nNaya line: <b>&</b>';
  const digest = handle(new AppError("FORBIDDEN", said));
  assert.equal(errorText(inProduction(digest!), "general"), said);

  // Anything else: the screen's own sentence, never the inner text.
  const inner = handle(new Error('duplicate key value violates "users_email"'));
  assert.doesNotMatch(inner!, /duplicate|PBS/);
  assert.equal(errorText(inProduction(inner!), "general"), "general");

  // redirect() and notFound() are untouched.
  const nav = createRequire(import.meta.url)("next/navigation") as { redirect: (to: string) => never; notFound: () => never };
  for (const go of [() => nav.redirect("/x"), () => nav.notFound()]) {
    let thrown: { digest?: string } = {};
    try {
      go();
    } catch (e) {
      thrown = e as { digest?: string };
    }
    const before = thrown.digest;
    assert.match(before!, /^NEXT_/);
    assert.equal(handle(thrown), before);
    assert.equal(errorText(thrown, "general"), "general");
  }
});

test("errorText: capped, a browser error keeps its words, an empty one the general sentence", () => {
  assert.equal(errorText(inProduction(refusalDigest("क".repeat(5000))), "g"), "क".repeat(1000));
  assert.equal(errorText(new Error("No microphone."), "g"), "No microphone.");
  assert.equal(errorText(new Error(""), "g"), "g");
  assert.equal(errorText(undefined, "g"), "g");
  assert.equal(errorText(inProduction("1234567"), "g"), "g");
});

test("ownSentence passes our own checks' words and throws everything else on", () => {
  assert.equal(ownSentence(new Error("That isn't a valid amount.")), "That isn't a valid amount.");
  for (const e of [new TypeError("x is not a function"), Object.assign(new Error("ENOENT: /srv/secret"), { code: "ENOENT" }), new (class DbError extends Error {})("select …")]) assert.throws(() => ownSentence(e), (t) => t === e);
});

/** Files whose code runs in the browser. */
function browserFiles(): string[] {
  const all = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((f) => path.join("src", f))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  return all.filter((f) => f.startsWith("src/components/") || f === "src/lib/upload-client.ts" || /^\s*(\/\*[\s\S]*?\*\/\s*)?["']use client["']/.test(readFileSync(f, "utf8")));
}

/** Where a caught error's own text or digest is read: "file:line". */
function shown(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const caught = new Set<string>(); // catch variables and rejection handlers
  const typed = new Set<string>(); // parameters typed unknown or Error: only .message counts (String(value) formats a cell)
  const inner = (n: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) ? inner(n.expression) : n);
  const visit = (node: ts.Node) => {
    const added: [Set<string>, string][] = [];
    const add = (name: ts.BindingName | undefined, to = caught) => {
      if (name && ts.isIdentifier(name) && !to.has(name.text)) to.add(name.text), added.push([to, name.text]);
    };
    // An error boundary: function X({ error }: { error: Error }).
    if (ts.isFunctionDeclaration(node))
      for (const p of node.parameters)
        if (ts.isObjectBindingPattern(p.name) && /\berror\b[^;}]*\bError\b/.test(p.type?.getText() ?? "")) for (const e of p.name.elements) if (e.name.getText() === "error") add(e.name, typed);
    if (ts.isCatchClause(node)) add(node.variableDeclaration?.name);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const call = node.parent;
      const handler = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ((call.expression.name.text === "catch" && call.arguments[0] === node) || (call.expression.name.text === "then" && call.arguments[1] === node));
      for (const p of node.parameters) if (handler || /^(unknown|Error)$/.test(p.type?.getText() ?? "")) add(p.name, handler ? caught : typed);
    }
    const at = () => found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    if (ts.isPropertyAccessExpression(node)) {
      const of = inner(node.expression);
      if ((node.name.text === "message" || node.name.text === "digest") && ts.isIdentifier(of) && (caught.has(of.text) || typed.has(of.text))) at();
    }
    if (ts.isCallExpression(node) && node.expression.getText() === "String" && node.arguments[0] && ts.isIdentifier(node.arguments[0]) && caught.has(node.arguments[0].text)) at();
    ts.forEachChild(node, visit);
    for (const [set, name] of added) set.delete(name);
  };
  visit(source);
  return found;
}

test("no screen shows a caught error's own message: errorText does", () => {
  // The check itself, on what it has to catch.
  assert.equal(shown("a.ts", "try {} catch (e) { say(e instanceof Error ? e.message : 1); }").length, 1);
  assert.equal(shown("a.ts", "go().catch((err) => say((err as Error).message));\ngo().then(ok, (x) => say(String(x)));").length, 2);
  assert.equal(shown("a.ts", "const msg = (e: unknown) => (e as Error).message;").length, 1);
  assert.equal(shown("a.tsx", "function Boundary({ error }: { error: Error }) { return <p>{error.digest}</p>; }").length, 1);
  assert.equal(shown("a.ts", "const r = await act(); say(r.message); try {} catch (e) { say(errorText(e, 'x')); }").length, 0);

  // Errors these two only ever get from the browser's own libraries.
  const BROWSER_ONLY = new Set(["src/components/editor/blocks/equation.tsx"]);
  const files = browserFiles();
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => !BROWSER_ONLY.has(f)).flatMap((f) => shown(f, readFileSync(f, "utf8"))), []);
});

test("no code takes any digest for redirect() or notFound(): a refusal has one too", () => {
  // unstable_rethrow tells them apart.
  const byHand = /["']digest["']\s+in\b|\b(e|err|error|x)\??\.digest\b/;
  assert.ok(byHand.test('if (e && "digest" in e) throw e;') && byHand.test("if (err.digest) throw err;"));
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).map((f) => path.join("src", f)).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== "src/lib/refusal.ts");
  assert.deepEqual(files.filter((f) => byHand.test(readFileSync(f, "utf8"))), []);
});
