/* 7.3 phase D pure rules: note kind choice, the notes schema and its clean-up, the routing heuristic, task table detection. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTE_KINDS, NOTE_LAYOUTS, pickNoteKind } from "./notes";
import { MAX_HEADLINES, NOTES_TOOL, notesRequest, parseNotes, systemBlocks, type MeetingFacts } from "./prompt";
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
  summary: "Sign-in is broken for some people. The release still ships on Monday.",
  language: "hi",
  headlines: [
    { heading: "Login bug blocks sign-in", bullets: [{ text: "@Priya found it on Monday", segment_ids: ["t1", "t99"] }, { text: "", segment_ids: [] }, { text: "third bullet is cut", segment_ids: [] }] },
    { heading: "", bullets: [{ text: "orphan", segment_ids: [] }] },
    { heading: "Release ships Monday", bullets: [{ text: "@Aman confirmed the date", segment_ids: ["[t2]"] }] },
  ],
  decisions: [{ text: "Ship on Monday", segment_ids: ["t2"], decided_by: "Aman" }],
  action_items: [
    { text: "Fix the login bug", owner_name: "@Priya", due_text: "tomorrow", due_date: "2026-12-16", priority: "HIGH", project_hint: "Polyvion", segment_ids: ["t1"] },
    { text: "Send banner", due_date: "Friday", priority: "asap", segment_ids: [] },
    { text: "", segment_ids: [] },
  ],
  discussion: [
    { topic: "The key expired", points: [{ text: "Priya (name unclear) said the key expired", segment_ids: ["t1"] }, { text: "", segment_ids: [] }] },
    { topic: "Nothing here", points: [{ text: "", segment_ids: [] }] },
  ],
  open_questions: [{ text: "Who owns QA?", segment_ids: ["t2"] }],
};

test("notes schema: a fake model response is cleaned to the stored shape", () => {
  const n = parseNotes(fake, refs);
  assert.equal(n.title, "Login bug and Monday release");
  assert.equal(n.language, "hi");
  assert.deepEqual(n.topics.map((t) => t.title), ["Login bug blocks sign-in", "Release ships Monday"], "empty headlines and bullets are dropped");
  assert.deepEqual(n.topics[0].points[0].segment_ids, ["seg-1"], "unknown refs dropped, known ones mapped");
  assert.deepEqual(n.topics[1].points[0].segment_ids, ["seg-2"]);
  assert.deepEqual(n.keyPoints.map((k) => k.text), ["@Priya found it on Monday", "@Aman confirmed the date"]);
  assert.equal(n.tldr, "Login bug blocks sign-in");
  assert.equal(n.overview, "Sign-in is broken for some people. The release still ships on Monday.");
  assert.equal(parseNotes({ ...fake, summary: undefined }, refs).overview, "Login bug blocks sign-in. Release ships Monday", "no summary: the headlines stand in");
  assert.equal(n.decisions[0].text, "Ship on Monday");
  assert.equal(n.actionItems.length, 2);
  assert.equal(n.actionItems[0].ownerName, "Priya", "the @ is stripped");
  assert.equal(n.actionItems[0].priority, "high");
  assert.equal(n.actionItems[0].projectHint, "Polyvion");
  assert.equal(n.actionItems[0].dueDate, "2026-12-16");
  assert.equal(n.actionItems[1].dueDate, null);
  assert.equal(n.actionItems[1].priority, null);
  assert.deepEqual(n.openQuestions.map((q) => q.text), ["Who owns QA?"]);
  assert.deepEqual(n.sections.map((s) => [s.title, s.items.map((f) => f.text)]), [["The key expired", ["Priya (name unclear) said the key expired"]]], "a topic with no points is dropped");
  assert.equal(parseNotes({ ...fake, headlines: Array.from({ length: 20 }, (_, i) => ({ heading: `T${i}`, bullets: [{ text: "p", segment_ids: [] }] })) }, refs).topics.length, MAX_HEADLINES);
  assert.throws(() => parseNotes({ headlines: [] }, refs), /missing parts/);
  assert.throws(() => parseNotes({ ...fake, headlines: [] }, refs), /no summary/);
  assert.throws(() => parseNotes(null, refs));
});

test("a machine's speaker label never reaches the notes", () => {
  const n = parseNotes(
    {
      ...fake,
      summary: "Speaker 7 opened. Then Client speaker 2 asked Speaker 1 about prices.",
      action_items: [{ text: "Send Speaker 2 the file", owner_name: "Speaker 2", segment_ids: [] }, { text: "Call", owner_name: "@Priya, Speaker 3", segment_ids: [] }, { text: "Pay", owner_name: "Unknown speaker", segment_ids: [] }],
    },
    refs,
  );
  assert.equal(n.overview, "Someone opened. Then someone asked someone about prices.");
  assert.deepEqual(n.actionItems.map((a) => [a.text, a.ownerName]), [["Send someone the file", null], ["Call", "Priya"], ["Pay", null]]);
});

test("notes request: one tool call, the Claude-style parts, tools identical across calls for caching", () => {
  const facts: MeetingFacts = { title: "Sprint retro", heldAt: new Date("2026-12-15T10:00:00Z"), timeZone: "Asia/Kolkata", type: "Retro", linkedTitle: null, attendees: ["Aman"], sections: [], instructions: null, summaryLanguage: "english", notesOnly: false, noteKind: "retro", contextName: "ZZ team A" };
  const system = systemBlocks(facts, "[t1] 0:01 Aman: hi", []);
  const named = systemBlocks({ ...facts, vocabulary: ["Polarein", "Avenue"], corrections: [{ heard: "Venue", right: "Avenue" }] }, "", [])[1].text;
  assert.match(named, /spelled right[^\n]*: Polarein, Avenue\n/);
  assert.match(named, /"Venue" was Avenue/);
  assert.doesNotMatch(system[1].text, /spelled right|Misheard/);
  const text = system[0].text + system.at(-1)!.text;
  assert.match(text, /ZZ team A/);
  assert.match(text, /headlines/);
  assert.match(text, /discussion/);
  assert.match(text, /an outline of topic, points and sub-points/);
  assert.match(text, /Never write such a label/);
  assert.match(text, /Tentative:/);
  assert.match(text, /## Open questions/);
  assert.equal(JSON.stringify(NOTES_TOOL).includes("maxItems\":4"), false);
  for (const k of ["action_items", "decisions", "discussion", "open_questions"] as const) assert.equal("maxItems" in NOTES_TOOL.input_schema.properties[k], false, `${k} is not capped`);
  const r = notesRequest("claude-opus-5-5", system, false);
  assert.equal(r.tool, NOTES_TOOL.name);
  assert.equal(r.model, "claude-opus-5-5");
  assert.match(r.messages[0].content, /an outline by subject/);
  assert.equal(r.max_tokens, 32000);
  assert.equal(r.stream, true);
  assert.ok(NOTES_TOOL.input_schema.properties.action_items.items.properties.priority.enum.includes("urgent"));
  assert.deepEqual(NOTES_TOOL.input_schema.required, ["summary", "headlines", "action_items", "decisions", "open_questions", "discussion"]);
  assert.deepEqual(Object.keys(NOTES_TOOL.input_schema.properties), ["title", "summary", "headlines", "action_items", "decisions", "discussion", "open_questions", "language"]);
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

test("notes page: summary, key points, every task once, decisions, questions, then the discussion as an outline", async () => {
  const { notesBlocks, actionLine } = await import("./notes-page");
  const n = parseNotes(
    {
      ...fake,
      action_items: [
        { text: "Task A", owner_name: null, detail: "Both sizes", segment_ids: [] },
        { text: "Task B", owner_name: "Priya", due_date: "2026-12-16", segment_ids: ["t1"] },
        { text: "Task C", owner_name: "Priya", due_text: "tonight", segment_ids: [] },
        { text: "Task D", due_date: "2027-01-04", segment_ids: [] },
      ],
      discussion: [{ topic: "The key expired", points: [{ label: "Old key:", text: "stopped on Monday", sub: ["12 people locked out", "", 7], segment_ids: ["t1"] }, { label: null, text: "Proposed: renew it yearly", segment_ids: [] }] }],
    },
    refs,
  );
  assert.deepEqual(n.sections[0].items.map((x) => [x.text, x.lead, x.sub]), [["Old key: stopped on Monday", "Old key:", ["12 people locked out"]], ["Proposed: renew it yearly", undefined, undefined]], "plain text keeps the label; a bad sub-point is dropped");
  const b = notesBlocks({ ...n, actionItems: n.actionItems.map((a, i) => ({ ...a, id: `id${i}` })) }, { heldAt: new Date("2026-12-16T05:00:00Z"), timeZone: "Asia/Kolkata", link: { meetingId: "m1", startOf: (id) => (id === "seg-1" ? 42_000 : undefined) } });
  type B = { type: string; text: string; id?: string; inline?: unknown[]; suffix?: unknown; children?: B[] };
  const bs = b as B[];
  assert.deepEqual(bs.map((x) => x.text), [
    "Sign-in is broken for some people. The release still ships on Monday.",
    "Key points", "Login bug blocks sign-in. @Priya found it on Monday", "Release ships Monday. @Aman confirmed the date",
    "Action items", "Task A", "Task B · @Priya · Dec 16", "Task C · @Priya · tonight", "Task D · Jan 4, 2027",
    "Decisions", "Ship on Monday",
    "Open questions", "Who owns QA?",
    "Discussion", "The key expired", "Old key: stopped on Monday", "Proposed: renew it yearly",
  ]);
  const at = { text: "0:42", href: "/meetings/m1?seg=seg-1" };
  assert.deepEqual([bs[2].inline, bs[2].suffix], [[{ text: "Login bug blocks sign-in.", bold: true }, " @Priya found it on Monday"], at]);
  assert.deepEqual(bs.filter((x) => x.type === "checkListItem").map((x) => x.id), ["id0", "id1", "id2", "id3"], "one box for each task");
  assert.equal(bs[5].children?.[0].text, "Both sizes");
  const old = bs.find((x) => x.text.startsWith("Old key"))!;
  assert.deepEqual([old.inline, old.suffix, old.children?.map((c) => c.text)], [[{ text: "Old key:", bold: true }, " stopped on Monday"], at, ["12 people locked out"]]);
  assert.equal(actionLine({ text: "x", ownerName: null, dueText: null, dueDate: null }), "x");
});

test("@names become chips only for known people; first names need to be unique", async () => {
  const { resolvePerson, withChips } = await import("./notes-page");
  const people = [{ id: "1", name: "Priya Sharma" }, { id: "2", name: "Rohit Kumar" }, { id: "3", name: "Rohit Rao" }];
  const who = (n: string) => resolvePerson(n, people);
  assert.deepEqual(withChips("@Priya Sharma ships it", who), [{ mention: { id: "1", label: "Priya Sharma" } }, " ships it"]);
  assert.deepEqual(withChips("ask @Priya, then @Zed", who), ["ask ", { mention: { id: "1", label: "Priya Sharma" } }, ", then @Zed"]);
  assert.equal(withChips("@Rohit knows", who), undefined, "two Rohits: stays text");
  assert.equal(withChips("no names", who), undefined);
});

test("notes in Hindi: Hindi headings, and the script tells the language apart", async () => {
  const { notesBlocks, notesLanguage } = await import("./notes-page");
  const b = notesBlocks({ overview: "Portal की reports रात में बनेंगी।", topics: [{ title: "Okhla का lease रुका है", points: [] }], actionItems: [], decisions: [{ text: "Monday को भेजना है" }], sections: [] }, { heldAt: new Date("2026-12-16T05:00:00Z"), timeZone: "Asia/Kolkata" });
  assert.deepEqual(b.filter((x) => x.type === "heading").map((x) => x.text), ["मुख्य बातें", "फ़ैसले"]);
  assert.equal(notesLanguage("The office in ओखला stays unsigned."), "en");
});
