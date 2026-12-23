/*
 * The names and terms likely to be said in one meeting, the most important first: they are given to the speech engine
 * (ours, or Groq) and are the only spellings the clean-up pass may put in place of a word, so they also go to Claude.
 * The rule at the top of summary.ts holds: this meeting's own content only, no list of staff or of other clients.
 * Titles and names, never page contents.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { pageLevel } from "./core";

const { meetings, pages, users, meetingAttendees, clientCompanies } = schema;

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

export async function meetingVocabulary(meetingId: string): Promise<string[]> {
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
  const clientPage = m.contextType === "client" ? m.contextId : null;
  return uniqueTerms([
    ...attendees.map((a) => a.displayName),
    page?.title,
    ...companies.map((c) => c.name),
    clientPage ? await openToAll(clientPage) : null,
    m.linkedPageId ? await openToAll(m.linkedPageId) : null,
    ...(m.templateSnapshot.sections ?? []).map((s) => s.title),
  ]);
}
