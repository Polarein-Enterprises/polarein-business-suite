/*
 * 7.3 Meetings home side rail: the person's open action items from meetings and the summaries or items waiting for them.
 * Same visibility rule as the list (visibleSql). No "server-only": tests load it.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { visibilityOf, visibleSql, type User } from "./core";

export type RailItem = { id: string; text: string; dueDate: string | null; meetingId: string; meetingTitle: string };
export type Attention = { meetingId: string; title: string; heldAt: string; kind: "review" | "failed"; count: number };

export async function homeRails(user: User) {
  const vis = await visibilityOf(user);
  const visible = visibleSql(user, vis);
  const [items, total, review, failed] = await Promise.all([
    db.execute<{ id: string; text: string; due_date: string | null; meeting_id: string; title: string }>(sql`
      select i.id, i.text, i.due_date::text as due_date, i.meeting_id, p.title
      from meeting_action_items i join meetings m on m.id = i.meeting_id join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and ${visible}
        and i.owner_user_id = ${user.id} and i.status in ('proposed', 'suggested') and i.review_status <> 'dismissed'
      order by i.due_date nulls last, i.created_at desc limit 6`),
    db.execute<{ n: number }>(sql`
      select count(*)::int as n
      from meeting_action_items i join meetings m on m.id = i.meeting_id join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and ${visible}
        and i.owner_user_id = ${user.id} and i.status in ('proposed', 'suggested') and i.review_status <> 'dismissed'`),
    db.execute<{ id: string; title: string; held_at: Date; n: number }>(sql`
      select m.id, p.title, m.held_at, count(i.id)::int as n
      from meetings m join pages p on p.id = m.id join meeting_action_items i on i.meeting_id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.owner_user_id = ${user.id} and ${visible} and m.status = 'ready'
        and i.status = 'proposed' and i.review_status = 'unreviewed'
      group by m.id, p.title, m.held_at order by m.held_at desc limit 5`),
    db.execute<{ id: string; title: string; held_at: Date }>(sql`
      select m.id, p.title, m.held_at
      from meetings m join pages p on p.id = m.id
      where m.workspace_id = ${user.workspaceId} and p.deleted_at is null and m.owner_user_id = ${user.id} and ${visible}
        and (m.status = 'failed' or (m.status = 'ready' and m.summary_status = 'failed' and not exists (select 1 from meeting_summaries s where s.meeting_id = m.id and s.error = 'Not enough conversation to summarize.')))
      order by m.held_at desc limit 5`),
  ]);
  const attention: Attention[] = [
    ...[...failed].map((r) => ({ meetingId: r.id, title: r.title, heldAt: new Date(r.held_at).toISOString(), kind: "failed" as const, count: 1 })),
    ...[...review].map((r) => ({ meetingId: r.id, title: r.title, heldAt: new Date(r.held_at).toISOString(), kind: "review" as const, count: r.n })),
  ].slice(0, 6);
  return {
    items: [...items].map((r): RailItem => ({ id: r.id, text: r.text, dueDate: r.due_date, meetingId: r.meeting_id, meetingTitle: r.title })),
    itemsTotal: [...total][0]?.n ?? 0,
    attention,
  };
}
export type HomeRails = Awaited<ReturnType<typeof homeRails>>;

/** Teamspaces where the person can add pages (the context picker and the home's teamspace filter). */
export async function teamspaceChoices(user: User) {
  const rows = await db.execute<{ id: string; name: string; role: string }>(sql`
    select t.id, t.name, tm.role from teamspaces t join teamspace_members tm on tm.teamspace_id = t.id
    where tm.user_id = ${user.id} and t.workspace_id = ${user.workspaceId} and t.archived_at is null order by t.name`);
  return [...rows].map((r) => ({ id: r.id, name: r.name, canAdd: user.role !== "guest" && (r.role === "owner" || r.role === "member") }));
}
export type TeamspaceChoice = Awaited<ReturnType<typeof teamspaceChoices>>[number];
