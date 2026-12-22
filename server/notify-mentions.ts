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
import * as Y from "yjs";
import { personMentions } from "../src/lib/mentions";

export async function notifyMentions(sql: postgres.Sql, pageId: string, doc: Y.Doc) {
  const found = await clientSafe(sql, pageId, doc, personMentions(doc));
  if (!found.length) return 0;
  // A meeting's page closed to someone (ended or partial share) sends them no line of it.
  const [meeting] = await sql`select 1 from pages where id = ${pageId} and kind = 'meeting'`;
  if (meeting) {
    const { meetingPageLevel } = await import("../src/server/meetings/core");
    for (const m of found) if (/^[0-9a-f-]{36}$/.test(m.userId) && (await meetingPageLevel(m.userId, pageId)) === null) m.text = "";
  }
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

/** The mention ids written in a comment body (BlockNote JSON). */
function mentionIds(v: unknown, out: Set<string>) {
  if (Array.isArray(v)) return v.forEach((x) => mentionIds(x, out));
  if (!v || typeof v !== "object") return;
  const o = v as { type?: unknown; props?: { mid?: unknown }; content?: unknown; children?: unknown };
  if (o.type === "mention" && typeof o.props?.mid === "string") out.add(o.props.mid);
  mentionIds(o.content, out);
  mentionIds(o.children, out);
}

/**
 * 7.6 AC-11: a client is notified only about what they may read. The page must be shared with them on exactly that page, and a
 * mention inside a comment only when its thread is marked for clients and was started by a member or by that same client. Members
 * and plain guests are never filtered (unchanged).
 */
async function clientSafe(sql: postgres.Sql, pageId: string, doc: Y.Doc, found: ReturnType<typeof personMentions>) {
  if (!found.length) return found;
  const threads = doc.getMap<unknown>("threads");
  const starters = new Map<string, string>(); // thread id -> its starter
  const shownIn = new Map<string, Set<string>>(); // mention id -> thread ids that hold it
  threads.forEach((t, id) => {
    if (!(t instanceof Y.Map) || (t.get("metadata") as { client?: unknown } | undefined)?.client !== true) return;
    const comments = (t.get("comments") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? [];
    if (comments[0]) starters.set(id, String(comments[0].get("userId")));
    for (const c of comments) {
      const ids = new Set<string>();
      mentionIds(c.get("body"), ids);
      for (const m of ids) shownIn.set(m, (shownIn.get(m) ?? new Set()).add(id));
    }
  });
  const who = [...new Set([...found.map((m) => m.userId), ...starters.values()])].filter((x) => /^[0-9a-f-]{36}$/.test(x));
  const clients = new Set((await sql<{ id: string }[]>`select id::text as id from users where id::text = any(${who}) and role = 'guest'`).map((r) => r.id));
  if (![...found.map((m) => m.userId)].some((u) => clients.has(u))) return found;
  const shared = new Set(
    (await sql<{ id: string }[]>`
      select u.id::text as id from users u where u.id::text = any(${who}) and exists (
        select 1 from page_shares s where s.page_id = ${pageId} and (s.expires_at is null or s.expires_at > now())
          and (s.user_id = u.id or s.team_id in (select tm.team_id from team_members tm join teams t on t.id = tm.team_id and t.kind = 'clients' where tm.user_id = u.id)))`).map((r) => r.id),
  );
  return found.filter((m) => {
    if (!clients.has(m.userId)) return true;
    if (!shared.has(m.userId)) return false;
    if (!m.inComment) return true;
    return [...(shownIn.get(m.mentionId) ?? [])].some((t) => !clients.has(starters.get(t) ?? "") || starters.get(t) === m.userId);
  });
}
