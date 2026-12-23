/*
 * 7.3 MT-13: what a meeting's PDF contains. Pure: takes what the server already clipped to the viewer's scope
 * (getMeeting, listActionItems, getTranscript each refuse a part the person may not read) and lays it out as plain
 * sections, so a part the scope hides can't be in the file. The page renders these; the browser prints them.
 */
import { escapeHtml } from "../html-export";
import { clock } from "./transcript";

export type ExportInput = {
  title: string;
  whenText: string;
  ownerName: string | null;
  attendees: string[];
  scope: { summary: boolean; action_items: boolean; notes: boolean; transcript: boolean };
  agenda: string | null;
  summary: {
    tldr: string | null;
    overview: string | null;
    topics: { title: string; points: { text: string }[] }[];
    keyPoints: { text: string }[];
    decisions: { text: string }[];
    openQuestions: { text: string }[];
    followUps: { text: string }[];
    sections: { title: string; items: { text: string; sub?: string[] }[] }[];
  } | null;
  actionItems: { text: string; owner: string | null; due: string | null; priority: string | null }[];
  notes: string | null;
  transcript: { startMs: number; speaker: string; text: string }[];
};

export type ExportSection = { heading: string; paragraphs?: string[]; bullets?: string[]; lines?: { at: string; who: string; text: string }[] };

export function buildExport(i: ExportInput): { title: string; meta: string[]; sections: ExportSection[] } {
  const meta = [i.whenText, i.ownerName ? `Owner: ${i.ownerName}` : null, i.attendees.length ? `With ${i.attendees.join(", ")}` : null].filter((x): x is string => Boolean(x));
  const sections: ExportSection[] = [];
  const add = (s: ExportSection) => (s.paragraphs?.length || s.bullets?.length || s.lines?.length) && sections.push(s);
  if (i.agenda?.trim()) add({ heading: "Agenda", paragraphs: i.agenda.split(/\n+/).filter(Boolean) });
  const s = i.scope.summary ? i.summary : null;
  if (s) {
    add({ heading: "Summary", paragraphs: [s.tldr, s.overview].filter((x): x is string => Boolean(x?.trim())) });
    for (const t of s.topics) add({ heading: t.title, bullets: t.points.map((p) => p.text) });
    if (!s.topics.length) add({ heading: "Key points", bullets: s.keyPoints.map((p) => p.text) });
    add({ heading: "Decisions", bullets: s.decisions.map((p) => p.text) });
    add({ heading: "Open questions", bullets: s.openQuestions.map((p) => p.text) });
    add({ heading: "Follow-ups", bullets: s.followUps.map((p) => p.text) });
    for (const x of s.sections) add({ heading: x.title, bullets: x.items.flatMap((p) => [p.text, ...(p.sub ?? []).map((d) => `– ${d}`)]) });
  }
  if (i.scope.action_items) add({ heading: "Action items", bullets: i.actionItems.map((a) => [a.text, a.owner && `(${a.owner})`, a.due && `due ${a.due}`, a.priority && `${a.priority} priority`].filter(Boolean).join(" ")) });
  if (i.scope.notes && i.notes?.trim()) add({ heading: "Notes", paragraphs: i.notes.split(/\n+/).filter(Boolean) });
  if (i.scope.transcript) add({ heading: "Transcript", lines: i.transcript.map((t) => ({ at: clock(t.startMs), who: t.speaker, text: t.text })) });
  return { title: i.title, meta, sections };
}

type Line = NonNullable<ExportSection["lines"]>[number];
/** The transcript at the end of the Markdown and Word files, only when the person asked for it. */
export const transcriptMarkdown = (lines: Line[]) => (lines.length ? `\n\n## Transcript\n\n${lines.map((l) => `**${md(l.who)}** (${l.at}): ${md(l.text)}`).join("\n\n")}\n` : "");
export const transcriptHTML = (lines: Line[]) => (lines.length ? `<h2>Transcript</h2>${lines.map((l) => `<p><b>${escapeHtml(l.who)}</b> (${l.at}): ${escapeHtml(l.text)}</p>`).join("")}` : "");
const md = (s: string) => s.replace(/[\\`*_[\]<>]/g, "\\$&").replace(/\s+/g, " ");
