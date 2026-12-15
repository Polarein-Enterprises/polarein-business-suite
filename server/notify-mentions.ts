/*
 * WS-7: after the collab server stores a page body, record "mentioned you" notifications.
 * Why here and not a server action on insert: this sees every way a mention lands in the doc (typed,
 * pasted, a co-editor's client, undo/redo, comments), runs on the server copy no client can skip, and
 * stays idempotent: the (user_id, source_id) key drops mentions already notified. Debounced stores
 * also mean a mention typed and deleted within a couple of seconds never notifies.
 * ponytail: the actor is the mention chip's `by` prop, set by the inserting client, because the collab
 * server has no sign-in yet (7.6). Take it from the authenticated connection once onAuthenticate has one.
 * ponytail: no check that the person can open the page; add requirePage-style filtering with 7.6 sharing.
 */
import type postgres from "postgres";
import type * as Y from "yjs";
import { personMentions } from "../src/lib/mentions";

export async function notifyMentions(sql: postgres.Sql, pageId: string, doc: Y.Doc) {
  const found = personMentions(doc);
  if (!found.length) return 0;
  // detail: the block to open at and the line around the mention (the Inbox snippet).
  const rows = found.map((m) => ({ uid: m.userId, mid: m.mentionId, by: m.by, kind: m.inComment ? "comment_mention" : "mention", detail: { ...(m.blockId ? { blockId: m.blockId } : {}), ...(m.text ? { message: m.text } : {}) } }));
  const res = await sql`
    insert into notifications (workspace_id, user_id, actor_id, page_id, kind, source_id, detail)
    select p.workspace_id, u.id, a.id, p.id, m.kind, m.mid, m.detail
    from jsonb_to_recordset(${sql.json(rows)}) as m(uid text, mid text, by text, kind text, detail jsonb)
    join pages p on p.id = ${pageId} and p.deleted_at is null
    join users u on u.id::text = m.uid and u.workspace_id = p.workspace_id and u.active
    left join users a on a.id::text = m.by and a.workspace_id = p.workspace_id
    where u.id::text <> coalesce(m.by, '')
    on conflict (user_id, source_id) do nothing`;
  return res.count;
}
