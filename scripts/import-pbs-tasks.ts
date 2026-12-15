/*
 * PBS's own task list: creates or updates the "PBS Tasks" table in the PBS teamspace from reckon.tasks.json
 * (one task per PRD requirement, the historical seed), with live statuses read once from Reckon.
 *
 *   pnpm import:pbs-tasks                  create or update
 *   pnpm import:pbs-tasks --reckon-status  also overwrite existing rows' Status with Reckon's
 *
 * Idempotent. Rows are matched by Key (PBS-7.1.4) and updated, never duplicated; a row moved to Trash stays there.
 * - Seed fields (Module, Priority, Start, Due, PRD ref, Parent, Reviewer) follow the JSON on every run.
 *   The title is set only when a row is created; later edits to it are kept. PRD ref comes from the JSON title's code prefix.
 * - Status is PBS's own once a row exists: Reckon's status is used only when the row is created (or with
 *   --reckon-status). Assignee is never touched. A row's body (description, checklist) is written only while it has none.
 * - Columns are matched by name; one whose type differs from below is converted (as "Change type" does), so the
 *   script stays valid when the table engine gains types. Missing views are added; existing views are left alone.
 * - First run only: points the teamspace's progress at this table and unlinks Reckon.
 * Reckon is read over RECKON_DATABASE_URL on a read-only connection; it is never written. Without it, the JSON statuses are used.
 */
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import { and, eq, isNull, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import * as Y from "yjs";
import { cleanValue, convert, OPTION_COLORS, parseConfig } from "../src/lib/props/registry";
import type { Prop, PropConfig, PropOption, PropType } from "../src/lib/props/types";
import { readViewSpec, type ViewSpec } from "../src/lib/views/spec";
import { db, schema } from "../src/server/db";
import { compileFormula, loadProps, nextRowNumbers, recompute } from "../src/server/table-engine";

const TEAMSPACE_ID = "ec2d4be5-75ea-4732-af3b-380cf612af28";
const RECKON_PROJECT = "019b1d70-0223-4a57-888d-057f749564cb";
const TITLE = "PBS Tasks";
const { pages, pageDocs, databaseProps, databaseViews, teamspaces, users } = schema;
const forceStatus = process.argv.includes("--reckon-status");

type Task = { title: string; milestone: string; key: string; description: string; priority: string; start: string | null; due: string | null; status: string; parent: string | null; checklist?: unknown[]; reviewer?: string; acceptance?: string };
const tasks: Task[] = JSON.parse(readFileSync(new URL("../reckon.tasks.json", import.meta.url), "utf8"));

/* ---------- live statuses, reviewers and checklists from Reckon (read only) ---------- */

type Live = { status: string; reviewer: string | null; checklist: { text: string; done: boolean }[] };
const live = new Map<string, Live>();
const [ts] = await db.select().from(teamspaces).where(eq(teamspaces.id, TEAMSPACE_ID));
if (!ts) throw new Error(`No PBS teamspace ${TEAMSPACE_ID}.`);
if (process.env.RECKON_DATABASE_URL) {
  const r = postgres(process.env.RECKON_DATABASE_URL, { max: 1, connect_timeout: 5, connection: { application_name: "pbs-import-read", default_transaction_read_only: true } });
  try {
    const project = ts.reckonProject ?? RECKON_PROJECT;
    const rows = await r<{ id: string; key: string; status: string; reviewer: string | null }[]>`
      select t.id, t.feature_id as key, t.status::text as status, p.display_name as reviewer
      from tasks t left join people p on p.id = t.reviewer_person_id
      where t.project_id = ${project} and t.deleted_at is null and t.feature_id is not null`;
    const items = await r<{ taskId: string; text: string; done: boolean }[]>`
      select task_id as "taskId", text, done from task_checklist_items where project_id = ${project} order by position, created_at`;
    for (const t of rows) live.set(t.key, { status: t.status, reviewer: t.reviewer, checklist: items.filter((i) => i.taskId === t.id).map(({ text, done }) => ({ text, done })) });
    console.log(`Read ${rows.length} tasks from Reckon (read only).`);
  } catch (e) {
    console.warn(`Reckon unavailable (${e instanceof Error ? e.message : e}); using the statuses in reckon.tasks.json.`);
  } finally {
    await r.end();
  }
} else console.warn("RECKON_DATABASE_URL is not set; using the statuses in reckon.tasks.json.");

/* ---------- the table's columns ---------- */

const STATUS: PropOption[] = [
  { id: "backlog", name: "Backlog", color: "gray", group: "todo" },
  { id: "todo", name: "To do", color: "blue", group: "todo" },
  { id: "in_progress", name: "In progress", color: "amber", group: "in_progress" },
  { id: "in_review", name: "In review", color: "purple", group: "in_progress" },
  { id: "done", name: "Done", color: "green", group: "complete" },
  { id: "cancelled", name: "Cancelled", color: "red", group: "complete" },
];
const PRIORITY: PropOption[] = [
  { id: "urgent", name: "Urgent", color: "red" },
  { id: "high", name: "High", color: "pink" },
  { id: "medium", name: "Medium", color: "amber" },
  { id: "low", name: "Low", color: "gray" },
].filter((o) => tasks.some((t) => t.priority === o.id)) as PropOption[];
const MODULES: PropOption[] = [...new Set(tasks.map((t) => t.milestone))].sort().map((name, i) => ({ id: `m-${name.split(" ")[0]}`, name, color: OPTION_COLORS[1 + (i % (OPTION_COLORS.length - 1))] }));

type Want = { name: string; type: PropType; options?: PropOption[]; config?: PropConfig };
const WANT: Want[] = [
  { name: "Title", type: "title" },
  { name: "Key", type: "text" }, // unique ID only numbers rows ("PBS-7"), so the PRD key stays text
  { name: "Module", type: "select", options: MODULES },
  { name: "Status", type: "status", options: STATUS },
  { name: "Priority", type: "select", options: PRIORITY },
  { name: "Start", type: "date" },
  { name: "Due", type: "date" },
  { name: "Assignee", type: "person" },
  { name: "Reviewer", type: "person" },
  { name: "PRD ref", type: "text" },
  { name: "Parent", type: "text" }, // ponytail: text until relations (Phase 3); then change the type here and re-run
  { name: "Done", type: "formula", config: { formula: { text: 'prop("Status") == "Done"' } as NonNullable<PropConfig["formula"]> } },
];

/** Existing options kept (ids and user-added ones), wanted ones added by name, status groups filled in. */
function mergeOptions(have: PropOption[], want: PropOption[]): PropOption[] {
  const out = have.map((o) => ({ ...o }));
  for (const w of want) {
    const o = out.find((x) => x.name.trim().toLowerCase() === w.name.toLowerCase());
    if (!o) out.push({ ...w, id: out.some((x) => x.id === w.id) ? crypto.randomUUID() : w.id });
    else if (w.group && !o.group) o.group = w.group;
  }
  return out;
}

const editor = ServerBlockNoteEditor.create();
const [me] = await db.select().from(users).where(eq(users.email, process.env.PBS_DEV_USER_EMAIL ?? "aman.raj@polarein.com"));
if (!me) throw new Error("Run pnpm db:seed first.");
const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.workspaceId, ts.workspaceId), eq(users.active, true)));
/** A person by full name or email, else by a unique first name ("Chaitanya"). */
function personId(who: string | null | undefined): string | null {
  const w = who?.trim().toLowerCase();
  if (!w) return null;
  const exact = people.find((p) => p.name.toLowerCase() === w || p.email.toLowerCase() === w);
  if (exact) return exact.id;
  const first = people.filter((p) => p.name.toLowerCase().split(" ")[0] === w.split(/[ @.]/)[0]);
  return first.length === 1 ? first[0].id : null;
}
const touch = { lastEditedBy: me.id, lastEditedAt: new Date(), updatedAt: new Date() };

const report = await db.transaction(async (tx) => {
  /* the table page: a top-level table in the teamspace */
  let [table] = await tx
    .select({ id: pages.id, workspaceId: pages.workspaceId })
    .from(pages)
    .where(and(eq(pages.teamspaceId, TEAMSPACE_ID), isNull(pages.parentId), eq(pages.kind, "database"), eq(pages.title, TITLE), isNull(pages.deletedAt)));
  if (!table) {
    const [last] = await tx.select({ p: pages.position }).from(pages).where(and(eq(pages.teamspaceId, TEAMSPACE_ID), isNull(pages.parentId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
    [table] = await tx
      .insert(pages)
      .values({ workspaceId: ts.workspaceId, teamspaceId: TEAMSPACE_ID, kind: "database", title: TITLE, iconEmoji: "✅", position: generateKeyBetween(last?.p ?? null, null), createdBy: me.id, ...touch })
      .returning({ id: pages.id, workspaceId: pages.workspaceId });
    console.log(`Created table "${TITLE}".`);
  }

  /* columns: add missing, convert a changed type, merge options, compile the formula */
  for (const w of WANT) {
    const all = await loadProps(tx, table.id);
    const have = all.find((p) => (w.type === "title" ? p.type === "title" : p.name.trim().toLowerCase() === w.name.toLowerCase()));
    if (!have) {
      const [last] = await tx.select({ p: databaseProps.position }).from(databaseProps).where(eq(databaseProps.databasePageId, table.id)).orderBy(sql`${databaseProps.position} collate "C" desc`).limit(1);
      const id = crypto.randomUUID();
      const config = w.config?.formula ? { formula: compileFormula(w.config.formula.text, [...all, { id, name: w.name, type: w.type, config: {} }], id) } : (w.config ?? {});
      await tx.insert(databaseProps).values({ id, databasePageId: table.id, name: w.name, type: w.type, options: w.options ?? [], config: parseConfig(w.type, config), position: generateKeyBetween(last?.p ?? null, null) });
      continue;
    }
    const set: Partial<typeof databaseProps.$inferInsert> = {};
    let options = have.options;
    if (have.type !== w.type && have.type !== "title") {
      const rows = await tx.select({ id: pages.id, props: pages.props }).from(pages).where(eq(pages.parentId, table.id));
      const out = convert(have, w.type, rows.map((r) => r.props?.[have.id] ?? null));
      for (const [i, r] of rows.entries()) {
        const props = { ...r.props };
        if (out.values[i] === null) delete props[have.id];
        else props[have.id] = out.values[i];
        if (JSON.stringify(props) !== JSON.stringify(r.props ?? {})) await tx.update(pages).set({ props }).where(eq(pages.id, r.id));
      }
      Object.assign(set, { type: w.type, config: {} });
      options = out.options;
      console.log(`Converted ${w.name}: ${have.type} → ${w.type}.`);
    }
    if (w.options) options = mergeOptions(options, w.options);
    if (JSON.stringify(options) !== JSON.stringify(have.options)) set.options = options;
    if (w.config?.formula) set.config = parseConfig("formula", { formula: compileFormula(w.config.formula.text, all, have.id) });
    if (Object.keys(set).length) await tx.update(databaseProps).set(set).where(eq(databaseProps.id, have.id));
  }
  const props = await loadProps(tx, table.id);
  const P = Object.fromEntries(WANT.map((w) => [w.name, props.find((p) => (w.type === "title" ? p.type === "title" : p.name.trim().toLowerCase() === w.name.toLowerCase()))!])) as Record<string, Prop>;
  const optId = (p: Prop, name: string | undefined) => (name ? (p.options.find((o) => o.name.toLowerCase() === name.toLowerCase())?.id ?? null) : null);

  /* rows, matched by Key (trashed rows included, so they are neither revived nor duplicated) */
  const existing = await tx.select({ id: pages.id, title: pages.title, props: pages.props, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.parentId, table.id));
  const byKey = new Map<string, (typeof existing)[number]>();
  for (const r of existing) {
    const k = r.props?.[P.Key.id];
    if (typeof k === "string" && !byKey.has(k)) byKey.set(k, r);
  }
  const withBody = new Set((await tx.select({ id: pageDocs.pageId }).from(pageDocs).innerJoin(pages, eq(pages.id, pageDocs.pageId)).where(eq(pages.parentId, table.id))).map((r) => r.id));
  const counts = { created: 0, updated: 0, unchanged: 0, trashed: 0, bodies: 0 };
  const fresh: { task: Task; props: Record<string, unknown> }[] = [];
  const bodies: { id: string; task: Task }[] = [];

  for (const t of tasks) {
    const l = live.get(t.key);
    const status = STATUS.find((s) => s.id === (l?.status ?? t.status))?.name;
    const managed: Record<string, unknown> = {
      [P.Key.id]: t.key,
      [P.Module.id]: optId(P.Module, t.milestone),
      [P.Priority.id]: optId(P.Priority, PRIORITY.find((o) => o.id === t.priority)?.name),
      [P.Start.id]: t.start,
      [P.Due.id]: t.due,
      [P["PRD ref"].id]: t.title.match(/^([A-Z]+-\d+)\s/)?.[1] ?? null,
      [P.Parent.id]: t.parent,
    };
    const reviewer = personId(l?.reviewer) ?? personId(t.reviewer);
    if (reviewer) managed[P.Reviewer.id] = [reviewer];
    const row = byKey.get(t.key);
    if (!row || forceStatus) managed[P.Status.id] = optId(P.Status, status);
    for (const [id, v] of Object.entries(managed)) managed[id] = cleanValue(props.find((p) => p.id === id)!, v);

    if (!row) {
      fresh.push({ task: t, props: Object.fromEntries(Object.entries(managed).filter(([, v]) => v !== null)) });
      continue;
    }
    if (row.deletedAt) {
      counts.trashed++;
      continue;
    }
    const next: Record<string, unknown> = { ...row.props };
    for (const [id, v] of Object.entries(managed)) v === null ? delete next[id] : (next[id] = v);
    if (JSON.stringify(next) !== JSON.stringify(row.props ?? {})) {
      await tx.update(pages).set({ props: next, ...touch }).where(eq(pages.id, row.id));
      counts.updated++;
    } else counts.unchanged++;
    if (!withBody.has(row.id)) bodies.push({ id: row.id, task: t });
  }

  if (fresh.length) {
    const [last] = await tx.select({ p: pages.position }).from(pages).where(eq(pages.parentId, table.id)).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
    const keys = generateNKeysBetween(last?.p ?? null, null, fresh.length);
    const numbers = await nextRowNumbers(tx, table.id, fresh.length);
    const inserted = await tx
      .insert(pages)
      .values(fresh.map((f, i) => ({ workspaceId: ts.workspaceId, teamspaceId: TEAMSPACE_ID, parentId: table.id, title: f.task.title, props: f.props, position: keys[i], rowNumber: numbers[i], createdBy: me.id, ...touch })))
      .returning({ id: pages.id });
    inserted.forEach((r, i) => bodies.push({ id: r.id, task: fresh[i].task }));
    counts.created = inserted.length;
  }

  /* row bodies: the description and checklist as BlockNote blocks, in the editor's own Yjs format */
  for (const { id, task } of bodies) {
    const checklist = [...(task.checklist ?? []), ...(live.get(task.key)?.checklist ?? [])].map((c) => (typeof c === "string" ? { text: c, done: false } : (c as { text: string; done?: boolean })));
    const blocks = [
      { type: "paragraph", content: task.description },
      ...(task.acceptance ? [{ type: "heading", props: { level: 3 }, content: "Acceptance" }, { type: "paragraph", content: task.acceptance }] : []),
      ...(checklist.length ? [{ type: "heading", props: { level: 3 }, content: "Checklist" }, ...checklist.map((c) => ({ type: "checkListItem", props: { checked: Boolean(c.done) }, content: c.text }))] : []),
    ];
    const state = Buffer.from(Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks as never, "document-store")));
    await tx.insert(pageDocs).values({ pageId: id, state }).onConflictDoNothing();
    counts.bodies++;
  }
  await recompute(tx, table, null);

  /* views: add the missing ones by name; leave existing ones (people may have changed them) */
  const st = P.Status;
  const sid = (name: string) => st.options.find((o) => o.name === name)!.id;
  const hideDone = (s: Partial<ViewSpec>) => ({ ...s, props: props.map((p) => ({ id: p.id, visible: p.id !== P.Done.id })) });
  const VIEWS: { name: string; spec: Partial<ViewSpec> }[] = [
    { name: "All tasks", spec: hideDone({ type: "table", loadLimit: 500, calcs: { [P.Title.id]: "count_all" } }) },
    { name: "By module", spec: { type: "table", loadLimit: 100, group: { propId: P.Module.id, hideEmpty: true, order: "asc", collapsed: [] }, calcs: { [P.Title.id]: "count_all", [P.Done.id]: "percent_checked" } } },
    // Shows as a table grouped by Status, with the app's "not built yet" note, until board views land; then it is a board.
    { name: "Board by status", spec: hideDone({ type: "board", loadLimit: 100, group: { propId: st.id, hideEmpty: false, order: "asc", collapsed: [] }, calcs: { [P.Title.id]: "count_all" } }) },
    { name: "Open", spec: hideDone({ type: "table", loadLimit: 500, filter: { op: "and", children: [{ propId: st.id, op: "is_not", value: sid("Done") }, { propId: st.id, op: "is_not", value: sid("Cancelled") }] }, calcs: { [P.Title.id]: "count_all" } }) },
    { name: "Review queue", spec: hideDone({ type: "table", filter: { op: "and", children: [{ propId: st.id, op: "is", value: sid("In review") }] }, sorts: [{ propId: P.Due.id, dir: "asc" }], calcs: { [P.Title.id]: "count_all" } }) },
  ];
  const views = await tx.select({ name: databaseViews.name, p: databaseViews.position }).from(databaseViews).where(and(eq(databaseViews.databasePageId, table.id), isNull(databaseViews.hostPageId), isNull(databaseViews.ownerId))).orderBy(sql`${databaseViews.position} collate "C"`);
  const missing = VIEWS.filter((v) => !views.some((x) => x.name === v.name));
  if (missing.length) {
    const keys = generateNKeysBetween(views.at(-1)?.p ?? null, null, missing.length);
    await tx.insert(databaseViews).values(missing.map((v, i) => ({ databasePageId: table.id, name: v.name, spec: readViewSpec(v.spec, props) as Record<string, unknown>, position: keys[i], createdBy: me.id })));
  }

  /* first run: the teamspace's progress comes from this table, not Reckon */
  if (!ts.progressTable) await tx.update(teamspaces).set({ progressTable: table.id, reckonProject: null, updatedAt: new Date() }).where(eq(teamspaces.id, TEAMSPACE_ID));

  const rows = await tx.select({ props: pages.props }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt)));
  const byStatus = Object.fromEntries(st.options.map((o) => [o.name, rows.filter((r) => r.props?.[st.id] === o.id).length]));
  return { table: table.id, rows: rows.length, ...counts, views: missing.map((v) => v.name), byStatus, reckon: live.size };
});

console.log(JSON.stringify(report, null, 2));
process.exit(0);
