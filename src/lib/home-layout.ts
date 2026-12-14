/*
 * The Workspace home (/) as widgets, like Notion's Home: which show, in what order, how wide (12-column grid) and
 * with what settings. Kept as "home.layout" in users.settings (the person's own) and in workspaces.settings (the
 * workspace default); a person without their own gets the workspace's, else DEFAULT_LAYOUT.
 * Pure: shared by the page, the save actions and the tests.
 */
import { z } from "zod";
import { KINDS, type Kind } from "./components";

export const LAYOUT_KEY = "home.layout";
export const MAX_WIDGETS = 40;

/** Columns of 12: full, two-thirds, one-third. Below a ~720 px column every widget is full width. */
export const SIZES = [4, 8, 12] as const;
export type Size = (typeof SIZES)[number];
export const SIZE_LABEL: Record<Size, string> = { 4: "⅓", 8: "⅔", 12: "Full" };

export const TS_VIEWS = [["list", "List"], ["compact", "Compact"], ["cards", "Cards"]] as const;
export const TS_META = [["status", "Status"], ["progress", "Progress"], ["members", "Members"], ["pages", "Pages"], ["lastEdited", "Last edited"], ["description", "Description"]] as const;
export const TS_SORTS = [["manual", "Manual (sidebar order)"], ["name", "Name"], ["lastEdited", "Last edited"], ["progress", "Progress"]] as const;
export const TS_STATUSES = ["planning", "active", "on_hold", "done"] as const;
export const MEMBER_SORTS = [["name", "Name"], ["role", "Role"], ["title", "Job title"]] as const;
export const RECENT_KINDS = [["all", "All"], ["pages", "Pages"], ["tables", "Tables"]] as const;
/** Page components that work off a page (Subpages and Table of contents read the page they sit on). */
export const HOME_KINDS = KINDS.filter((k) => k !== "children" && k !== "toc") as Exclude<Kind, "children" | "toc">[];

const vals = <T extends readonly (readonly [string, string])[]>(list: T) => list.map(([v]) => v) as [T[number][0], ...T[number][0][]];
/** An object whose bad or missing fields fall back to their defaults, so an old or hand-edited layout still loads. */
const lenient = <S extends z.ZodRawShape>(shape: S) => {
  const o = z.object(shape);
  return o.catch(() => o.parse({}));
};

const settings = {
  greeting: lenient({ title: z.string().max(80).catch(""), showStats: z.boolean().catch(true) }),
  teamspaces: lenient({
    view: z.enum(vals(TS_VIEWS)).catch("list"),
    meta: z.array(z.enum(vals(TS_META))).max(6).catch(vals(TS_META)),
    sort: z.enum(vals(TS_SORTS)).catch("manual"),
    /** Empty: every status. */
    status: z.array(z.enum(TS_STATUSES)).max(4).catch([]),
    /** Off: also open teamspaces I'm not in. */
    mine: z.boolean().catch(true),
    archived: z.boolean().catch(false),
  }),
  recent: lenient({
    count: z.number().int().min(5).max(25).catch(8),
    kind: z.enum(vals(RECENT_KINDS)).catch("all"),
    /** null: everywhere; "mine": My pages; else a teamspace id. */
    teamspace: z.string().max(40).nullable().catch(null),
    groupByDay: z.boolean().catch(false),
  }),
  members: lenient({
    sort: z.enum(vals(MEMBER_SORTS)).catch("name"),
    teamspace: z.string().max(40).nullable().catch(null),
    compact: z.boolean().catch(false),
  }),
  favorites: lenient({}),
  mypages: lenient({}),
  inbox: lenient({}),
  shared: lenient({}),
  templates: lenient({}),
  component: lenient({
    kind: z.enum(HOME_KINDS as [Kind, ...Kind[]]).catch("kpi"),
    /** The component's own config, as on a page (src/lib/components.ts parseConfig). */
    config: z.string().max(20_000).catch("{}"),
  }),
};
export type WidgetType = keyof typeof settings;
export const WIDGET_TYPES = Object.keys(settings) as WidgetType[];
export type WidgetSettings<T extends WidgetType> = z.infer<(typeof settings)[T]>;

const ID = /^[\w-]{1,40}$/;
const sizeSchema = z.union([z.literal(4), z.literal(8), z.literal(12)]).catch(12);

export type Widget = { [T in WidgetType]: { id: string; type: T; size: Size; hidden: boolean; settings: WidgetSettings<T> } }[WidgetType];
export type Layout = { widgets: Widget[] };

/** Built-in widgets: name and one line for the "Add widget" menu. */
export const BUILTIN: { type: Exclude<WidgetType, "component">; name: string; description: string; size: Size }[] = [
  { type: "greeting", name: "Greeting", description: "Title and workspace stats", size: 12 },
  { type: "teamspaces", name: "Teamspaces", description: "Your teamspaces with status and progress", size: 8 },
  { type: "recent", name: "Recently edited", description: "Pages and tables edited lately", size: 8 },
  { type: "members", name: "Members", description: "People, to drag onto a teamspace", size: 4 },
  { type: "favorites", name: "Favorites", description: "Pages you starred", size: 4 },
  { type: "mypages", name: "My pages", description: "Your private pages", size: 4 },
  { type: "inbox", name: "Inbox", description: "Unread count and the latest five", size: 4 },
  { type: "shared", name: "Shared with me", description: "Pages others shared with you", size: 4 },
  { type: "templates", name: "Templates", description: "Start a page from a template", size: 4 },
];

/** A widget of `type` with default settings (and, for a component, its kind). */
export function newWidget(type: WidgetType, id: string, kind?: Kind): Widget {
  const size = type === "component" ? (kind === "table" || kind === "chart" || kind === "agenda" || kind === "form" ? 8 : 4) : (BUILTIN.find((b) => b.type === type)?.size ?? 12);
  return { id, type, size, hidden: false, settings: settings[type].parse(type === "component" ? { kind } : {}) } as Widget;
}

const w = (id: string, type: WidgetType, size: Size, hidden = false, kind?: Kind): Widget => ({ ...newWidget(type, id, kind), size, hidden });

/** Today's page, widget by widget, plus the new ones hidden so "Customize" shows they exist. */
export const DEFAULT_LAYOUT: Layout = {
  widgets: [
    w("greeting", "greeting", 12),
    w("teamspaces", "teamspaces", 8),
    w("members", "members", 4),
    w("recent", "recent", 8),
    w("mypages", "mypages", 4),
    w("favorites", "favorites", 4),
    w("mytasks", "component", 4, true, "mytasks"),
    w("inbox", "inbox", 4, true),
    w("shared", "shared", 4, true),
    w("templates", "templates", 4, true),
  ],
};

/**
 * Lenient read of a stored or sent layout: unknown widget types, bad ids and repeats are dropped, bad settings fall
 * back to their defaults. null when there's no usable layout (nothing stored, or not a layout at all).
 */
export function readLayout(raw: unknown): Layout | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { widgets?: unknown }).widgets)) return null;
  const seen = new Set<string>();
  const widgets: Widget[] = [];
  for (const x of (raw as { widgets: unknown[] }).widgets.slice(0, MAX_WIDGETS)) {
    if (!x || typeof x !== "object") continue;
    const r = x as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID.test(r.id) || seen.has(r.id) || !WIDGET_TYPES.includes(r.type as WidgetType)) continue;
    const type = r.type as WidgetType;
    // A component of a kind this version can't show on the home is dropped, not turned into a default one.
    if (type === "component" && !(HOME_KINDS as string[]).includes((r.settings as { kind?: string } | undefined)?.kind ?? "")) continue;
    seen.add(r.id);
    widgets.push({ id: r.id, type, size: sizeSchema.parse(r.size), hidden: r.hidden === true, settings: settings[type].parse(r.settings) } as Widget);
  }
  return { widgets };
}

/** What a person sees: their own layout, else the workspace's, else the built-in one. */
export function resolveLayout(person: unknown, workspace: unknown): { layout: Layout; from: "person" | "workspace" | "default" } {
  const mine = readLayout(person);
  if (mine) return { layout: mine, from: "person" };
  const ws = readLayout(workspace);
  return ws ? { layout: ws, from: "workspace" } : { layout: DEFAULT_LAYOUT, from: "default" };
}

