/*
 * 7.6 AC-25, the guard behind R34-4 and R35: a server action that reads a table's columns has to name the hidden-column
 * helper, or be listed here with the reason it needs none. It looks at each exported action in a "use server" file,
 * together with the functions of the same file that it calls. Reads made by another module (runView, getDatabase) are
 * that module's job. Behaviour: column-inputs-hidden.db.test.ts.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const READS = /\b(loadProps|databaseProps|getProps)\b/;
const HIDES = /\b(hiddenPropIds|refuseHidden|refuseHiddenReads|getVisibleProps|withoutHidden|propForCell|propForSchema|requireProp)\b/;

const ALLOWED: Record<string, string> = {
  "actions.ts updatePageMeta": "only asks whether the row's title is computed; no column or value goes back",
  "connector-actions.ts connectorPickerData": "connector admins (owners and admins) only, and nothing is hidden from them",
  "database-actions.ts createDatabase": "a new table: no column of it is hidden yet",
  "hidden-field-actions.ts getFieldVisibility": "owners and admins only; this is where columns are hidden",
  "hidden-field-actions.ts setFieldVisibility": "owners and admins only; this is where columns are hidden",
  "linked-view-actions.ts addBlockView": "stores a view; its rows are read through runView, which drops what the reader can't see",
  "linked-view-actions.ts createLinkedView": "stores a view; rows are read through runView",
  "linked-view-actions.ts migrateTableComponent": "stores a view and returns its id; rows are read through runView",
  "linked-view-actions.ts updateLinkedView": "stores a view (hidden rules kept by viewSave); rows are read through runView",
  "form-actions.ts loadPublicForm": "the form's own questions, chosen by someone with full access for whoever answers; no row values",
  "relation-actions.ts enableSubItems": "creates the relation pair, or returns the id of the one already there; no value is read",
  "relation-actions.ts enableDependencies": "creates the relation pair, or returns the id of the one already there; no value is read",
  "webhook-actions.ts createIncomingWebhook": "owners and admins only",
  "webhook-actions.ts updateIncomingWebhook": "owners and admins only",
  "view-actions.ts createView": "stores a view and returns its id; rows are read through runView",
  "view-actions.ts previewView": "answers with runView, which drops hidden columns from the spec and the rows",
  "view-actions.ts updateView": "stores a view (hidden rules kept by viewSave); rows are read through runView",
};

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [join(dir, e.name)] : []));

/** The file's top-level functions: name, whether exported, and body up to the next one. */
const functions = (source: string) =>
  source.split(/\n(?=(?:export )?(?:async )?function |(?:export )?const )/).flatMap((body) => {
    const m = body.match(/^(export )?(?:async function|function|const) (\w+)/);
    return m ? [{ name: m[2], exported: Boolean(m[1]), body }] : [];
  });

test("every server action that reads columns drops the hidden ones, or says why not", () => {
  const found: string[] = [];
  for (const path of files("src")) {
    const source = readFileSync(path, "utf8");
    if (!/^\s*(\/\*[\s\S]*?\*\/\s*)?["']use server["']/.test(source)) continue;
    const all = functions(source);
    const local = new Map(all.filter((f) => !f.exported).map((f) => [f.name, f.body]));
    for (const action of all.filter((f) => f.exported)) {
      let text = action.body;
      const taken = new Set<string>();
      for (let grew = true; grew; ) {
        grew = false;
        for (const [name, body] of local) if (!taken.has(name) && new RegExp(`\\b${name}\\b`).test(text)) (taken.add(name), (text += `\n${body}`), (grew = true));
      }
      if (READS.test(text) && !HIDES.test(text)) found.push(`${path.split("/").at(-1)} ${action.name}`);
    }
  }
  assert.deepEqual(found.filter((f) => !ALLOWED[f]), [], "take the hidden columns out (hidden-props.ts), or add it to ALLOWED with the reason");
  assert.deepEqual(Object.keys(ALLOWED).filter((f) => !found.includes(f)), [], "no longer needed: remove from ALLOWED");
});
