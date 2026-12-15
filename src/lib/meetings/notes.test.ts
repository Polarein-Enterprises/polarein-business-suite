/* 7.3 phase D pure rules: note kind choice, the notes schema and its clean-up, the routing heuristic, task table detection. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTE_KINDS, NOTE_LAYOUTS, pickNoteKind } from "./notes";
import { MAX_TOPICS, NOTES_TOOL, notesRequest, parseNotes, systemBlocks, type MeetingFacts } from "./prompt";
import { autoFieldMap, dayIn, pickTasksTable, priorityOption, routeItem, startStatus } from "./routing";

test("template selection: override, pinned kind, words, client, else general", () => {
  assert.equal(pickNoteKind({ title: "Morning scrum" }), "standup");
  assert.equal(pickNoteKind({ title: "Daily stand-up" }), "standup");
  assert.equal(pickNoteKind({ templateName: "Evening review" }), "review");
  assert.equal(pickNoteKind({ title: "Design review" }), "review");
  assert.equal(pickNoteKind({ title: "Sprint 12 planning" }), "planning");
  assert.equal(pickNoteKind({ title: "Q1 roadmap" }), "planning");
  assert.equal(pickNoteKind({ title: "Aman / Priya 1:1" }), "one_on_one");
  assert.equal(pickNoteKind({ templateName: "One-on-one" }), "one_on_one");
  assert.equal(pickNoteKind({ title: "Sprint retro" }), "retro");
  assert.equal(pickNoteKind({ title: "Polyvion kickoff call", contextType: "client" }), "client_call");
  assert.equal(pickNoteKind({ title: "Sync", hasClientAttendee: true }), "client_call");
  assert.equal(pickNoteKind({ title: "Chat", contextType: "personal" }), "general");
  assert.equal(pickNoteKind({ title: "Morning scrum", templateKind: "retro" }), "retro", "a pinned template kind wins over words");
  assert.equal(pickNoteKind({ title: "Morning scrum", templateKind: "retro", override: "planning" }), "planning", "the person's choice wins");
  assert.equal(pickNoteKind({ override: "nonsense", title: "Sprint retro" }), "retro", "an unknown override is ignored");
  assert.equal(pickNoteKind({ templateKind: "general", title: "Client sync" }), "client_call", "general does not pin");
  for (const k of NOTE_KINDS) assert.ok(NOTE_LAYOUTS[k]);
});

const refs = new Map([["t1", "seg-1"], ["t2", "seg-2"]]);
const fake = {
  title: "Login bug and Monday release",
  tldr: "x".repeat(400),
  overview: "The team reviewed the login bug and agreed to ship on Monday.",
  language: "hi",
  topics: [
    { title: "Login", points: [{ text: "Bug blocks sign-in", segment_ids: ["t1", "t99"] }, { text: "", segment_ids: [] }] },
    { title: "", points: [{ text: "orphan", segment_ids: [] }] },
    { title: "Release", points: [{ text: "Ship Monday", segment_ids: ["[t2]"] }] },
  ],
  decisions: [{ text: "Ship on Monday", segment_ids: ["t2"], decided_by: "Aman" }],
  action_items: [
    { text: "Fix the login bug", owner_name: "Priya", due_text: "tomorrow", due_date: "2026-12-16", priority: "HIGH", project_hint: "Polyvion", segment_ids: ["t1"] },
    { text: "Send banner", due_date: "Friday", priority: "asap", segment_ids: [] },
    { text: "", segment_ids: [] },
  ],
  open_questions: [{ text: "Who owns QA?", asked_by: "Priya", segment_ids: ["t2"] }],
  follow_ups: [{ text: "Share the release note", who: "Aman", when_text: "Monday" }],
  sections: [{ title: "Blockers", items: [{ text: "API key", segment_ids: ["t1"] }] }, { title: "Empty", items: [] }],
};

test("notes schema: a fake model response is cleaned to the stored shape", () => {
  const n = parseNotes(fake, refs);
  assert.equal(n.title, "Login bug and Monday release");
  assert.equal(n.tldr!.length, 280);
  assert.equal(n.language, "hi");
  assert.deepEqual(n.topics.map((t) => t.title), ["Login", "Release"], "empty topics and points are dropped");
  assert.deepEqual(n.topics[0].points[0].segment_ids, ["seg-1"], "unknown refs dropped, known ones mapped");
  assert.deepEqual(n.topics[1].points[0].segment_ids, ["seg-2"]);
  assert.deepEqual(n.keyPoints.map((k) => k.text), ["Bug blocks sign-in", "Ship Monday"]);
  assert.equal(n.decisions[0].text, "Ship on Monday");
  assert.equal(n.actionItems.length, 2);
  assert.equal(n.actionItems[0].priority, "high");
  assert.equal(n.actionItems[0].projectHint, "Polyvion");
  assert.equal(n.actionItems[0].dueDate, "2026-12-16");
  assert.equal(n.actionItems[1].dueDate, null);
  assert.equal(n.actionItems[1].priority, null);
  assert.deepEqual(n.openQuestions[0], { id: "q1", text: "Who owns QA?", segment_ids: ["seg-2"], by: "Priya", when: null });
  assert.equal(n.followUps[0].when, "Monday");
  assert.deepEqual(n.sections.map((s) => s.title), ["Blockers"]);
  assert.equal(parseNotes({ ...fake, topics: Array.from({ length: 20 }, (_, i) => ({ title: `T${i}`, points: [{ text: "p", segment_ids: [] }] })) }, refs).topics.length, MAX_TOPICS);
  assert.throws(() => parseNotes({ overview: "x" }, refs), /missing parts/);
  assert.throws(() => parseNotes(null, refs));
});

test("notes request: one tool call, layout in the facts, tools identical across calls for caching", () => {
  const facts: MeetingFacts = { title: "Sprint retro", heldAt: new Date("2026-12-15T10:00:00Z"), timeZone: "Asia/Kolkata", type: "Retro", linkedTitle: null, attendees: ["Aman"], sections: [], instructions: null, summaryLanguage: "english", notesOnly: false, noteKind: "retro", contextName: "ZZ team A" };
  const system = systemBlocks(facts, "[t1] 0:01 Aman: hi", []);
  assert.match(system[0].text + system.at(-1)!.text, /What went well; What did not; Ideas; Agreed experiments/);
  assert.match(system[0].text + system.at(-1)!.text, /ZZ team A/);
  const r = notesRequest("claude-opus-5-5", system, false);
  assert.equal(r.tool, NOTES_TOOL.name);
  assert.equal(r.model, "claude-opus-5-5");
  assert.ok(NOTES_TOOL.input_schema.properties.action_items.items.properties.priority.enum.includes("urgent"));
  assert.deepEqual(NOTES_TOOL.input_schema.required, ["overview", "topics", "decisions", "action_items"]);
});

const A = { id: "a", name: "ZZ team A" };
const B = { id: "b", name: "ZZ team B" };
const C = { id: "c", name: "Design" };
const all = [A, B, C];

test("routing heuristic: item words, meeting team, assignee team, else pick", () => {
  assert.equal(routeItem({ text: "Update the roadmap", projectHint: "ZZ team B", meetingTeamspaceId: "a", teamspaces: all }).teamspaceId, "b", "a named project beats the meeting's team");
  assert.equal(routeItem({ text: "Review Design tokens", meetingTeamspaceId: "a", teamspaces: all }).teamspaceId, "c", "the item text naming a team");
  assert.equal(routeItem({ text: "Fix login", meetingTeamspaceId: "a", teamspaces: all }).teamspaceId, "a", "the meeting's own team");
  assert.equal(routeItem({ text: "Fix login", ownerUserId: "u", ownerTeamspaceIds: ["b", "c"], withTaskTable: new Set(["c"]), teamspaces: all }).teamspaceId, "c", "the assignee's team that has a task table");
  assert.equal(routeItem({ text: "Fix login", ownerUserId: "u", ownerTeamspaceIds: ["b"], teamspaces: all }).teamspaceId, "b", "the assignee's only team");
  assert.equal(routeItem({ text: "Fix login", ownerUserId: "u", ownerTeamspaceIds: ["a", "b"], teamspaces: all }).teamspaceId, null, "ambiguous: the person picks");
  assert.equal(routeItem({ text: "ZZ team A and ZZ team B sync", meetingTeamspaceId: "c", teamspaces: all }).teamspaceId, "c", "two named teams do not decide; fall back to the meeting");
  assert.match(routeItem({ text: "x", teamspaces: all }).reason, /Pick a team/);
});

test("task table: detection by name, column mapping, priority and status options", () => {
  assert.equal(pickTasksTable([{ id: "1", title: "Team Salaries" }, { id: "2", title: "Sprint tasks board" }, { id: "3", title: "Tasks" }])?.id, "3");
  assert.equal(pickTasksTable([{ id: "1", title: "Notes" }, { id: "2", title: "Client tasks" }, { id: "4", title: "Open task list for April" }])?.id, "2");
  assert.equal(pickTasksTable([{ id: "1", title: "Notes" }]), null);
  const m = autoFieldMap([
    { id: "t", name: "Name", type: "title" },
    { id: "s", name: "Status", type: "status" },
    { id: "p", name: "Assignee", type: "person" },
    { id: "d", name: "Due date", type: "date" },
    { id: "pr", name: "Priority", type: "select" },
    { id: "u", name: "Meeting link", type: "url" },
  ]);
  assert.deepEqual(m, { title: "t", owner: "p", due: "d", detail: undefined, meeting_link: "u", priority: "pr" });
  assert.equal(autoFieldMap([{ id: "t", name: "Name", type: "title" }]).meeting_link, undefined, "no link column: the body line carries it");
  const opts = [{ id: "l", name: "Low", color: "gray" as const }, { id: "h", name: "High", color: "red" as const }];
  assert.equal(priorityOption(opts, "high")?.id, "h");
  assert.equal(priorityOption(opts, "urgent")?.id, "h", "urgent falls back to high");
  assert.equal(priorityOption(opts, "medium"), null);
  assert.equal(startStatus([{ id: "a", name: "Not started", color: "gray" }, { id: "b", name: "Done", color: "green" }])?.id, "a");
  assert.equal(dayIn(new Date("2026-12-15T20:00:00Z"), "Asia/Kolkata"), "2026-12-16", "the workspace's day, not UTC's");
});
