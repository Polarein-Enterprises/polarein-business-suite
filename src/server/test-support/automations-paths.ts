/* 7.9: which files belong to it, and a reading of the import graph for the tests. Reads source only; loads no app code. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

/** Repo-relative paths, no extension, that belong to 7.9 (docs/spec/7.9-build-plan.md section 6). */
export const AUTOMATIONS: RegExp[] = [
  /^src\/lib\/automations\//,
  /^src\/server\/(automations|connectors|workflows)\//,
  /^src\/server\/(alert|connector|webhook|github|tally|phone|whatsapp|workflow)-actions$/,
  /^server\/automations$/,
  /^src\/components\/(automations|settings\/connectors)\//,
  /^src\/app\/(api\/connectors|\(app\)\/approvals|\(app\)\/settings\/organisation\/(connectors|workflows))(\/|$)/,
];
export const isAutomations = (relNoExt: string) => AUTOMATIONS.some((r) => r.test(relNoExt));

export const noExt = (p: string) => p.replace(/\.(tsx?|jsx?|mjs)$/, "");

export function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "test-support" || e.name.startsWith(".") || e.name.startsWith("zz-")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

export const isUseServer = (src: string) => /^["']use server["']/.test(src.replace(/^(\s|\/\/.*\n|\/\*[\s\S]*?\*\/)+/, ""));

/** What a source file loads at run time: imports, re-exports and import(), without the type-only ones (they are erased). */
export function runtimeImports(file: string, src: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const named = c?.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements : undefined;
      if (!c?.isTypeOnly && !(c && !c.name && named?.length && named.every((e) => e.isTypeOnly))) out.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (!n.isTypeOnly) out.push(n.moduleSpecifier.text);
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.push(n.arguments[0].text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true));
  return out;
}

/** The repository file an import points at, or null for a package. */
export function resolveFile(root: string, from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(root, "src", spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  return ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"].map((e) => base + e).find((p) => existsSync(p) && statSync(p).isFile()) ?? null;
}

/** Everything `entry` loads, directly or not: repo-relative file (or package name) to the chain of files that reaches it. */
export function closure(root: string, entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[relative(root, entry), []]]);
  const todo = [entry];
  for (let file = todo.pop(); file; file = todo.pop()) {
    const chain = [...seen.get(relative(root, file))!, relative(root, file)];
    if (!/\.(tsx?|mjs)$/.test(file)) continue;
    for (const spec of runtimeImports(file, readFileSync(file, "utf8"))) {
      const target = resolveFile(root, file, spec);
      const name = target ? relative(root, target) : spec;
      if (seen.has(name)) continue;
      seen.set(name, chain);
      if (target) todo.push(target);
    }
  }
  return seen;
}
