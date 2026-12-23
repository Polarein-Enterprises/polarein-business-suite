/*
 * 7.9: who can open which row, for one tick of the alert loop. Rows with nothing of their own (no restriction, share or link)
 * are opened by the same people as each other, so each person is asked once for the table, not once for each of 1,000 rows.
 * No "server-only": the collab process.
 */
import { sql } from "drizzle-orm";
import { accessNow, type AccessNow } from "../access-sql";
import { db } from "../db";

export type RowAccess = (userId: string, rowId: string, tableId: string) => Promise<AccessNow>;

export const askEachTime: RowAccess = (userId, rowId) => accessNow(db.$client, userId, rowId);

export function rowAccess(): RowAccess {
  const plain = new Map<string, Promise<boolean>>();
  const seen = new Map<string, Promise<AccessNow>>();
  return async (userId, rowId, tableId) => {
    let is = plain.get(rowId);
    if (!is)
      plain.set(
        rowId,
        (is = db
          .execute(
            sql`select 1 from pages p where p.id = ${rowId} and p.parent_id = ${tableId} and p.kind = 'page' and p.deleted_at is null and not p.access_restricted
              and not exists (select 1 from page_shares s where s.page_id = p.id) and not exists (select 1 from share_links l where l.page_id = p.id)`,
          )
          .then((r) => r.length > 0)),
      );
    if (!(await is)) return askEachTime(userId, rowId, tableId);
    const key = `${userId}:${tableId}`;
    let got = seen.get(key);
    if (!got) seen.set(key, (got = askEachTime(userId, rowId, tableId)));
    return got;
  };
}
