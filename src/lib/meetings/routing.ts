/*
 * 7.3 phase D: where an action item should go (plan 7.1). Order: a project or teamspace the item names, then the
 * meeting's own teamspace, then the assignee's teamspaces (a hint beats the context so one meeting can fan out). A deterministic rule set that needs no AI key; with a key a
 * later step can break ties using only the item text and teamspace names. Pure, so it is unit-tested.
 */
import type { Prop, PropOption } from "../props/types";
export type RouteTeamspace = { id: string; name: string };
export type RouteInput = {
  text: string;
  projectHint?: string | null;
  ownerUserId?: string | null;
  /** The meeting's own teamspace: its context, or the teamspace of the page it is linked to. */
  meetingTeamspaceId?: string | null;
  /** Teamspaces the person confirming can see. */
  teamspaces: RouteTeamspace[];
  /** Teamspaces the assignee belongs to, and which of all teamspaces have a task table (mapped or detected). */
  ownerTeamspaceIds?: string[];
  withTaskTable?: Set<string>;
};
export type Route = { teamspaceId: string | null; reason: string };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Teamspaces whose name appears in `text` as whole words (or the text appears in the name). Longest names first. */
function named(text: string, teamspaces: RouteTeamspace[]) {
  const t = ` ${norm(text)} `;
  if (t.trim().length < 3) return [];
  return teamspaces.filter((ts) => {
    const n = norm(ts.name);
    return n.length >= 3 && (t.includes(` ${n} `) || n.includes(t.trim()));
  });
}

export function routeItem(i: RouteInput): Route {
  const byId = new Map(i.teamspaces.map((t) => [t.id, t]));
  const mine = (i.ownerTeamspaceIds ?? []).filter((id) => byId.has(id));
  // (b) the project words the item used, or its text, naming a teamspace
  const hinted = named(i.projectHint ?? "", i.teamspaces);
  if (hinted.length === 1) return { teamspaceId: hinted[0].id, reason: `The item mentions ${hinted[0].name}` };
  if (hinted.length > 1) {
    const both = hinted.filter((t) => mine.includes(t.id));
    if (both.length === 1) return { teamspaceId: both[0].id, reason: `The item mentions ${both[0].name}, where the assignee is a member` };
  }
  const inText = named(i.text, i.teamspaces);
  if (inText.length === 1) return { teamspaceId: inText[0].id, reason: `The item mentions ${inText[0].name}` };
  // (a) the meeting's own context
  const own = i.meetingTeamspaceId ? byId.get(i.meetingTeamspaceId) : undefined;
  if (own) {
    const owner = i.ownerUserId ? (mine.includes(own.id) ? `; the assignee is a member` : "") : "";
    return { teamspaceId: own.id, reason: `The meeting is in ${own.name}${owner}` };
  }
  // (c) the assignee's teamspaces: the one with a task table, else the only one
  const withTable = mine.filter((id) => i.withTaskTable?.has(id));
  if (withTable.length) return { teamspaceId: withTable[0], reason: `${byId.get(withTable[0])!.name} is the assignee's team with a task table` };
  if (mine.length === 1) return { teamspaceId: mine[0], reason: `${byId.get(mine[0])!.name} is the assignee's only team` };
  return { teamspaceId: null, reason: "Pick a team: the meeting and the assignee don't point to one" };
}

/* AI tie-break: only when the rules above found no team. Claude sees the item text, its project words and the team names, nothing else. */
export const TIEBREAK_TOOL = {
  name: "choose_teamspace",
  description: "Pick the team an action item belongs to, or none when the text doesn't make it clear.",
  input_schema: { type: "object", properties: { teamspace: { type: "integer", description: "The number of the team, or 0 for none" }, reason: { type: "string", description: "One short sentence" } }, required: ["teamspace"] },
};
export function tieBreakRequest(model: string, i: { text: string; projectHint?: string | null }, teamspaces: RouteTeamspace[]) {
  return {
    model,
    tool: TIEBREAK_TOOL.name,
    max_tokens: 200,
    system: "You route action items from meetings to teams. Pick a team only when the item clearly belongs to it; otherwise answer 0. Never invent a team.",
    tools: [TIEBREAK_TOOL],
    tool_choice: { type: "tool" as const, name: TIEBREAK_TOOL.name },
    messages: [{ role: "user" as const, content: `Action item: ${i.text}\n${i.projectHint ? `Project words: ${i.projectHint}\n` : ""}Teams:\n${teamspaces.map((t, n) => `${n + 1}. ${t.name}`).join("\n")}` }],
  };
}
/** The chosen team, or null for "none", a number that isn't in the list, or garbage. */
export function parseTieBreak(input: unknown, teamspaces: RouteTeamspace[]): Route | null {
  const o = (input ?? {}) as { teamspace?: unknown; reason?: unknown };
  const t = Number.isInteger(o.teamspace) ? teamspaces[(o.teamspace as number) - 1] : undefined;
  if (!t) return null;
  const why = typeof o.reason === "string" ? o.reason.trim().slice(0, 160) : "";
  return { teamspaceId: t.id, reason: `Suggested by AI: ${why || `the item fits ${t.name}`}` };
}

/* Task tables: which database is a teamspace's, and how its columns map (plan 7.2). Also pure. ---------------------- */
/** A database "named like Tasks": exact "Tasks"/"Task" first, then the shortest title with the word. Salary and restricted pages are filtered by the caller. */
export function pickTasksTable<T extends { id: string; title: string }>(dbs: T[]): T | null {
  const word = (t: string) => /\btasks?\b/i.test(t);
  const exact = dbs.find((d) => /^\s*tasks?\s*$/i.test(d.title));
  return exact ?? [...dbs].filter((d) => word(d.title)).sort((a, b) => a.title.length - b.title.length)[0] ?? null;
}

export type AutoMap = { title: string; owner?: string; due?: string; detail?: string; meeting_link?: string; priority?: string };
/** The columns a new task fills, found by type and name. Anything not found is left out (the row page body carries the link instead). */
export function autoFieldMap(props: Pick<Prop, "id" | "name" | "type">[]): AutoMap {
  const named = (types: string[], re: RegExp) => props.find((p) => types.includes(p.type) && re.test(p.name))?.id;
  const first = (type: string) => props.find((p) => p.type === type)?.id;
  return {
    title: props.find((p) => p.type === "title")?.id ?? "",
    owner: named(["person"], /assign|owner|responsible|who/i) ?? first("person"),
    due: named(["date"], /due|deadline|by when/i) ?? first("date"),
    detail: named(["text"], /detail|note|description|context/i),
    meeting_link: named(["url", "text"], /meeting|source|from/i),
    priority: named(["select"], /priority|urgency/i),
  };
}

/** The option a priority lands on; "urgent" falls back to "high" when the column has no Urgent. */
export function priorityOption(options: PropOption[], p: string | null | undefined): PropOption | null {
  if (!p) return null;
  const by = (re: RegExp) => options.find((o) => re.test(o.name));
  return by(new RegExp(`^${p}$`, "i")) ?? (p === "urgent" ? by(/^(high|critical|p0|p1)$/i) : null) ?? null;
}

/** The starting status for a new task: a "to do" group option, else one named like it, else none. */
export function startStatus(options: PropOption[]): PropOption | null {
  return options.find((o) => o.group === "todo") ?? options.find((o) => /^(not started|to ?do|backlog|open|new)$/i.test(o.name)) ?? null;
}

/** Calendar day (YYYY-MM-DD) of an instant in a time zone. */
export const dayIn = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
