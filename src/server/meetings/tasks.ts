/*
 * 7.3 phase D: action items become task rows in each teamspace's task table (plan section 7).
 * Review (suggest a team per item, show each team's table state), confirm (fan out, one transaction per item, idempotent),
 * the suggestion path for teams the confirmer cannot edit, "Create a Tasks table", the per-teamspace mapping, and the
 * "New from meetings today" strip query. No "server-only": the db tests load it.
 */
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import { z } from "zod";
import { BUILTIN_TEMPLATES, instantiate } from "../../lib/db-templates";
import { autoFieldMap, dayIn, parseTieBreak, pickTasksTable, priorityOption, routeItem, startStatus, tieBreakRequest } from "../../lib/meetings/routing";
import { cleanValue } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";
import { appendBlocks } from "../collab-append";
import { db, schema } from "../db";
import { loadProps, nextRowNumbers, recompute, lockRows } from "../table-engine";
import { aiConfigured, callTool } from "./ai";
import { alreadyTold } from "../row-told";
import { MeetingError, meetingAccess, notify, pageLevel, requireMeeting, workspaceMeta, type Tx, type User } from "./core";
import { homeUnder } from "../page-tree";

const { meetings, meetingActionItems, pages, users, teamspaces, teamspaceMembers, teamspaceTaskTables, pageOrigins, databaseProps, transcriptSegments } = schema;
const uuid = z.uuid();
const canEdit = (level: string | null | undefined) => level === "edit" || level === "full";

/* Teamspaces and their task tables ------------------------------------------------------------------------------ */

/** Teamspaces the person may route to: ones they belong to, and open ones (guests: only their own). */
export async function candidateTeamspaces(user: User) {
  const mine = db.select({ id: teamspaceMembers.teamspaceId }).from(teamspaceMembers).where(eq(teamspaceMembers.userId, user.id));
  return db
    .select({ id: teamspaces.id, name: teamspaces.name, iconEmoji: teamspaces.iconEmoji })
    .from(teamspaces)
    .where(and(eq(teamspaces.workspaceId, user.workspaceId), isNull(teamspaces.archivedAt), user.role === "guest" ? inArray(teamspaces.id, mine) : or(eq(teamspaces.visibility, "open"), inArray(teamspaces.id, mine))))
    .orderBy(asc(teamspaces.name));
}

export type TaskTable = { tableId: string; title: string; source: "mapped" | "detected"; fieldMap: schema.TeamspaceFieldMap };

/**
 * The teamspace's task table: the admin's mapping if it still points at a live table, else a database in the teamspace
 * named like "Tasks". Restricted pages (the salary tables) are never offered, and a table the reader can't open (one under
 * a restricted page too) is neither named nor replaced by another. Null: none for them (offer "Create a Tasks table").
 */
export async function taskTableOf(teamspaceId: string, reader: User): Promise<TaskTable | null> {
  const dbs = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(eq(pages.teamspaceId, teamspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt), eq(pages.accessRestricted, false)));
  const [m] = await db.select().from(teamspaceTaskTables).where(eq(teamspaceTaskTables.teamspaceId, teamspaceId));
  const mapped = m ? dbs.find((d) => d.id === m.tableId) : undefined;
  const open = await openFor(reader, dbs.map((d) => d.id));
  const found = mapped ?? pickTasksTable(dbs.filter((d) => open.has(d.id)));
  if (!found || !open.has(found.id)) return null;
  const props = await loadProps(db as never, found.id);
  const auto = autoFieldMap(props);
  const saved = mapped ? m.fieldMap : ({} as schema.TeamspaceFieldMap);
  const live = new Set(props.map((p) => p.id));
  const keep = Object.fromEntries(Object.entries(saved).filter(([k, v]) => k === "fixed" || k === "status_default" || (typeof v === "string" && live.has(v))));
  return { tableId: found.id, title: found.title || "Untitled", source: mapped ? "mapped" : "detected", fieldMap: { ...auto, ...keep, title: auto.title } };
}

const CLOSED_TABLE = "This teamspace's task table isn't open to you";

/** R33-3: when taskTableOf says none, whether there is one after all that this person can't open. It isn't named. */
async function closedToThem(teamspaceId: string, reader: User): Promise<boolean> {
  const dbs = await db
    .select({ id: pages.id, title: pages.title, restricted: pages.accessRestricted })
    .from(pages)
    .where(and(eq(pages.teamspaceId, teamspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt)));
  const [m] = await db.select({ tableId: teamspaceTaskTables.tableId }).from(teamspaceTaskTables).where(eq(teamspaceTaskTables.teamspaceId, teamspaceId));
  const theirs = dbs.find((d) => d.id === m?.tableId) ?? pickTasksTable(dbs.filter((d) => !d.restricted));
  return Boolean(theirs) && !(await openFor(reader, [theirs!.id])).has(theirs!.id);
}

/** Loaded here only: src/server/pages.ts is the web app's. */
const openFor = async (reader: User, ids: string[]) => (await import("../pages")).openPageIds(reader as never, ids);

async function teamRole(userId: string, teamspaceId: string) {
  const [r] = await db.select({ role: teamspaceMembers.role }).from(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.userId, userId)));
  return r?.role ?? null;
}
/** An organisation owner/admin, or the teamspace's owner; the teamspace must be in the person's own organisation. */
const mayAdminister = async (user: User, teamspaceId: string) => {
  const [ts] = await db.select({ id: teamspaces.id }).from(teamspaces).where(and(eq(teamspaces.id, teamspaceId), eq(teamspaces.workspaceId, user.workspaceId)));
  return Boolean(ts) && (["owner", "admin"].includes(user.role) || (await teamRole(user.id, teamspaceId)) === "owner");
};

/** Admin: pick which table is this teamspace's task table (and optionally remap columns). */
export async function setTaskTable(user: User, teamspaceId: string, tableId: string | null) {
  uuid.parse(teamspaceId);
  if (!(await mayAdminister(user, teamspaceId))) throw new MeetingError("FORBIDDEN", "Only a teamspace owner or an admin can choose its task table.");
  if (!tableId) {
    await db.delete(teamspaceTaskTables).where(eq(teamspaceTaskTables.teamspaceId, teamspaceId));
    return;
  }
  const [t] = await db.select({ id: pages.id, restricted: pages.accessRestricted }).from(pages).where(and(eq(pages.id, uuid.parse(tableId)), eq(pages.teamspaceId, teamspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt)));
  if (!t || t.restricted || !(await openFor(user, [t.id])).has(t.id)) throw new MeetingError("VALIDATION", "Pick a table that belongs to this teamspace.");
  const fieldMap = { ...autoFieldMap(await loadProps(db as never, t.id)) };
  await db
    .insert(teamspaceTaskTables)
    .values({ teamspaceId, tableId: t.id, fieldMap, setBy: user.id })
    .onConflictDoUpdate({ target: teamspaceTaskTables.teamspaceId, set: { tableId: t.id, fieldMap, setBy: user.id, updatedAt: new Date() } });
}

/** "Create a Tasks table" in the teamspace (the built-in Tasks template), mapped as its task table. Members who can edit may. */
export async function createTasksTable(user: User, teamspaceId: string) {
  uuid.parse(teamspaceId);
  const existing = await taskTableOf(teamspaceId, user);
  if (existing) return existing;
  const role = await teamRole(user.id, teamspaceId);
  if (user.role === "guest" || !role || !["owner", "member"].includes(role)) throw new MeetingError("FORBIDDEN", "You can't add a table in that teamspace. Ask a member who can.");
  // Never a second table beside one they can't open, nor another choice in its place.
  if (await closedToThem(teamspaceId, user)) throw new MeetingError("FORBIDDEN", CLOSED_TABLE);
  const def = BUILTIN_TEMPLATES.find((t) => t.key === "tasks")!.definition;
  const t = instantiate({ ...def, props: [...def.props, { id: "meeting", name: "Meeting", type: "url" }] }); // where a task from a meeting links back
  const [last] = await db.select({ p: pages.position }).from(pages).where(and(eq(pages.teamspaceId, teamspaceId), isNull(pages.parentId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
  const tableId = await db.transaction(async (tx) => {
    const [page] = await tx
      .insert(pages)
      .values({ workspaceId: user.workspaceId, teamspaceId, ownerId: null, kind: "database", title: "Tasks", iconEmoji: t.icon, position: generateKeyBetween(last?.p ?? null, null), createdBy: user.id, lastEditedBy: user.id, lastEditedAt: new Date() })
      .returning({ id: pages.id });
    const keys = generateNKeysBetween(null, null, t.props.length);
    await tx.insert(databaseProps).values(t.props.map((p, i) => ({ id: p.id, databasePageId: page.id, name: p.name, type: p.type, options: p.options, config: {}, description: p.description, position: keys[i] })));
    return page.id;
  });
  await setTaskTable(user, teamspaceId, tableId).catch(async () => {
    // A member who isn't an owner can't map; the table is still found by its name.
  });
  return (await taskTableOf(teamspaceId, user))!;
}

/* Review ------------------------------------------------------------------------------------------------------------ */

type ItemRow = typeof meetingActionItems.$inferSelect;

async function meetingTeamspace(m: typeof meetings.$inferSelect): Promise<string | null> {
  if (m.contextType === "teamspace") return m.contextId;
  const pid = m.contextType === "page" ? m.contextId : m.linkedPageId;
  if (!pid) return null;
  const [p] = await db.select({ ts: pages.teamspaceId }).from(pages).where(eq(pages.id, pid));
  return p?.ts ?? null;
}

/**
 * The review step's data: each live item with its team suggestion (saved, else the heuristic, then saved), every team the
 * person can route to with the state of its task table and what they may do there, and who can be assigned.
 */
export async function reviewActionItems(user: User, meetingId: string, fetchImpl?: typeof fetch) {
  const a = await requireMeeting(user, meetingId, "edit", "action_items");
  const items = (await db.select().from(meetingActionItems).where(and(eq(meetingActionItems.meetingId, meetingId), ne(meetingActionItems.status, "dismissed"))).orderBy(sql`${meetingActionItems.position} collate "C"`)) as ItemRow[];
  const teams = await candidateTeamspaces(user);
  const tables = new Map<string, TaskTable | null>(await Promise.all(teams.map(async (t) => [t.id, await taskTableOf(t.id, user)] as const)));
  const members = await db.select({ ts: teamspaceMembers.teamspaceId, userId: teamspaceMembers.userId }).from(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, teams.map((t) => t.id)));
  const ownTs = await meetingTeamspace(a.meeting);
  const teamInfo = await Promise.all(
    teams.map(async (t) => {
      const table = tables.get(t.id) ?? null;
      const level = table ? (await pageLevel(user, table.tableId))?.level : null;
      const role = await teamRole(user.id, t.id);
      return {
        ...t,
        table: table ? { id: table.tableId, title: table.title, source: table.source } : null,
        canAdd: canEdit(level),
        canCreateTable: user.role !== "guest" && (role === "owner" || role === "member"),
        canMap: await mayAdminister(user, t.id),
        memberIds: members.filter((m) => m.ts === t.id).map((m) => m.userId),
      };
    }),
  );
  const withTable = new Set([...tables].filter(([, v]) => v).map(([k]) => k));
  const ai = teams.length > 1 && (await aiConfigured(user.workspaceId));
  const model = ai ? (await workspaceMeta(user.workspaceId)).settings.summaryModel : "";
  const out = [];
  for (const i of items) {
    let ts = i.teamspaceId ?? i.suggestedTeamspaceId;
    let reason = i.suggestionReason;
    if (i.status !== "sent" && !i.teamspaceId && !i.suggestedTeamspaceId && i.reviewStatus === "unreviewed") {
      const r = routeItem({
        text: i.text,
        projectHint: i.projectHint,
        ownerUserId: i.ownerUserId,
        meetingTeamspaceId: ownTs,
        teamspaces: teams,
        ownerTeamspaceIds: i.ownerUserId ? members.filter((m) => m.userId === i.ownerUserId).map((m) => m.ts) : [],
        withTaskTable: withTable,
      });
      ts = r.teamspaceId;
      reason = r.reason;
      if (!ts && ai) {
        // The rules found no team: ask Claude (item text and team names only). Any failure leaves "Pick a team".
        const t = await callTool(user.workspaceId, tieBreakRequest(model, { text: i.text, projectHint: i.projectHint }, teams), fetchImpl).then((x) => parseTieBreak(x.input, teams), () => null);
        if (t) [ts, reason] = [t.teamspaceId, t.reason];
      }
      await db.update(meetingActionItems).set({ suggestedTeamspaceId: ts, suggestionReason: reason }).where(eq(meetingActionItems.id, i.id));
    }
    out.push({ ...i, teamspaceId: ts, suggestionReason: reason });
  }
  const people = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), ne(users.role, "guest"))).orderBy(asc(users.name));
  return { items: out, teams: teamInfo, people };
}

/* Confirm ------------------------------------------------------------------------------------------------------------ */

const confirmSchema = z.object({
  items: z
    .array(
      z.object({
        id: uuid,
        teamspaceId: uuid,
        ownerUserId: uuid.nullable().optional(),
        dueDate: z.iso.date().nullable().optional(),
        priority: z.enum(["low", "medium", "high", "urgent"]).nullable().optional(),
        text: z.string().trim().min(1).max(300).optional(),
      }),
    )
    .min(1)
    .max(100),
  createTables: z.array(uuid).max(20).optional(),
});

export type ConfirmResult = { itemId: string; ok: boolean; rowId?: string; teamspaceId?: string; teamName?: string; suggestedTo?: string; error?: string };

type MeetingFacts = { id: string; title: string; heldAt: Date; workspaceId: string; timeZone: string };

/** One row in the task table for an item (Review, an accepted suggestion, and "Send to tasks"), inside `tx`: the cells, the origin record, the item's new state. Caller holds the item lock. */
export async function insertRow(tx: Tx, p: { item: ItemRow; table: Pick<TaskTable, "tableId" | "fieldMap">; tableRow: { id: string; teamspaceId: string | null; ownerId: string | null }; props: Prop[]; creatorId: string; assignee: { id: string; name: string } | null; meeting: MeetingFacts}) {
  const { item, table, props, meeting } = p;
  const byId = new Map(props.map((x) => [x.id, x]));
  const titleProp = byId.get(table.fieldMap.title);
  const text = !p.assignee && item.ownerName ? `${item.text} (${item.ownerName})` : item.text;
  const cells: Record<string, unknown> = {};
  const put = (propId: string | undefined, value: unknown) => {
    const prop = propId ? byId.get(propId) : undefined;
    if (!prop || value === null || value === undefined || prop.type === "title") return;
    try {
      const v = cleanValue(prop as never, value);
      if (v !== null) cells[prop.id] = v;
    } catch {
      /* a value the column refuses is left out */
    }
  };
  if (titleProp && titleProp.type !== "title") put(titleProp.id, text);
  if (p.assignee) put(table.fieldMap.owner, [p.assignee.id]);
  put(table.fieldMap.due, item.dueDate);
  put(table.fieldMap.detail, item.detail);
  const appUrl = process.env.APP_URL?.replace(/\/$/, "") ?? "";
  // ?seg= opens the meeting on the transcript line the item came from.
  const seg = item.sourceSegmentIds[0];
  put(table.fieldMap.meeting_link, `${appUrl}/meetings/${meeting.id}${seg ? `?seg=${seg}` : ""}`);
  const pri = table.fieldMap.priority ? byId.get(table.fieldMap.priority) : undefined;
  if (pri) put(pri.id, priorityOption(pri.options, item.priority)?.id);
  const status = props.find((x) => x.type === "status");
  if (status) put(status.id, startStatus(status.options)?.id);
  for (const f of table.fieldMap.fixed ?? []) put(f.field_id, f.value);
  const [last] = await tx.select({ p: pages.position }).from(pages).where(and(eq(pages.parentId, table.tableId), isNull(pages.deletedAt))).orderBy(sql`${pages.position} collate "C" desc`).limit(1);
  const [rowNumber] = await nextRowNumbers(tx as never, table.tableId, 1);
  const [row] = await tx
    .insert(pages)
    .values({ workspaceId: meeting.workspaceId, ...(await homeUnder(tx as never, table.tableId)), parentId: table.tableId, title: titleProp?.type === "title" ? text : "", props: cells, position: generateKeyBetween(last?.p ?? null, null), rowNumber, createdBy: p.creatorId, lastEditedBy: p.creatorId, lastEditedAt: new Date() })
    .returning({ id: pages.id });
  await recompute(tx as never, { id: table.tableId, workspaceId: meeting.workspaceId }, [row.id]);
  await tx.insert(pageOrigins).values({ pageId: row.id, source: "meeting", sourceId: meeting.id, sourceItemId: item.id, createdOn: dayIn(new Date(), meeting.timeZone) });
  return { rowId: row.id };
}

/** The "From meeting" line (and the quoted line) in the row page body. Best effort: the task exists either way. */
export async function writeBody(rowId: string, item: ItemRow, meeting: MeetingFacts, quoted = true) {
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: meeting.timeZone }).format(meeting.heldAt);
  const quote = quoted && item.sourceSegmentIds.length ? (await db.select({ text: transcriptSegments.text }).from(transcriptSegments).where(eq(transcriptSegments.id, item.sourceSegmentIds[0])))[0]?.text : null;
  await appendBlocks(rowId, [
    { type: "paragraph", text: `From meeting: ${meeting.title || "Untitled meeting"}, ${date}`, href: `/meetings/${meeting.id}${item.sourceSegmentIds[0] ? `?seg=${item.sourceSegmentIds[0]}` : ""}` },
    ...(quote ? [{ type: "quote" as const, text: quote }] : []),
  ]).catch(() => undefined);
}

export async function factsOf(meetingId: string): Promise<MeetingFacts> {
  const [m] = await db.select({ id: meetings.id, heldAt: meetings.heldAt, workspaceId: meetings.workspaceId, title: pages.title }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(eq(meetings.id, meetingId));
  if (!m) throw new MeetingError("NOT_FOUND", "This meeting is gone.");
  return { ...m, timeZone: (await workspaceMeta(m.workspaceId)).timeZone };
}

/** Can `userId` be assigned a task in the teamspace: an active member (not a guest account) of it, or anyone of an open one. */
async function assigneeFits(userId: string, teamspaceId: string, workspaceId: string) {
  const [u] = await db.select({ id: users.id, name: users.name, active: users.active, role: users.role }).from(users).where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  if (!u?.active || u.role === "guest") return null;
  const [ts] = await db.select({ v: teamspaces.visibility }).from(teamspaces).where(eq(teamspaces.id, teamspaceId));
  return (await teamRole(userId, teamspaceId)) || ts?.v === "open" ? { id: u.id, name: u.name } : null;
}

/** Who should see a suggestion for a teamspace's table: its owners who can edit the table, else admins who can. */
async function suggestee(tableId: string, teamspaceId: string, workspaceId: string, not: string) {
  const owners = await db.select({ u: users }).from(teamspaceMembers).innerJoin(users, eq(users.id, teamspaceMembers.userId)).where(and(eq(teamspaceMembers.teamspaceId, teamspaceId), eq(teamspaceMembers.role, "owner"), eq(users.active, true)));
  const admins = await db.select().from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, ["owner", "admin"])));
  for (const u of [...owners.map((o) => o.u), ...admins]) if (u.id !== not && canEdit((await pageLevel(u, tableId))?.level)) return u;
  return null;
}

/**
 * Confirm (plan 7.1): each item becomes a task in its teamspace's table, or a suggestion where the confirmer cannot edit.
 * One transaction per item with the item row locked, so confirming twice (or two people at once) never makes a second
 * task. Items sent earlier are reported as done without touching anything.
 */
export async function confirmActionItems(user: User, meetingId: string, raw: unknown) {
  const a = await requireMeeting(user, meetingId, "edit", "action_items");
  const input = confirmSchema.parse(raw);
  const meeting = await factsOf(meetingId);
  const allowed = new Map((await candidateTeamspaces(user)).map((t) => [t.id, t]));
  const tables = new Map<string, TaskTable | null>();
  for (const id of new Set(input.items.map((i) => i.teamspaceId))) {
    if (!allowed.has(id)) continue;
    let t = await taskTableOf(id, user);
    if (!t && input.createTables?.includes(id)) t = await createTasksTable(user, id).catch(() => null);
    tables.set(id, t);
  }
  const results: ConfirmResult[] = [];
  const bodies: Promise<void>[] = [];
  for (const req of input.items) {
    const team = allowed.get(req.teamspaceId);
    try {
      if (!team) throw new MeetingError("FORBIDDEN", "You can't add tasks to that teamspace.");
      const table = tables.get(team.id);
      if (!table && (await closedToThem(team.id, user))) throw new MeetingError("FORBIDDEN", CLOSED_TABLE);
      if (!table) throw new MeetingError("CONFLICT", `${team.name} has no Tasks table yet. Create one or pick another team.`);
      const level = await pageLevel(user, table.tableId);
      if (!level || level.deleted || level.restricted) throw new MeetingError("FORBIDDEN", `${team.name}'s task table can't take tasks from meetings.`);
      const [tableRow] = await db.select({ id: pages.id, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId }).from(pages).where(eq(pages.id, table.tableId));
      const props = await loadProps(db as never, table.tableId);
      const out = await db.transaction(async (tx) => {
        await lockRows(tx, user.workspaceId);
        const [item] = await tx.select().from(meetingActionItems).where(and(eq(meetingActionItems.id, req.id), eq(meetingActionItems.meetingId, meetingId))).for("update");
        if (!item) throw new MeetingError("NOT_FOUND", "This action item is gone.");
        if (item.status === "sent") return { rowId: item.taskRowId ?? undefined, fresh: false as const, item };
        if (item.status === "dismissed") throw new MeetingError("CONFLICT", "Restore this item before creating its task.");
        const ownerId = req.ownerUserId === undefined ? item.ownerUserId : req.ownerUserId;
        const assignee = ownerId ? await assigneeFits(ownerId, team.id, user.workspaceId) : null;
        if (ownerId && !assignee) {
          const [u] = await tx.select({ name: users.name }).from(users).where(and(eq(users.id, ownerId), eq(users.workspaceId, user.workspaceId)));
          throw new MeetingError("VALIDATION", `${u?.name ?? "That person"} can't see ${team.name}. Pick someone in the team, or another team.`);
        }
        const patch = { text: req.text ?? item.text, ownerUserId: ownerId ?? null, ownerName: assignee?.name ?? item.ownerName, dueDate: req.dueDate === undefined ? item.dueDate : req.dueDate, priority: req.priority === undefined ? item.priority : req.priority, teamspaceId: team.id, confirmedBy: user.id, confirmedAt: new Date(), updatedAt: new Date() };
        const next = { ...item, ...patch } as ItemRow;
        if (!canEdit(level.level)) {
          const to = await suggestee(table.tableId, team.id, user.workspaceId, user.id);
          if (!to) throw new MeetingError("FORBIDDEN", `Nobody who can edit ${team.name}'s tasks was found. Ask a team owner to add the tasks.`);
          await tx.update(meetingActionItems).set({ ...patch, status: "suggested", reviewStatus: "suggested", suggestedTo: to.id, suggestedTeamspaceId: team.id }).where(eq(meetingActionItems.id, item.id));
          await notify(tx, { workspaceId: user.workspaceId, userIds: [to.id], actorId: user.id, meetingId, sourceId: `meeting-suggest:${item.id}`, subject: (t) => t("suggestedTask", { title: meeting.title || t("aMeeting") }), message: (t) => t("suggestedFor", { task: next.text, team: team.name }), extra: { suggestion: item.id } });
          return { suggestedTo: to.id, fresh: false as const, item };
        }
        const made = await insertRow(tx, { item: next, table, tableRow, props, creatorId: user.id, assignee, meeting });
        await tx.update(meetingActionItems).set({ ...patch, status: "sent", reviewStatus: "confirmed", taskRowId: made.rowId, sentBy: user.id, sentAt: new Date(), sendError: null }).where(eq(meetingActionItems.id, item.id));
        if (assignee && table.fieldMap.owner) await alreadyTold(tx, { rowId: made.rowId, propId: table.fieldMap.owner, userId: assignee.id });
        if (assignee) await notify(tx, { workspaceId: user.workspaceId, userIds: [assignee.id], actorId: user.id, meetingId, sourceId: `meeting-task:${item.id}`, subject: (t) => t("newTask", { title: meeting.title || t("aMeeting") }), message: (t) => t("taskTeam", { task: next.text, team: team.name }) });
        return { rowId: made.rowId, fresh: true as const, item: next };
      });
      if ("fresh" in out && out.fresh && out.rowId) bodies.push(writeBody(out.rowId, out.item, meeting, a.scope.transcript)); // the line is transcript: not for a sender without it
      results.push({ itemId: req.id, ok: true, rowId: out.rowId, teamspaceId: team.id, teamName: team.name, suggestedTo: "suggestedTo" in out ? out.suggestedTo : undefined });
    } catch (e) {
      const msg = e instanceof MeetingError ? e.message : "This task couldn't be created. Try again.";
      if (!(e instanceof MeetingError)) console.error("[meetings] confirm", e instanceof Error ? e.message : e);
      await db.update(meetingActionItems).set({ sendError: msg }).where(and(eq(meetingActionItems.id, req.id), eq(meetingActionItems.meetingId, meetingId), inArray(meetingActionItems.status, ["proposed", "suggested"])));
      results.push({ itemId: req.id, ok: false, error: msg });
    }
  }
  await recount(meetingId);
  // The body line goes in through collab, which can take seconds (or be down); the task and its link column exist already.
  void Promise.allSettled(bodies);
  void a;
  return { results };
}

async function recount(meetingId: string) {
  await db
    .update(meetings)
    .set({
      actionItemsTotal: sql`(select count(*) from meeting_action_items i where i.meeting_id = ${meetingId} and i.status <> 'dismissed')`,
      actionItemsSent: sql`(select count(*) from meeting_action_items i where i.meeting_id = ${meetingId} and i.status = 'sent')`,
    })
    .where(eq(meetings.id, meetingId));
}

/* Suggestions (the person who can edit the table accepts or dismisses; it doesn't need access to the meeting) ------- */

/** Suggested tasks waiting for this person (or anyone who can edit the table, when it is theirs to run). */
export async function mySuggestions(user: User) {
  return db
    .select({ id: meetingActionItems.id, text: meetingActionItems.text, meetingId: meetingActionItems.meetingId, teamspaceId: meetingActionItems.teamspaceId })
    .from(meetingActionItems)
    .where(and(eq(meetingActionItems.status, "suggested"), eq(meetingActionItems.suggestedTo, user.id)));
}

async function suggestedItem(user: User, itemId: string) {
  const [i] = await db.select().from(meetingActionItems).where(eq(meetingActionItems.id, uuid.parse(itemId)));
  if (!i || i.status !== "suggested" || !i.teamspaceId) throw new MeetingError("NOT_FOUND", "This suggestion was already handled.");
  const table = await taskTableOf(i.teamspaceId, user);
  if (!table) throw new MeetingError("CONFLICT", "That team has no task table any more.");
  if (i.suggestedTo !== user.id && !canEdit((await pageLevel(user, table.tableId))?.level)) throw new MeetingError("FORBIDDEN", "This suggestion isn't yours to accept.");
  return { i, table };
}

export async function acceptSuggestion(user: User, itemId: string) {
  const { i, table } = await suggestedItem(user, itemId);
  const level = await pageLevel(user, table.tableId);
  if (!level || !canEdit(level.level) || level.restricted || level.deleted) throw new MeetingError("FORBIDDEN", "You can't add rows to that table.");
  const [tableRow] = await db.select({ id: pages.id, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId }).from(pages).where(eq(pages.id, table.tableId));
  const props = await loadProps(db as never, table.tableId);
  const meeting = await factsOf(i.meetingId);
  const out = await db.transaction(async (tx) => {
    await lockRows(tx, user.workspaceId);
    const [item] = await tx.select().from(meetingActionItems).where(eq(meetingActionItems.id, i.id)).for("update");
    if (item.status === "sent") return { rowId: item.taskRowId ?? undefined, fresh: false as const, item };
    if (item.status !== "suggested") throw new MeetingError("NOT_FOUND", "This suggestion was already handled.");
    const assignee = item.ownerUserId ? await assigneeFits(item.ownerUserId, i.teamspaceId!, user.workspaceId) : null;
    const made = await insertRow(tx, { item, table, tableRow, props, creatorId: user.id, assignee, meeting });
    await tx.update(meetingActionItems).set({ status: "sent", reviewStatus: "confirmed", taskRowId: made.rowId, sentBy: user.id, sentAt: new Date(), updatedAt: new Date() }).where(eq(meetingActionItems.id, item.id));
    if (assignee && table.fieldMap.owner) await alreadyTold(tx, { rowId: made.rowId, propId: table.fieldMap.owner, userId: assignee.id });
    if (assignee) await notify(tx, { workspaceId: user.workspaceId, userIds: [assignee.id], actorId: user.id, meetingId: i.meetingId, sourceId: `meeting-task:${item.id}`, subject: (t) => t("newTask", { title: meeting.title || t("aMeeting") }), message: item.text });
    return { rowId: made.rowId, fresh: true as const, item };
  });
  if (out.fresh && out.rowId) void writeBody(out.rowId, out.item, meeting, (await meetingAccess(user, meeting.id))?.scope.transcript === true);
  await recount(i.meetingId);
  return { rowId: out.rowId };
}

export async function dismissSuggestion(user: User, itemId: string) {
  const { i } = await suggestedItem(user, itemId);
  await db.update(meetingActionItems).set({ status: "proposed", reviewStatus: "unreviewed", suggestedTo: null, confirmedBy: null, confirmedAt: null, sendError: "Not accepted by the team.", updatedAt: new Date() }).where(eq(meetingActionItems.id, i.id));
  await recount(i.meetingId);
}

/* The strip ----------------------------------------------------------------------------------------------------------- */

/**
 * Rows of this table created from a meeting today (the workspace's day), newest first, for the pinned "New from meetings
 * today" strip. A separate query: no saved view, sort or filter is read or changed. The caller has checked access to the table.
 */
export async function newFromMeetingsToday(workspaceId: string, tableId: string, now = new Date()) {
  const { timeZone } = await workspaceMeta(workspaceId);
  return db
    .select({ id: pages.id, title: pages.title, meetingId: pageOrigins.sourceId, meetingTitle: sql<string>`(select title from pages m where m.id = ${pageOrigins.sourceId})`, createdAt: pages.createdAt })
    .from(pageOrigins)
    .innerJoin(pages, eq(pages.id, pageOrigins.pageId))
    .where(and(eq(pages.parentId, tableId), isNull(pages.deletedAt), eq(pageOrigins.source, "meeting"), eq(pageOrigins.createdOn, dayIn(now, timeZone))))
    .orderBy(sql`${pages.createdAt} desc`)
    .limit(50);
}

/** Row id to meeting id for the rows (of one table) made from a meeting, for the "From meeting" mark in table cells. */
export async function rowOrigins(rowIds: string[]): Promise<Record<string, string>> {
  if (!rowIds.length) return {};
  const rows = await db.select({ pageId: pageOrigins.pageId, meetingId: pageOrigins.sourceId }).from(pageOrigins).where(and(inArray(pageOrigins.pageId, rowIds), eq(pageOrigins.source, "meeting")));
  return Object.fromEntries(rows.map((r) => [r.pageId, r.meetingId]));
}

/** The meeting a row came from, for its page badge. Null when it wasn't made from a meeting. */
export async function rowOrigin(rowId: string) {
  const [o] = await db.select({ meetingId: pageOrigins.sourceId, title: sql<string>`(select title from pages m where m.id = ${pageOrigins.sourceId})` }).from(pageOrigins).where(and(eq(pageOrigins.pageId, rowId), eq(pageOrigins.source, "meeting")));
  return o ?? null;
}

/** Databases in a teamspace the person can see, for the admin's "use this table" choice. */
export async function listTeamspaceTables(user: User, teamspaceId: string) {
  if (!(await mayAdminister(user, uuid.parse(teamspaceId)))) throw new MeetingError("FORBIDDEN", "Only a teamspace owner or an admin can choose its task table.");
  const all = await db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.teamspaceId, teamspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt), eq(pages.accessRestricted, false))).orderBy(asc(pages.title));
  const open = await openFor(user, all.map((t) => t.id));
  return all.filter((t) => open.has(t.id));
}
