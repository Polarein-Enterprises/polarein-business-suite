/*
 * The rule written at changeColumns (table-work.ts): a change to a table's column definitions, or a version of it, waits for
 * the table's unfinished work. This reads the source: every exported function that writes database_props or saves a version
 * must call changeColumns or settleTable before it does.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

/** Why each of these needs no wait. */
const ALLOWED: Record<string, string> = {
  "src/server/hidden-props.ts keepHidden": "who sees a column; changes no value",
  "src/server/table-engine.ts rollupsLostProp": "helper of deleteProp, which waits",
  "src/server/table-engine.ts setRollupsPaused": "pauses or resumes a rollup; changes no value of a column being converted",
  "src/server/table-versions.ts saveVersion": "refuses a table with work left itself",
  "src/server/table-versions.ts restoreSnapshot": "callers wait; saveVersion, its first step, refuses otherwise",
  "src/server/table-versions.ts autoSnapshot": "skips a table with work left",
  "src/server/database-actions.ts moveProp": "column order only",
  "src/server/hidden-field-actions.ts setFieldVisibility": "who sees a column; changes no value",
  "src/server/database-actions.ts createDatabase": "a new table has no work left",
  "src/server/duplicate.ts copyPageTree": "writes a new table; refuses one with work left",
  "src/server/copy-actions.ts makeCopy": "a copy, through copyPageTree",
  "src/server/inline-table.ts insertInlineDatabase": "a new table",
  "src/server/linked-view-actions.ts createInlineTable": "a new table",
  "src/server/linked-view-actions.ts importInlineTable": "a new table",
  "src/server/linked-view-actions.ts claimInlineDatabase": "copies a table through copyPageTree",
  "src/server/import-actions.ts importIntoNewTables": "new tables",
  "src/server/meetings/tasks.ts createTasksTable": "a new table",
  "src/server/meetings/tasks.ts confirmActionItems": "writes a new task table if there is none, else rows only",
  "src/server/subtable-actions.ts ensureRowTable": "a new table",
  "src/server/calendar/_fixture.ts fixture": "test data",
  "src/server/search/test-world.ts makeWorld": "test data",
};

test("every change to a table's columns waits for its unfinished work", () => {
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
  /** A call to a function listed above brings no rule with it. */
  const cleared = (node: ts.Node) => {
    let s = checker.getSymbolAtLocation(node);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    const d = s?.valueDeclaration;
    return !!d && `${d.getSourceFile().fileName.slice(root.length + 1)} ${s!.name}` in ALLOWED;
  };
  /** What comes first in a body: the wait, or a write that needed it. */
  const memo = new Map<ts.Node, "wait" | "write" | null>();
  const read = (body: ts.Node): "wait" | "write" | null => {
    if (memo.has(body)) return memo.get(body)!;
    memo.set(body, null);
    let first: "wait" | "write" | null = null;
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const name = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression;
        const text = name.getText();
        if (text === "afterCommit") return;
        if (text === "changeColumns" || text === "settleTable") first ??= "wait"; // before its arguments: the callback runs after
        ts.forEachChild(n, visit);
        const arg = n.arguments[0]?.getText() ?? "";
        const writes =
          (/^(insert|update|delete)$/.test(text) && /(^|\.)databaseProps$/.test(arg)) ||
          (text === "execute" && /\b(insert into|update|delete from) database_props\b/i.test(arg)) ||
          text === "saveVersion" ||
          text === "restoreSnapshot";
        if (writes) first ??= "write";
        else if (!cleared(name)) {
          const next = bodyOf(name);
          if (next) first ??= read(next);
        }
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(body);
    memo.set(body, first);
    return first;
  };
  const bad: string[] = [];
  for (const sf of program.getSourceFiles().filter((f) => mine(f.fileName))) {
    const file = sf.fileName.slice(root.length + 1);
    for (const node of sf.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.name || !node.body || !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      if (read(node.body) === "write") bad.push(`${file} ${node.name.text}`);
    }
  }
  assert.deepEqual(bad.filter((b) => !(b in ALLOWED)).sort(), []);
});
