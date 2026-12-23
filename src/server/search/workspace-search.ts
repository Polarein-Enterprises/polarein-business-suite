import "server-only";
/*
 * 7.7 SN-1/SN-2/SN-4: full-text search over search_documents for one person.
 * - Every value is a parameter; the tsquery is built from quoted lexemes (src/lib/search/query.ts). Always scoped to the
 *   asker's workspace and to live (not trashed) pages.
 * - Access is applied to each batch of candidates BEFORE the limit is counted (pageLevels, the same code as the sidebar):
 *   a guest sees exact shares only, a restricted page never shows to someone without access, and nothing returns a total,
 *   so counts and pages can't leak. The next cursor is a position in the ranked candidate list, never a count.
 * - Hidden-field text (tsv_hidden) is matched only for owners and admins (Q12); everyone else's query never touches it.
 * - A statement timeout of 3 s stops a runaway query.
 * ponytail: candidates are scanned at most MAX_SCAN deep per call; a person who can open fewer than a page's worth of a
 * huge match set sees a short page and a cursor to keep going.
 */
import { sql, type SQL } from "drizzle-orm";
import { isClient } from "../../lib/access";
import { parseSearchQuery, type ParsedQuery } from "../../lib/search/query";
import { makeSnippet, type Snippet } from "../../lib/search/snippet";
import { uuids } from "./doc-builder";
import { db } from "../db";
import { requireFile } from "../files";
import { audienceOf } from "../hidden-props";
import { pageLevels } from "../pages";
import type { CurrentUser } from "../session";

export type SearchType = "page" | "row" | "file" | "meeting";
export type SearchItem = {
  type: SearchType;
  id: string;
  /** The page that opens (the page itself, the row, or a file's page); null for a file with no page. */
  pageId: string | null;
  title: string;
  iconEmoji: string | null;
  teamspaceId: string | null;
  tableId: string | null;
  editedAt: string | null;
  editedBy: string | null;
  snippet: Snippet;
  href: string;
  where?: string;
};
export type SearchOpts = {
  types?: SearchType[];
  teamspaceId?: string;
  /** The /search page's multi-select: results from any of these. */
  teamspaceIds?: string[];
  editedFrom?: Date;
  editedTo?: Date;
  editedBy?: string;
  sort?: "relevance" | "edited";
  limit?: number;
  cursor?: string | null;
  /** Include meetings (via searchMeetings, Q9). Default true. */
  meetings?: boolean;
};
export type SearchResult = { items: SearchItem[]; /** "Similar spelling" matches, shown only when few exact ones were found. */ similar: SearchItem[]; nextCursor: string | null; words: string[]; truncated: boolean };

const BATCH = 50;
const MAX_SCAN = 1000;
const BODY_LOOKAHEAD = 50_000;
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

const encodeCursor = (n: number) => Buffer.from(String(n)).toString("base64url");
const decodeCursor = (c: string | null | undefined) => {
  if (!c) return 0;
  const s = Buffer.from(c, "base64url").toString();
  return /^\d{1,6}$/.test(s) ? Number(s) : 0;
};

type Cand = {
  id: string; entity_type: "page" | "row" | "file"; entity_id: string; page_id: string | null; teamspace_id: string | null; table_id: string | null;
  title: string; body_text: string; body_hidden_text: string; source_updated_at: Date | null; source_editor_id: string | null; icon_emoji: string | null;
};

async function ancestors(ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.execute<{ id: string; parent_id: string | null; teamspace_id: string | null; owner_id: string | null; kind: string; access_restricted: boolean }>(sql`
    with recursive up as (
      select id, parent_id, teamspace_id, owner_id, kind, access_restricted from pages where id = any(${uuids(ids)})
      union
      select p.id, p.parent_id, p.teamspace_id, p.owner_id, p.kind, p.access_restricted from pages p join up on p.id = up.parent_id
    ) select * from up`);
  return [...rows].map((r) => ({ id: r.id, parentId: r.parent_id, teamspaceId: r.teamspace_id, ownerId: r.owner_id, kind: r.kind, accessRestricted: r.access_restricted }));
}

const hrefOf = (c: Cand) => (c.page_id ? `/p/${c.page_id}` : `/api/files/${c.entity_id}`);

function toItem(c: Cand, words: string[], seeHidden: boolean): SearchItem {
  let snippet = makeSnippet(c.body_text || c.title, words);
  if (seeHidden && !snippet.bold.length && c.body_hidden_text) {
    const h = makeSnippet(c.body_hidden_text, words);
    if (h.bold.length) snippet = h;
  }
  return {
    type: c.entity_type,
    id: c.entity_id,
    pageId: c.page_id,
    title: c.title,
    iconEmoji: c.icon_emoji,
    teamspaceId: c.teamspace_id,
    tableId: c.table_id,
    editedAt: c.source_updated_at ? new Date(c.source_updated_at).toISOString() : null,
    editedBy: c.source_editor_id,
    snippet,
    href: hrefOf(c),
  };
}

/** The ranked, access-filtered core. `mode` fts is the normal match; similar is the English spelling fallback on titles. */
export async function runSearch(user: CurrentUser, parsed: ParsedQuery, mode: "fts" | "similar", o: SearchOpts = {}): Promise<{ items: SearchItem[]; next: string | null }> {
  if (!parsed.tsquery) return { items: [], next: null };
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const spaces = teamspacesOf(o);
  if (spaces.some((t) => !UUID.test(t)) || (o.editedBy && !UUID.test(o.editedBy))) return { items: [], next: null }; // a filter that can't name anyone matches nothing
  const limit = Math.min(Math.max(Math.floor(o.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const seeHidden = audienceOf(user.role) === null;
  const q = sql`to_tsquery('simple', ${parsed.tsquery})`;
  const where: SQL[] = [
    sql`s.workspace_id = ${user.workspaceId}`,
    sql`(p.id is null or p.deleted_at is null)`,
    sql`(p.id is not null or s.source_editor_id = ${user.id})`, // a file with no page is its uploader's alone
    mode === "fts" ? (seeHidden ? sql`(s.tsv @@ ${q} or s.tsv_hidden @@ ${q})` : sql`s.tsv @@ ${q}`) : sql`${parsed.normalized} <% s.title_norm`,
  ];
  const types = (o.types ?? []).filter((t): t is "page" | "row" | "file" => t === "page" || t === "row" || t === "file");
  if (o.types?.length) where.push(types.length ? sql`s.entity_type = any(string_to_array(${types.join(",")}, ','))` : sql`false`);
  if (spaces.length) where.push(sql`s.teamspace_id = any(${uuids(spaces)})`);
  if (o.editedFrom) where.push(sql`s.source_updated_at >= ${o.editedFrom.toISOString()}::timestamptz`);
  if (o.editedTo) where.push(sql`s.source_updated_at <= ${o.editedTo.toISOString()}::timestamptz`);
  if (o.editedBy) where.push(sql`s.source_editor_id = ${o.editedBy}::uuid`);
  const rank = mode === "fts" ? (seeHidden ? sql`(ts_rank_cd(s.tsv, ${q}) + 0.5 * ts_rank_cd(s.tsv_hidden, ${q}))` : sql`ts_rank_cd(s.tsv, ${q})`) : sql`word_similarity(${parsed.normalized}, s.title_norm)`;
  const order = o.sort === "edited" ? sql`s.source_updated_at desc nulls last, s.id` : sql`${rank} desc, s.source_updated_at desc nulls last, s.id`;
  const whereSql = sql.join(where, sql` and `);

  const start = decodeCursor(o.cursor);
  let offset = start;
  const out: { item: SearchItem; pos: number }[] = [];
  let exhausted = false;
  const timed = async <T extends Record<string, unknown>>(query: SQL): Promise<T[]> => {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`set local statement_timeout = 3000`);
        return [...(await tx.execute<T>(query))] as T[];
      });
    } catch (e) {
      if ((e as { code?: string }).code === "57014") throw new Error("Search took too long. Try fewer words.");
      throw e;
    }
  };
  // Ranked once, ids only (bodies would be sorted through a temporary file); each batch then reads its own rows.
  const ranked = (await timed<{ id: string }>(sql`select s.id from search_documents s left join pages p on p.id = s.page_id where ${whereSql} order by ${order} limit ${MAX_SCAN} offset ${start}`)).map((r) => r.id);
  while (out.length <= limit && offset - start < MAX_SCAN) {
    const batch = ranked.slice(offset - start, offset - start + BATCH);
    if (!batch.length) {
      exhausted = true;
      break;
    }
    const found = await timed<Cand>(sql`
      select s.id, s.entity_type, s.entity_id, s.page_id, s.teamspace_id, s.table_id, s.title, left(s.body_text, ${BODY_LOOKAHEAD}) as body_text,
        ${seeHidden ? sql`left(s.body_hidden_text, ${BODY_LOOKAHEAD})` : sql`''`} as body_hidden_text, s.source_updated_at, s.source_editor_id, p.icon_emoji
      from search_documents s left join pages p on p.id = s.page_id
      where s.id = any(${uuids(batch)}) and (p.id is null or p.deleted_at is null)`);
    const byId = new Map(found.map((r) => [r.id, r]));
    const rows = batch.map((id) => byId.get(id));
    const pageIds = [...new Set(found.map((r) => r.page_id).filter((x): x is string => !!x))];
    const levels = await pageLevels(user, await ancestors(pageIds));
    // A guest opens a file only if the real file gate says so (what their copy of the page shows), not just because they can open its page.
    const guestFiles = isClient(user) ? new Map(await Promise.all(found.filter((r) => r.entity_type === "file").map(async (r) => [r.id, await requireFile(user, r.entity_id).then(() => true, () => false)] as const))) : null;
    rows.forEach((r, i) => {
      if (!r) return;
      if (r.page_id && !levels.get(r.page_id)) return;
      if (guestFiles && r.entity_type === "file" && !guestFiles.get(r.id)) return;
      out.push({ item: toItem(r, parsed.words, seeHidden), pos: offset + i + 1 });
    });
    offset += batch.length;
    if (batch.length < BATCH) {
      exhausted = true;
      break;
    }
  }
  const items = out.slice(0, limit).map((x) => x.item);
  const more = out.length > limit;
  // continue after the last item shown, or after what was scanned when the scan cap ended the loop with nothing more to show
  const next = more ? encodeCursor(out[limit - 1].pos) : !exhausted ? encodeCursor(offset) : null;
  return { items, next };
}

const teamspacesOf = (o: SearchOpts) => [...(o.teamspaceIds ?? []), ...(o.teamspaceId ? [o.teamspaceId] : [])];

export async function searchWorkspace(user: CurrentUser, query: string, o: SearchOpts = {}): Promise<SearchResult> {
  const parsed = parseSearchQuery(typeof query === "string" ? query : "");
  const empty: SearchResult = { items: [], similar: [], nextCursor: null, words: parsed.words, truncated: parsed.truncated };
  if (!parsed.tsquery) return empty;
  const main = await runSearch(user, parsed, "fts", o);
  const first = !o.cursor;
  let items = main.items;
  if (first && o.meetings !== false && (!o.types?.length || o.types.includes("meeting")) && !teamspacesOf(o).length && !o.editedBy) {
    items = [...items, ...(await meetingItems(user, query, o))];
    // Meetings come from their own search: put them in date order with the rest (the page re-sorts as more arrive).
    if (o.sort === "edited") items.sort((a, b) => (b.editedAt ?? "").localeCompare(a.editedAt ?? ""));
  }
  let similar: SearchItem[] = [];
  const typo = parsed.terms.length === 1 && !parsed.terms[0].phrase && parsed.words.some((w) => /^[a-z]{4,}$/.test(w));
  if (first && main.items.length < 3 && typo) {
    const seen = new Set(main.items.map((i) => i.type + i.id));
    similar = (await runSearch(user, parsed, "similar", { ...o, limit: 5, cursor: null })).items.filter((i) => !seen.has(i.type + i.id));
  }
  return { items, similar, nextCursor: main.next, words: parsed.words, truncated: parsed.truncated };
}

/** Meetings are not indexed twice (Q9): the existing 7.3 search, with its own access rules. "Edited" is the meeting page's. */
export async function meetingItems(user: CurrentUser, query: string, o: SearchOpts): Promise<SearchItem[]> {
  try {
    const { searchMeetings } = await import("../meetings/service");
    const dated = Boolean(o.editedFrom || o.editedTo || o.sort === "edited");
    // A date filter or sort has to see every match before the best 5 are kept (400 is that search's own ceiling).
    const hits = await searchMeetings(user as never, query.slice(0, 200), dated ? 400 : 5);
    if (!hits.length) return [];
    const rows = await db.execute<{ id: string; at: string | Date | null }>(sql`select id, coalesce(last_edited_at, updated_at) as at from pages where id = any(${uuids(hits.map((h) => h.id))}) and workspace_id = ${user.workspaceId}`);
    const at = new Map([...rows].map((r) => [r.id, r.at ? new Date(r.at) : null]));
    const kept = hits.filter((h) => {
      const d = at.get(h.id);
      return (!o.editedFrom || (d != null && d >= o.editedFrom)) && (!o.editedTo || (d != null && d <= o.editedTo));
    });
    if (o.sort === "edited") kept.sort((a, b) => (at.get(b.id)?.getTime() ?? 0) - (at.get(a.id)?.getTime() ?? 0));
    return kept.slice(0, 5).map((m) => ({
      type: "meeting" as const, id: m.id, pageId: null, title: m.title, iconEmoji: "🎙️", teamspaceId: null, tableId: null, editedAt: at.get(m.id)?.toISOString() ?? null, editedBy: null,
      snippet: { text: m.where, bold: [] }, href: m.segmentId ? `/meetings/${m.id}?seg=${m.segmentId}` : `/meetings/${m.id}`, where: m.where,
    }));
  } catch {
    return [];
  }
}
