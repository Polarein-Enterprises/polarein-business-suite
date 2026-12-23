/*
 * 7.6 AC-25, the guard behind R34-4, R35 and R36: a function that reads a table's columns or a row's values, and that other
 * files can call (a server action, a helper, an API route, a page, an MCP tool, the collab process), has to name a
 * hidden-column helper or be listed here with the reason it needs none. Looked at with the functions of its own file that it
 * calls. A read through a listed function of another file is that function's entry. Behaviour: the *-hidden.db.test.ts files.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const READS = /\b(loadProps|loadTable|databaseProps|getProps|database_props|pages\.props|pages\.computed|p\.props|loadRows)\b|\bselect\(\)\s*\.from\((schema\.)?pages\)/; // the last: whole rows, values and all
const HIDES = /\b(hiddenPropIds|hiddenFromAnyone|hiddenForAudience|refuseHidden|refuseHiddenReads|getVisibleProps|withoutHidden|stripHidden|stripValues|propForCell|propForSchema|requireProp|getDatabase|getRowContext)\b/; // the last two answer without the hidden columns

const ALLOWED: Record<string, string> = {};
/** One reason for several functions of one file. */
const why = (file: string, names: string, reason: string) => names.split(" ").forEach((n) => (ALLOWED[`${file} ${n}`] = reason));

// Nobody is reading: timers, queues and incoming calls of the server itself. Nothing read goes back to a person or the caller.
why("src/server/automations/judge.ts", "loadTable", "the whole table, for rules and runs; callers that answer a person are listed or take the hidden columns out");
why("src/server/automations/rows.ts", "findRowByKey", "a row id for the server's own writers (connectors, imports of records)");
why("src/server/automations/rules.ts", "dateRulesTick", "the collab process's timer");
why("src/server/calendar/push.ts", "pickUpChanges", "queues row ids for the push worker; no value is read out");
why("src/server/connectors/github.ts", "receiveGithub", "GitHub's signed call; the answer is a count");
why("src/server/connectors/tally.ts", "receiveTally", "the Tally agent's signed call, into the columns an admin chose; the answer is counts");
why("src/server/connectors/inbound.ts", "clientByPhone", "finds the client row for an incoming call or message, in the column an admin chose");
why("src/server/file-places.ts", "SEARCHED ALLOWED", "names of the columns searched for file links; no values are answered");
why("src/server/file-repair.ts", "repairCopiedFiles", "maintenance; answers with counts");
why("src/server/hidden-props.ts", "keepHidden keepHiddenUnder", "writes who sees a column before one is removed; answers nothing");
why("src/server/orphans.ts", "sweepOrphans", "a sweep; answers with ids of what it removed");
why("src/server/meetings/summary.ts", "writeNotesPage backfillNotesPages", "the meeting page's own properties, not table columns");
why("src/server/workflows/engine.ts", "scheduleTick", "the collab process's timer");
why("src/server/workflows/steps.ts", "holdsCondition", "inside a run; answers yes or no to the run, and workflows are written by owners and admins");
why("server/notify-events.ts", "assignmentTick assignmentLoop", "the collab process: finds who was newly assigned; the notification names the row, not a column");
why("server/recurrence.ts", "makeCopy", "the collab process copying a repeating row, all its values, into the same table");

// Writing and table mechanics: values are moved or computed inside the database; what a person then sees is read through views and rows, which hide.
why("src/server/databases.ts", "getProps", "the reader of columns itself; every function that calls it is checked here");
why("src/server/table-engine.ts", "loadProps", "the reader of columns itself; every function that calls it is checked here");
why("src/server/table-engine.ts", "withRelated sameTypes recompute syncTitles setRollupsPaused rollupsLostProp existingPeopleRows", "keeps computed values right; answers with rows that callers pass through onlyViewable, or nothing");
why("src/server/table-engine.ts", "reachableProps previewFormula", "given the asker's hidden columns by the caller (formulaPreview, the column actions)");
why("src/server/table-limits.ts", "requireColumnRoom", "counts columns");
why("src/server/table-versions.ts", "takeSnapshot addLateCells restoreSnapshot", "stores and restores the whole table; the history screens decide what each person is shown");
why("src/server/table-work.ts", "writeRetyped unsettledColumns finishTableWork tableUpdating settleTable changeColumns", "a change to a whole column, done in pieces; answers with ids or a state");
why("src/server/relations.ts", "setRowLinks linkPayrollMonthRows", "writes links");
why("src/server/sub-items.ts", "subItemIds", "row ids");
why("src/server/subtable.ts", "inlineChildren attachSubtables", "item counts; the caller passes the reader's hidden columns and a hidden counting column gives no progress");
why("src/server/more-types.ts", "openBlockerIds", "the caller passes the reader's hidden columns");
why("src/server/teamspace-progress.ts", "getTableProgress", "progressFor passes the reader's hidden columns; other callers show only the overall numbers");
why("src/server/inline-table.ts", "insertInlineDatabase", "makes a new table: none of its columns is hidden yet");
why("src/server/limit-problem.ts", "limitProblem", "names a column only to callers that may: blockedClientViews renames hidden ones, the rest are admins or the server");
why("src/server/calendar/rows.ts", "diagnose", "why a calendar source is broken: names only its own date column, and says \"The date field\" when that is hidden from anyone");

// Whole page records (select() from pages): what is done with the values matters.
why("src/server/pages.ts", "pageAccess requireFiledPage", "the access check itself: hands the page's record to server code; a caller that sends row values on reads them through a function that hides");
why("src/server/meetings/core.ts", "pageLevel", "a level and the page's own flags, no row values");
why("src/server/page-data.ts", "pageSubtree", "export, print, present and copy: they use titles, bodies and covers, not the values");
why("src/server/access-actions.ts", "requestAccess", "the answer is a count of who was asked; only the title goes into the request");
why("src/server/access-summary.ts", "listPageOwners", "names of people");
why("src/server/automations/recipients.ts", "currentRow", "the row as the server judges it; alerts check each reader's own columns (alert-access.ts), the other callers are runs and admins");
why("src/server/workflows/approvals.ts", "readApproval decide approvalsFor", "the row's title and the step's text, no column values");
why("server/recurrence.ts", "recurrenceTick", "the collab process's timer");

// Only page properties that are not table columns, titles, or counts.
why("src/server/pages.ts", "sidebarBranches getSidebar sharedWithMe allSidebarPages getTeamspaceOverview getPersonProfile", "page titles and the page's own flags (inline table), not table columns");
why("src/server/search.ts", "searchPages", "titles only");
why("src/server/object-links.ts", "searchObjects", "titles only");
why("src/server/page-filters.ts", "notInlineTable", "a condition on the page's own flag");
why("src/server/general/teamspace-admin-actions.ts", "listAllTeamspaces getTeamspaceAdminDetail", "owners and admins only; counts pages");
why("src/server/meetings/service.ts", "getMeeting", "the meeting page's own properties, not table columns");
why("src/server/search/doc-builder.ts", "buildPageSearchDoc", "leaves out the columns its caller passes (indexPages: those hidden from anyone)");
why("src/server/search/index.ts", "indexFiles stalePageIds unindexedFileIds", "file records and ids of what needs indexing");

// Owners and admins only: nothing is hidden from them.
why("src/server/workflow-actions.ts", "workflowOptions testRows saveWorkflow publishWorkflow testWorkflow", "owners and admins only (requireManager)");
why("src/server/connector-actions.ts", "connectorPickerData", "owners and admins only");
why("src/server/connectors/setup.ts", "requireClientColumns requireColumns", "called only by the connector actions, which are for owners and admins");
why("src/server/hidden-field-actions.ts", "getFieldVisibility setFieldVisibility", "owners and admins only; this is where columns are hidden");
why("src/server/webhook-actions.ts", "createIncomingWebhook updateIncomingWebhook", "owners and admins only");

// What goes back to the person holds no column or value they may not see.
why("src/server/actions.ts", "updatePageMeta", "only asks whether the row's title is computed; no column or value goes back");
why("src/server/database-actions.ts", "createDatabase", "a new table: no column of it is hidden yet");
why("src/server/database-actions.ts", "recalculateAll", "works the formulas out again and returns nothing");
why("src/server/hidden-props.ts", "titleTells", "column settings only, to keep row titles free of hidden columns; answers ids to the server");
why("src/server/dashboard-actions.ts", "addDashboardWidget updateDashboardWidget removeDashboardWidget", "stores the dashboard's own widgets and answers nothing; their data is read through the views, which hide");
why("src/server/linked-view-actions.ts", "createLinkedView", "takes no spec from the sender and answers with ids; rows are read through runView");
why("src/server/linked-view-actions.ts", "addBlockView", "stores a default view and answers its id; rows are read through runView");
why("src/server/linked-view-actions.ts", "updateLinkedView", "saves through viewSave, which refuses rules on hidden columns and keeps the stored ones");
why("src/server/view-actions.ts", "previewView", "answers with runView, which drops hidden columns from the spec and the rows");
why("src/server/views-sql.ts", "fieldExpr viewPlan", "builds the query from the columns runView passes, already without the hidden ones");
why("src/server/views.ts", "brokenCounter loadRows queryView", "rows and columns as runView asks for them; it takes the hidden ones out");
why("src/server/form-actions.ts", "loadPublicForm", "the form's own questions, chosen by someone with full access for whoever answers; no row values");
why("src/server/form-submit.ts", "submitForm", "takes answers to the form's own questions; no row value goes back");
why("src/server/meetings/tasks.ts", "taskTableOf", "the table's title and column ids, for someone who can open it");
why("src/server/meetings/tasks.ts", "setTaskTable createTasksTable confirmActionItems acceptSuggestion", "writes the task table and answers with row ids");
why("src/server/relation-actions.ts", "enableSubItems enableDependencies", "creates the relation pair, or returns the id of the one already there; no value is read");

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? e.name === "test-support" ? [] : files(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.|test-|_fixture/.test(e.name) ? [join(dir, e.name)] : [],
  );
// Declarations, not readers.
const SKIP = new Set(["src/server/db/schema.ts", "src/server/general/manifest.ts"]);

/** Tables of operations: each entry is its own function (R of the API, READ and WRITE of MCP). */
const entries = (name: string, body: string) =>
  body
    .split(name === "R" ? /\n(?=  \w+: \{\n)/ : /\n(?=  \{\n)/)
    .slice(1)
    .map((part) => ({ name: `${name}.${part.match(name === "R" ? /^  (\w+):/ : /name: "(\w+)"/)![1]}`, exported: true, body: part }));

/** The file's top-level functions: name, whether exported, and body up to the next one. Comments don't count. */
const functions = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .split(/\n(?=(?:export )?(?:default )?(?:async )?function |(?:export )?(?:const|type|interface|class) )/)
    .flatMap((body) => {
      const m = body.match(/^(export )?(?:default )?(?:async function|function|const) (\w+)/);
      if (!m) return [];
      return ["R", "READ", "WRITE"].includes(m[2]) ? entries(m[2], body) : [{ name: m[2], exported: Boolean(m[1]), body }];
    });

test("everything that reads columns or row values drops the hidden ones, or says why not", () => {
  const found: string[] = [];
  for (const path of ["src/server", "src/app", "server"].flatMap(files)) {
    if (SKIP.has(path)) continue;
    const all = functions(readFileSync(path, "utf8"));
    const local = new Map(all.filter((f) => !f.exported).map((f) => [f.name, f.body]));
    for (const fn of all.filter((f) => f.exported)) {
      let text = fn.body;
      const taken = new Set<string>();
      for (let grew = true; grew; ) {
        grew = false;
        for (const [name, body] of local) if (!taken.has(name) && new RegExp(`\\b${name}\\b`).test(text)) (taken.add(name), (text += `\n${body}`), (grew = true));
      }
      if (READS.test(text) && !HIDES.test(text)) found.push(`${path} ${fn.name}`);
    }
  }
  assert.deepEqual(found.filter((f) => !ALLOWED[f]), [], "take the hidden columns out (hidden-props.ts), or add it to ALLOWED with the reason");
  assert.deepEqual(Object.keys(ALLOWED).filter((f) => !found.includes(f)), [], "no longer needed: remove from ALLOWED");
});
