/*
 * R33-2: which of these sessions have ended: signed out or replaced (no row), past their end (an emergency sign-in after
 * 2 hours), or past the organisation's idle or longest length. The same rule as src/server/auth.ts sessionEmail, in SQL,
 * because the collab process has no request. It deletes nothing: the app does that at the session's next request.
 */
import type postgres from "postgres";
import { readSecurity, sessionLimits } from "../src/lib/org-security";
import type { OrgRole } from "../src/lib/org";

type Sql = ReturnType<typeof postgres>;

export async function endedSessions(sql: Sql, ids: string[], now = Date.now()): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await sql<{ id: string; last_seen: Date | string; created_at: Date | string; role: OrgRole | null; settings: Record<string, unknown> | null }[]>`
    select s.id, s.last_seen, s.created_at, u.role, w.settings
    from sessions s
    left join lateral (
      select u.role, u.workspace_id from users u
      where u.email = s.email and u.active and (not exists (select 1 from invitations i where i.user_id = u.id)
        or exists (select 1 from invitations i where i.user_id = u.id and i.status = 'accepted')
        or exists (select 1 from page_person_stats p where p.user_id = u.id))
    ) u on true
    left join workspaces w on w.id = u.workspace_id and (w.deleted_at is null or u.role = 'owner')
    where s.id = any(${ids}::text[]) and s.expires_at > ${new Date(now).toISOString()}::timestamptz`;
  const bySession = new Map<string, typeof rows[number][]>();
  for (const r of rows) bySession.set(r.id, [...(bySession.get(r.id) ?? []), r]);
  const ended = new Set(ids.filter((id) => !bySession.has(id)));
  for (const [id, mine] of bySession) {
    const { idleDays, maxDays } = sessionLimits(mine.flatMap((r) => (r.settings !== null && r.role ? [{ role: r.role, security: readSecurity(r.settings) }] : [])));
    const s = mine[0];
    if (now - new Date(s.last_seen).getTime() > idleDays * 86400_000 || now - new Date(s.created_at).getTime() > maxDays * 86400_000) ended.add(id);
  }
  return ended;
}
