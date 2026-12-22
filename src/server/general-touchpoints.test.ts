/*
 * 7.8 phase 1: the touchpoint allowlist. Nothing from 7.1 to 7.7 changes behaviour, so the only earlier-module files that may import
 * a 7.8 module are the named touchpoints in docs/spec/7.8-build-plan.md section 6, each a few additive lines. This test fails when a
 * file outside the allowlist imports one (add it here only after review) and when an entry no longer imports one (remove it). It also runs the golden-text check: no string of messages/inventory.json may disappear. Plain unit test: no database.
 *
 * To add a touchpoint: put its repo-relative path (with extension) in TOUCHPOINTS with the reason.
 * New 7.8 directories or files: add them to GENERAL in test-support/general-paths.ts.
 * @/lib/format and @/i18n are not listed there: every screen may use them (phase 19).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { isAutomations } from "./test-support/automations-paths";
import { missingStrings } from "../../scripts/i18n-inventory";
import { isGeneral } from "./test-support/general-paths";

export const TOUCHPOINTS: Record<string, string> = {
  "src/app/api/files/route.ts": "GP-12: the organisation's upload limit, and GET answers it",
  "src/server/db/rls-check.ts": "GP-1: the startup check reads which tables belong to an organisation",
  "scripts/make-rls.ts": "GP-1: generates the policies from the manifest",
  "src/app/api/pages/import/route.ts": "GP-12: the upload limit",
  "src/app/api/drive/upload/route.ts": "GP-12: the upload limit",
  "src/server/google/drive-upload-dest.ts": "GP-12: the upload limit",
  "src/server/google/drive-moves.ts": "GP-12: the upload limit",
  "src/server/form-submit.ts": "GP-12: the upload limit",
  "src/server/form-actions.ts": "GP-12: the public form says its organisation's upload limit",
  "src/server/covers.ts": "GP-12: the upload limit for covers from a link",
  "src/server/api/services.ts": "GP-12: the upload limit",
  "src/server/settings-actions.ts": "GP-11/12: older saves keep the 7.8 keys and built-in date and number choices",
  "src/server/org.ts": "GP-6: inviteInto records an invitation beside each new invite",
  "src/server/open-signin.ts": "GP-6: a name from Google is cleaned like a setup name (test server only)",
  "src/server/client-invite-actions.ts": "GP-6: the client invite records one too",
  "src/server/auth.ts": "GP-6/7: startSession accepts, or expires, the email's pending invitations",
  "src/server/auth-actions.ts": "GP-6: switching organisation accepts that organisation's invitation, after the membership check",
  "src/app/api/auth/google/callback/route.ts": "GP-3: the first owner claim while the server is being set up",
  "src/lib/format.ts": "7.8 itself; not in general-paths because every screen imports it",
  "src/components/settings/SettingsEditor.tsx": "GP-11/12: built-in date and number choices are stored, with an example and the computer's zone",
  "src/app/(app)/settings/[[...section]]/page.tsx": "GP-11: language, tips and welcome replay on Preferences",
  "src/app/(app)/settings/organisation/defaults/page.tsx": "GP-12: the stored choices and their words for the editor",
  "src/app/(app)/settings/organisation/general/page.tsx": "GP-12: the organisation's defaults on General",
  "server/collab.ts": "GP-2, 4, 6, 12: starts the 7.8 background jobs",
  "src/server/org-details-actions.ts": "GP-12: a saved name or logo drops the cached sign-in branding",
  "src/app/login/page.tsx": "GP-3, GP-12: to /setup on a server with no workspace, and the organisation's name, logo and message",
  "src/app/(app)/(home)/page.tsx": "GP-8: a newly invited person goes to /welcome from Home",
  "src/app/(app)/settings/layout.tsx": "GP-10, GP-12: the support contact for the settings error screen",
  "src/app/(app)/layout.tsx": "GP-8: mounts the tour and tips for people with a welcome still open",
  "src/app/(app)/settings/organisation/teamspaces/page.tsx": "GP-9: owners and admins get the teamspace administration view",
};

const noExt = (p: string) => p.replace(/\.(tsx?|jsx?|mjs)$/, "");
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** The 7.8 modules a source file imports (repo-relative, no extension). */
export function generalImports(root: string, file: string, src: string) {
  return [...src.matchAll(IMPORT)]
    .map(([, spec]) => (spec.startsWith("@/") ? noExt(join("src", spec.slice(2))) : spec.startsWith(".") ? noExt(relative(root, resolve(dirname(file), spec))) : null))
    .filter((p): p is string => p !== null && isGeneral(p));
}

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "test-support" || e.name.startsWith(".") || e.name.startsWith("zz-")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

test("the checker resolves aliases and relative imports and ignores packages and earlier modules", () => {
  const r = process.cwd();
  assert.deepEqual(generalImports(r, join(r, "src/a.ts"), `import x from "@/lib/general-settings";\nimport y from "@/lib/files";\nimport z from "zod";\nawait import("./server/general/setup")`), ["src/lib/general-settings", "src/server/general/setup"]);
  assert.deepEqual(generalImports(r, join(r, "server/collab.ts"), `import { a } from "./heartbeat";\nimport { b } from "./notify-events";`), ["server/heartbeat"]);
  assert.deepEqual(generalImports(r, join(r, "src/b.ts"), `import { c } from "@/lib/number-format";\nimport { d } from "@/server/org"`), []);
});

test("only the allowlisted earlier-module files import a 7.8 module", () => {
  const root = process.cwd();
  const found = new Map<string, string[]>();
  for (const dir of ["src", "server", "scripts"]) {
    for (const file of walk(join(root, dir))) {
      const rel = relative(root, file);
      if (isGeneral(noExt(rel)) || isAutomations(noExt(rel))) continue; // 7.8's own files may import each other; 7.9 is later and may use 7.8
      const hits = generalImports(root, file, readFileSync(file, "utf8"));
      if (hits.length) found.set(rel, hits);
    }
  }
  const unlisted = [...found].filter(([f]) => !(f in TOUCHPOINTS)).map(([f, h]) => `${f} imports ${h.join(", ")}`);
  assert.deepEqual(unlisted, [], "earlier-module files importing 7.8 modules that are not in TOUCHPOINTS (review, then add)");
  assert.deepEqual(Object.keys(TOUCHPOINTS).filter((f) => !found.has(f)), [], "TOUCHPOINTS entries that no longer import a 7.8 module (remove them)");
});

test("every string that was visible before 7.8 is still in its file or in messages/en", () => {
  assert.deepEqual(missingStrings(), []);
});
