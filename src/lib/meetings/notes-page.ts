/*
 * 7.3 the meeting's notes as page blocks (Claude's meeting-notes format): title, headline sections, Next steps (the
 * top three action items), a divider, then a "Full notes" toggle with the other action items, decisions and key facts.
 * Pure; src/server/meetings/summary.ts writes the blocks into the meeting's own page body.
 */
import type { AppendBlock } from "../../server/collab-append";
import { NEXT_STEPS } from "./prompt";

type Action = { text: string; ownerName: string | null; dueText: string | null; dueDate: string | null };
/** What parseNotes returns, or the same read back from a stored summary. */
export type NotesInput = { title?: string | null; topics: { title: string; points: { text: string }[] }[]; actionItems: Action[]; decisions: { text: string }[]; keyFacts: { text: string }[] };

export const dayLabel = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone }).format(d);
const isoLabel = (iso: string) => dayLabel(new Date(`${iso}T12:00:00Z`), "UTC");

/** "Task · @Owner · Dec 16, 2026" (the date when known, else the words said) */
export function actionLine(a: Pick<Action, "text" | "ownerName" | "dueText" | "dueDate">) {
  const due = a.dueDate ? isoLabel(a.dueDate) : a.dueText;
  return [a.text, a.ownerName ? `@${a.ownerName}` : null, due].filter(Boolean).join(" · ");
}

export function notesBlocks(n: NotesInput, meeting: { title: string; heldAt: Date; timeZone: string }): AppendBlock[] {
  const bullets = (xs: { text: string }[]): AppendBlock[] => xs.map((x) => ({ type: "bulletListItem", text: x.text }));
  const todo = (xs: Action[]): AppendBlock[] => xs.map((a) => ({ type: "checkListItem", text: actionLine(a) }));
  const next = n.actionItems.slice(0, NEXT_STEPS);
  const facts = n.keyFacts;
  const t = (meeting.title || n.title || "").trim();
  const named = /^(meeting|untitled meeting)(, .*)?$/i.test(t) ? "" : t; // the default "Meeting, 16 Dec" is no name
  const full: AppendBlock[] = [
    ...(n.actionItems.length ? [{ type: "heading" as const, level: 2 as const, text: "Action items" }, ...todo(n.actionItems)] : []),
    { type: "heading", level: 2, text: "Detailed notes" },
    ...(n.decisions.length ? [{ type: "heading" as const, level: 3 as const, text: "Decisions" }, ...bullets(n.decisions)] : []),
    ...(facts.length ? [{ type: "heading" as const, level: 3 as const, text: "Key facts" }, ...bullets(facts)] : []),
  ];
  return [
    { type: "heading", level: 1, text: `${named ? `${named} ` : ""}Meeting Notes - ${dayLabel(meeting.heldAt, meeting.timeZone)}` },
    ...n.topics.flatMap((t): AppendBlock[] => [{ type: "heading", level: 3, text: t.title }, ...bullets(t.points)]),
    ...(next.length ? [{ type: "heading" as const, level: 3 as const, text: "Next steps" }, ...todo(next)] : []),
    { type: "divider" },
    { type: "toggleListItem", text: "Full notes", children: full },
  ];
}
