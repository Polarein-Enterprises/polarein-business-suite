/*
 * 7.3 the fixtures of the notes harness: made-up meetings of a made-up firm (every name invented), each with a
 * hand-written reference. This file reads them and builds, with the app's own functions, exactly what the app would
 * send for each. Node only (it reads files): used by scripts/notes-eval.ts and the tests, never by the app.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { notesRequest, parseNotes, systemBlocks, transcriptLines, type MeetingFacts, type PromptSegment } from "../prompt";
import { verifyNotes } from "../verify";
import { notesToAnswer, score, type Gold } from "./score";

/** A transcript line is "Name: words", with "(unclear) " in front when the speech engine was unsure of it. */
export type Fixture = { id: string; about: string; firm: string; title: string; heldAt: string; timeZone: string; type: string | null; context: string | null; attendees: string[]; notes: { author: string; text: string }[]; transcript: string[]; gold: Gold };

export const FIXTURE_DIR = path.join(import.meta.dirname, "fixtures");
export const loadFixtures = (dir = FIXTURE_DIR): Fixture[] => readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Fixture);

/** The lines as the app holds them. A segment's id is its ref ("t3"), so the reference can name lines directly. */
export function segmentsOf(f: Fixture): PromptSegment[] {
  return f.transcript.map((line, i) => {
    const unclear = line.startsWith("(unclear) ");
    const rest = unclear ? line.slice(10) : line;
    const at = rest.indexOf(": ");
    return { id: `t${i + 1}`, startMs: i * 9000, speaker: rest.slice(0, at), text: rest.slice(at + 2), ...(unclear ? { unclear } : {}) };
  });
}

export const factsOf = (f: Fixture): MeetingFacts => ({ title: f.title, heldAt: new Date(f.heldAt), timeZone: f.timeZone, type: f.type, linkedTitle: null, attendees: f.attendees, sections: [], instructions: null, summaryLanguage: "english", notesOnly: false, contextName: f.context });

/** The request the app would send for this meeting: system text, user message and tool schema. `model` is only a label here. */
export function requestOf(f: Fixture, model = "(the model under test)") {
  const lines = transcriptLines(segmentsOf(f));
  const req = notesRequest(model, systemBlocks(factsOf(f), lines.text, f.notes), false);
  return { req, refs: lines.refs };
}

/** The same request as one text file a person or an agent can answer by hand. */
export function requestText(f: Fixture): string {
  const { req } = requestOf(f);
  const tool = req.tools.find((t) => t.name === req.tool)!;
  return [`# ${f.id}: system`, ...req.system.map((b) => b.text), "# message", req.messages[0].content, `# tool ${tool.name}: answer with one JSON object that fits this schema, saved as ${f.id}.answer.json`, JSON.stringify(tool.input_schema, null, 2)].join("\n\n") + "\n";
}

/** An answer taken the way the app takes it: cleaned by parseNotes, checked by verifyNotes, then scored. Throws when the answer doesn't fit. */
export function scoreAnswer(f: Fixture, answer: unknown) {
  const segments = segmentsOf(f);
  const { refs } = transcriptLines(segments);
  const checked = verifyNotes(parseNotes(answer, refs), { segments, noteTexts: f.notes, attendees: f.attendees, heldAt: new Date(f.heldAt), timeZone: f.timeZone });
  return { score: score(notesToAnswer(checked.notes), f.gold), changes: checked.changes };
}
