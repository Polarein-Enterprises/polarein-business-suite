/*
 * 7.9: an alert that was already written is still only shown while the reader may have it. A client's alerts have no page, so
 * their share is checked here; a message or title holding a column that was hidden since is dropped. Used by the Inbox, push
 * and e-mail. No "server-only": the collab process sends.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { withWorkspace } from "../db/tenant";
import { audienceOf, hiddenForAudience } from "../hidden-props";
import { teamIdsOf } from "../meetings/core";
import type { OrgRole } from "../../lib/org";

export type AlertCheck = { show: boolean; dropTitle: boolean; dropMessage: boolean };
const YES: AlertCheck = { show: true, dropTitle: false, dropMessage: false };

/** A check for one reader that remembers what it has read, for one list or one send. */
export function alertChecker(user: { id: string; workspaceId: string; role: OrgRole }) {
  const shares = new Map<string, Promise<boolean>>();
  const hidden = new Map<string, Promise<Set<string>>>();
  const shared = async (tableId: string) => {
    const teams = await teamIdsOf(user.id);
    const [row] = await db.execute(sql`
      select 1 from view_shares s join database_views v on v.id = s.view_id
      where s.workspace_id = ${user.workspaceId} and v.database_page_id = ${tableId} and v.owner_id is null and (s.expires_at is null or s.expires_at > now())
        and (s.user_id = ${user.id}${teams.length ? sql` or s.team_id in (${sql.join(teams.map((t) => sql`${t}::uuid`), sql`, `)})` : sql``}) limit 1`);
    return Boolean(row);
  };
  return async (params: unknown): Promise<AlertCheck> => {
    const p = (params ?? {}) as { table_id?: unknown; cols?: unknown; title_cols?: unknown };
    const tableId = typeof p.table_id === "string" ? p.table_id : null;
    if (!tableId) return YES;
    return withWorkspace(user.workspaceId, async () => {
      if (user.role === "guest") {
        let got = shares.get(tableId);
        if (!got) shares.set(tableId, (got = shared(tableId)));
        if (!(await got)) return { show: false, dropTitle: true, dropMessage: true };
      }
      let not = hidden.get(tableId);
      if (!not) hidden.set(tableId, (not = hiddenForAudience(audienceOf(user.role), user.workspaceId, tableId)));
      const set = await not;
      const any = (v: unknown) => typeof v === "string" && v.split(",").some((id) => set.has(id));
      return { show: true, dropTitle: any(p.title_cols), dropMessage: any(p.cols) || any(p.title_cols) };
    });
  };
}
