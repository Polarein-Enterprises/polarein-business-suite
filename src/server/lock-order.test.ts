/*
 * The rule written at lockRows (table-engine.ts): a transaction that writes rows takes that lock before it writes or locks
 * any row. This reads the source: in each `db.transaction` callback the first write must not come before the lock, and a
 * write of row values or links must have the lock somewhere. Source order stands in for running order.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

test("every transaction that writes rows takes the row lock first", () => {
  const root = resolve(import.meta.dirname, "../..");
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(`${root}/tsconfig.json`, ts.sys.readFile).config, ts.sys, root);
  const mine = (f: string) => /\/(src|server)\//.test(f) && !/\.test\.tsx?$|test-support/.test(f) && !f.includes("node_modules");
  const program = ts.createProgram(config.fileNames.filter((f) => mine(f) && !f.endsWith(".tsx")), config.options);
  const checker = program.getTypeChecker();
  const bodyOf = (node: ts.Node): ts.Node | undefined => {
    let s = checker.getSymbolAtLocation(node);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    const d = s?.valueDeclaration;
    if (!d || !mine(d.getSourceFile().fileName)) return;
    if (ts.isFunctionDeclaration(d)) return d.body;
    if (ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) return d.initializer.body;
  };
  type Seen = { first: "lock" | "write" | null; locks: boolean; rowWrite: boolean };
  const memo = new Map<ts.Node, Seen>();
  const read = (body: ts.Node): Seen => {
    const known = memo.get(body);
    if (known) return known;
    const out: Seen = { first: null, locks: false, rowWrite: false };
    memo.set(body, out);
    const see = (what: "lock" | "write") => {
      out.first ??= what;
      if (what === "lock") out.locks = true;
    };
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const name = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression;
        if (name.getText() === "afterCommit") return;
        ts.forEachChild(n, visit); // arguments and the chain before this call come first
        if (name.getText() === "lockRows") return see("lock");
        const on = ts.isPropertyAccessExpression(n.expression) ? n.expression.expression.getText() : "";
        const arg = n.arguments[0]?.getText() ?? "";
        if (/^(tx|t|db)$/.test(on) && /^(insert|update|delete)$/.test(name.getText())) {
          see("write");
          if (/(^|\.)rowLinks$/.test(arg)) out.rowWrite = true;
          return;
        }
        if (name.getText() === "set" && /update\((schema\.)?pages\)$/.test(on) && /^\{[^]*?\b(props|computed|rowNumber)\b\s*[:,}]/.test(arg)) out.rowWrite = true;
        if (name.getText() === "execute" && /\b(insert into|update \w+ set|delete from|for update)\b/i.test(arg)) {
          see("write");
          if (/update pages set (props|computed|row_number)|row_links/i.test(arg)) out.rowWrite = true;
          return;
        }
        if (name.getText() === "for" && arg === '"update"') return see("write");
        const next = bodyOf(name);
        if (next) {
          const r = read(next);
          if (r.first) see(r.first);
          out.locks ||= r.locks;
          out.rowWrite ||= r.rowWrite;
        }
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    return out;
  };
  const bad: string[] = [];
  for (const sf of program.getSourceFiles().filter((f) => mine(f.fileName))) {
    const walk = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "transaction") {
        const cb = n.arguments[0];
        if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
          const r = read(cb.body);
          const where = `${sf.fileName.slice(root.length + 1)}:${sf.getLineAndCharacterOfPosition(cb.getStart()).line + 1}`;
          // These write one page that is not a table row (a dashboard's widgets, a table page's own settings).
          if (/(dashboard|linked-view)-actions/.test(where)) return ts.forEachChild(n, walk);
          if (r.locks && r.first === "write") bad.push(`${where} writes before lockRows`);
          if (!r.locks && r.rowWrite) bad.push(`${where} writes row values or links without lockRows`);
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  assert.deepEqual([...new Set(bad)].sort(), []);
});
