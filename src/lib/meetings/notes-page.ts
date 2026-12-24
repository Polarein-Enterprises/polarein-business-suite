/*
 * 7.3 the meeting's notes as page blocks (docs/meetings/NOTES-TEMPLATE.md): the summary, key points, every action item, decisions,
 * open questions, then the discussion as an outline by subject. The meeting's title and date are the page's own header, so the
 * body doesn't repeat them. Pure; src/server/meetings/summary.ts writes the blocks into the meeting's own page body.
 */
import type { AppendBlock, Inline } from "../../server/collab-append";
import { clock } from "./transcript";

/** `id`: the stored action item (the checkbox block takes its id, which links the two); `done`: ticked. */
type Action = { text: string; detail?: string | null; ownerName: string | null; dueText: string | null; dueDate: string | null; id?: string; ownerUserId?: string | null; done?: boolean; segmentIds?: string[] };
/** What parseNotes returns, or the same read back from a stored summary. */
type Pt = { text: string; segment_ids?: string[]; lead?: string; sub?: string[] };
export type NotesInput = { overview?: string | null; topics: { title: string; points: Pt[] }[]; actionItems: Action[]; decisions: Pt[]; openQuestions?: Pt[]; sections: { title: string; items: Pt[] }[] };
/** `link`: each point that cites a transcript line ends in its clock time, a link that opens the transcript there. */
/** `people`: the attendees, `members`: everyone in the workspace; an @name of one of them becomes a person chip, any other stays text. */
type Person = { id: string; name: string };
type Meeting = { heldAt: Date; timeZone: string; people?: Person[]; members?: Person[]; link?: { meetingId: string; startOf: (segmentId: string) => number | undefined } };

export const dayLabel = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone }).format(d);
/** "Dec 16", with the year only when it isn't the meeting's. */
const dueLabel = (a: Pick<Action, "dueText" | "dueDate">, year: string) => (a.dueDate ? dayLabel(new Date(`${a.dueDate}T12:00:00Z`), "UTC").replace(`, ${year}`, "") : a.dueText);

/** "Task · @Owner · Dec 16" (the date when known, else the words said) */
export function actionLine(a: Pick<Action, "text" | "ownerName" | "dueText" | "dueDate">, year = "") {
  const due = dueLabel(a, year);
  return [a.text, a.ownerName ? `@${a.ownerName}` : null, due].filter(Boolean).join(" · ");
}

const AT = /@([\p{L}][\p{L}'’.-]*)(?: ([\p{L}][\p{L}'’.-]*))?/gu;
const norm = (x: string) => x.trim().toLowerCase();

/** The person an @name means: the full name ("Priya Sharma"), else a first name that only one person has. */
export function resolvePerson(name: string, people: Person[]): Person | null {
  const full = people.filter((p) => norm(p.name) === norm(name));
  if (full.length === 1) return full[0];
  const first = people.filter((p) => norm(p.name).split(/\s+/)[0] === norm(name));
  return first.length === 1 ? first[0] : null;
}

/** Text with each @name of a known person as a chip; unknown names stay as written. */
export function withChips(text: string, who: (name: string) => Person | null): Inline[] | undefined {
  if (!text.includes("@")) return undefined;
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(AT)) {
    const two = m[2] ? who(`${m[1]} ${m[2]}`) : null;
    const p = two ?? who(m[1]);
    if (!p) continue;
    const end = m.index! + (two ? m[0].length : 1 + m[1].length);
    if (m.index! > at) out.push(text.slice(at, m.index));
    out.push({ mention: { id: p.id, label: p.name } });
    at = end;
  }
  if (!out.length) return undefined;
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The language notes are written in, by their script: Hindi keeps names and work words in English letters, so a quarter of the letters is enough. */
export function notesLanguage(text: string): "en" | "hi" {
  const count = (re: RegExp) => text.match(re)?.length ?? 0;
  return count(/\p{Script=Devanagari}/gu) * 3 > count(/\p{Script=Latin}/gu) ? "hi" : "en";
}
/** The headings of the notes page, in the language of the notes (not of the person reading). */
const HEADS = {
  en: { points: "Key points", actions: "Action items", decisions: "Decisions", questions: "Open questions", discussion: "Discussion" },
  hi: { points: "मुख्य बातें", actions: "करने के काम", decisions: "फ़ैसले", questions: "खुले सवाल", discussion: "चर्चा" },
};

export function notesBlocks(n: NotesInput, meeting: Meeting): AppendBlock[] {
  const who = (name: string) => resolvePerson(name, meeting.people ?? []) ?? resolvePerson(name, meeting.members ?? []);
  const stamp = (ids?: string[]) => {
    const id = ids?.find((i) => meeting.link?.startOf(i) !== undefined);
    return id && meeting.link ? { suffix: { text: clock(meeting.link.startOf(id)!), href: `/meetings/${meeting.link.meetingId}?seg=${id}` } } : {};
  };
  const chips = (text: string): Inline[] => withChips(text, who) ?? [text];
  /** A bullet: its bold start, the text, the time it was said, and its details one level down. */
  const bullet = (x: Pt): AppendBlock => {
    const lead = x.lead && x.text.startsWith(x.lead) ? x.lead : "";
    return {
      type: "bulletListItem",
      text: x.text,
      inline: [...(lead ? [{ text: lead, bold: true }] : []), ...chips(x.text.slice(lead.length))],
      ...stamp(x.segment_ids),
      ...(x.sub?.length ? { children: x.sub.map((d): AppendBlock => ({ type: "bulletListItem", text: d, inline: chips(d) })) } : {}),
    };
  };
  /** A key point: the result in bold, then what it leaves out, on one line. */
  const keyPoint = (t: { title: string; points: Pt[] }) => {
    const lead = /[.?!]$/.test(t.title) ? t.title : `${t.title}.`;
    return bullet({ lead, text: [lead, ...t.points.map((p) => p.text)].join(" "), segment_ids: t.points.flatMap((p) => p.segment_ids ?? []) });
  };
  const year = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: meeting.timeZone }).format(meeting.heldAt);
  /** "Task · @Owner · date": the owner is a chip when known, the date is quiet, what to watch for goes under it. */
  const todo = (a: Action): AppendBlock => {
    const owners = (a.ownerName ?? "").split(",").map((o) => o.trim()).filter(Boolean);
    const due = dueLabel(a, year);
    const inline: Inline[] = [a.text];
    owners.forEach((o, i) => {
      const p = (i === 0 && a.ownerUserId && [...(meeting.people ?? []), ...(meeting.members ?? [])].find((x) => x.id === a.ownerUserId)) || who(o);
      inline.push({ text: i ? ", " : " · ", muted: true }, p ? { mention: { id: p.id, label: p.name } } : `@${o}`);
    });
    if (due) inline.push({ text: ` · ${due}`, muted: true });
    return {
      type: "checkListItem",
      text: actionLine(a, year),
      inline,
      checked: Boolean(a.done),
      ...(a.id ? { id: a.id } : {}),
      ...stamp(a.segmentIds),
      ...(a.detail ? { children: [{ type: "paragraph", text: a.detail, inline: [{ text: a.detail, muted: true }] }] } : {}),
    };
  };
  const h = (level: 2 | 3, text: string): AppendBlock => ({ type: "heading", level, text });
  const part = (title: string, blocks: AppendBlock[]) => (blocks.length ? [h(2, title), ...blocks] : []);
  const heads = HEADS[notesLanguage([n.overview, ...n.topics.map((t) => t.title)].join(" "))];
  return [
    ...(n.overview ? [{ type: "paragraph" as const, text: n.overview, inline: chips(n.overview) }] : []),
    ...part(heads.points, n.topics.map(keyPoint)),
    ...part(heads.actions, n.actionItems.map(todo)),
    ...part(heads.decisions, n.decisions.map(bullet)),
    ...part(heads.questions, (n.openQuestions ?? []).map(bullet)),
    ...part(heads.discussion, n.sections.flatMap((x) => [h(3, x.title), ...x.items.map(bullet)])),
  ];
}
