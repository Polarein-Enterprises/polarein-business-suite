/*
 * The names and terms likely to be said in one meeting, the most important first: they are given to the speech engine
 * (ours, or Groq) and are the only spellings the clean-up pass may put in place of a word, so they also go to Claude.
 * The rule at the top of summary.ts holds: this meeting's own content only, no list of staff or of other clients.
 * Titles and names, never page contents. Two additions (Aman, 24 Dec 2026): the organisation's own name, and the words
 * people put right by hand in this owner's earlier meetings, only when everyone of this meeting was in that one too.
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";
import { corrections, type Correction } from "../../lib/meetings/corrections";
import { bodyBlocks } from "../../lib/send";
import { db, schema } from "../db";
import { pageLevel } from "./core";

const { meetings, pages, pageDocs, users, workspaces, meetingAttendees, meetingSummaries, meetingActionItems, clientCompanies } = schema;

export const MAX_TERMS = 80;

/** Trimmed, comma-free, one of each (ignoring case), in the order given. Pure. */
export function uniqueTerms(terms: (string | null | undefined)[], max = MAX_TERMS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of terms) {
    const clean = t?.replace(/[,\n]+/g, " ").replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2 || clean.length > 60 || /^(untitled|meeting|new meeting)$/i.test(clean) || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/** "Polarein Enterprises" is mostly said as "Polarein". */
export async function organisationNames(workspaceId: string): Promise<string[]> {
  const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const short = ws?.name.replace(/(\s+(enterprises?|private|pvt\.?|limited|ltd\.?|llp|inc\.?|company|group|technologies|solutions|india))+$/i, "");
  return uniqueTerms([short, ws?.name]);
}

const LEARN_FROM = 10;
const MAX_CORRECTIONS = 20;

/** Words people corrected by hand in this meeting's notes or transcript and in the owner's earlier ones with the same people. */
export async function learnedCorrections(m: Pick<typeof meetings.$inferSelect, "id">): Promise<Correction[]> {
  // Someone known by name only (seen in the call, no account or address) is the same person when the full name is.
  const from = await db.execute<{ id: string }>(sql`
    select e.id from meetings e join pages p on p.id = e.id join meetings m on m.id = ${m.id}
    where e.workspace_id = m.workspace_id and p.deleted_at is null and (e.id = m.id or (
      e.owner_user_id = m.owner_user_id and e.held_at > now() - interval '60 days'
      and (e.linked_page_id is null or e.linked_page_id = m.linked_page_id) and (e.context_type <> 'client' or e.context_id = m.context_id)
      and exists (select 1 from meeting_summaries s where s.meeting_id = e.id and s.is_current)
      and not exists (select 1 from meeting_attendees a where a.meeting_id = m.id and not exists (
        select 1 from meeting_attendees b where b.meeting_id = e.id and (b.user_id = a.user_id or b.guest_user_id = a.guest_user_id or lower(b.email) = lower(a.email)
          or (a.user_id is null and a.guest_user_id is null and a.email is null and b.user_id is null and b.guest_user_id is null and b.email is null and a.display_name like '% %' and lower(b.display_name) = lower(a.display_name)))))))
    order by (e.id = m.id) desc, e.held_at desc limit ${LEARN_FROM}`);
  const ids = [...from].map((r) => r.id);
  if (!ids.length) return [];
  const [docs, notes, items, lines] = await Promise.all([
    db.select({ id: pageDocs.pageId, state: pageDocs.state }).from(pageDocs).where(inArray(pageDocs.pageId, ids)),
    db.select().from(meetingSummaries).where(inArray(meetingSummaries.meetingId, ids)),
    db.select({ meetingId: meetingActionItems.meetingId, text: meetingActionItems.text, detail: meetingActionItems.detail }).from(meetingActionItems).where(inArray(meetingActionItems.meetingId, ids)),
    db.execute<{ id: string; was: string; now: string }>(sql`
      select t.meeting_id as id, s.original_text as was, s.text as now from transcript_segments s join transcripts t on t.id = s.transcript_id
      where t.meeting_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}) and s.edited_by is not null and s.original_text is not null and s.original_text <> s.text limit 500`),
  ]);
  const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" && !(v instanceof Date) ? Object.values(v).flatMap(strings) : []);
  const found = ids.flatMap((id) => {
    const byHand = [...lines].filter((l) => l.id === id).flatMap((l) => corrections(l.was, l.now));
    const written = notes.filter((s) => s.meetingId === id);
    const state = docs.find((d) => d.id === id)?.state;
    if (!written.length || !state?.length) return byHand;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const was = [...written, ...items.filter((i) => i.meetingId === id)].flatMap(strings).join("\n");
    return [...byHand, ...corrections(was, bodyBlocks(doc).map((b) => b.text).join("\n"))];
  });
  // The newest correction of a word wins.
  return [...new Map(found.reverse().map((c) => [c.heard.toLowerCase(), c])).values()].reverse().slice(0, MAX_CORRECTIONS);
}

export async function meetingVocabulary(meetingId: string, learned?: Correction[]): Promise<string[]> {
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  if (!m) return [];
  const [attendees, [page]] = await Promise.all([
    db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId)).orderBy(asc(meetingAttendees.createdAt)),
    db.select({ title: pages.title }).from(pages).where(eq(pages.id, meetingId)),
  ]);
  const ids = [m.ownerUserId, ...attendees.flatMap((a) => [a.userId, a.guestUserId])].filter((id): id is string => Boolean(id));
  const accounts = await db.select().from(users).where(inArray(users.id, ids));
  // The meeting's own client: the companies of the clients invited to it.
  const companyIds = accounts.flatMap((u) => (u.clientCompanyId ? [u.clientCompanyId] : []));
  const companies = companyIds.length ? await db.select({ name: clientCompanies.name }).from(clientCompanies).where(inArray(clientCompanies.id, companyIds)) : [];
  // A page's title only when every attendee can open it (someone without an account can't) and nothing above it is restricted.
  const openToAll = async (pageId: string) => {
    if (attendees.some((a) => !a.userId && !a.guestUserId)) return null;
    let title: string | null = null;
    for (const u of accounts) {
      const p = await pageLevel(u, pageId);
      if (!p?.level || p.restricted || p.deleted) return null;
      title = p.title;
    }
    return title;
  };
  const [own, fixed] = await Promise.all([organisationNames(m.workspaceId), learned ?? learnedCorrections(m)]);
  const clientPage = m.contextType === "client" ? m.contextId : null;
  return uniqueTerms([
    ...attendees.map((a) => a.displayName),
    ...own,
    ...fixed.map((c) => c.right),
    page?.title,
    ...companies.map((c) => c.name),
    clientPage ? await openToAll(clientPage) : null,
    m.linkedPageId ? await openToAll(m.linkedPageId) : null,
    ...(m.templateSnapshot.sections ?? []).map((s) => s.title),
  ]);
}
