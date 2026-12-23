/*
 * 7.3 the meeting's notes as page blocks (docs/meetings/NOTES-TEMPLATE.md): title, summary, headline sections, Next steps (the
 * top five action items), a divider, then a "Full notes" toggle with every action item, decisions, open questions and the discussion by subject.
 * Pure; src/server/meetings/summary.ts writes the blocks into the meeting's own page body.
 */
import type { AppendBlock, Inline } from "../../server/collab-append";
import { NEXT_STEPS } from "./prompt";
import { clock } from "./transcript";

/** `id`: the stored action item (the checkbox block takes its id, "<id>~n" for the copy under Next steps); `done`: ticked. */
type Action = { text: string; ownerName: string | null; dueText: string | null; dueDate: string | null; id?: string; ownerUserId?: string | null; done?: boolean; segmentIds?: string[] };
/** What parseNotes returns, or the same read back from a stored summary. */
type Pt = { text: string; segment_ids?: string[] };
export type NotesInput = { title?: string | null; overview?: string | null; topics: { title: string; points: Pt[] }[]; actionItems: Action[]; decisions: Pt[]; openQuestions?: Pt[]; sections: { title: string; items: Pt[] }[] };
/** `link`: each point that cites a transcript line ends in its clock time, a link that opens the transcript there. */
/** `people`: the attendees, `members`: everyone in the workspace; an @name of one of them becomes a person chip, any other stays text. */
type Person = { id: string; name: string };
type Meeting = { title: string; heldAt: Date; timeZone: string; people?: Person[]; members?: Person[]; link?: { meetingId: string; startOf: (segmentId: string) => number | undefined } };

export const dayLabel = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone }).format(d);
const isoLabel = (iso: string) => dayLabel(new Date(`${iso}T12:00:00Z`), "UTC");

/** "Task · @Owner · Dec 16, 2026" (the date when known, else the words said) */
export function actionLine(a: Pick<Action, "text" | "ownerName" | "dueText" | "dueDate">) {
  const due = a.dueDate ? isoLabel(a.dueDate) : a.dueText;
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

export function notesBlocks(n: NotesInput, meeting: Meeting): AppendBlock[] {
  const who = (name: string) => resolvePerson(name, meeting.people ?? []) ?? resolvePerson(name, meeting.members ?? []);
  const stamp = (ids?: string[]) => {
    const id = ids?.find((i) => meeting.link?.startOf(i) !== undefined);
    return id && meeting.link ? { suffix: { text: clock(meeting.link.startOf(id)!), href: `/meetings/${meeting.link.meetingId}?seg=${id}` } } : {};
  };
  const bullets = (xs: Pt[]): AppendBlock[] => xs.map((x) => ({ type: "bulletListItem", text: x.text, ...(withChips(x.text, who) ? { inline: withChips(x.text, who) } : {}), ...stamp(x.segment_ids) }));
  /** "Task · @Owner · date · mm:ss": the owner is a chip when known; the id links the box to the Action items tab. */
  const todo = (xs: Action[], copy = ""): AppendBlock[] =>
    xs.map((a) => {
      const owners = (a.ownerName ?? "").split(",").map((o) => o.trim()).filter(Boolean);
      const due = a.dueDate ? isoLabel(a.dueDate) : a.dueText;
      const inline: Inline[] = [a.text];
      owners.forEach((o, i) => {
        const p = (i === 0 && a.ownerUserId && [...(meeting.people ?? []), ...(meeting.members ?? [])].find((x) => x.id === a.ownerUserId)) || who(o);
        inline.push(i ? ", " : " · ", p ? { mention: { id: p.id, label: p.name } } : `@${o}`);
      });
      if (due) inline.push(` · ${due}`);
      return { type: "checkListItem", text: actionLine(a), inline, checked: Boolean(a.done), ...(a.id ? { id: `${a.id}${copy}` } : {}), ...stamp(a.segmentIds) };
    });
  const next = n.actionItems.slice(0, NEXT_STEPS);
  const t = (meeting.title || n.title || "").trim();
  const named = /^(meeting|untitled meeting)(, .*)?$/i.test(t) ? "" : t; // the default "Meeting, 16 Dec" is no name
  const h = (level: 2 | 3, text: string): AppendBlock => ({ type: "heading", level, text });
  const full: AppendBlock[] = [
    ...(n.actionItems.length ? [h(2, "Action items"), ...todo(n.actionItems)] : []),
    ...(n.decisions.length ? [h(2, "Decisions"), ...bullets(n.decisions)] : []),
    ...(n.openQuestions?.length ? [h(2, "Open questions"), ...bullets(n.openQuestions)] : []),
    ...(n.sections.length ? [h(2, "Discussion"), ...n.sections.flatMap((x) => [h(3, x.title), ...bullets(x.items)])] : []),
  ];
  return [
    { type: "heading", level: 1, text: `${named ? `${named} ` : ""}Meeting Notes - ${dayLabel(meeting.heldAt, meeting.timeZone)}` },
    ...(n.overview ? [{ type: "paragraph" as const, text: n.overview }] : []),
    ...n.topics.flatMap((t): AppendBlock[] => [{ type: "heading", level: 3, text: t.title }, ...bullets(t.points)]),
    ...(next.length ? [{ type: "heading" as const, level: 3 as const, text: "Next steps" }, ...todo(next, "~n")] : []),
    ...(full.length ? [{ type: "divider" as const }, { type: "toggleListItem" as const, text: "Full notes", children: full }] : []),
  ];
}
