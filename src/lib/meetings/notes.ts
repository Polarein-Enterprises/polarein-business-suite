/*
 * 7.3 phase D: note kinds (the template family a meeting's AI notes follow) and the automatic choice between them.
 * Pure, so it is unit-tested. The layouts are the extra sections the model fills after the common block (plan 6.1).
 */
export const NOTE_KINDS = ["general", "standup", "review", "client_call", "planning", "one_on_one", "retro"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_KIND_LABEL: Record<NoteKind, string> = { general: "General", standup: "Standup or scrum", review: "Review", client_call: "Client call", planning: "Planning", one_on_one: "One-on-one", retro: "Retro" };

export const NOTE_LAYOUTS: Record<NoteKind, string[]> = {
  general: [],
  standup: ["Done since last time", "Doing next", "Blockers"],
  review: ["What was reviewed", "Feedback and changes asked", "Approved", "Needs rework"],
  client_call: ["Client asks", "What we promised", "Open commercial points", "Next step and date"],
  planning: ["Goals", "Scope in", "Scope out", "Estimates and owners", "Risks and dependencies"],
  one_on_one: ["Updates", "Feedback given", "Feedback received", "Growth and goals", "Follow-ups"],
  retro: ["What went well", "What did not", "Ideas", "Agreed experiments"],
};

const WORDS: [NoteKind, RegExp][] = [
  ["standup", /\b(scrum|stand-?up|daily|morning sync)\b/i],
  ["retro", /\b(retro|retrospective|post-?mortem)\b/i],
  ["one_on_one", /(\b1[:\s-]?(on|:)[\s-]?1\b|one[\s-]on[\s-]one|\b1:1\b|check-?in)/i],
  ["client_call", /\b(client|customer|stakeholder)\b/i],
];
/** Weaker words: a client page or outside attendee makes it a client call first (a "kickoff" with a client is a client call). */
const WEAK: [NoteKind, RegExp][] = [
  ["planning", /\b(planning|sprint plan|roadmap|kick-?off|estimate)\b/i],
  ["review", /\b(review|critique|walk-?through)\b/i],
];

/**
 * The note kind for a meeting, in order: the person's override; the template's pinned kind; words in the template name
 * and the title; a client page or an outside attendee (client call); else general.
 */
export function pickNoteKind(i: { override?: string | null; templateKind?: string | null; templateName?: string | null; title?: string | null; contextType?: string | null; hasClientAttendee?: boolean }): NoteKind {
  const ok = (k: string | null | undefined): k is NoteKind => NOTE_KINDS.includes(k as NoteKind);
  if (ok(i.override)) return i.override;
  if (ok(i.templateKind) && i.templateKind !== "general") return i.templateKind;
  const text = `${i.templateName ?? ""} ${i.title ?? ""}`;
  for (const [kind, re] of WORDS) if (re.test(text)) return kind;
  if (i.contextType === "client" || i.hasClientAttendee) return "client_call";
  for (const [kind, re] of WEAK) if (re.test(text)) return kind;
  return "general";
}
