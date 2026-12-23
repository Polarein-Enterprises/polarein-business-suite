import assert from "node:assert/strict";
import { test } from "node:test";
import { buildExport, transcriptHTML, transcriptMarkdown, type ExportInput } from "./export";

const base: ExportInput = {
  title: "Client call", whenText: "16 Dec 2026, 10:00", ownerName: "Aman", attendees: ["Neha"],
  scope: { summary: true, action_items: true, notes: true, transcript: true },
  agenda: "Budget\nTimeline",
  summary: { tldr: "We agreed the budget.", overview: null, topics: [{ title: "Budget", points: [{ text: "Cap is 5 lakh" }] }], keyPoints: [], decisions: [{ text: "Go ahead" }], openQuestions: [], followUps: [], sections: [] },
  actionItems: [{ text: "Send quote", owner: "Neha", due: "20 Dec", priority: "high" }],
  notes: "my private note",
  transcript: [{ startMs: 65_000, speaker: "Neha", text: "Budget is five lakh" }],
};

test("export lays out every part the scope allows", () => {
  const e = buildExport(base);
  assert.deepEqual(e.sections.map((s) => s.heading), ["Agenda", "Summary", "Budget", "Decisions", "Action items", "Notes", "Transcript"]);
  assert.equal(e.sections.find((s) => s.heading === "Action items")!.bullets![0], "Send quote (Neha) due 20 Dec high priority");
  assert.equal(e.sections.at(-1)!.lines![0].at, "1:05");
});

test("export leaves out a part the scope hides, even when data is passed", () => {
  const e = buildExport({ ...base, scope: { summary: true, action_items: false, notes: false, transcript: false } });
  const text = JSON.stringify(e);
  assert.ok(!text.includes("Send quote") && !text.includes("private note") && !text.includes("five lakh"));
  assert.ok(text.includes("Go ahead"));
});

test("the transcript is added to a file only when there are lines to add, escaped", () => {
  assert.equal(transcriptMarkdown([]) + transcriptHTML([]), "");
  const lines = [{ at: "1:05", who: "Neha <b>", text: "Cap is *five* lakh" }];
  assert.equal(transcriptMarkdown(lines), "\n\n## Transcript\n\n**Neha \\<b\\>** (1:05): Cap is \\*five\\* lakh\n");
  assert.equal(transcriptHTML(lines), "<h2>Transcript</h2><p><b>Neha &lt;b&gt;</b> (1:05): Cap is *five* lakh</p>");
});
