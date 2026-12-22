/*
 * 7.8 GP-1: every way into the app, read from the source (no app code is loaded). An entry point is an exported function of a
 * "use server" file, an HTTP method of a route.ts, a page.tsx/layout.tsx under a [param] segment, or an MCP tool.
 * isolation-coverage.test.ts fails when one of these has neither a case nor a written exception.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && !e.name.startsWith("zz-") && !e.name.startsWith(".next")) walk(p, out);
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

/** An /api/v1 verb that only answers "method not allowed" reads nothing: not an entry point worth a case. */
const refusesOnly = (s: ts.FunctionDeclaration, sf: ts.SourceFile) => s.getText(sf).includes("return methodNotAllowed(");

function exportsOf(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s) && !s.isTypeOnly && s.exportClause && ts.isNamedExports(s.exportClause)) out.push(...s.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text));
    if (!ts.canHaveModifiers(s) || !ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isFunctionDeclaration(s) && s.name) {
      if (!refusesOnly(s, sf)) out.push(s.name.text);
    }
    else if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out.push(d.name.text);
        else if (ts.isObjectBindingPattern(d.name)) out.push(...d.name.elements.map((e) => e.name.getText(sf)));
      }
  }
  return out;
}

/** Keys: "<file without extension>#<export>" for actions and routes, "<file>#page" for pages, "mcp#<tool>". */
export function entryPoints(root = process.cwd()): string[] {
  const keys: string[] = [];
  for (const file of walk(join(root, "src"))) {
    const rel = file.slice(root.length + 1).replace(/\.tsx?$/, "");
    const src = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
    const first = sf.statements[0];
    const useServer = !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use server";
    // An inline "use server" inside a function would be an entry point this scan can't name: fail loudly.
    if (!useServer && /^\s+["']use server["'];?\s*$/m.test(src)) keys.push(`${rel}#INLINE-SERVER-ACTION`);
    if (useServer) keys.push(...exportsOf(sf).map((n) => `${rel}#${n}`));
    if (/\/route$/.test(rel) && rel.startsWith("src/app/")) keys.push(...exportsOf(sf).filter((n) => METHODS.test(n)).map((n) => `${rel}#${n}`));
    if (rel.startsWith("src/app/") && /\/(page|layout)$/.test(rel) && rel.includes("[")) keys.push(`${rel}#page`);
  }
  const tools = readFileSync(join(root, "src/server/mcp/tools.ts"), "utf8");
  keys.push(...[...tools.matchAll(/^ {4}name: "(\w+)",$/gm)].map((m) => `mcp#${m[1]}`));
  return keys.sort();
}
