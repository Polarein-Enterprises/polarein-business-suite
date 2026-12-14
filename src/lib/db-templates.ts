/*
 * 7.2 table templates: the built-in ones offered under "Table ▸", and the shape a saved template
 * (db_templates.definition) uses. Pure data plus instantiate(), which gives a definition fresh ids.
 * Templates make the columns only; no example rows, no fake data.
 */
import type { OptionColor, PropOption, PropType } from "./db-props";

export type DefProp = { id: string; name: string; type: PropType; options?: PropOption[] };
export type DefRow = { title: string; props: Record<string, unknown> };
export type Definition = { icon: string | null; props: DefProp[]; rows?: DefRow[] };
export type BuiltinTemplate = { key: string; name: string; description: string; definition: Definition };

const opts = (...list: [string, OptionColor][]): PropOption[] => list.map(([name, color]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, color }));
const STATUS = opts(["Not started", "gray"], ["In progress", "blue"], ["Done", "green"]);
const p = (id: string, name: string, type: PropType, options?: PropOption[]): DefProp => (options ? { id, name, type, options } : { id, name, type });
const title = p("title", "Name", "title");

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  { key: "blank", name: "Blank", description: "An empty table with a Name column", definition: { icon: null, props: [title] } },
  {
    key: "tasks",
    name: "Tasks",
    description: "Status, assignee, due date and priority",
    definition: {
      icon: "✅",
      props: [title, p("status", "Status", "status", STATUS), p("assignee", "Assignee", "person"), p("due", "Due date", "date"), p("priority", "Priority", "select", opts(["Low", "gray"], ["Medium", "amber"], ["High", "red"]))],
    },
  },
  {
    key: "projects",
    name: "Projects",
    description: "Status, owner, dates and progress",
    definition: {
      icon: "🚀",
      props: [title, p("status", "Status", "status", opts(["Planning", "gray"], ["In progress", "blue"], ["On hold", "amber"], ["Done", "green"])), p("owner", "Owner", "person"), p("start", "Start", "date"), p("end", "End", "date"), p("progress", "Progress", "number")],
    },
  },
  {
    key: "meetings",
    name: "Meeting notes",
    description: "Date, attendees and type of meeting",
    definition: {
      icon: "🗓️",
      props: [title, p("date", "Date", "date"), p("attendees", "Attendees", "person"), p("type", "Type", "select", opts(["Standup", "gray"], ["Planning", "blue"], ["Review", "teal"], ["Client", "pink"], ["1:1", "olive"]))],
    },
  },
  {
    key: "crm",
    name: "Clients / CRM",
    description: "Stage, contact, value and next step",
    definition: {
      icon: "🤝",
      props: [
        title,
        p("stage", "Stage", "select", opts(["Lead", "gray"], ["Contacted", "blue"], ["Proposal", "amber"], ["Won", "green"], ["Lost", "red"])),
        p("contact", "Contact", "text"),
        p("email", "Email", "url"),
        p("value", "Value", "number"),
        p("next", "Next step", "date"),
      ],
    },
  },
  {
    key: "bugs",
    name: "Bugs",
    description: "Status, severity, assignee and reported date",
    definition: {
      icon: "🧪",
      props: [title, p("status", "Status", "status", opts(["Open", "gray"], ["In progress", "blue"], ["Fixed", "green"], ["Won't fix", "purple"])), p("severity", "Severity", "select", opts(["Low", "gray"], ["Medium", "amber"], ["High", "red"], ["Critical", "pink"])), p("assignee", "Assignee", "person"), p("reported", "Reported", "date")],
    },
  },
  {
    key: "content",
    name: "Content calendar",
    description: "Status, channels, publish date and owner",
    definition: {
      icon: "📣",
      props: [title, p("status", "Status", "status", opts(["Idea", "gray"], ["Drafting", "blue"], ["Scheduled", "amber"], ["Published", "green"])), p("channel", "Channel", "multi_select", opts(["Blog", "blue"], ["LinkedIn", "teal"], ["Newsletter", "olive"], ["X", "gray"])), p("publish", "Publish date", "date"), p("owner", "Owner", "person")],
    },
  },
  {
    key: "wiki",
    name: "Docs / Wiki",
    description: "Category, owner and last reviewed date",
    definition: {
      icon: "📁",
      props: [title, p("category", "Category", "select", opts(["Guide", "blue"], ["Policy", "amber"], ["Reference", "teal"], ["How-to", "olive"])), p("owner", "Owner", "person"), p("reviewed", "Last reviewed", "date")],
    },
  },
];

/**
 * Gives every column a fresh id and moves row values onto the new ids. Option ids stay as they are: they
 * only need to be unique within their column. Values for columns that no longer exist are dropped.
 */
export function instantiate(def: Definition, newId: () => string = () => crypto.randomUUID()): { icon: string | null; props: (DefProp & { options: PropOption[] })[]; rows: DefRow[] } {
  const ids = new Map(def.props.map((p) => [p.id, newId()]));
  return {
    icon: def.icon,
    props: def.props.map((p) => ({ ...p, id: ids.get(p.id)!, options: p.options ?? [] })),
    rows: (def.rows ?? []).map((r) => ({
      title: r.title,
      props: Object.fromEntries(Object.entries(r.props).flatMap(([k, v]) => (ids.has(k) ? [[ids.get(k)!, v]] : []))),
    })),
  };
}
