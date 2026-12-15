/*
 * The table template library: one registry (BUILTIN_TEMPLATES in db-templates) behind the "start with" picker in a
 * new inline table, the "Table ▸" menu and the Templates page. Columns, options and default views only; no fake data.
 * `CATEGORIES` order and each template's place in this list are the order the picker shows. No salary or pay figures.
 */
import type { OptionColor, PropConfig, PropOption, PropType } from "../props/types";
import type { ViewSpec } from "../views/spec";
import type { BuiltinTemplate, DefProp, DefView } from "../db-templates";

export const CATEGORIES = ["Work", "Teams", "Sales", "Content", "Personal", "Operations"] as const;
export type TemplateCategory = (typeof CATEGORIES)[number];

const opts = (...list: [string, OptionColor][]): PropOption[] => list.map(([name, color]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, color }));
/** A column: `x` is its options (select, multi-select, status) or its config (rating, progress, currency, SLA…). */
const c = (id: string, name: string, type: PropType, x?: PropOption[] | PropConfig): DefProp =>
  Array.isArray(x) ? { id, name, type, options: x } : x ? { id, name, type, config: x } : { id, name, type };
const name = c("title", "Name", "title");
const named = (label: string) => c("title", label, "title");

const LEVEL = opts(["Low", "gray"], ["Medium", "amber"], ["High", "red"]);
const INR: PropConfig = { currency: { code: "INR", perCell: false } };
const PROGRESS: PropConfig = { progress: { display: "bar" } };
const RATING: PropConfig = { rating: { max: 5, icon: "star" } };
const APPROVAL: PropConfig = { approval: { approvers: [] } };

const group = (propId: string): NonNullable<ViewSpec["group"]> => ({ propId, order: "manual", hideEmpty: false, collapsed: [] });
const TABLE: DefView = { name: "Table", spec: { type: "table" } };
const board = (by: string, label = "Board"): DefView => ({ name: label, spec: { type: "board", group: group(by) } });
const calendar = (by: string): DefView => ({ name: "Calendar", spec: { type: "calendar", calendar: { datePropId: by, weekends: true, start: "monday" } } });
const timeline = (start: string, end?: string): DefView => ({ name: "Timeline", spec: { type: "timeline", timeline: { startPropId: start, ...(end ? { endPropId: end } : {}), zoom: "month", showTable: true } } });
const gallery: DefView = { name: "Gallery", spec: { type: "gallery" } };

type T = { key: string; name: string; icon: string; category: TemplateCategory; description: string; props: DefProp[]; views?: DefView[] };
const make = (t: T): BuiltinTemplate & { category: TemplateCategory } => ({
  key: t.key,
  name: t.name,
  description: t.description,
  category: t.category,
  definition: { icon: t.icon, props: t.props, ...(t.views ? { views: t.views } : {}) },
});

/** The first eight predate the picker: their columns stay as they were; views are added here. */
export const CLASSIC: Record<string, { category: TemplateCategory; views: DefView[] }> = {
  tasks: { category: "Work", views: [TABLE, board("status")] },
  projects: { category: "Work", views: [TABLE, board("status"), timeline("start", "end")] },
  meetings: { category: "Teams", views: [TABLE, calendar("date")] },
  crm: { category: "Sales", views: [TABLE, board("stage")] },
  bugs: { category: "Work", views: [TABLE, board("status")] },
  content: { category: "Content", views: [TABLE, board("status"), calendar("publish")] },
  wiki: { category: "Teams", views: [TABLE, board("category", "By category")] },
};

export const LIBRARY: (BuiltinTemplate & { category: TemplateCategory })[] = [
  make({
    key: "roadmap", name: "Roadmap", icon: "🗺️", category: "Work", description: "What ships when: quarter, owner, dates and progress",
    props: [name, c("status", "Status", "status", opts(["Idea", "gray"], ["Planned", "blue"], ["In progress", "amber"], ["Shipped", "green"])), c("quarter", "Quarter", "select", opts(["Q1", "gray"], ["Q2", "blue"], ["Q3", "teal"], ["Q4", "purple"])), c("owner", "Owner", "person"), c("start", "Start", "date"), c("end", "End", "date"), c("progress", "Progress", "progress", PROGRESS)],
    views: [TABLE, timeline("start", "end"), board("status")],
  }),
  make({
    key: "sprint", name: "Sprint planning", icon: "🏃", category: "Work", description: "Sprint backlog with points, assignee and priority",
    props: [name, c("status", "Status", "status", opts(["Backlog", "gray"], ["To do", "blue"], ["In progress", "amber"], ["In review", "purple"], ["Done", "green"])), c("assignee", "Assignee", "person"), c("points", "Points", "number"), c("priority", "Priority", "select", LEVEL), c("sprint", "Sprint", "select", opts(["Sprint 1", "gray"], ["Sprint 2", "blue"], ["Sprint 3", "teal"])), c("due", "Due date", "date")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "okrs", name: "OKRs / Goals", icon: "🎯", category: "Work", description: "Objectives and key results with progress and health",
    props: [named("Objective"), c("kind", "Type", "select", opts(["Objective", "purple"], ["Key result", "blue"])), c("health", "Health", "select", opts(["On track", "green"], ["At risk", "amber"], ["Off track", "red"], ["Done", "gray"])), c("owner", "Owner", "person"), c("target", "Target", "number"), c("current", "Current", "number"), c("progress", "Progress", "progress", PROGRESS), c("quarter", "Quarter", "select", opts(["Q1", "gray"], ["Q2", "blue"], ["Q3", "teal"], ["Q4", "purple"]))],
    views: [TABLE, board("health")],
  }),
  make({
    key: "features", name: "Feature requests", icon: "💡", category: "Work", description: "Ideas from customers with votes and a status",
    props: [named("Request"), c("status", "Status", "status", opts(["New", "gray"], ["Under review", "blue"], ["Planned", "amber"], ["Shipped", "green"], ["Declined", "red"])), c("votes", "Votes", "vote"), c("area", "Area", "select", opts(["Core", "blue"], ["Mobile", "teal"], ["Integrations", "olive"], ["Reports", "pink"])), c("impact", "Impact", "select", LEVEL), c("by", "Requested by", "text"), c("link", "Link", "url")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "releases", name: "Release notes", icon: "📦", category: "Work", description: "A changelog: version, date, type and highlights",
    props: [named("Version"), c("date", "Release date", "date"), c("type", "Type", "select", opts(["Major", "purple"], ["Minor", "blue"], ["Patch", "gray"], ["Hotfix", "red"])), c("status", "Status", "status", opts(["Planned", "gray"], ["In QA", "amber"], ["Released", "green"])), c("notes", "Highlights", "text", { text: { multiline: true } }), c("owner", "Owner", "person")],
    views: [TABLE, calendar("date")],
  }),
  make({
    key: "decisions", name: "Decision log", icon: "⚖️", category: "Work", description: "What was decided, by whom, why and who approved",
    props: [named("Decision"), c("status", "Status", "status", opts(["Proposed", "gray"], ["Accepted", "green"], ["Rejected", "red"], ["Superseded", "purple"])), c("date", "Decided on", "date"), c("decider", "Decider", "person"), c("impact", "Impact", "select", LEVEL), c("context", "Context", "text", { text: { multiline: true } }), c("approval", "Approval", "approval", APPROVAL)],
    views: [TABLE, board("status")],
  }),
  make({
    key: "risks", name: "Risk register", icon: "⚠️", category: "Work", description: "Likelihood, impact, owner and mitigation",
    props: [named("Risk"), c("likelihood", "Likelihood", "select", LEVEL), c("impact", "Impact", "select", LEVEL), c("status", "Status", "status", opts(["Open", "red"], ["Mitigating", "amber"], ["Closed", "green"])), c("owner", "Owner", "person"), c("mitigation", "Mitigation", "text", { text: { multiline: true } }), c("review", "Review date", "date")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "standup", name: "Standup log", icon: "🧍", category: "Teams", description: "Daily updates: yesterday, today and blockers",
    props: [named("Update"), c("date", "Date", "date"), c("person", "Person", "person"), c("yesterday", "Yesterday", "text"), c("today", "Today", "text"), c("blockers", "Blockers", "text"), c("mood", "Mood", "select", opts(["Great", "green"], ["Okay", "amber"], ["Struggling", "red"]))],
    views: [TABLE, calendar("date")],
  }),
  make({
    key: "retros", name: "Retrospectives", icon: "🔄", category: "Teams", description: "Went well, to improve and actions, with votes",
    props: [named("Item"), c("type", "Type", "select", opts(["Went well", "green"], ["To improve", "amber"], ["Action", "blue"])), c("votes", "Votes", "vote"), c("owner", "Owner", "person"), c("sprint", "Sprint", "select", opts(["Sprint 1", "gray"], ["Sprint 2", "blue"], ["Sprint 3", "teal"])), c("status", "Status", "status", opts(["Open", "gray"], ["Discussed", "blue"], ["Actioned", "green"]))],
    views: [TABLE, board("type")],
  }),
  make({
    key: "weekly", name: "Weekly agenda", icon: "🗒️", category: "Teams", description: "Topics for the week's meeting and who owns them",
    props: [named("Topic"), c("week", "Week of", "date"), c("owner", "Owner", "person"), c("type", "Type", "select", opts(["Update", "gray"], ["Discussion", "blue"], ["Decision", "purple"], ["Blocker", "red"])), c("status", "Status", "status", opts(["To discuss", "gray"], ["Discussed", "green"], ["Carried over", "amber"])), c("minutes", "Minutes", "number")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "hiring", name: "Hiring pipeline", icon: "🧑‍💼", category: "Teams", description: "Candidates by stage with role, source and rating",
    props: [named("Candidate"), c("role", "Role", "select", opts(["Engineering", "blue"], ["Design", "pink"], ["Sales", "green"], ["Operations", "amber"])), c("stage", "Stage", "select", opts(["Applied", "gray"], ["Screening", "blue"], ["Interview", "amber"], ["Offer", "purple"], ["Hired", "green"], ["Rejected", "red"])), c("email", "Email", "email"), c("phone", "Phone", "phone"), c("source", "Source", "select", opts(["Referral", "green"], ["Job board", "blue"], ["LinkedIn", "teal"], ["Other", "gray"])), c("rating", "Rating", "rating", RATING), c("interview", "Interview date", "date"), c("recruiter", "Recruiter", "person")],
    views: [TABLE, board("stage")],
  }),
  make({
    key: "employees", name: "Employee directory", icon: "👥", category: "Teams", description: "Who is who: role, team, contact and join date",
    props: [name, c("role", "Role", "text"), c("department", "Department", "select", opts(["Engineering", "blue"], ["Design", "pink"], ["Sales", "green"], ["Operations", "amber"], ["Finance", "teal"], ["People", "purple"])), c("manager", "Manager", "person"), c("email", "Email", "email"), c("phone", "Phone", "phone"), c("location", "Location", "select", opts(["Office", "blue"], ["Remote", "green"], ["Hybrid", "amber"])), c("joined", "Joined", "date")],
    views: [TABLE, board("department", "By team")],
  }),
  make({
    key: "leave", name: "Leave requests", icon: "🌴", category: "Teams", description: "Time off with dates and manager approval",
    props: [named("Request"), c("employee", "Employee", "person"), c("type", "Type", "select", opts(["Annual", "blue"], ["Sick", "red"], ["Casual", "amber"], ["Parental", "pink"], ["Unpaid", "gray"])), c("from", "From", "date"), c("to", "To", "date"), c("days", "Days", "number"), c("approval", "Approval", "approval", APPROVAL), c("reason", "Reason", "text")],
    views: [TABLE, calendar("from"), timeline("from", "to")],
  }),
  make({
    key: "kb", name: "Knowledge base", icon: "🧠", category: "Teams", description: "Articles with an owner, status and a freshness check",
    props: [named("Article"), c("category", "Category", "select", opts(["Getting started", "green"], ["Product", "blue"], ["Process", "amber"], ["Troubleshooting", "red"])), c("status", "Status", "status", opts(["Draft", "gray"], ["In review", "amber"], ["Published", "green"])), c("owner", "Owner", "person"), c("verified", "Verified", "verification", { verification: { expiryDays: 90 } }), c("tags", "Tags", "multi_select", opts(["How-to", "blue"], ["FAQ", "teal"], ["Policy", "purple"]))],
    views: [TABLE, board("status")],
  }),
  make({
    key: "leads", name: "Leads pipeline", icon: "🧲", category: "Sales", description: "Leads by stage with source, value and follow-up",
    props: [named("Lead"), c("stage", "Stage", "select", opts(["New", "gray"], ["Contacted", "blue"], ["Qualified", "teal"], ["Proposal", "amber"], ["Won", "green"], ["Lost", "red"])), c("source", "Source", "select", opts(["Website", "blue"], ["Referral", "green"], ["Event", "purple"], ["Outbound", "amber"])), c("email", "Email", "email"), c("phone", "Phone", "phone"), c("value", "Deal value", "currency", INR), c("fit", "Fit", "rating", RATING), c("owner", "Owner", "person"), c("followup", "Follow up", "date")],
    views: [TABLE, board("stage")],
  }),
  make({
    key: "invoices", name: "Invoices & payments", icon: "🧾", category: "Sales", description: "Invoices with amount, due date and payment status",
    props: [named("Client"), c("number", "Invoice no.", "unique_id", { uniqueId: { prefix: "INV" } }), c("status", "Status", "status", opts(["Draft", "gray"], ["Sent", "blue"], ["Paid", "green"], ["Overdue", "red"])), c("amount", "Amount", "currency", INR), c("issued", "Issued", "date"), c("due", "Due", "date"), c("paid", "Paid on", "date"), c("approval", "Approval", "approval", APPROVAL)],
    views: [TABLE, board("status"), calendar("due")],
  }),
  make({
    key: "feedback", name: "Customer feedback", icon: "💬", category: "Sales", description: "What customers say, with sentiment and themes",
    props: [named("Feedback"), c("source", "Source", "select", opts(["Survey", "blue"], ["Email", "gray"], ["Call", "teal"], ["Review", "amber"], ["Social", "pink"])), c("sentiment", "Sentiment", "select", opts(["Positive", "green"], ["Neutral", "gray"], ["Negative", "red"])), c("customer", "Customer", "text"), c("score", "Score", "rating", RATING), c("themes", "Themes", "multi_select", opts(["Pricing", "amber"], ["Usability", "blue"], ["Support", "teal"], ["Performance", "purple"])), c("status", "Status", "status", opts(["New", "gray"], ["Reviewed", "blue"], ["Actioned", "green"])), c("received", "Received", "date")],
    views: [TABLE, board("sentiment")],
  }),
  make({
    key: "campaigns", name: "Campaigns", icon: "📢", category: "Content", description: "Marketing campaigns: channels, dates, budget and owner",
    props: [named("Campaign"), c("status", "Status", "status", opts(["Planning", "gray"], ["Live", "green"], ["Paused", "amber"], ["Completed", "blue"])), c("channel", "Channels", "multi_select", opts(["Email", "blue"], ["Social", "pink"], ["Ads", "amber"], ["Events", "purple"], ["Content", "teal"])), c("start", "Start", "date"), c("end", "End", "date"), c("budget", "Budget", "currency", INR), c("owner", "Owner", "person")],
    views: [TABLE, timeline("start", "end"), board("status")],
  }),
  make({
    key: "reading", name: "Reading list", icon: "📚", category: "Personal", description: "Books and articles to read, with status and rating",
    props: [named("Title"), c("author", "Author", "text"), c("status", "Status", "status", opts(["To read", "gray"], ["Reading", "blue"], ["Finished", "green"])), c("type", "Type", "select", opts(["Book", "blue"], ["Article", "teal"], ["Paper", "purple"], ["Video", "pink"])), c("rating", "Rating", "rating", RATING), c("started", "Started", "date"), c("finished", "Finished", "date"), c("link", "Link", "url")],
    views: [TABLE, board("status"), gallery],
  }),
  make({
    key: "habits", name: "Habit tracker", icon: "🔁", category: "Personal", description: "Habits with frequency, streak and today's check",
    props: [named("Habit"), c("frequency", "Frequency", "select", opts(["Daily", "green"], ["Weekdays", "blue"], ["Weekly", "amber"])), c("today", "Done today", "checkbox"), c("streak", "Streak (days)", "number"), c("last", "Last done", "date"), c("progress", "This week", "progress", PROGRESS), c("notes", "Notes", "text")],
    views: [TABLE],
  }),
  make({
    key: "travel", name: "Travel / Events", icon: "✈️", category: "Personal", description: "Trips and events: dates, place, status and cost",
    props: [named("Trip or event"), c("type", "Type", "select", opts(["Flight", "blue"], ["Stay", "teal"], ["Event", "purple"], ["Meeting", "amber"], ["Activity", "pink"])), c("status", "Status", "select", opts(["Idea", "gray"], ["Booked", "green"], ["Done", "blue"])), c("start", "Start", "date"), c("end", "End", "date"), c("place", "Place", "place"), c("cost", "Cost", "currency", INR), c("booking", "Booking link", "url")],
    views: [TABLE, calendar("start"), timeline("start", "end")],
  }),
  make({
    key: "expenses", name: "Expenses", icon: "💳", category: "Operations", description: "Spend by category with approval and reimbursement",
    props: [named("Item"), c("category", "Category", "select", opts(["Travel", "blue"], ["Software", "purple"], ["Meals", "amber"], ["Office", "teal"], ["Other", "gray"])), c("amount", "Amount", "currency", INR), c("date", "Date", "date"), c("by", "Paid by", "person"), c("approval", "Approval", "approval", APPROVAL), c("receipt", "Receipt", "files"), c("reimbursed", "Reimbursed", "checkbox")],
    views: [TABLE, calendar("date")],
  }),
  make({
    key: "assets", name: "Assets / Inventory", icon: "💻", category: "Operations", description: "Equipment with owner, status, value and warranty",
    props: [named("Asset"), c("category", "Category", "select", opts(["Laptop", "blue"], ["Phone", "teal"], ["Monitor", "purple"], ["Furniture", "amber"], ["Other", "gray"])), c("serial", "Serial no.", "text"), c("status", "Status", "select", opts(["In use", "green"], ["In stock", "blue"], ["Repair", "amber"], ["Retired", "gray"])), c("holder", "Assigned to", "person"), c("bought", "Purchased", "date"), c("value", "Value", "currency", INR), c("warranty", "Warranty ends", "date")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "vendors", name: "Vendors", icon: "🏭", category: "Operations", description: "Suppliers with contact, contract end and rating",
    props: [named("Vendor"), c("category", "Category", "select", opts(["Software", "purple"], ["Hardware", "blue"], ["Services", "teal"], ["Logistics", "amber"])), c("status", "Status", "select", opts(["Evaluating", "amber"], ["Active", "green"], ["Inactive", "gray"])), c("contact", "Contact", "text"), c("email", "Email", "email"), c("phone", "Phone", "phone"), c("site", "Website", "url"), c("rating", "Rating", "rating", RATING), c("ends", "Contract ends", "date")],
    views: [TABLE, board("status")],
  }),
  make({
    key: "tickets", name: "Support tickets", icon: "🎧", category: "Operations", description: "Customer issues with priority and a response clock",
    props: [named("Subject"), c("status", "Status", "status", opts(["Open", "red"], ["In progress", "blue"], ["Waiting", "amber"], ["Resolved", "green"])), c("priority", "Priority", "select", LEVEL), c("customer", "Customer", "text"), c("email", "Email", "email"), c("channel", "Channel", "select", opts(["Email", "gray"], ["Chat", "blue"], ["Phone", "teal"], ["Web", "purple"])), c("assignee", "Assignee", "person"), c("sla", "Response clock", "sla", { sla: { from: "created", targetMinutes: 1440, riskPct: 80 } })],
    views: [TABLE, board("status")],
  }),
];
