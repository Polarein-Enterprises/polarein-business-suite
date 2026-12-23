import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeNotes, splitParts, withRetries } from "./parts";
import { parseNotes } from "./prompt";

const MIN = 60_000;
const seg = (i: number, min: number, speaker: string) => ({ id: `s${i}`, startMs: min * MIN, endMs: min * MIN + 20_000, speaker, text: `line ${i}` });

test("a short meeting is one part; a two-hour one is three, cut at a change of speaker", () => {
  const short = Array.from({ length: 20 }, (_, i) => seg(i, i * 2, "A"));
  assert.equal(splitParts(short).length, 1);
  // 2 hours, speaker changes every 3 minutes
  const long = Array.from({ length: 40 }, (_, i) => seg(i, i * 3, i % 2 ? "B" : "A"));
  const parts = splitParts(long);
  assert.equal(parts.length, 3);
  assert.equal(parts.flat().length, 40);
  for (const p of parts.slice(1)) assert.notEqual(long[long.indexOf(p[0]) - 1].speaker, p[0].speaker); // cut between speakers
  for (const p of parts.slice(0, -1)) assert.ok(p[p.length - 1].startMs - p[0].startMs < 54 * MIN);
});

test("one speaker talking on is cut at 20% over the part length, and a transcript over the token budget is split", () => {
  const mono = Array.from({ length: 40 }, (_, i) => seg(i, i * 3, "A"));
  assert.ok(splitParts(mono).length >= 3);
  const big = Array.from({ length: 4 }, (_, i) => ({ ...seg(i, i, "A"), text: "x".repeat(400_000) }));
  assert.equal(splitParts(big, { partMs: 2 * MIN, maxTokens: 150_000 }).length, 2);
});

const notes = (tag: string, action: string, decision: string) =>
  parseNotes(
    {
      title: `Title ${tag}`,
      headlines: [{ heading: `Heading ${tag}`, bullets: [{ text: `Bullet ${tag}`, segment_ids: ["t1"] }] }],
      decisions: [{ text: decision, segment_ids: ["t1"] }, { text: "Ship Friday", segment_ids: [] }],
      action_items: [{ text: action, owner_name: "Asha", segment_ids: ["t1"] }],
      discussion: [{ topic: "Costs", points: [{ text: `Fact ${tag}`, segment_ids: ["t1"] }, { text: "Same in both", segment_ids: [] }] }],
      open_questions: [],
    },
    new Map([["t1", `seg-${tag}`]]),
  );

test("merging keeps every part's headlines, renumbers, drops repeated decisions and action items", () => {
  const m = mergeNotes([notes("a", "Send deck", "Use Meet"), notes("b", "send deck!", "Use Zoom")]);
  assert.deepEqual(m.topics.map((t) => t.id), ["tp1", "tp2"]);
  assert.equal(m.title, "Title a");
  assert.deepEqual(m.decisions.map((d) => d.text), ["Use Meet", "Ship Friday", "Use Zoom"]);
  assert.deepEqual(m.decisions.map((d) => d.id), ["d1", "d2", "d3"]);
  assert.equal(m.actionItems.length, 1);
  assert.deepEqual(m.keyPoints.map((k) => k.id), ["k1", "k2"]);
  assert.deepEqual(m.sections.map((s) => [s.id, s.title, s.items.map((x) => x.text)]), [["s1", "Costs", ["Fact a", "Same in both", "Fact b"]]], "one subject in two parts is one topic");
  assert.deepEqual(m.sections[0].items[2].segment_ids, ["seg-b"]);
  assert.equal(mergeNotes([notes("a", "x", "y")]).topics.length, 1);
});

test("withRetries retries a retryable failure, not a final one", async () => {
  let n = 0;
  const slept: number[] = [];
  const ok = await withRetries(async () => { if (++n < 3) throw Object.assign(new Error("busy"), { retryable: true }); return "done"; }, [5, 20], async (ms) => void slept.push(ms));
  assert.equal(ok, "done");
  assert.deepEqual(slept, [5, 20]);
  n = 0;
  await assert.rejects(withRetries(async () => { n++; throw Object.assign(new Error("credit"), { retryable: false }); }, [5], async () => {}), /credit/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(withRetries(async () => { n++; throw Object.assign(new Error("busy"), { retryable: true }); }, [5], async () => {}), /busy/);
  assert.equal(n, 2);
});
