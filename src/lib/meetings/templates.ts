/* 7.3 MT-5 meeting templates: starter set, validation and title patterns. Pure. */
import { z } from "zod";
import type { TemplateSection } from "@/server/db/schema";

const s = (id: string, title: string, kind: TemplateSection["kind"] = "list", hint?: string): TemplateSection => ({ id, title, kind, ...(hint ? { hint } : {}) });

export type StarterTemplate = { name: string; description: string; iconEmoji: string; sections: TemplateSection[]; summaryInstructions?: string; defaultMode?: "in_person" | "online" };

/** Seeded once per workspace as ordinary rows (spec Meeting templates, logic 4), plus a few the owner asked for. */
export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    name: "Morning scrum",
    description: "Daily stand-up: what got done, what's next, what's stuck.",
    iconEmoji: "☀️",
    sections: [s("s1", "Done since yesterday"), s("s2", "Planned today"), s("s3", "Late or blocked", "list", "Who is late and why"), s("s4", "Waiting for review"), s("s5", "Action items", "action_items")],
    summaryInstructions: "Focus on blockers and who is late. List each person's plan for today.",
    defaultMode: "in_person",
  },
  {
    name: "Evening review",
    description: "End of day: wins, blockers and tomorrow's plan.",
    iconEmoji: "🌙",
    sections: [s("s1", "Wins"), s("s2", "Blockers"), s("s3", "Tomorrow"), s("s4", "Action items", "action_items")],
    defaultMode: "in_person",
  },
  {
    name: "Client call",
    description: "A call with a client: agenda, what was agreed, follow-ups.",
    iconEmoji: "🤝",
    sections: [s("s1", "Agenda"), s("s2", "Discussion", "text"), s("s3", "Decisions", "decisions"), s("s4", "Action items", "action_items"), s("s5", "Follow-ups for the client")],
    summaryInstructions: "Note every commitment made to the client, with dates.",
    defaultMode: "online",
  },
  {
    name: "Design review",
    description: "Walk through designs and collect feedback.",
    iconEmoji: "🎨",
    sections: [s("s1", "What was shown", "text"), s("s2", "Feedback"), s("s3", "Decisions", "decisions"), s("s4", "Action items", "action_items")],
  },
  {
    name: "One-on-one",
    description: "A regular check-in between two people.",
    iconEmoji: "💬",
    sections: [s("s1", "How it's going", "text"), s("s2", "Topics"), s("s3", "Action items", "action_items")],
  },
  {
    name: "Planning",
    description: "Sprint or project planning: goals, scope, estimates and risks.",
    iconEmoji: "🗓️",
    sections: [s("s1", "Goals", "list"), s("s2", "Scope in and out", "list"), s("s3", "Estimates and owners", "list"), s("s4", "Risks and dependencies", "list"), s("s5", "Decisions", "decisions"), s("s6", "Action items", "action_items")],
  },
  {
    name: "Retro",
    description: "Look back: what went well, what did not, what to try.",
    iconEmoji: "🔁",
    sections: [s("s1", "What went well", "list"), s("s2", "What did not", "list"), s("s3", "Ideas", "list"), s("s4", "Agreed experiments", "decisions"), s("s5", "Action items", "action_items")],
  },
  {
    name: "Phone call",
    description: "A phone call, uploaded or from the phone system.",
    iconEmoji: "📞",
    sections: [s("s1", "Summary", "text"), s("s2", "Decisions", "decisions"), s("s3", "Action items", "action_items")],
  },
  { name: "Blank", description: "Notes and action items.", iconEmoji: "📝", sections: [s("s1", "Notes", "text"), s("s2", "Action items", "action_items")] },
];

/** The built-in choice when a firm has deleted every template. */
export const BLANK_SNAPSHOT = { name: "Blank", sections: STARTER_TEMPLATES.at(-1)!.sections, summaryInstructions: null };

const sectionSchema = z.object({
  id: z.string().trim().min(1).max(20),
  title: z.string().trim().min(1, "Give every section a title.").max(60),
  hint: z.string().trim().max(200).optional(),
  kind: z.enum(["text", "list", "decisions", "action_items"]),
});

export const templateInputSchema = z.object({
  name: z.string().trim().min(1, "Give the template a name.").max(60),
  description: z.string().trim().max(280).nullable().optional(),
  iconEmoji: z.string().trim().max(16).nullable().optional(),
  sections: z
    .array(sectionSchema)
    .min(1, "Add at least one section.")
    .max(12, "A template has at most 12 sections.")
    .refine((a) => new Set(a.map((x) => x.id)).size === a.length, "Section ids must be unique.")
    .refine((a) => a.filter((x) => x.kind === "decisions").length <= 1, "Only one section can collect decisions.")
    .refine((a) => a.filter((x) => x.kind === "action_items").length <= 1, "Only one section can collect action items."),
  summaryInstructions: z.string().trim().max(1000).nullable().optional(),
  titlePattern: z.string().trim().min(1).max(120).optional(),
  defaultMode: z.enum(["in_person", "online"]).nullable().optional(),
  defaultLanguage: z.enum(["en", "hi", "hinglish"]).nullable().optional(),
  defaultAttendeeIds: z.array(z.uuid()).max(50).optional(),
  defaultTaskTargetId: z.uuid().nullable().optional(),
});
export type TemplateInput = z.infer<typeof templateInputSchema>;

/** "1 Dec" and "11:00" in the workspace time zone. */
export function dateParts(at: Date, timeZone: string) {
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(at);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  return { date, time };
}

/** A new meeting's title from the template's pattern; unknown {tokens} stay as typed; double spaces and dangling commas go. */
export function titleFromPattern(pattern: string, v: { template: string; project?: string | null; at: Date; timeZone: string }): string {
  const { date, time } = dateParts(v.at, v.timeZone);
  const map: Record<string, string> = { template: v.template, date, time, project: v.project ?? "" };
  return pattern
    .replace(/\{(template|date|time|project)\}/g, (_, k: string) => map[k])
    .replace(/\s+,/g, ",")
    .replace(/,(\s*,)+/g, ",")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,–-]+|[\s,–-]+$/g, "")
    .slice(0, 200);
}

/** "Untitled meeting, 1 Dec" for a meeting with no title. */
export const displayTitle = (title: string, heldAt: Date, timeZone = "Asia/Kolkata") => title.trim() || `Untitled meeting, ${dateParts(heldAt, timeZone).date}`;
