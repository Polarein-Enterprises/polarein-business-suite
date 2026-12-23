/*
 * 7.9: the touchpoint allowlist, and what the collab process may load. Nothing from 7.1 to 7.8 changes behaviour, so the only
 * earlier-module files that may import a 7.9 module are the named touchpoints (docs/spec/7.9-build-plan.md section 6), each a few
 * additive lines. To add one: put its repo-relative path (with extension) in TOUCHPOINTS with the reason, after review.
 * Plain unit test: no database.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { closure, isAutomations, isUseServer, noExt, resolveFile, runtimeImports, walk } from "./test-support/automations-paths";

export const TOUCHPOINTS: Record<string, string> = {
  "server/collab.ts": "AU: starts the 7.9 loops; recordComments beside notifyComments",
  "server/connector-inbox.ts": "AU-10, AU-11: the loop that works stored calls and messages",
  "src/server/relations.ts": "AU: Created by shows the label of the connector, webhook or workflow that made a row",
  "src/components/page-tools/HistoryPanel.tsx": "AU: the row's history names the connector, webhook or workflow",
  "src/server/database-actions.ts": "AU-1: deleting a column breaks the rules that use it",
  "src/server/view-actions.ts": "AU-1: deleting a view breaks the rules that use it",
  "src/components/database/DatabaseView.tsx": "AU-1: Alerts in the table's menu",
  "src/components/editor/InboxList.tsx": "AU-4: Mute this rule for me",
  "src/lib/inbox.ts": "AU-13: a workflow notice opens its own screen (lib/automations/links)",
  "src/server/notify.ts": "AU-13: a workflow notice opens its own screen (lib/automations/links)",
  "server/email-send.ts": "AU-13: a workflow notice opens its own screen (lib/automations/links); AU-3: an alert mailed later follows the share and hidden columns as they are now",
  "server/push-send.ts": "AU-13: a workflow notice opens its own screen (lib/automations/links); AU-3: the same check for a push",
  "src/server/notify/visible.ts": "AU-3: an alert leaves the Inbox when a client's share ends, and loses text of a column hidden since",
};

/**
 * PENDING (the lead empties this before 7.9 is finished): touchpoints that need not import a 7.9 module yet. Once it is empty, an
 * entry of TOUCHPOINTS that imports none fails the test.
 */
const MINE = ["server/collab.ts", "server/connector-inbox.ts", "src/server/relations.ts", "src/components/page-tools/HistoryPanel.tsx", "src/server/database-actions.ts", "src/server/view-actions.ts", "src/lib/inbox.ts", "src/server/notify.ts", "server/email-send.ts", "server/push-send.ts", "src/server/notify/visible.ts"]; // built
const PENDING = new Set<string>(Object.keys(TOUCHPOINTS).filter((f) => !MINE.includes(f)));

test("only the allowlisted earlier-module files import a 7.9 module", () => {
  const root = process.cwd();
  const found = new Map<string, string[]>();
  for (const dir of ["src", "server", "scripts"]) {
    for (const file of walk(join(root, dir))) {
      const rel = relative(root, file);
      if (isAutomations(noExt(rel))) continue; // 7.9's own files may import each other
      // Type-only imports count too: the file knows about 7.9.
      const hits = [...readFileSync(file, "utf8").matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g)]
        .map((m) => resolveFile(root, file, m[1]!))
        .filter((p): p is string => p !== null && isAutomations(noExt(relative(root, p))))
        .map((p) => relative(root, p));
      if (hits.length) found.set(rel, hits);
    }
  }
  const unlisted = [...found].filter(([f]) => !(f in TOUCHPOINTS)).map(([f, h]) => `${f} imports ${h.join(", ")}`);
  assert.deepEqual(unlisted, [], "earlier-module files importing 7.9 modules that are not in TOUCHPOINTS (review, then add)");
  assert.deepEqual(Object.keys(TOUCHPOINTS).filter((f) => !found.has(f) && !PENDING.has(f)), [], "TOUCHPOINTS entries that import no 7.9 module (remove them)");
});

test("the import reading: type-only imports are not loaded", () => {
  assert.deepEqual(runtimeImports("a.ts", `import "a";\nimport type { B } from "b";\nimport { type C } from "c";\nimport d, { type E } from "d";\nexport type { F } from "f";\nexport * from "g";\nawait import("h");`), ["a", "d", "g", "h"]);
});

test('nothing the collab process loads of 7.9 imports "server-only"', () => {
  const root = process.cwd();
  const roots = [...["automations", "connectors", "workflows"].flatMap((d) => walk(join(root, "src/server", d))), ...walk(join(root, "server")).filter((f) => relative(root, f) === "server/automations.ts")]
    .filter((f) => !isUseServer(readFileSync(f, "utf8")));
  assert.ok(roots.length >= 10);
  const bad = roots.flatMap((f) => {
    const chain = closure(root, f).get("server-only");
    return chain ? [`${chain.join(" -> ")} -> server-only`] : [];
  });
  assert.deepEqual(bad, []);
});
