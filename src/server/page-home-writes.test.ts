/*
 * A page's home (parent, teamspace, owner) changes through page-tree.ts, so that its subpages go with it. This reads the
 * source and fails on a write of those columns to an existing page anywhere else. Adding to ALLOWED needs a reason why
 * the subtree cannot be left behind.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

/** "file function" → how many such writes, and why each is safe. */
const ALLOWED: Record<string, [number, string]> = {
  "src/server/page-tree.ts reparent": [2, "the helper: the page, then its subtree"],
  "src/server/page-tree.ts rehome": [2, "the helper: the page, then its subtree"],
  "src/server/row-actions.ts moveRowsToTable": [2, "rows go under a table and their subtrees take its home (homeUnder) in the same transaction"],
  "src/server/import-actions.ts intoTable": [1, "merged rows get title, cells and who edited them"],
  "src/server/actions.ts restorePage": [1, "to the top of the home it already has"],
  "src/server/access-actions.ts setShareSettings": [1, "a strict schema of two sharing switches"],
  "src/server/actions.ts updatePageMeta": [1, "a schema of title and icon"],
  "src/server/verify-actions.ts setVerification": [1, "the two verification columns"],
  "src/server/table-versions.ts restoreSnapshot": [1, "the upsert's update set has no home column"],
};

const HOME = /^(parentId|teamspaceId|ownerId)$/;

/** True when the object handed to set() could hold a home column: it names one, or spreads something that isn't read here. */
function mayMove(e: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(e)) return mayMove(e.expression);
  if (ts.isConditionalExpression(e)) return mayMove(e.whenTrue) || mayMove(e.whenFalse);
  if (ts.isCallExpression(e)) return e.expression.getText() !== "touch";
  if (!ts.isObjectLiteralExpression(e)) return true;
  return e.properties.some((p) => (ts.isSpreadAssignment(p) ? mayMove(p.expression) : HOME.test(p.name.getText())));
}

test("only page-tree.ts changes the home of an existing page", () => {
  const root = resolve(import.meta.dirname, "../..");
  const files = (dir: string): string[] => readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  const found = new Map<string, number>();
  for (const file of ["src", "server"].flatMap(files).filter((f) => /\.tsx?$/.test(f) && !/\.test\.|test-support|test-world|_fixture/.test(f))) {
    const sf = ts.createSourceFile(file, readFileSync(resolve(root, file), "utf8"), ts.ScriptTarget.Latest, true);
    const walk = (n: ts.Node, fn: string): void => {
      if (ts.isFunctionDeclaration(n) && n.name) fn = n.name.text;
      let hit = false;
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const name = n.expression.name.text;
        const on = n.expression.expression.getText();
        if (name === "set" && /update\((\w+\.)?pages\)$/.test(on)) hit = mayMove(n.arguments[0]);
        if (name === "onConflictDoUpdate" && /insert\((\w+\.)?pages\)/.test(on)) hit = true;
      }
      // Raw SQL: what follows each "update pages", up to its where.
      if (ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n))
        hit = n.getText().split(/update\s+(?:pages|\$\{pages\})\b/i).slice(1).some((s) => /\b(parent_id|teamspace_id|owner_id)\s*=/i.test(s.split(/\bwhere\b/i)[0]));
      if (hit) found.set(`${file} ${fn}`, (found.get(`${file} ${fn}`) ?? 0) + 1);
      ts.forEachChild(n, (c) => walk(c, fn));
    };
    walk(sf, "");
  }
  const extra = [...found].filter(([key, n]) => n > (ALLOWED[key]?.[0] ?? 0)).map(([key, n]) => `${key}: ${n} (allowed ${ALLOWED[key]?.[0] ?? 0})`);
  assert.deepEqual(extra, [], "move pages with reparent() or rehome() from page-tree.ts");
});
