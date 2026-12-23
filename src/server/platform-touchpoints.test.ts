/*
 * 7.7 phase 1: the touchpoint allowlist. Aman, 22 Dec: nothing from 7.1 to 7.6 changes behaviour, so the only earlier-module files that
 * may import a 7.7 module are the named touchpoints in docs/spec/7.7-build-plan.md section 6, each a few additive lines. This test fails
 * when a file outside the allowlist imports one (add it here only after review) and when an allowlist entry no longer imports one
 * (remove it). Today the list is empty. Plain unit test: no database.
 *
 * To add a touchpoint: put its path in TOUCHPOINTS with the reason. Paths are repo-relative, with extension.
 * Keep SEVEN_SEVEN (and the copy in platform-gate.test.ts) in step with the plan's file lists.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { isAutomations } from "./test-support/automations-paths";

export const TOUCHPOINTS: Record<string, string> = {
  "src/server/general/general-settings-actions.ts": "7.8 GP-12: saves the upload limit where 7.7 stores it (updatePlatformSettings), the one stored value",
  "src/server/collab-append.ts": "review round 6: a REST API or MCP write is refused on a locked page (currentActor tells it from the app's own writes)",
  "server/stt/groq.ts": "the speech service is called through the pinned request (net/pinned-request), the one way out to a fixed host",
  "src/server/session.ts": "phase 9a: one branch for the API actor override (getSignedInUser reads withActor first)",
  "src/components/shell/CommandPalette.tsx": "phase 4: body matches (searchQuick) below the unchanged title results, and Show all results to /search",
  "src/lib/inbox.ts": "phase 6: inboxSentence words a 7.7 row from its stored event (sentence), and inTab adds the category tabs (categoryOf, inCategoryTab); old rows take the old paths",
  "src/components/editor/InboxList.tsx": "phase 6: category tabs, folded and review rows (completeReview) beside the built tabs",
  "src/app/(app)/inbox/page.tsx": "phase 6: reads listInbox, one page of the person's items",
  "src/components/inbox/BellMenu.tsx": "SN-5: the bell's menu reads listInbox (latest 10)",
  "src/app/(app)/settings/organisation/search/page.tsx": "SN-4: Settings, Search and alerts, mounts the Rebuild search panel",
  "src/server/database-actions.ts": "SN-11: the field rename and delete warning names the API tokens (api/consumers); row and person events (notify/events)",
  "server/reminders.ts": "R35-5: a reminder checks when it falls due that the person can still open the page (notify/can-open), and says nothing when they cannot",
  "server/collab.ts": "phase 11a: notifyComments after notifyMentions in the store hook, and the search, notify, push, email, digest and API purge loops started at the end, each in its own catch",
  "src/server/hidden-field-actions.ts": "security review: hiding or showing a column reindexes that table's rows and files at once (reindexTable), so a member can't keep finding a field after it is hidden",
  "src/server/relations.ts": "phase 9b: attachFormOrigins also labels rows an API token made (page_origins source 'api'), via getApiAttribution",
  "src/server/user-removed.ts": "close-out: a removed person's Claude connector grants are revoked (revokeGrantsWhere) and their API tokens paused (pauseToken) at once, with the Admins told (notify/events)",
  "src/components/shell/Shell.tsx": "phase 11b: mounts UnreadTitle once, the unread count in the tab title",
  "src/components/page/PageView.tsx": "phase 11b: the follow bell and Request review (PageFollow) in the page header",
  "src/components/settings/ConnectedApps.tsx": "phase 11b: the Claude connector panel and my connected apps (ConnectorPanel)",
  "src/app/(app)/settings/[[...section]]/page.tsx": "phase 11b: Notifications page adds NotificationSettings (push devices, categories, digest, Following) below the built settings",
  "src/app/api/notifications/live/route.ts": "audit fix SN-5: pop-ups show only items the person may still open (notify/visible)",
  "src/components/database/RowPeek.tsx": "audit fix SN-8: the follow bell in the row peek, where the PRD puts it (PageFollow)",
  "src/components/shell/LiveToasts.tsx": "audit fix SN-14: a form answer is a 7.7 item now, so its pop-up uses the fixed sentence (notify/sentences)",
  "src/server/actions.ts": "audit fixes SN-8 and SN-14: creating or copying a page follows it, and adding teamspace members tells them (notify/events)",
  "src/server/copy-actions.ts": "audit fix SN-8: whoever makes a copy follows it (notify/events)",
  "src/server/form-submit.ts": "audit fix SN-14: form answers alert through notify(), so they fold and reach push and email",
  "src/server/mailer.ts": "audit fix: the retry rule for a mail that surely did not go out (mail-transport-shared safeToRetry)",
  "src/server/page-tools.ts": "audit fix SN-8: a page made from a template is followed by its maker (notify/events)",
  "src/server/template-actions.ts": "audit fix SN-8: a row added from a row template is followed by its maker (notify/events)",
  "src/components/workspace/widgets.tsx": "click-through fix SN-5: opening an item in the Home Inbox card marks it read, as the bell does (markNotificationsRead in inbox-actions)",
  "src/server/workspace.ts": "audit fix SN-5: the home Inbox card counts and lists only what the person may still open (notify/stream, notify/visible)",
};

/** Repo-relative paths, no extension, that belong to 7.7. */
export const SEVEN_SEVEN: RegExp[] = [
  /^src\/lib\/(search|notify|net|api|mcp)\//,
  /^src\/server\/(search|net|api|mcp|notify|push)\//,
  /^src\/server\/(notify|search-actions|follow-actions|push-actions|notification-prefs-actions|mail-transport-shared|platform-settings|inbox-actions|api-token-actions|mcp-grant-actions)$/,
  /^server\/(search-index|notify-events|notify-comments|push-send|email-send|api-purge|webhooks-deliver)$/,
  /^src\/components\/(search|settings\/api)\//,
  /^src\/components\/settings\/(McpGrants|ConnectorPanel|PushDevices|NotificationSettings)$/,
  /^src\/components\/page-tools\/PageFollow$/,
  /^src\/components\/shell\/UnreadTitle$/,
  /^src\/app\/(\(app\)\/search|\(app\)\/settings\/organisation\/api|api\/v1|mcp|oauth|\.well-known|api\/notifications\/stream|sw\.js|unsubscribe)(\/|$)/,
  /^scripts\/(perf-search|make-vapid)$/,
];
export const isSevenSeven = (relNoExt: string) => SEVEN_SEVEN.some((r) => r.test(relNoExt));

const noExt = (p: string) => p.replace(/\.(tsx?|jsx?|mjs)$/, "");
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** Repo-relative path (no extension) that an import specifier points at, or null for a package. */
export function resolveImport(root: string, fromFile: string, spec: string): string | null {
  if (spec.startsWith("@/")) return noExt(join("src", spec.slice(2)));
  if (spec.startsWith(".")) return noExt(relative(root, resolve(dirname(fromFile), spec)));
  return null;
}

/** The 7.7 modules a source file imports (repo-relative, no extension). */
export function sevenSevenImports(root: string, file: string, src: string) {
  return [...src.matchAll(IMPORT)].map((m) => resolveImport(root, file, m[1])).filter((p): p is string => p !== null && isSevenSeven(p));
}

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "test-support" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

test("the checker: resolves aliases and relative imports, ignores packages and the old search module", () => {
  const r = process.cwd();
  assert.deepEqual(sevenSevenImports(r, join(r, "src/a.ts"), `import x from "@/lib/notify/routing";\nimport y from "@/lib/search";\nimport z from "zod";\nawait import("./server/api/auth")`), ["src/lib/notify/routing", "src/server/api/auth"]);
  assert.deepEqual(sevenSevenImports(r, join(r, "server/collab.ts"), `import { a } from "./notify-events";\nimport { b } from "./notify-mentions";`), ["server/notify-events"]);
  assert.deepEqual(sevenSevenImports(r, join(r, "src/b.ts"), `import { c } from "@/server/search";\nimport { d } from "@/server/notify-mentions"`), []);
});

test("only the allowlisted earlier-module files import a 7.7 module", () => {
  const root = process.cwd();
  const found = new Map<string, string[]>();
  for (const dir of ["src", "server", "scripts"]) {
    for (const file of walk(join(root, dir))) {
      const rel = relative(root, file);
      if (isSevenSeven(noExt(rel)) || isAutomations(noExt(rel))) continue; // 7.7's own files may import each other; 7.9 is later and may use 7.7
      const hits = sevenSevenImports(root, file, readFileSync(file, "utf8"));
      if (hits.length) found.set(rel, hits);
    }
  }
  const unlisted = [...found].filter(([f]) => !(f in TOUCHPOINTS)).map(([f, h]) => `${f} imports ${h.join(", ")}`);
  assert.deepEqual(unlisted, [], "earlier-module files importing 7.7 modules that are not in TOUCHPOINTS (review, then add)");
  assert.deepEqual(Object.keys(TOUCHPOINTS).filter((f) => !found.has(f)), [], "TOUCHPOINTS entries that no longer import a 7.7 module (remove them)");
});
