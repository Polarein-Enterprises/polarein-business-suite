/*
 * 7.9: an alert that was already written is still only shown while the reader may have it. A client's alerts have no page, so
 * their share is checked here; a message or title holding a column that was hidden since is dropped. Used by the Inbox, push
 * and e-mail. No "server-only": the collab process sends.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { withWorkspace } from "../db/tenant";
import { audienceOf, hiddenForAudience } from "../hidden-props";
import { teamIdsOf } from "../meetings/core";
import type { OrgRole } from "../../lib/org";
import { loadTable } from "./judge";
import { clientFields, currentRow } from "./recipients";

const { users } = schema;

export type AlertCheck = { show: boolean; dropTitle: boolean; dropMessage: boolean };
const YES: AlertCheck = { show: true, dropTitle: false, dropMessage: false };

/** A check for one reader that remembers what it has read, for one list or one send. */
export function alertChecker(user: { id: string; workspaceId: string; role: OrgRole }) {
  const shares = new Map<string, Promise<boolean>>();
  const hidden = new Map<string, Promise<Set<string>>>();
  const tables = new Map<string, ReturnType<typeof loadTable>>();
  /** The fields this client is shown of this row now: empty when no share of theirs shows it any more. */
  const fieldsOf = async (tableId: string, rowId: string) => {
    let table = tables.get(tableId);
    if (!table) tables.set(tableId, (table = loadTable(user.workspaceId, tableId)));
    const t = await table;
    const row = t && (await currentRow(user.workspaceId, tableId, rowId));
    if (!t || !row) return new Set<string>();
    const [me] = await db.select({ id: users.id, clientCompanyId: users.clientCompanyId }).from(users).where(eq(users.id, user.id));
    return new Set((await clientFields(me, t, row)) ?? []);
  };
  const shared = async (tableId: string) => {
    const teams = await teamIdsOf(user.id);
    const [row] = await db.execute(sql`
      select 1 from view_shares s join database_views v on v.id = s.view_id
      where s.workspace_id = ${user.workspaceId} and v.database_page_id = ${tableId} and v.owner_id is null and (s.expires_at is null or s.expires_at > now())
        and (s.user_id = ${user.id}${teams.length ? sql` or s.team_id in (${sql.join(teams.map((t) => sql`${t}::uuid`), sql`, `)})` : sql``}) limit 1`);
    return Boolean(row);
  };
  return async (params: unknown): Promise<AlertCheck> => {
    const p = (params ?? {}) as { table_id?: unknown; row_id?: unknown; cols?: unknown; title_cols?: unknown };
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
      // A client also loses what their shares no longer give them: a field taken out, or a row that stopped being theirs.
      const given = user.role === "guest" && typeof p.row_id === "string" ? await fieldsOf(tableId, p.row_id) : null;
      const any = (v: unknown) => typeof v === "string" && v.split(",").some((id) => set.has(id) || (given && !given.has(id)));
      const gone = given?.size === 0;
      return { show: true, dropTitle: gone || any(p.title_cols), dropMessage: gone || any(p.cols) || any(p.title_cols) };
    });
  };
}
